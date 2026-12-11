import { NotificationOutboxService } from './notification-outbox.service';
import { NotificationService } from './notification.service';

describe('Notification outbox', () => {
  const email = { configured: true, send: jest.fn() };
  const push = { sendToUserOrThrow: jest.fn() };
  const config = { get: () => 'test' };
  const payload = {
    userId: '7',
    orderId: '42',
    email: { to: 'a@test', subject: 's', text: 't' },
    push: { title: 't', body: 'b', data: { type: 'ORDER_REQUESTED' } },
  };
  let db: any;
  let service: NotificationOutboxService;
  beforeEach(() => {
    jest.clearAllMocks();
    email.configured = true;
    email.send.mockResolvedValue(undefined);
    push.sendToUserOrThrow.mockResolvedValue(undefined);
    db = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      $executeRaw: jest.fn().mockResolvedValue(1),
    };
    service = new NotificationOutboxService(
      db,
      new NotificationService(email),
      email,
      push as any,
      config as any,
    );
  });
  it('records each channel snapshot using the caller transaction without sending', async () => {
    const tx = {
      order: {
        findUniqueOrThrow: jest.fn().mockResolvedValue({
          scheduledFor: null,
          client: { id: 1n, email: 'client@test', name: 'Client' },
          service: {
            title: 'Cleaning',
            provider: {
              user: { id: 7n, email: 'provider@test', name: 'Provider' },
            },
          },
        }),
      },
      $executeRaw: jest.fn().mockResolvedValue(1),
    };
    await service.enqueueOrder(tx as any, 'requested', 42n);
    expect(tx.$executeRaw).toHaveBeenCalledTimes(3);
    expect(tx.$executeRaw.mock.calls.map((args) => args[1])).toEqual([
      'order/42/requested/7/email',
      'order/42/requested/7/push',
      'order/42/requested/7/in-app',
    ]);
    expect(JSON.parse(tx.$executeRaw.mock.calls[0][3]).email.to).toBe(
      'provider@test',
    );
    expect(email.send).not.toHaveBeenCalled();
  });
  it('acknowledges successful channels with a stable transport idempotency key', async () => {
    db.$queryRaw.mockResolvedValueOnce([
      { id: 'event/email', channel: 'email', payload, attempts: 1 },
    ]);
    await service.runOnce();
    expect(email.send).toHaveBeenCalledWith({
      ...payload.email,
      idempotencyKey: 'event/email',
    });
    expect(db.$executeRaw.mock.calls[0][0].join('')).toContain(
      'delivered_at = now()',
    );
  });
  it.each(['email', 'push'])(
    'retries %s failures without acknowledging',
    async (channel) => {
      email.send.mockRejectedValue(new Error('unavailable'));
      push.sendToUserOrThrow.mockRejectedValue(new Error('unavailable'));
      db.$queryRaw.mockResolvedValueOnce([
        { id: 'event/' + channel, channel, payload, attempts: 1 },
      ]);
      await service.runOnce();
      expect(db.$executeRaw.mock.calls[0][0].join('')).toContain(
        'available_at = now()',
      );
      expect(
        db.$executeRaw.mock.calls.some((args) =>
          args[0].join('').includes('delivered_at = now()'),
        ),
      ).toBe(false);
    },
  );
  it('keeps email pending if only the log transport is configured', async () => {
    email.configured = false;
    db.$queryRaw.mockResolvedValueOnce([
      { id: 'event/email', channel: 'email', payload, attempts: 1 },
    ]);
    await service.runOnce();
    expect(email.send).not.toHaveBeenCalled();
    expect(db.$executeRaw.mock.calls[0][0].join('')).toContain(
      'available_at = now()',
    );
  });
});
