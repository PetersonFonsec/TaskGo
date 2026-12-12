import { ConflictException } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { OrderTransitionsService } from '../../order-transitions.service';
import {
  ProviderOnTheWayHandler,
  StartOrderHandler,
} from './transition-order.handler';
import { NotificationOutboxService } from '../../../notification/notification-outbox.service';
import { NotificationService } from '../../../notification/notification.service';

const url = process.env.ORDER_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
suite('Order transition atomicity with PostgreSQL', () => {
  let db: PrismaClient;
  let clientId: bigint;
  let providerId: bigint;
  let serviceId: bigint;
  let orderId: bigint;
  const user = (type: 'CLIENTE' | 'PRESTADOR') => ({
    name: 'Authorization test',
    email: `${randomUUID()}@example.test`,
    passwordHash: 'test-only',
    cpf: randomUUID(),
    type,
  });

  beforeAll(async () => {
    const parsed = new URL(url!);
    if (
      !['127.0.0.1', 'localhost'].includes(parsed.hostname) ||
      parsed.port !== '55432' ||
      !parsed.pathname.includes('test')
    )
      throw new Error('Use isolated test database on port 55432');
    db = new PrismaClient({ datasources: { db: { url: url! } } });
    clientId = (await db.user.create({ data: user('CLIENTE') })).id;
    providerId = (
      await db.provider.create({
        data: {
          status: 'APPROVED',
          verified: true,
          user: { create: user('PRESTADOR') },
        },
      })
    ).id;
    serviceId = (
      await db.service.create({
        data: {
          providerId,
          title: 'Test',
          category: 'test',
          basePrice: 100,
          platformFeePct: 0.1,
          status: 'ATIVO',
        },
      })
    ).id;
    orderId = (
      await db.order.create({
        data: {
          clientId,
          serviceId,
          status: 'AGENDADO',
          providerFinishedAt: new Date(),
          finalPrice: 100,
          payment: { create: { method: 'PIX', status: 'PAGO', amount: 100 } },
        },
      })
    ).id;
  });

  afterAll(async () => {
    if (!db) return;
    if (orderId) {
      await db.$executeRaw`DELETE FROM notification_outbox WHERE id LIKE ${`order/${orderId}/%`}`;
      await db.orderTimeline.deleteMany({ where: { orderId } });
      await db.orderCompletion.deleteMany({ where: { orderId } });
      await db.payment.deleteMany({ where: { orderId } });
      await db.order.delete({ where: { id: orderId } });
    }
    if (serviceId) await db.service.delete({ where: { id: serviceId } });
    if (providerId) await db.provider.delete({ where: { id: providerId } });
    await db.user.deleteMany({
      where: {
        id: {
          in: [clientId, providerId].filter(
            (id): id is bigint => id !== undefined,
          ),
        },
      },
    });
    await db.$disconnect();
  });

  const email = { configured: true, send: jest.fn() };
  const push = { sendToUserOrThrow: jest.fn() };
  const outbox = () =>
    new NotificationOutboxService(
      db as any,
      new NotificationService(email),
      email,
      push as any,
      { get: () => 'test' } as any,
    );
  const execute = (
    action: 'onTheWay' | 'start',
    client: unknown = db,
    notifications: unknown = outbox(),
  ) => {
    const service = new OrderTransitionsService(
      client as any,
      notifications as any,
    );
    const handler =
      action === 'start'
        ? new StartOrderHandler(service)
        : new ProviderOnTheWayHandler(service);
    return handler.execute({
      id: orderId,
      actor: { id: providerId.toString(), role: 'PRESTADOR' },
    });
  };
  async function countOutbox() {
    const rows = await db.$queryRaw<
      { count: number }[]
    >`SELECT count(*)::int AS count FROM notification_outbox WHERE id LIKE ${`order/${orderId}/%`}`;
    return rows[0].count;
  }
  beforeEach(async () => {
    jest.clearAllMocks();
    await db.orderTimeline.deleteMany({ where: { orderId } });
    await db.$executeRaw`DELETE FROM notification_outbox WHERE id LIKE ${`order/${orderId}/%`}`;
    await db.order.update({
      where: { id: orderId },
      data: { status: 'AGENDADO' },
    });
  });
  it.each(['onTheWay', 'start'] as const)(
    'allows exactly one concurrent %s transition and preserves response contract',
    async (action) => {
      if (action === 'start')
        await db.order.update({
          where: { id: orderId },
          data: { status: 'EM_DESLOCAMENTO' },
        });
      const results = await Promise.allSettled([
        execute(action),
        execute(action),
      ]);
      const success = results.filter(
        (result) => result.status === 'fulfilled',
      ) as PromiseFulfilledResult<unknown>[];
      const failures = results.filter(
        (result) => result.status === 'rejected',
      ) as PromiseRejectedResult[];
      expect(success).toHaveLength(1);
      expect(failures).toHaveLength(1);
      expect(failures[0].reason).toBeInstanceOf(ConflictException);
      expect(success[0].value).toEqual({
        id: orderId.toString(),
        status: action === 'start' ? 'EM_ANDAMENTO' : 'EM_DESLOCAMENTO',
      });
      const timeline = await db.orderTimeline.findMany({ where: { orderId } });
      expect(timeline).toHaveLength(1);
      expect(timeline[0].event).toBe(
        action === 'start' ? 'SERVICE_STARTED' : 'PROVIDER_ON_THE_WAY',
      );
      expect(await countOutbox()).toBe(action === 'start' ? 0 : 3);
      expect(email.send).not.toHaveBeenCalled();
      expect(push.sendToUserOrThrow).not.toHaveBeenCalled();
    },
  );
  it('rolls back the status when timeline persistence fails', async () => {
    const failing = db.$extends({
      query: {
        orderTimeline: {
          async create() {
            throw new Error('timeline failed');
          },
        },
      },
    });
    await expect(execute('onTheWay', failing)).rejects.toThrow(
      'timeline failed',
    );
    expect(
      (await db.order.findUniqueOrThrow({ where: { id: orderId } })).status,
    ).toBe('AGENDADO');
    expect(await db.orderTimeline.count({ where: { orderId } })).toBe(0);
    expect(await countOutbox()).toBe(0);
  });
  it('rolls back status, timeline and queued notifications on enqueue failure, allowing retry', async () => {
    const notifications = outbox();
    const failing = {
      enqueueOrder: async (tx: any, kind: 'on-the-way', id: bigint) => {
        await notifications.enqueueOrder(tx, kind, id);
        throw new Error('enqueue failed');
      },
    };
    await expect(execute('onTheWay', db, failing)).rejects.toThrow(
      'enqueue failed',
    );
    expect(
      (await db.order.findUniqueOrThrow({ where: { id: orderId } })).status,
    ).toBe('AGENDADO');
    expect(await db.orderTimeline.count({ where: { orderId } })).toBe(0);
    expect(await countOutbox()).toBe(0);
    await expect(execute('onTheWay')).resolves.toMatchObject({
      status: 'EM_DESLOCAMENTO',
    });
    expect(await db.orderTimeline.count({ where: { orderId } })).toBe(1);
    expect(await countOutbox()).toBe(3);
  });
});
