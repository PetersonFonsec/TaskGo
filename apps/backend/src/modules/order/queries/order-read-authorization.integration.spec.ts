import {
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../../../prisma/prisma.service';
import { AuthenticatedIdentity } from '../../../shared/auth/authenticated-identity';
import { OrderExpirationPolicy } from '../expiration/order-expiration.policy';
import { GetOrderDetailsHandler } from './get-order-details/get-order-details.handler';
import { GetOrderSummaryHandler } from './get-order-summary/get-order-summary.handler';

const url = process.env.ORDER_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;

suite('Order read authorization in direct handler calls', () => {
  let db: PrismaClient;
  let clientId: bigint;
  let providerId: bigint;
  let serviceId: bigint;
  let orderId: bigint;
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
    orderId = (
      await db.order.create({
        data: { clientId, serviceId, status: 'AGENDADO' },
      })
    ).id;
  });

  afterAll(async () => {
    if (!db) return;
    if (orderId) await db.order.delete({ where: { id: orderId } });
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

  describe.each(['details', 'summary'] as const)('%s', (kind) => {
    const execute = (id: bigint, actor: AuthenticatedIdentity) => {
      const prisma = db as PrismaService;
      const handler =
        kind === 'summary'
          ? new GetOrderSummaryHandler(prisma)
          : new GetOrderDetailsHandler(
              prisma,
              { expiresAt: () => null } as unknown as OrderExpirationPolicy,
              { getOrThrow: () => 0.1 } as unknown as ConfigService,
            );
      return handler.execute({ id, actor });
    };

    it.each(['CLIENTE', 'PRESTADOR'] as const)(
      'allows the participating %s',
      async (role) => {
        const id = role === 'CLIENTE' ? clientId : providerId;
        const result = await execute(orderId, { id: id.toString(), role });
        expect(result.id.toString()).toBe(orderId.toString());
      },
    );

    it.each(['CLIENTE', 'PRESTADOR'] as const)(
      'conceals existing and absent orders from unrelated %s',
      async (role) => {
        const actor = { id: outsiderId.toString(), role };
        for (const id of [orderId, -1n]) {
          await expect(execute(id, actor)).rejects.toEqual(
            new NotFoundException('Pedido não encontrado'),
          );
        }
      },
    );

    it('does not grant participation through the opposite role', async () => {
      await expect(
        execute(orderId, { id: clientId.toString(), role: 'PRESTADOR' }),
      ).rejects.toBeInstanceOf(NotFoundException);
      await expect(
        execute(orderId, { id: providerId.toString(), role: 'CLIENTE' }),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('rejects missing identities and unsupported roles', async () => {
      await expect(
        execute(orderId, undefined as unknown as AuthenticatedIdentity),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      await expect(
        execute(orderId, {
          id: clientId.toString(),
          role: 'ADMIN',
        } as unknown as AuthenticatedIdentity),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });
  });
});
