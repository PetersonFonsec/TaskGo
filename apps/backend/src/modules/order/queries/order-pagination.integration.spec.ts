import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../../../prisma/prisma.service';
import { OrderExpirationPolicy } from '../expiration/order-expiration.policy';
import { ListClientOrdersHandler } from './list-client-orders/list-client-orders.handler';
import { ListProviderOrdersHandler } from './list-provider-orders/list-provider-orders.handler';

const url = process.env.ORDER_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;

suite('Order pagination with PostgreSQL', () => {
  let db: PrismaClient;
  let clientId: bigint;
  let providerId: bigint;
  let serviceId: bigint;
  const orderIds: bigint[] = [];
  let outsiderId: bigint;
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
    outsiderId = (await db.user.create({ data: user('CLIENTE') })).id;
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
    // Equal timestamps force the ID tie-breaker to determine page boundaries.
    for (let index = 0; index < 27; index++) {
      const order = await db.order.create({
        data: {
          clientId,
          serviceId,
          status: 'AGENDADO',
          requestedAt: new Date('2026-01-01T12:00:00Z'),
        },
      });
      orderIds.push(order.id);
    }
  });

  afterAll(async () => {
    if (!db) return;
    await db.order.deleteMany({ where: { id: { in: orderIds } } });
    if (serviceId) await db.service.delete({ where: { id: serviceId } });
    if (providerId) await db.provider.delete({ where: { id: providerId } });
    await db.user.deleteMany({
      where: {
        id: {
          in: [clientId, providerId, outsiderId].filter(
            (id): id is bigint => id !== undefined,
          ),
        },
      },
    });
    await db.$disconnect();
  });

  describe.each(['client', 'provider'] as const)('%s orders', (kind) => {
    const execute = (page?: number, limit?: number, outsider = false) => {
      const prisma = db as PrismaService;
      const expiration = {
        expiresAt: () => null,
      } as unknown as OrderExpirationPolicy;
      const id = outsider
        ? outsiderId
        : kind === 'client'
          ? clientId
          : providerId;
      return kind === 'client'
        ? new ListClientOrdersHandler(prisma, expiration).execute({
            clientId: id,
            pagination: { page, limit },
          })
        : new ListProviderOrdersHandler(prisma, expiration).execute({
            providerId: id,
            pagination: { page, limit },
          });
    };
    it('defaults to 25 records and returns the remaining records on page two', async () => {
      const first = await execute();
      const second = await execute(2);
      expect(first).toHaveLength(25);
      expect(second).toHaveLength(2);
      expect([...first, ...second].map((order) => order.id)).toEqual(
        [...orderIds].reverse(),
      );
      expect(await execute(3)).toEqual([]);
    });
    it('honors custom limits with stable, nonoverlapping pages', async () => {
      const pages = await Promise.all(
        [1, 2, 3].map((page) => execute(page, 10)),
      );
      expect(pages.map((page) => page.length)).toEqual([10, 10, 7]);
      expect(pages.flat().map((order) => order.id)).toEqual(
        [...orderIds].reverse(),
      );
      expect(await execute(1, 10)).toEqual(pages[0]);
    });
    it('does not disclose another account orders on any page', async () => {
      expect(await execute(1, 10, true)).toEqual([]);
      expect(await execute(2, 10, true)).toEqual([]);
    });
  });
});
