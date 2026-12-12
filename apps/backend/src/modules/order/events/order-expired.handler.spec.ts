import { OrderExpiredEvent } from './order-expired.event';
import { OrderExpiredHandler } from './order-expired.handler';

describe('OrderExpiredHandler', () => {
  const tx = {} as any;
  const outbox = { enqueueOrder: jest.fn() };
  const handler = new OrderExpiredHandler(outbox as any);
  beforeEach(() => {
    outbox.enqueueOrder.mockReset();
  });
  it('notifies both parts when the provider did not answer', async () => {
    await handler.handle(
      tx,
      new OrderExpiredEvent(
        1n,
        'AGUARDANDO_APROVACAO',
        'APPROVAL_TIMEOUT',
        new Date(),
      ),
    );

    expect(outbox.enqueueOrder).toHaveBeenCalledWith(
      tx,
      { kind: 'expired', waitingFor: 'PROVIDER' },
      1n,
    );
  });

  it('marks payment timeouts as waiting for payment', async () => {
    await handler.handle(
      tx,
      new OrderExpiredEvent(
        1n,
        'AGUARDANDO_PAGAMENTO',
        'PAYMENT_TIMEOUT',
        new Date(),
      ),
    );

    expect(outbox.enqueueOrder).toHaveBeenCalledWith(
      tx,
      { kind: 'expired', waitingFor: 'PAYMENT' },
      1n,
    );
  });

  it('propagates snapshot failures for rollback', async () => {
    outbox.enqueueOrder.mockRejectedValue(new Error('db down'));

    await expect(
      handler.handle(
        tx,
        new OrderExpiredEvent(
          1n,
          'AGUARDANDO_APROVACAO',
          'APPROVAL_TIMEOUT',
          new Date(),
        ),
      ),
    ).rejects.toThrow('db down');
  });
});
