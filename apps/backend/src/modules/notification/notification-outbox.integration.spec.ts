import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { NotificationOutboxService } from './notification-outbox.service';
import { NotificationService } from './notification.service';
import { OrderTransitionsService } from '../order/order-transitions.service';

const url = process.env.NOTIFICATION_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;

suite('Notification outbox database recovery', () => {
  let db: PrismaClient;
  const email = {
    configured: true,
    send: jest.fn().mockResolvedValue(undefined),
  };
  const push = { sendToUserOrThrow: jest.fn().mockResolvedValue(undefined) };
  const config = { get: () => 'test' };
  const service = () =>
    new NotificationOutboxService(
      db as any,
      new NotificationService(email),
      email,
      push as any,
      config as any,
    );
  const prefix = `outbox-test/${randomUUID()}`;
  const ids: string[] = [];
  let userId: bigint;
  let providerId: bigint;
  let serviceId: bigint;
  let orderId: bigint;
  const payload = () => ({
    userId: userId.toString(),
    orderId: '42',
    email: { to: 'test@example.test', subject: 'test', text: 'test' },
    push: { title: 'test', body: 'test', data: { type: 'TEST' } },
  });
  const enqueue = async (suffix: string, channel = 'email') => {
    const id = `${prefix}/${suffix}`;
    ids.push(id);
    await db.$executeRaw`INSERT INTO notification_outbox(id,channel,payload) VALUES (${id},${channel},${JSON.stringify(payload())}::jsonb)`;
    return id;
  };
  const state = async (id: string) =>
    (
      await db.$queryRaw<
        any[]
      >`SELECT * FROM notification_outbox WHERE id=${id}`
    )[0];
  beforeAll(async () => {
    const parsed = new URL(url!);
    if (
      !['127.0.0.1', 'localhost'].includes(parsed.hostname) ||
      parsed.port !== '55432' ||
      !parsed.pathname.includes('test')
    )
      throw new Error('Use isolated test database on port 55432');
    db = new PrismaClient({ datasources: { db: { url: url! } } });
    const user = await db.user.create({
      data: {
        name: 'Outbox Test',
        email: `${randomUUID()}@example.test`,
        passwordHash: 'test-only',
        type: 'CLIENTE',
        cpf: randomUUID(),
      },
    });
    userId = user.id;
    const provider = await db.provider.create({
      data: {
        status: 'APPROVED',
        verified: true,
        user: {
          create: {
            name: 'Outbox Provider',
            email: `${randomUUID()}@example.test`,
            passwordHash: 'test-only',
            type: 'PRESTADOR',
            cpf: randomUUID(),
          },
        },
      },
    });
    providerId = provider.id;
    const offering = await db.service.create({
      data: {
        providerId,
        title: 'Outbox service',
        category: 'test',
        basePrice: 100,
        status: 'ATIVO',
      },
    });
    serviceId = offering.id;
    const order = await db.order.create({
      data: {
        clientId: userId,
        serviceId,
        status: 'AGENDADO',
        payment: { create: { method: 'PIX', status: 'PAGO', amount: 100 } },
      },
    });
    orderId = order.id;
    for (const [kind, recipient] of [
      ['requested', providerId],
      ['on-the-way', userId],
    ] as const) {
      for (const channel of ['email', 'push', 'in-app'])
        ids.push(`order/${orderId}/${kind}/${recipient}/${channel}`);
    }
  });
  afterAll(async () => {
    if (!db) return;
    for (const id of ids)
      await db.$executeRaw`DELETE FROM notification_outbox WHERE id=${id}`;
    if (orderId) {
      await db.$executeRaw`DELETE FROM notificacoes WHERE pedido_id=${orderId}`;
      await db.orderTimeline.deleteMany({ where: { orderId } });
      await db.payment.deleteMany({ where: { orderId } });
      await db.order.delete({ where: { id: orderId } });
    }
    if (serviceId) await db.service.delete({ where: { id: serviceId } });
    if (providerId) {
      await db.provider.delete({ where: { id: providerId } });
      await db.user.delete({ where: { id: providerId } });
    }
    if (userId) await db.user.delete({ where: { id: userId } });
    await db.$disconnect();
  });
  beforeEach(() => {
    email.send.mockReset().mockResolvedValue(undefined);
    push.sendToUserOrThrow.mockReset().mockResolvedValue(undefined);
  });

  it('rolls back enqueue with the business transaction', async () => {
    await expect(
      db.$transaction(async (tx) => {
        await tx.order.update({
          where: { id: orderId },
          data: { status: 'EM_DESLOCAMENTO' },
        });
        await service().enqueueOrder(tx, 'on-the-way', orderId);
        throw new Error('business rollback');
      }),
    ).rejects.toThrow('business rollback');
    expect(
      (await db.order.findUniqueOrThrow({ where: { id: orderId } })).status,
    ).toBe('AGENDADO');
    for (const channel of ['email', 'push', 'in-app'])
      expect(
        await state(`order/${orderId}/on-the-way/${userId}/${channel}`),
      ).toBeUndefined();
    expect(email.send).not.toHaveBeenCalled();
  });
  it('deduplicates the real creation event and delivers after the producer stops', async () => {
    await db.$transaction(async (tx) => {
      await service().enqueueOrder(tx, 'requested', orderId);
      await service().enqueueOrder(tx, 'requested', orderId);
    });
    expect(email.send).not.toHaveBeenCalled();
    await service().runOnce();
    expect(email.send).toHaveBeenCalledTimes(1);
    expect(push.sendToUserOrThrow).toHaveBeenCalledTimes(1);
    for (const channel of ['email', 'push', 'in-app'])
      expect(
        (await state(`order/${orderId}/requested/${providerId}/${channel}`))
          .delivered_at,
      ).not.toBeNull();
  });
  it('commits departure while email is down and a new worker retries without repeating the action', async () => {
    const transitions = new OrderTransitionsService(db as any, service());
    const actor = { id: providerId.toString(), role: 'PRESTADOR' as const };
    await transitions.transition(
      orderId,
      actor,
      'AGENDADO',
      'EM_DESLOCAMENTO',
      'PROVIDER_ON_THE_WAY',
    );
    expect(email.send).not.toHaveBeenCalled();
    email.send.mockRejectedValue(new Error('SMTP unavailable'));
    await service().runOnce();
    const id = `order/${orderId}/on-the-way/${userId}/email`;
    expect((await state(id)).delivered_at).toBeNull();
    expect(
      (await db.order.findUniqueOrThrow({ where: { id: orderId } })).status,
    ).toBe('EM_DESLOCAMENTO');
    expect(
      await db.orderTimeline.count({
        where: { orderId, event: 'PROVIDER_ON_THE_WAY' },
      }),
    ).toBe(1);
    await expect(
      transitions.transition(
        orderId,
        actor,
        'AGENDADO',
        'EM_DESLOCAMENTO',
        'PROVIDER_ON_THE_WAY',
      ),
    ).rejects.toThrow();
    email.send.mockResolvedValue(undefined);
    await db.$executeRaw`UPDATE notification_outbox SET available_at=now() WHERE id=${id}`;
    await service().runOnce();
    expect((await state(id)).delivered_at).not.toBeNull();
    expect(push.sendToUserOrThrow).toHaveBeenCalledTimes(1);
  });
  it('allows two workers to deliver a job only once while its lease is live', async () => {
    const id = await enqueue('concurrent');
    email.send.mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    await Promise.all([service().runOnce(), service().runOnce()]);
    expect(
      email.send.mock.calls.filter(
        ([message]) => message.idempotencyKey === id,
      ),
    ).toHaveLength(1);
    expect((await state(id)).delivered_at).not.toBeNull();
  });
  it('recovers expired claims after restart with stable transport idempotency', async () => {
    const id = await enqueue('crashed');
    await db.$executeRaw`UPDATE notification_outbox SET lease_until=now()-interval '1 minute',lease_token='dead-worker' WHERE id=${id}`;
    await service().runOnce();
    expect(email.send).toHaveBeenCalledWith(
      expect.objectContaining({ idempotencyKey: id }),
    );
    expect((await state(id)).delivered_at).not.toBeNull();
  });
  it('retains failed email for retry while acknowledging another channel', async () => {
    const failed = await enqueue('retry-email');
    const success = await enqueue('retry-push', 'push');
    email.send.mockRejectedValue(new Error('temporary'));
    await service().runOnce();
    const pending = await state(failed);
    expect(pending.delivered_at).toBeNull();
    expect(pending.available_at.getTime()).toBeGreaterThan(Date.now());
    expect((await state(success)).delivered_at).not.toBeNull();
    email.send.mockResolvedValue(undefined);
    await db.$executeRaw`UPDATE notification_outbox SET available_at=now() WHERE id=${failed}`;
    await service().runOnce();
    expect((await state(failed)).delivered_at).not.toBeNull();
    expect(push.sendToUserOrThrow).toHaveBeenCalledTimes(1);
  });
  it('deduplicates in-app after insert succeeded but acknowledgment was lost', async () => {
    const id = await enqueue('in-app', 'in-app');
    await service().runOnce();
    await db.$executeRaw`UPDATE notification_outbox SET delivered_at=NULL,available_at=now() WHERE id=${id}`;
    await service().runOnce();
    const [row] = await db.$queryRaw<
      any[]
    >`SELECT count(*) AS count FROM notificacoes WHERE event_key=${id}`;
    expect(row.count).toBe(1n);
    expect((await state(id)).delivered_at).not.toBeNull();
  });
});
