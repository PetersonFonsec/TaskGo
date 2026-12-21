import { ConfigService } from '@nestjs/config';
import { PrismaClient } from '@prisma/client';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { integrationDatabase } from '../../../test/integration-database';
import { PrismaService } from '../../prisma/prisma.service';
import { NotificationOutboxService } from '../notification/notification-outbox.service';
import { NotificationService } from '../notification/notification.service';
import { PushService } from '../push/push.service';
import { AbacatePayWebhookService } from './abacatepay-webhook.service';
import { PaymentGateway } from './payment-gateway';
import { PaymentService } from './payment.service';
import { PixTransferStrategy } from './settlement/pix-transfer.strategy';
import { SettlementStrategies } from './settlement/settlement-strategies';
import { SettlementService } from './settlement/settlement.service';

const databaseUrl = integrationDatabase('PAYMENT_TEST_DATABASE_URL');
const suite = databaseUrl ? describe : describe.skip;

suite('Payment webhook and notification outbox (PostgreSQL)', () => {
  // The worker claims every eligible job. Keep this queue private to this suite.
  const schema = `webhook_${randomUUID().replaceAll('-', '')}`;
  let db: PrismaService;
  let created = false;
  const email = {
    configured: true,
    provider: 'resend' as const,
    send: jest.fn(),
  };
  const push = { sendToUserOrThrow: jest.fn() };
  const outbox = () =>
    new NotificationOutboxService(
      db,
      new NotificationService(email),
      email,
      push as unknown as PushService,
      new ConfigService(),
    );

  beforeAll(async () => {
    const url = new URL(databaseUrl!);
    url.searchParams.set('schema', schema);
    db = new PrismaClient({
      datasources: { db: { url: url.href } },
    }) as PrismaService;
    await db.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);
    created = true;
    execFileSync('npm', ['run', 'prisma:deploy'], {
      cwd: resolve(__dirname, '../../..'),
      env: { ...process.env, DATABASE_URL: url.href },
      timeout: 45000,
      stdio: 'pipe',
    });
  }, 60000);

  afterAll(async () => {
    try {
      if (created)
        await db.$executeRawUnsafe(`DROP SCHEMA "${schema}" CASCADE`);
    } finally {
      await db?.$disconnect();
    }
  });

  async function fixture(
    producer: NotificationOutboxService,
    chargeStatus = 'paid',
  ) {
    const user = (type: 'CLIENTE' | 'PRESTADOR') => ({
      name: type,
      type,
      email: `${randomUUID()}@example.test`,
      cpf: randomUUID(),
      passwordHash: 'unused',
    });
    const chargeId = randomUUID();
    const order = await db.order.create({
      data: {
        status: 'AGUARDANDO_PAGAMENTO',
        client: { create: user('CLIENTE') },
        service: {
          create: {
            title: 'Test',
            category: 'test',
            basePrice: 100,
            provider: { create: { user: { create: user('PRESTADOR') } } },
          },
        },
        payment: {
          create: {
            provider: 'ABACATEPAY',
            method: 'PIX',
            status: 'PENDENTE',
            amount: 100,
            providerChargeId: chargeId,
            providerOrderId: chargeId,
          },
        },
      },
      include: {
        client: true,
        service: { include: { provider: { include: { user: true } } } },
      },
    });
    const gateway: PaymentGateway = {
      provider: 'ABACATEPAY',
      simulated: false,
      getCharge: jest.fn().mockResolvedValue({
        id: chargeId,
        order: { id: chargeId },
        status: chargeStatus,
        amount: 10000,
      }),
      createPixPayment: jest.fn(),
      findPixPayment: jest.fn(),
      refundPayment: jest.fn(),
      sendTransfer: jest.fn(),
      findTransfer: jest.fn(),
    };
    const strategies = new SettlementStrategies(
      new PixTransferStrategy(gateway),
    );
    const payments = new PaymentService(gateway, db, strategies, producer);
    const webhooks = new AbacatePayWebhookService(
      db,
      payments,
      new SettlementService(db, strategies, gateway),
    );
    const event = {
      id: randomUUID(),
      event: 'transparent.completed',
      devMode: true,
      apiVersion: 2 as const,
      data: { transparent: { id: chargeId } },
    };
    const jobs = () => db.$queryRaw<
      { id: string; delivered_at: Date | null }[]
    >`
      SELECT id, delivered_at FROM notification_outbox WHERE id LIKE ${`order/${order.id}/%`}`;
    const snapshot = () =>
      db.order.findUniqueOrThrow({
        where: { id: order.id },
        include: { payment: true, orderTimeline: true },
      });
    return { order, event, webhooks, jobs, snapshot, gateway };
  }

  it('keeps the order unpaid when a completion event disagrees with the gateway', async () => {
    const { webhooks, event, gateway, jobs, snapshot } = await fixture(
      outbox(),
      'pending',
    );
    const notification = {
      ...event,
      data: { transparent: { ...event.data.transparent, status: 'PAID' } },
    };
    await webhooks.process(notification);
    expect(gateway.getCharge).toHaveBeenCalledWith(event.data.transparent.id);
    expect(await snapshot()).toMatchObject({
      status: 'AGUARDANDO_PAGAMENTO',
      payment: { status: 'PENDENTE' },
      orderTimeline: [],
    });
    expect(await jobs()).toEqual([]);
  });

  it('rolls back the charge, scheduling and both sets of delivery intents together', async () => {
    const producer = outbox();
    const enqueue = producer.enqueueOrder.bind(producer);
    jest
      .spyOn(producer, 'enqueueOrder')
      .mockImplementationOnce(async (...args) => {
        await enqueue(...args);
        throw new Error('abort after enqueue');
      });
    const { webhooks, event, jobs, snapshot } = await fixture(producer);
    await expect(webhooks.process(event)).rejects.toThrow(
      'abort after enqueue',
    );
    expect(await jobs()).toEqual([]);
    expect(await snapshot()).toMatchObject({
      status: 'AGUARDANDO_PAGAMENTO',
      payment: { status: 'PENDENTE', paidAt: null },
      orderTimeline: [],
    });
    expect(
      await db.paymentWebhookEvent.findUnique({
        where: { id: `abacatepay:${event.id}` },
      }),
    ).toBeNull();
  });

  it('survives producer shutdown and concurrent or repeated webhooks, even with email down', async () => {
    const producer = outbox();
    const { order, webhooks, event, jobs, snapshot } = await fixture(producer);
    await Promise.all([webhooks.process(event), webhooks.process(event)]);
    await webhooks.process(event);
    await webhooks.process({ ...event, id: randomUUID() });
    await producer.onModuleDestroy();
    const client = order.client;
    const provider = order.service.provider.user;
    const prefixes = [
      `order/${order.id}/payment-confirmed/${client.id}`,
      `order/${order.id}/booking-confirmed/${provider.id}`,
    ];
    const expected = prefixes.flatMap((prefix) =>
      ['email', 'push', 'in-app'].map((channel) => `${prefix}/${channel}`),
    );
    expect((await jobs()).map((job) => job.id).sort()).toEqual(expected.sort());
    expect(email.send).not.toHaveBeenCalled();
    expect(push.sendToUserOrThrow).not.toHaveBeenCalled();

    email.send.mockRejectedValue(new Error('offline'));
    await outbox().runOnce();
    expect(await snapshot()).toMatchObject({
      status: 'AGENDADO',
      payment: { status: 'PAGO' },
      orderTimeline: [{ event: 'PAYMENT_CAPTURED' }],
    });
    expect(
      (await jobs())
        .filter((job) => !job.delivered_at)
        .map((job) => job.id)
        .sort(),
    ).toEqual(prefixes.map((prefix) => `${prefix}/email`).sort());
    expect(email.send).toHaveBeenCalledTimes(2);
    expect(push.sendToUserOrThrow).toHaveBeenCalledTimes(2);
    for (const [i, recipient] of [client, provider].entries()) {
      expect(email.send).toHaveBeenCalledWith(
        expect.objectContaining({
          to: recipient.email,
          idempotencyKey: `${prefixes[i]}/email`,
        }),
      );
      expect(
        push.sendToUserOrThrow.mock.calls.some(
          ([id, message]) =>
            id === recipient.id &&
            message.data.eventId === `${prefixes[i]}/push`,
        ),
      ).toBe(true);
    }
    await db.$executeRaw`UPDATE notification_outbox SET delivered_at=NULL WHERE channel='in-app' AND id LIKE ${`order/${order.id}/%`}`;
    await outbox().runOnce();
    const rows = await db.$queryRaw<
      { event_key: string }[]
    >`SELECT event_key FROM notificacoes WHERE pedido_id=${order.id}`;
    expect(rows.map((row) => row.event_key).sort()).toEqual(
      prefixes.map((prefix) => `${prefix}/in-app`).sort(),
    );
  });
});
