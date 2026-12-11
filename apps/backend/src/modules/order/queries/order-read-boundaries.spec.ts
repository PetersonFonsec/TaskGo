import { GetOrderDetailsHandler } from './get-order-details/get-order-details.handler';
import { GetOrderSummaryHandler } from './get-order-summary/get-order-summary.handler';
import { ListClientOrdersHandler } from './list-client-orders/list-client-orders.handler';
import { ListProviderOrdersHandler } from './list-provider-orders/list-provider-orders.handler';
import { orderPagination } from '../policies/order-pagination';

describe('Order read boundaries', () => {
  it.each(['CLIENTE', 'PRESTADOR'] as const)(
    'scopes direct detail and summary calls to the %s actor',
    async (role) => {
      const db: any = {
        order: { findFirst: jest.fn().mockResolvedValue(null) },
      };
      const query = { id: 1n, actor: { id: '7', role } };
      const details = new GetOrderDetailsHandler(db, {} as any, {} as any);
      const summary = new GetOrderSummaryHandler(db);
      await expect(details.execute(query)).rejects.toThrow();
      await expect(summary.execute(query)).rejects.toThrow();
      for (const [args] of db.order.findFirst.mock.calls)
        expect(args.where).toEqual(
          role === 'CLIENTE'
            ? { id: 1n, clientId: 7n }
            : { id: 1n, service: { providerId: 7n } },
        );
    },
  );
  it('rejects anonymous and unknown roles before reading the database', async () => {
    const db: any = { order: { findFirst: jest.fn() } };
    const handler = new GetOrderSummaryHandler(db);
    for (const actor of [null, { id: '7', role: 'ADMIN' }])
      await expect(handler.execute({ id: 1n, actor } as any)).rejects.toThrow();
    expect(db.order.findFirst).not.toHaveBeenCalled();
  });
  it.each(['client', 'provider'])(
    'bounds %s list and explicitly selects public provider fields',
    async (kind) => {
      const db: any = { order: { findMany: jest.fn().mockResolvedValue([]) } };
      if (kind === 'client')
        await new ListClientOrdersHandler(db, {} as any).execute({
          clientId: 7n,
          pagination: { page: 3, limit: 10 },
        });
      else
        await new ListProviderOrdersHandler(db, {} as any).execute({
          providerId: 7n,
          pagination: { page: 3, limit: 10 },
        });
      const args = db.order.findMany.mock.calls[0][0];
      expect(args).toMatchObject({
        skip: 20,
        take: 10,
        orderBy: [{ requestedAt: 'desc' }, { id: 'desc' }],
      });
      expect(args.select.service.select.provider.select).not.toHaveProperty(
        'pagarmeRecipientId',
      );
      expect(
        args.select.service.select.provider.select.user.select,
      ).not.toHaveProperty('password');
      expect(args).not.toHaveProperty('include');
    },
  );
  it.each([{ page: 0 }, { limit: 101 }, { page: 1.5 }, { limit: 0 }])(
    'rejects invalid pagination %j',
    (input) => {
      expect(() => orderPagination(input)).toThrow('Paginação inválida');
    },
  );
});
