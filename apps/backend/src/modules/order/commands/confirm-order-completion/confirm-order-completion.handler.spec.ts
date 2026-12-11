import { ConfirmOrderCompletionHandler } from './confirm-order-completion.handler';
import { ConfirmOrderCompletionCommand } from './confirm-order-completion.command';
import { GetOrderDetailsHandler } from '../../queries/get-order-details/get-order-details.handler';

describe('ConfirmOrderCompletionHandler', () => {
  function setup() {
    const payment = { id: 5n, method: 'PIX', status: 'PAGO', amount: 120 };
    const order = {
      clientId: 2n,
      status: 'AGUARDANDO_CONFIRMACAO_CLIENTE',
      providerFinishedAt: new Date(),
      finalPrice: 120,
      payment,
      client: { id: 2n, email: 'client@example.test', name: 'Client' },
      service: {
        title: 'Serviço',
        provider: {
          user: { email: 'provider@example.test', name: 'Provider' },
        },
      },
    };
    const tx: any = {
      $queryRaw: jest.fn(),
      payment: { findUniqueOrThrow: jest.fn().mockResolvedValue(payment) },
      order: {
        findUniqueOrThrow: jest.fn().mockResolvedValue(order),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      orderDispute: { findFirst: jest.fn().mockResolvedValue(null) },
      orderCompletion: { upsert: jest.fn() },
      orderTimeline: { createMany: jest.fn() },
    };
    const db: any = {
      order: { findUnique: jest.fn().mockResolvedValue(order) },
      orderDispute: { findFirst: jest.fn().mockResolvedValue(null) },
      $transaction: jest.fn((fn) => fn(tx)),
    };
    const payments: any = {
      reconcilePayment: jest.fn().mockResolvedValue(payment),
      confirmCompletion: jest
        .fn()
        .mockResolvedValue({ status: 'PAGO', paidAt: new Date() }),
    };
    const notifications: any = {
      notifyProviderOrderConfirmed: jest.fn(),
      notifyClientReviewRequested: jest.fn(),
    };
    return {
      tx,
      db,
      order,
      payment,
      payments,
      notifications,
      handler: new ConfirmOrderCompletionHandler(db, payments, notifications),
    };
  }
  it('delegates financial writes using the same transaction as order completion', async () => {
    const { tx, payment, payments, notifications, handler } = setup();
    const result = await handler.execute(
      new ConfirmOrderCompletionCommand(10n, 2n, {}),
    );
    expect(payments.confirmCompletion).toHaveBeenCalledWith(tx, payment);
    expect(tx.order.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: 10n,
          clientId: 2n,
          status: 'AGUARDANDO_CONFIRMACAO_CLIENTE',
        },
      }),
    );
    expect(tx.orderTimeline.createMany).toHaveBeenCalledTimes(1);
    expect(result.status).toBe('CONCLUIDO');
    expect(notifications.notifyClientReviewRequested).toHaveBeenCalledWith(
      expect.objectContaining({ id: 2n }),
      { id: 10n, serviceTitle: 'Serviço' },
    );
  });
  it.each([
    ['dispute', 'Há um problema'],
    ['price', 'diverge'],
    ['payment', 'não foi confirmado'],
    ['state', 'aguardando confirmação'],
  ])(
    'revalidates %s after locks before recording completion',
    async (change, message) => {
      const { tx, order, payment, payments, handler } = setup();
      if (change === 'dispute')
        tx.orderDispute.findFirst.mockResolvedValue({ id: 1n });
      if (change === 'price')
        tx.order.findUniqueOrThrow.mockResolvedValue({
          ...order,
          finalPrice: 999,
        });
      if (change === 'payment')
        tx.payment.findUniqueOrThrow.mockResolvedValue({
          ...payment,
          status: 'REEMBOLSADO',
        });
      if (change === 'state')
        tx.order.findUniqueOrThrow.mockResolvedValue({
          ...order,
          status: 'CONCLUIDO',
        });
      await expect(
        handler.execute(new ConfirmOrderCompletionCommand(10n, 2n, {})),
      ).rejects.toThrow(message);
      expect(tx.order.updateMany).not.toHaveBeenCalled();
      expect(payments.confirmCompletion).not.toHaveBeenCalled();
    },
  );
  it('denies another client before reconciliation', async () => {
    const { payments, handler } = setup();
    await expect(
      handler.execute(new ConfirmOrderCompletionCommand(10n, 99n, {})),
    ).rejects.toThrow('Apenas o cliente');
    expect(payments.reconcilePayment).not.toHaveBeenCalled();
  });
  it('does not notify on financial failure', async () => {
    const { payments, notifications, handler } = setup();
    payments.confirmCompletion.mockRejectedValue(
      new Error('settlement unavailable'),
    );
    await expect(
      handler.execute(new ConfirmOrderCompletionCommand(10n, 2n, {})),
    ).rejects.toThrow('settlement unavailable');
    expect(notifications.notifyProviderOrderConfirmed).not.toHaveBeenCalled();
  });

  it.each([
    ['eligible', null],
    ['captured', null],
    ['released', null],
    ['state', 'Este pedido ainda não está aguardando confirmação.'],
    ['unfinished', 'O prestador ainda não informou a conclusão do serviço.'],
    ['missing payment', 'O pagamento deste pedido não foi encontrado.'],
    [
      'card',
      'A confirmação está disponível apenas para pagamentos via Pix neste MVP.',
    ],
    ['unpaid', 'O pagamento ainda não foi confirmado.'],
    ['missing price', 'O pedido não possui um valor final.'],
    ['price mismatch', 'O valor final diverge do valor pago.'],
    ['dispute', 'Há um problema em análise para este pedido.'],
    ['dispute and unpaid', 'Há um problema em análise para este pedido.'],
  ])('query and command agree for %s', async (scenario, reason) => {
    const { db, tx, order, payment, payments, notifications, handler } =
      setup();
    if (scenario === 'state') order.status = 'EM_ANDAMENTO';
    if (scenario === 'unfinished')
      Object.assign(order, { providerFinishedAt: null });
    if (scenario === 'missing payment') Object.assign(order, { payment: null });
    if (scenario === 'card') payment.method = 'CARTAO';
    if (scenario === 'unpaid' || scenario === 'dispute and unpaid')
      payment.status = 'PENDENTE';
    if (scenario === 'captured') payment.status = 'CAPTURED';
    if (scenario === 'released') payment.status = 'RELEASED';
    if (scenario === 'missing price')
      Object.assign(order, { finalPrice: null });
    if (scenario === 'price mismatch') order.finalPrice = 121;
    const hasDispute = scenario!.startsWith('dispute');
    db.orderDispute.findFirst.mockResolvedValue(hasDispute ? { id: 9n } : null);
    tx.orderDispute.findFirst.mockResolvedValue(hasDispute ? { id: 9n } : null);
    db.order.findFirst = jest.fn().mockResolvedValue({
      ...order,
      id: 10n,
      estimatedPrice: 120,
      orderTimeline: [],
      orderPhoto: [],
      addressSnap: null,
      review: null,
      completion: null,
      service: {
        ...order.service,
        id: 3n,
        basePrice: 120,
        provider: { ...order.service.provider, id: 8n, serviceAreas: [] },
      },
    });
    const query = new GetOrderDetailsHandler(
      db,
      { expiresAt: () => null } as any,
      {} as any,
    );
    const details = await query.execute({
      id: 10n,
      actor: { id: '2', role: 'CLIENTE' },
    });
    expect(details.confirmationEligibility).toEqual({
      hasOpenDispute: hasDispute,
      canConfirm: reason === null,
      reason,
    });
    const result = handler.execute(
      new ConfirmOrderCompletionCommand(10n, 2n, {}),
    );
    if (reason === null) {
      await expect(result).resolves.toMatchObject({ status: 'CONCLUIDO' });
    } else {
      await expect(result).rejects.toThrow(reason!);
      expect(payments.reconcilePayment).not.toHaveBeenCalled();
      expect(tx.order.updateMany).not.toHaveBeenCalled();
      expect(notifications.notifyClientReviewRequested).not.toHaveBeenCalled();
    }
  });
});
