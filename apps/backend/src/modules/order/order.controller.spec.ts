import { OrderController } from './order.controller';
import { ForbiddenException, UnauthorizedException } from '@nestjs/common';

describe('Order authorization', () => {
  let controller: OrderController;
  let commands: any;
  let queries: any;
  const client = { id: '7', role: 'CLIENTE' } as const;
  const provider = { id: '42', role: 'PRESTADOR' } as const;
  beforeEach(() => {
    commands = { execute: jest.fn() };
    queries = { execute: jest.fn() };
    controller = new OrderController(queries, commands);
  });
  it('rejects anonymous and cross-account list requests', () => {
    expect(() => controller.findByClient(7n, null as any)).toThrow(
      UnauthorizedException,
    );
    expect(() => controller.findByClient(8n, client)).toThrow(
      ForbiddenException,
    );
    expect(() => controller.findByProvider(42n, client)).toThrow(
      ForbiddenException,
    );
    expect(queries.execute).not.toHaveBeenCalled();
  });
  it('passes authenticated identity to the read use cases', async () => {
    await controller.findOne(10n, client);
    await controller.getSummary(10n, provider);
    expect(queries.execute.mock.calls[0][0].actor).toEqual(client);
    expect(queries.execute.mock.calls[1][0].actor).toEqual(provider);
  });
  it('replaces forged client identity on create', () => {
    controller.create(
      { clientId: '999', serviceId: '1', addressId: '1' },
      client,
    );
    expect(commands.execute.mock.calls[0][0].payload.clientId).toBe('7');
  });
  it('disables arbitrary updates, deletion and rescheduling', () => {
    expect(() => controller.update(1n, {})).toThrow(ForbiddenException);
    expect(() => controller.remove(1n)).toThrow(ForbiddenException);
    expect(() =>
      controller.schedule(1n, { scheduledFor: '2030-01-01' }),
    ).toThrow(ForbiddenException);
  });
  it('rejects forged provider path identity', () => {
    expect(() => controller.confirmByProvider(1n, 99n, provider)).toThrow(
      ForbiddenException,
    );
    expect(() =>
      controller.cancelByProvider(1n, 99n, provider, {
        reason: 'NO_AVAILABILITY',
      }),
    ).toThrow(ForbiddenException);
  });
  it('forwards the refusal reason to the cancel command', () => {
    controller.cancelByProvider(1n, 42n, provider, {
      reason: 'OTHER',
      note: 'Agenda cheia',
    });
    const command = commands.execute.mock.calls[0][0];
    expect(command.providerId).toBe(42n);
    expect(command.payload).toEqual({ reason: 'OTHER', note: 'Agenda cheia' });
  });
  it('tells the details query who is viewing the order', async () => {
    await controller.findOne(1n, provider);
    await controller.findOne(1n, client);
    expect(queries.execute.mock.calls[0][0].actor).toEqual(provider);
    expect(queries.execute.mock.calls[1][0].actor).toEqual(client);
  });
  it.each(['start', 'onTheWay'] as const)(
    'delegates %s identity and ID and returns the command result',
    async (action) => {
      const response = {
        id: '10',
        status: action === 'start' ? 'EM_ANDAMENTO' : 'EM_DESLOCAMENTO',
      };
      commands.execute.mockResolvedValue(response);
      await expect(controller[action](10n, provider)).resolves.toEqual(
        response,
      );
      expect(commands.execute).toHaveBeenCalledTimes(1);
      const command = commands.execute.mock.calls[0][0];
      expect(command.constructor.name).toBe(
        action === 'start' ? 'StartOrderCommand' : 'ProviderOnTheWayCommand',
      );
      expect(command).toMatchObject({ id: 10n, actor: provider });
    },
  );
});
