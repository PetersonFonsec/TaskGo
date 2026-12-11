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
import { PushService } from '../push/push.service';
import { PushMessage } from '../push/push-transport';

type Payload = {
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
    kind: 'requested' | 'on-the-way',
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
    const recipient =
      kind === 'requested' ? order.service.provider.user : order.client;
    const bundle = this.notifications.buildOrderNotification(kind, recipient, {
      id: orderId,
      serviceTitle: order.service.title,
      scheduledFor: order.scheduledFor,
    });
    const payload: Payload = {
      userId: recipient.id.toString(),
      orderId: orderId.toString(),
      ...bundle,
    };
    for (const channel of ['email', 'push', 'in-app']) {
      const id = `order/${orderId}/${kind}/${recipient.id}/${channel}`;
      await tx.$executeRaw`INSERT INTO notification_outbox(id, channel, payload)
        VALUES (${id}, ${channel}, ${JSON.stringify(payload)}::jsonb) ON CONFLICT (id) DO NOTHING`;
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
    // Claim one job at a time so queued jobs do not expire while another delivery is slow.
    for (let i = 0; i < 25; i++) {
      const token = randomUUID();
      const [job] = await this.prisma.$queryRaw<Job[]>`
        UPDATE notification_outbox SET lease_token = ${token}, lease_until = now() + interval '2 minutes', attempts = attempts + 1
        WHERE id = (SELECT id FROM notification_outbox WHERE delivered_at IS NULL AND available_at <= now()
          AND (lease_until IS NULL OR lease_until < now()) ORDER BY available_at, id FOR UPDATE SKIP LOCKED LIMIT 1)
        RETURNING *`;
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
      } catch {
        const delay = Math.min(3600, 5 * 2 ** Math.min(job.attempts, 10));
        await this.prisma
          .$executeRaw`UPDATE notification_outbox SET lease_until = NULL, lease_token = NULL,
          available_at = now() + (${delay} * interval '1 second') WHERE id = ${job.id} AND lease_token = ${token}`;
        this.logger.warn(`Notification delivery deferred (${job.channel})`);
      } finally {
        clearInterval(heartbeat);
      }
    }
  }

  private async deliver(job: Job) {
    const { payload } = job;
    if (job.channel === 'email') {
      if (!this.email.configured)
        throw new Error('Email transport unavailable');
      await this.email.send({ ...payload.email, idempotencyKey: job.id });
    } else if (job.channel === 'push') {
      await this.push.sendToUserOrThrow(BigInt(payload.userId), {
        ...payload.push,
        data: { ...payload.push.data, eventId: job.id },
      });
    } else {
      await this.prisma
        .$executeRaw`INSERT INTO notificacoes(usuario_id, pedido_id, titulo, mensagem, tipo, event_key)
        VALUES (${BigInt(payload.userId)}, ${BigInt(payload.orderId)}, ${payload.push.title}, ${payload.push.body}, ${payload.push.data!.type}, ${job.id})
        ON CONFLICT (event_key) DO NOTHING`;
    }
  }
}
