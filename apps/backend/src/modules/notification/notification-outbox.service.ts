import {
  Injectable,
  Logger,
  OnModuleInit,
  OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { NotificationService } from './notification.service';
import { EmailMessage, EmailTransport } from './email-transport';
import { checkEmailClaim, emailFailure } from './email-retry';
import { PushService } from '../push/push.service';
import { PushMessage } from '../push/push-transport';

export type OrderEvent =
  | 'requested'
  | 'on-the-way'
  | 'accepted'
  | 'paid'
  | 'finished'
  | 'completed'
  | { kind: 'canceled'; refused: boolean; refunded: boolean }
  | { kind: 'expired'; waitingFor: 'PROVIDER' | 'PAYMENT' };

type Payload = {
  inAppBody?: string;
  userId: string;
  orderId: string;
  email: EmailMessage;
  push: PushMessage;
};
type Job = {
  id: string;
  channel: 'email' | 'push' | 'in-app';
  payload: Payload;
  attempts: number;
  lease_token: string;
  email_expired: boolean;
  email_transport: string | null;
};

/** Persisted per-channel deliveries. External transports are at-least-once. */
@Injectable()
export class NotificationOutboxService
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(NotificationOutboxService.name);
  private timer?: NodeJS.Timeout;
  private running?: Promise<void>;
  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationService,
    private readonly email: EmailTransport,
    private readonly push: PushService,
    private readonly config: ConfigService,
  ) {}

  async enqueueOrder(
    tx: Prisma.TransactionClient,
    event: OrderEvent,
    orderId: bigint,
  ): Promise<void> {
    const order = await tx.order.findUniqueOrThrow({
      where: { id: orderId },
      select: {
        scheduledFor: true,
        client: { select: { id: true, email: true, name: true } },
        service: {
          select: {
            title: true,
            provider: {
              select: {
                user: { select: { id: true, email: true, name: true } },
              },
            },
          },
        },
      },
    });

    const client = order.client;
    const provider = order.service.provider.user;
    const summary = {
      id: orderId,
      serviceTitle: order.service.title,
      scheduledFor: order.scheduledFor,
    };
    const persist = async (
      kind: string,
      recipient: typeof client,
      bundle: { email: EmailMessage; push?: PushMessage; inAppBody?: string },
    ) => {
      const payload = {
        userId: recipient.id.toString(),
        orderId: orderId.toString(),
        ...bundle,
      };
      for (const channel of bundle.push
        ? ['email', 'push', 'in-app']
        : ['email']) {
        const id = `order/${orderId}/${kind}/${recipient.id}/${channel}`;
        await tx.$executeRaw`INSERT INTO notification_outbox(id, channel, payload)
        VALUES (${id}, ${channel}, ${JSON.stringify(payload)}::jsonb) ON CONFLICT (id) DO NOTHING`;
      }
    };
    const templates = this.notifications;
    if (typeof event !== 'string') {
      if (event.kind === 'canceled')
        return persist(
          event.refused ? 'refused' : 'canceled',
          client,
          templates.buildClientOrderCanceledByProvider(client, summary, event),
        );
      const expired = templates.buildOrderExpired(
        client,
        provider,
        summary,
        event.waitingFor,
      );
      await persist('expired-client', client, expired.client);
      return persist('expired-provider', provider, expired.provider);
    }
    switch (event) {
      case 'requested':
        return persist(
          event,
          provider,
          templates.buildOrderNotification(event, provider, summary),
        );
      case 'on-the-way':
        return persist(
          event,
          client,
          templates.buildOrderNotification(event, client, summary),
        );
      case 'accepted':
        return persist(
          event,
          client,
          templates.buildClientOrderAccepted(client, summary),
        );
      case 'paid':
        await persist(
          'payment-confirmed',
          client,
          templates.buildClientPaymentConfirmed(client, summary),
        );
        return persist(
          'booking-confirmed',
          provider,
          templates.buildProviderBookingConfirmed(provider, summary),
        );
      case 'finished':
        return persist(
          event,
          client,
          templates.buildClientServiceFinished(client, summary),
        );
      case 'completed':
        await persist(
          event,
          provider,
          templates.buildProviderOrderConfirmed(provider, orderId),
        );
        return persist('review', client, {
          email: templates.buildClientReviewRequested(client, summary),
        });
    }
  }

  onModuleInit() {
    if (
      this.config.get('NODE_ENV') === 'test' ||
      this.config.get('NOTIFICATION_OUTBOX_ENABLED') === 'false'
    )
      return;
    this.timer = setInterval(() => {
      void this.runOnce();
    }, 5000);
    this.timer.unref();
    void this.runOnce();
  }
  async onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    await this.running;
  }

  async runOnce(): Promise<void> {
    if (this.running) return this.running;
    this.running = this.drain().catch(() => {
      this.logger.error('Notification outbox processing failed');
    });
    try {
      await this.running;
    } finally {
      this.running = undefined;
    }
  }

  private async drain() {
    const provider = this.email.configured
      ? (this.email.provider ?? 'custom')
      : null;
    // Claim one job at a time so queued jobs do not expire while another delivery is slow.
    for (let i = 0; i < 25; i++) {
      const token = randomUUID();
      const [job] = await this.prisma.$queryRaw<Job[]>`
        UPDATE notification_outbox SET lease_token = ${token}, lease_until = now() + interval '2 minutes', attempts = attempts + 1,
          email_first_attempt_at = CASE WHEN channel='email'
            THEN COALESCE(email_first_attempt_at, CASE WHEN attempts > 0 THEN created_at ELSE now() END) END,
          email_transport = CASE WHEN channel='email'
            THEN COALESCE(email_transport, CASE WHEN attempts > 0 AND email_first_attempt_at IS NULL
              THEN 'legacy' ELSE ${provider}::text END) END
        WHERE id = (SELECT id FROM notification_outbox WHERE delivered_at IS NULL AND email_review_at IS NULL AND available_at <= now()
          AND (lease_until IS NULL OR lease_until < now()) ORDER BY available_at, id FOR UPDATE SKIP LOCKED LIMIT 1)
        RETURNING *, email_first_attempt_at <= now() - interval '23 hours' AS email_expired`;
      if (!job) return;
      const heartbeat = setInterval(() => {
        void this.prisma
          .$executeRaw`UPDATE notification_outbox SET lease_until = now() + interval '2 minutes'
          WHERE id = ${job.id} AND lease_token = ${token} AND delivered_at IS NULL`.catch(
          () => {
            this.logger.error('Notification outbox lease renewal failed');
          },
        );
      }, 30000);
      heartbeat.unref();
      try {
        await this.deliver(job);
        await this.prisma
          .$executeRaw`UPDATE notification_outbox SET delivered_at = now(), lease_until = NULL, lease_token = NULL
          WHERE id = ${job.id} AND lease_token = ${token}`;
      } catch (error) {
        const delay = Math.min(3600, 5 * 2 ** Math.min(job.attempts, 10));
        const failure =
          job.channel === 'email'
            ? emailFailure(error, job.attempts, job.email_transport)
            : undefined;
        await this.prisma
          .$executeRaw`UPDATE notification_outbox SET lease_until = NULL, lease_token = NULL,
          email_last_error = ${failure?.reason ?? null},
          email_review_at = CASE WHEN ${failure?.review ?? false} THEN now() END,
          email_ambiguous_at = CASE WHEN ${failure?.ambiguous ?? false} THEN COALESCE(email_ambiguous_at, now()) ELSE email_ambiguous_at END,
          available_at = now() + (${delay} * interval '1 second') WHERE id = ${job.id} AND lease_token = ${token}`;
        if (failure?.review)
          this.logger.error('Email delivery requires manual review');
        else
          this.logger.warn(`Notification delivery deferred (${job.channel})`);
      } finally {
        clearInterval(heartbeat);
      }
    }
  }

  private async deliver(job: Job) {
    const { payload } = job;
    if (job.channel === 'email') {
      checkEmailClaim(
        job,
        this.email.configured ? (this.email.provider ?? 'custom') : undefined,
      );
      if (!this.email.configured)
        throw new Error('Email transport unavailable');
      const message = { ...payload.email, idempotencyKey: job.id };
      if (this.email.sendOutbox) await this.email.sendOutbox(message);
      else await this.email.send(message);
    } else if (job.channel === 'push') {
      await this.push.sendToUserOrThrow(
        BigInt(payload.userId),
        {
          ...payload.push,
          data: { ...payload.push.data, eventId: job.id },
        },
        { id: job.id, leaseToken: job.lease_token },
      );
    } else {
      await this.prisma
        .$executeRaw`INSERT INTO notificacoes(usuario_id, pedido_id, titulo, mensagem, tipo, event_key)
        VALUES (${BigInt(payload.userId)}, ${BigInt(payload.orderId)}, ${payload.push.title}, ${payload.inAppBody ?? payload.push.body}, ${payload.push.data!.type}, ${job.id})
        ON CONFLICT (event_key) DO NOTHING`;
    }
  }
}
