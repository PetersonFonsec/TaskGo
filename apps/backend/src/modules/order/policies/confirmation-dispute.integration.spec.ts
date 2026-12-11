import { BadRequestException } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../../../prisma/prisma.service';
import { ConfirmOrderCompletionHandler } from '../commands/confirm-order-completion/confirm-order-completion.handler';
import { OrderDisputesService } from '../order-disputes.service';

const url = process.env.ORDER_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;

suite('Confirmation revalidation against concurrent disputes', () => {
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
        data: { user: { create: user('PRESTADOR') } },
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
          status: 'AGUARDANDO_CONFIRMACAO_CLIENTE',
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
      await db.orderDispute.deleteMany({ where: { orderId } });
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

  it('rejects confirmation when a dispute commits after preflight and before the protected recheck', async () => {
    let signalReconciling!: () => void;
    let releaseReconciliation!: () => void;
    const reconciling = new Promise<void>((resolve) => {
      signalReconciling = resolve;
    });
    const resume = new Promise<void>((resolve) => {
      releaseReconciliation = resolve;
    });
    const payments = {
      reconcilePayment: jest.fn(async () => {
        signalReconciling();
        await resume;
        return { status: 'PAGO' };
      }),
      confirmCompletion: jest.fn(),
    };
    const notifications = {
      notifyProviderOrderConfirmed: jest.fn(),
      notifyClientReviewRequested: jest.fn(),
    };
    const command = new ConfirmOrderCompletionHandler(
      db as PrismaService,
      payments as any,
      notifications as any,
    );
    const outcome = command.execute({ orderId, clientId, payload: {} }).then(
      (value) => ({ value, error: undefined }),
      (error) => ({ value: undefined, error }),
    );
    await Promise.race([
      reconciling,
      outcome.then(() => {
        throw new Error('Confirmation exited before reconciliation');
      }),
    ]);
    try {
      await new OrderDisputesService(db as PrismaService).open(
        orderId,
        { reason: 'SERVICE_ISSUE', description: 'Service requires a review.' },
        { id: clientId.toString(), role: 'CLIENTE' },
      );
    } finally {
      releaseReconciliation();
    }
    const result = await outcome;
    expect(result.error).toBeInstanceOf(BadRequestException);
    expect(result.error.message).toBe(
      'Há um problema em análise para este pedido.',
    );
    expect(payments.confirmCompletion).not.toHaveBeenCalled();
    expect(notifications.notifyClientReviewRequested).not.toHaveBeenCalled();
    const order = await db.order.findUniqueOrThrow({ where: { id: orderId } });
    expect(order.status).toBe('AGUARDANDO_CONFIRMACAO_CLIENTE');
    expect(order.clientConfirmedAt).toBeNull();
    expect(await db.orderCompletion.count({ where: { orderId } })).toBe(0);
    expect(await db.orderTimeline.count({ where: { orderId } })).toBe(0);
    expect(
      await db.orderDispute.count({ where: { orderId, status: 'OPEN' } }),
    ).toBe(1);
  });
});
