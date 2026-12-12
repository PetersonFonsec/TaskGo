import {
  ConflictException,
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';
import { OrderTransitionsService } from '../../order-transitions.service';
import {
  ProviderOnTheWayHandler,
  StartOrderHandler,
} from './transition-order.handler';

describe('Order transition use cases', () => {
  let db: any;
  let notifications: { enqueueOrder: jest.Mock };
  let actions: {
    start: (id: bigint, actor: any) => Promise<unknown>;
    onTheWay: (id: bigint, actor: any) => Promise<unknown>;
  };
  const provider = { id: '42', role: 'PRESTADOR' } as const;
  beforeEach(() => {
    db = {
      order: {
        findFirst: jest.fn(),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      orderTimeline: { create: jest.fn() },
    };
    db.$transaction = jest.fn((fn) => fn(db));
    notifications = { enqueueOrder: jest.fn() };
    const service = new OrderTransitionsService(db, notifications as any);
    actions = {
      start: (id, actor) =>
        new StartOrderHandler(service).execute({ id, actor }),
      onTheWay: (id, actor) =>
        new ProviderOnTheWayHandler(service).execute({ id, actor }),
    };
  });
  it.each(['start', 'onTheWay'] as const)(
    'rejects missing or non-provider identity in direct %s calls',
    async (action) => {
      await expect(actions[action](1n, null)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
      await expect(
        actions[action](1n, { id: '42', role: 'CLIENTE' }),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(db.$transaction).not.toHaveBeenCalled();
    },
  );
  it('atomically guards lifecycle with ownership, prior state and funded payment', async () => {
    await actions.start(1n, provider);
    expect(db.order.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: 1n,
          status: 'EM_DESLOCAMENTO',
          service: { providerId: 42n, provider: { status: 'APPROVED' } },
          payment: { method: 'PIX', status: { in: ['CAPTURED', 'PAGO'] } },
        }),
      }),
    );
    expect(db.orderTimeline.create).toHaveBeenCalledTimes(1);
    db.order.updateMany.mockResolvedValue({ count: 0 });
    await expect(actions.start(1n, provider)).rejects.toThrow(
      ForbiddenException,
    );
    expect(db.orderTimeline.create).toHaveBeenCalledTimes(1);
    expect(notifications.enqueueOrder).not.toHaveBeenCalled();
  });
  it('tells the client the provider is on the way only after the transition', async () => {
    await expect(actions.onTheWay(1n, provider)).resolves.toEqual({
      id: '1',
      status: 'EM_DESLOCAMENTO',
    });
    expect(notifications.enqueueOrder).toHaveBeenCalledWith(
      db,
      'on-the-way',
      1n,
    );
    db.order.updateMany.mockResolvedValue({ count: 0 });
    await expect(actions.onTheWay(1n, provider)).rejects.toThrow(
      ForbiddenException,
    );
    expect(notifications.enqueueOrder).toHaveBeenCalledTimes(1);
  });

  it.each(['AUTHORIZED', 'AUTORIZADO', 'PENDENTE', 'CREATED', 'REEMBOLSADO'])(
    'explains why PIX in %s cannot start a service without recording a transition',
    async (status) => {
      db.order.updateMany.mockResolvedValue({ count: 0 });
      db.order.findFirst.mockResolvedValue({
        status: 'EM_DESLOCAMENTO',
        service: { provider: { status: 'APPROVED' } },
        payment: { method: 'PIX', status },
      });
      await expect(actions.start(12n, provider)).rejects.toThrow(
        'O PIX deste pedido ainda não está confirmado como pago',
      );
      expect(db.order.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 12n, service: { providerId: 42n } },
        }),
      );
      expect(db.orderTimeline.create).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['start', 'AGENDADO', 'em deslocamento'],
    ['onTheWay', 'AGUARDANDO_PAGAMENTO', 'agendado'],
  ] as const)(
    'explains the required prior state for %s',
    async (action, status, message) => {
      db.order.updateMany.mockResolvedValue({ count: 0 });
      db.order.findFirst.mockResolvedValue({
        status,
        service: { provider: { status: 'APPROVED' } },
        payment: { method: 'PIX', status: 'PAGO' },
      });
      await expect(actions[action](12n, provider)).rejects.toThrow(message);
      expect(db.orderTimeline.create).not.toHaveBeenCalled();
    },
  );

  it('does not disclose payment information to another provider', async () => {
    db.order.updateMany.mockResolvedValue({ count: 0 });
    db.order.findFirst.mockResolvedValue(null);
    await expect(actions.start(12n, provider)).rejects.toThrow(
      ForbiddenException,
    );
    expect(db.orderTimeline.create).not.toHaveBeenCalled();
  });

  it('rejects a provider whose approval was revoked', async () => {
    db.order.updateMany.mockResolvedValue({ count: 0 });
    db.order.findFirst.mockResolvedValue({
      status: 'EM_DESLOCAMENTO',
      service: { provider: { status: 'PENDING' } },
      payment: { method: 'PIX', status: 'PAGO' },
    });
    await expect(actions.start(12n, provider)).rejects.toThrow(
      'precisa estar aprovado',
    );
    expect(db.orderTimeline.create).not.toHaveBeenCalled();
  });

  it('asks for a refresh when the state changes during a rejected transition', async () => {
    db.order.updateMany.mockResolvedValue({ count: 0 });
    db.order.findFirst.mockResolvedValue({
      status: 'EM_DESLOCAMENTO',
      service: { provider: { status: 'APPROVED' } },
      payment: { method: 'PIX', status: 'PAGO' },
    });
    await expect(actions.start(12n, provider)).rejects.toThrow(
      ConflictException,
    );
    expect(db.orderTimeline.create).not.toHaveBeenCalled();
  });
});
