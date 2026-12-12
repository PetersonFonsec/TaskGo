import { NotificationService } from './notification.service';
import { resolveNotificationFrontendUrl } from './notification-url';
import { Logger } from '@nestjs/common';
import { WelcomeEmailHandler } from './welcome-email.handler';

describe('Transactional notification emails', () => {
  let service: NotificationService;
  let mail: any;
  let prisma: any;
  let config: Record<string, string>;
  beforeEach(() => {
    config = {
      NOTIFICATION_FRONTEND_URL: 'https://app.example.com',
    };
    mail = { configured: true, send: jest.fn().mockResolvedValue(undefined) };
    prisma = {
      user: {
        findUniqueOrThrow: jest
          .fn()
          .mockResolvedValue({ name: 'Ana', email: 'ana@example.com' }),
      },
    };
    service = new NotificationService(mail, {
      get: (key: string) => config[key],
    } as any);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
  });
  afterEach(() => jest.restoreAllMocks());

  it('sends welcome from the committed user event', async () => {
    await new WelcomeEmailHandler(prisma, service).handle({
      user: { id: '7' },
    } as any);
    expect(mail.send).toHaveBeenCalledTimes(1);
    expect(prisma.user.findUniqueOrThrow).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 7n } }),
    );
    expect(mail.send).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'ana@example.com',
        subject: 'Boas-vindas à Proxi!',
        category: 'welcome',
        idempotencyKey: 'welcome/7',
        html: expect.stringContaining('Acessar minha conta'),
      }),
    );
  });

  it.each([
    ['requested', 'joao@example.com', '/provider/42/aprovacao'],
    ['accepted', 'ana@example.com', '/orders/42/payment'],
    ['finished', 'ana@example.com', '/orders/42/confirm'],
    ['review', 'ana@example.com', '/orders/42/review'],
  ] as const)(
    'sends %s to the correct recipient and action',
    async (kind, to, path) => {
      const order = {
        id: 42n,
        serviceTitle: 'Limpeza',
        scheduledFor: new Date('2026-09-20T15:00:00Z'),
      };
      const client = { name: 'Ana', email: 'ana@example.com' };
      const provider = { name: 'João', email: 'joao@example.com' };
      await {
        requested: () => service.notifyProviderNewOrder(provider, order),
        accepted: () => service.notifyClientOrderAccepted(client, order),
        finished: () => service.notifyClientServiceFinished(client, order),
        review: () => service.notifyClientReviewRequested(client, order),
      }[kind]();
      expect(mail.send).toHaveBeenCalledTimes(1);
      expect(mail.send).toHaveBeenCalledWith(
        expect.objectContaining({
          to,
          category: {
            requested: 'order-requested',
            accepted: 'order-accepted',
            finished: 'service-finished',
            review: 'review',
          }[kind],
          text: expect.stringContaining(`https://app.example.com${path}`),
        }),
      );
      expect(mail.send.mock.calls[0][0].text).toContain('Limpeza');
      if (kind === 'requested' || kind === 'accepted') {
        expect(mail.send.mock.calls[0][0].text).toContain('12:00');
      }
    },
  );

  it('does not fail an already committed action or leak provider errors', async () => {
    mail.send.mockRejectedValue(new Error('secret provider credential'));
    await expect(
      service.notifyClientOrderAccepted(
        { name: 'Ana', email: 'ana@example.com' },
        { id: 42n, serviceTitle: 'Limpeza' },
      ),
    ).resolves.toBeUndefined();
    expect(Logger.prototype.error).toHaveBeenCalledWith(
      'Falha ao enviar notificação por e-mail',
    );
  });

  it('uses the first public origin when explicit URLs are absent', () => {
    expect(
      resolveNotificationFrontendUrl({
        get: (key: string) =>
          key === 'PUBLIC_FRONTEND_ORIGINS'
            ? ' , https://first.example.test/,https://second.example.test'
            : undefined,
      } as any),
    ).toBe('https://first.example.test');
  });
  it.each(['insecure', 'invalid'])(
    'does not send with %s configuration',
    async (scenario) => {
      if (scenario === 'insecure') {
        config.NODE_ENV = 'production';
        config.NOTIFICATION_FRONTEND_URL = 'http://app.example.com';
      }
      if (scenario === 'invalid')
        config.NOTIFICATION_FRONTEND_URL = 'javascript:alert(1)';
      expect(() =>
        resolveNotificationFrontendUrl({
          get: (key: string) => config[key],
        } as any),
      ).toThrow('Invalid notification frontend URL');
      expect(mail.send).not.toHaveBeenCalled();
    },
  );
});
