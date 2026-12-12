import { NotificationOutboxService } from '../../notification/notification-outbox.service';
import { NotificationService } from '../../notification/notification.service';
import { integrationDatabase } from '../../../../test/integration-database';
import { PrismaClient } from '@prisma/client';
import { ConfirmOrderCompletionHandler } from '../../order/commands/confirm-order-completion/confirm-order-completion.handler';
import { PaymentService } from '../payment.service';
import { SettlementStrategies } from './settlement-strategies';
import { PixTransferStrategy } from './pix-transfer.strategy';

const databaseUrl = integrationDatabase('PAYMENT_TEST_DATABASE_URL');
const describeDatabase = databaseUrl ? describe : describe.skip;
describeDatabase(
  'Atomic order completion and financial writes (PostgreSQL)',
  () => {
    let db: PrismaClient,
      paymentId: bigint,
      orderId: bigint,
      clientId: bigint,
      providerId: bigint,
      serviceId: bigint;
    const gateway: any = {
      provider: 'ABACATEPAY',
      simulated: true,
      getCharge: jest.fn(),
      sendTransfer: jest.fn(),
      findTransfer: jest.fn(),
      createPixPayment: jest.fn(),
      findPixPayment: jest.fn(),
    };
    let strategies: SettlementStrategies;
    beforeAll(async () => {
      db = new PrismaClient({ datasources: { db: { url: databaseUrl } } });
      await db.$connect();
      strategies = new SettlementStrategies(new PixTransferStrategy(gateway));
    });
    beforeEach(async () => {
      jest.clearAllMocks();
      paymentId = 0n;
      const stamp = `${Date.now()}${Math.floor(Math.random() * 10000)}`;
      const client = await db.user.create({
        data: {
          name: 'Test client',
          email: `${stamp}-client@example.test`,
          passwordHash: 'unused',
          cpf: `${stamp}c`,
          type: 'CLIENTE',
        },
      });
      const provider = await db.provider.create({
        data: {
          status: 'APPROVED',
          verified: true,
          user: {
            create: {
              name: 'Test provider',
              email: `${stamp}-provider@example.test`,
              passwordHash: 'unused',
              cpf: `${stamp}p`,
              type: 'PRESTADOR',
            },
          },
        },
      });
      await db.providerPayoutProfile.update({
        where: { providerId: provider.id },
        data: { pixKey: 'original@example.test', pixKeyType: 'EMAIL' },
      });
      const service = await db.service.create({
        data: {
          providerId: provider.id,
          title: 'Test',
          category: 'test',
          basePrice: 100,
          platformFeePct: 0.12,
          status: 'ATIVO',
        },
      });
      const order = await db.order.create({
        data: {
          clientId: client.id,
          serviceId: service.id,
          status: 'AGUARDANDO_CONFIRMACAO_CLIENTE',
          providerFinishedAt: new Date(),
          finalPrice: 100,
        },
      });
      const payment = await db.payment.create({
        data: {
          orderId: order.id,
          provider: 'ABACATEPAY',
          method: 'PIX',
          status: 'CAPTURED',
          amount: 100,
          providerAmount: 88,
          platformAmount: 12,
          settlementStrategy: 'PIX_TRANSFER',
          settlementDestination: {
            key: 'original@example.test',
            type: 'EMAIL',
          },
          providerChargeId: `pix_${stamp}`,
          providerOrderId: `pix_${stamp}`,
        },
      });
      paymentId = payment.id;
      orderId = order.id;
      clientId = client.id;
      providerId = provider.id;
      serviceId = service.id;
    });
    afterEach(async () => {
      if (!paymentId) return;
      await db.notificationOutbox.deleteMany({ where: outboxWhere() });
      await db.paymentSettlement.deleteMany({ where: { paymentId } });
      await db.paymentWebhookEvent.deleteMany({ where: { paymentId } });
      await db.paymentAttempt.deleteMany({ where: { orderId } });
      await db.orderTimeline.deleteMany({ where: { orderId } });
      await db.orderCompletion.deleteMany({ where: { orderId } });
      await db.payment.delete({ where: { id: paymentId } });
      await db.order.delete({ where: { id: orderId } });
      await db.service.delete({ where: { id: serviceId } });
      await db.provider.delete({ where: { id: providerId } });
      await db.user.deleteMany({
        where: { id: { in: [clientId, providerId] } },
      });
    });
    afterAll(async () => {
      await db?.$disconnect();
    });
    const outboxWhere = () => ({ id: { startsWith: `order/${orderId}/` } });
    function setup(client: unknown = db) {
      const email = { configured: true, send: jest.fn() };
      const notifications = new NotificationOutboxService(
        db as any,
        new NotificationService(email),
        email,
        {} as any,
        {} as any,
      );
      const payments = new PaymentService(
        gateway,
        client as any,
        strategies,
        notifications as any,
      );
      const handler = new ConfirmOrderCompletionHandler(
        client as any,
        payments,
        notifications as any,
      );
      return {
        payments,
        execute: () =>
          handler.execute({
            orderId,
            clientId,
            payload: { clientNotes: 'Confirmed' },
          }),
      };
    }
    async function assertUnchanged() {
      const order = await db.order.findUniqueOrThrow({
        where: { id: orderId },
      });
      const payment = await db.payment.findUniqueOrThrow({
        where: { id: paymentId },
      });
      expect(order.status).toBe('AGUARDANDO_CONFIRMACAO_CLIENTE');
      expect(order.clientConfirmedAt).toBeNull();
      expect(payment.status).toBe('CAPTURED');
      expect(payment.paidAt).toBeNull();
      expect(payment.capturedAt).toBeNull();
      expect(await db.paymentSettlement.count({ where: { paymentId } })).toBe(
        0,
      );
      expect(await db.orderCompletion.count({ where: { orderId } })).toBe(0);
      expect(await db.orderTimeline.count({ where: { orderId } })).toBe(0);
      expect(await db.notificationOutbox.count({ where: outboxWhere() })).toBe(
        0,
      );
    }
    async function assertSingleCompletion() {
      const order = await db.order.findUniqueOrThrow({
        where: { id: orderId },
      });
      const payment = await db.payment.findUniqueOrThrow({
        where: { id: paymentId },
      });
      expect(order.status).toBe('CONCLUIDO');
      expect(order.clientConfirmedAt).toBeInstanceOf(Date);
      expect(payment.status).toBe('PAGO');
      expect(payment.paidAt).toBeInstanceOf(Date);
      expect(payment.capturedAt).toEqual(payment.paidAt);
      expect(await db.orderCompletion.count({ where: { orderId } })).toBe(1);
      expect(await db.orderTimeline.count({ where: { orderId } })).toBe(2);
      const rows = await db.paymentSettlement.findMany({
        where: { paymentId },
      });
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        status: 'READY',
        amountCents: 8800,
        externalId: `taskgo-payment-${paymentId}`,
      });
      const ids = (
        await db.notificationOutbox.findMany({ where: outboxWhere() })
      ).map((job) => job.id);
      expect(ids.sort()).toEqual([
        ...['email', 'in-app', 'push'].map(
          (channel) => `order/${orderId}/completed/${providerId}/${channel}`,
        ),
        `order/${orderId}/review/${clientId}/email`,
      ]);
      expect(gateway.sendTransfer).not.toHaveBeenCalled();
    }
    it('commits order, financial state, completion, timeline and one settlement together', async () => {
      const { execute } = setup();
      await expect(execute()).resolves.toMatchObject({ status: 'CONCLUIDO' });
      await assertSingleCompletion();
      await expect(execute()).rejects.toThrow('aguardando confirmação');
      await assertSingleCompletion();
    });
    it('rolls back every write if timeline persistence fails after financial writes, then permits retry', async () => {
      const failing = db.$extends({
        query: {
          orderTimeline: {
            async createMany() {
              throw new Error('Injected timeline failure');
            },
          },
        },
      });
      await expect(setup(failing).execute()).rejects.toThrow(
        'Injected timeline failure',
      );
      await assertUnchanged();
      await setup().execute();
      await assertSingleCompletion();
    });
    it('rolls back the settlement, order and partial outbox on snapshot persistence failure', async () => {
      let writes = 0;
      const failing = db.$extends({
        query: {
          async $executeRaw({ args, query }) {
            if (++writes === 2) throw new Error('Injected outbox failure');
            return query(args);
          },
        },
      });
      await expect(setup(failing).execute()).rejects.toThrow(
        'Injected outbox failure',
      );
      await assertUnchanged();
    });
    it('rolls back order changes if settlement persistence fails', async () => {
      const failing = db.$extends({
        query: {
          paymentSettlement: {
            async upsert() {
              throw new Error('Injected settlement failure');
            },
          },
        },
      });
      await expect(setup(failing).execute()).rejects.toThrow(
        'Injected settlement failure',
      );
      await assertUnchanged();
    });
    it('serializes concurrent confirmations without duplicating financial or order records', async () => {
      const { payments, execute } = setup();
      const reconcile = payments.reconcilePayment.bind(payments);
      let arrivals = 0;
      let release!: () => void;
      const barrier = new Promise<void>((resolve) => {
        release = resolve;
      });
      jest
        .spyOn(payments, 'reconcilePayment')
        .mockImplementation(async (id) => {
          const payment = await reconcile(id);
          if (++arrivals === 2) release();
          await barrier;
          return payment;
        });
      const results = await Promise.allSettled([execute(), execute()]);
      expect(
        results.filter((result) => result.status === 'fulfilled'),
      ).toHaveLength(1);
      expect(
        results.filter((result) => result.status === 'rejected'),
      ).toHaveLength(1);
      await assertSingleCompletion();
    });
  },
);
