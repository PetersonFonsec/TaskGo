import { BadRequestException } from '@nestjs/common';

import { ConfirmOrderByProviderCommand } from './confirm-order-by-provider.command';
import { ConfirmOrderByProviderHandler } from './confirm-order-by-provider.handler';

describe('ConfirmOrderByProviderHandler', () => {
  let order: any;
  let db: any;
  let notifications: { enqueueOrder: jest.Mock };
  let handler: ConfirmOrderByProviderHandler;

  beforeEach(() => {
    order = {
      status: 'AGUARDANDO_APROVACAO',
      scheduledFor: new Date('2026-06-22T12:00:00.000Z'),
      client: { email: 'cliente@proxi.test', name: 'Cliente' },
      service: {
        title: 'Pintura',
        providerId: 42n,
        provider: { status: 'APPROVED' },
      },
    };
    db = {
      $transaction: jest.fn((fn) => fn(db)),
      order: {
        findUnique: jest.fn(async () => order),
        update: jest.fn().mockResolvedValue({ id: 1n }),
      },
    };
    notifications = { enqueueOrder: jest.fn() };
    handler = new ConfirmOrderByProviderHandler(db, notifications as any);
  });

  it('invites the client to pay after the order is accepted', async () => {
    await handler.execute(new ConfirmOrderByProviderCommand(1n, 42n));

    expect(notifications.enqueueOrder).toHaveBeenCalledWith(db, 'accepted', 1n);
    expect(
      notifications.enqueueOrder.mock.invocationCallOrder[0],
    ).toBeGreaterThan(db.order.update.mock.invocationCallOrder[0]);
  });

  it('does not notify when the order cannot be accepted', async () => {
    order.status = 'AGENDADO';

    await expect(
      handler.execute(new ConfirmOrderByProviderCommand(1n, 42n)),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(notifications.enqueueOrder).not.toHaveBeenCalled();
  });

  it('does not notify when the compare-and-set update fails', async () => {
    db.order.update.mockRejectedValue(new Error('record not found'));

    await expect(
      handler.execute(new ConfirmOrderByProviderCommand(1n, 42n)),
    ).rejects.toThrow('record not found');
    expect(notifications.enqueueOrder).not.toHaveBeenCalled();
  });
});
