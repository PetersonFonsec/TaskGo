import { ForbiddenException } from '@nestjs/common';
import { CommandBus, QueryBus } from '@nestjs/cqrs';
import { OrderController } from './order.controller';

describe('Order pagination routing', () => {
  const execute = jest.fn();
  const controller = new OrderController(
    { execute } as unknown as QueryBus,
    {} as CommandBus,
  );
  const pagination = { page: 3, limit: 10 };
  beforeEach(() => execute.mockClear());

  it.each(['CLIENTE', 'PRESTADOR'] as const)(
    'forwards pagination and authenticated identity from the general route for %s',
    (role) => {
      controller.findAll(pagination, { id: '7', role });
      expect(execute).toHaveBeenCalledWith(
        expect.objectContaining({
          pagination,
          [role === 'CLIENTE' ? 'clientId' : 'providerId']: 7n,
        }),
      );
    },
  );

  it('forwards pagination from both account-specific routes', () => {
    controller.findByClient(7n, { id: '7', role: 'CLIENTE' }, pagination);
    controller.findByProvider(8n, { id: '8', role: 'PRESTADOR' }, pagination);
    expect(execute.mock.calls.map(([query]) => query.pagination)).toEqual([
      pagination,
      pagination,
    ]);
  });

  it('rejects a different account before dispatching paginated queries', () => {
    expect(() =>
      controller.findByClient(8n, { id: '7', role: 'CLIENTE' }, pagination),
    ).toThrow(ForbiddenException);
    expect(() =>
      controller.findByProvider(8n, { id: '7', role: 'PRESTADOR' }, pagination),
    ).toThrow(ForbiddenException);
    expect(execute).not.toHaveBeenCalled();
  });
});
