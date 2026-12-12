import { ConfigService } from '@nestjs/config';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { integrationDatabase } from '../../../test/integration-database';
import { PrismaService } from '../../prisma/prisma.service';
import { NotificationOutboxService } from '../notification/notification-outbox.service';
import { NotificationService } from '../notification/notification.service';
import { PushService } from './push.service';

const url = integrationDatabase('NOTIFICATION_TEST_DATABASE_URL');
const suite = url ? describe : describe.skip;

suite('Push delivery recovery with PostgreSQL', () => {
  let db: PrismaClient;
  let schema: string;
  const send = jest.fn();
  const email = { configured: true, send: jest.fn() };
  const worker = () =>
    new NotificationOutboxService(
      db as PrismaService,
      new NotificationService(email),
      email,
      new PushService(db as PrismaService, { send }),
      new ConfigService({ NODE_ENV: 'test' }),
    );
  const state = async () =>
    (
      await db.$queryRaw<
        {
          delivered_at: Date | null;
          push_pending_devices: string[];
          attempts: number;
        }[]
      >`SELECT * FROM notification_outbox WHERE id = 'test/push'`
    )[0];
  const retry = async () => {
    await db.$executeRaw`UPDATE notification_outbox SET available_at = now() WHERE id = 'test/push'`;
    await worker().runOnce();
  };

  beforeEach(async () => {
    send.mockReset().mockResolvedValue({ invalidTokens: [] });
    const connection = new URL(url!);
    schema = 'push_' + randomUUID().replaceAll('-', '');
    connection.searchParams.set('schema', schema);
    db = new PrismaClient({
      datasources: { db: { url: connection.toString() } },
    });
    await db.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);
    for (const table of [
      'notification_outbox',
      'device_tokens',
      'refresh_tokens',
    ]) {
      await db.$executeRawUnsafe(
        `CREATE TABLE "${schema}".${table} (LIKE public.${table} INCLUDING ALL)`,
      );
    }
    await db.$executeRaw`INSERT INTO device_tokens(id, usuario_id, token, platform, session_family_id)
      VALUES (1, 7, 'a', 'ANDROID', 'one'), (2, 7, 'b', 'ANDROID', 'two')`;
    await db.$executeRaw`INSERT INTO refresh_tokens(id, usuario_id, family_id, token_hash, expires_at)
      VALUES (1, 7, 'one', 'h1', now() + interval '1 hour'), (2, 7, 'two', 'h2', now() + interval '1 hour')`;
    await db.$executeRaw`INSERT INTO notification_outbox(id, channel, payload)
      VALUES ('test/push', 'push', '{"userId":"7","push":{"title":"Title","body":"Message"}}')`;
  });
  afterEach(async () => {
    await db.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await db.$disconnect();
  });

  it('restarts with only the failed device and the same event ID', async () => {
    send.mockResolvedValueOnce({ invalidTokens: [], failedTokens: ['b'] });
    await worker().runOnce();
    expect(send.mock.calls[0][0].sort()).toEqual(['a', 'b']);
    expect((await state()).push_pending_devices).toHaveLength(1);
    expect((await state()).delivered_at).toBeNull();
    await retry();
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[1][0]).toEqual(['b']);
    for (const [, message] of send.mock.calls)
      expect(message.data.eventId).toBe('test/push');
    expect((await state()).delivered_at).not.toBeNull();
    // Simulate a crash between recording progress and acknowledging the job.
    await db.$executeRaw`UPDATE notification_outbox SET delivered_at = NULL WHERE id = 'test/push'`;
    await retry();
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('deletes invalid registrations without retrying them', async () => {
    send.mockResolvedValueOnce({ invalidTokens: ['a'], failedTokens: ['b'] });
    await worker().runOnce();
    expect(await db.deviceToken.count({ where: { token: 'a' } })).toBe(0);
    await retry();
    expect(send.mock.calls[1][0]).toEqual(['b']);
    expect((await state()).delivered_at).not.toBeNull();
  });

  it('retains the original audience when transport fails completely', async () => {
    send.mockRejectedValueOnce(new Error('unavailable'));
    await worker().runOnce();
    expect((await state()).push_pending_devices).toHaveLength(2);
    await db.$executeRaw`INSERT INTO device_tokens(id, usuario_id, token, platform, session_family_id)
      VALUES (3, 7, 'new', 'ANDROID', 'one')`;
    await retry();
    expect(send.mock.calls[1][0].sort()).toEqual(['a', 'b']);
    expect((await state()).delivered_at).not.toBeNull();
  });

  it.each(['revoked', 'reassigned'])(
    'skips a pending device when its session is %s',
    async (reason) => {
      send.mockResolvedValueOnce({ invalidTokens: [], failedTokens: ['b'] });
      await worker().runOnce();
      if (reason === 'revoked') {
        await db.$executeRaw`UPDATE refresh_tokens SET revoked_at = now() WHERE family_id = 'two'`;
      } else {
        await db.$executeRaw`UPDATE device_tokens SET session_family_id = 'one' WHERE token = 'b'`;
      }
      await retry();
      expect(send).toHaveBeenCalledTimes(1);
      expect((await state()).delivered_at).not.toBeNull();
      expect((await state()).push_pending_devices).toEqual([]);
    },
  );

  it('excludes competing workers while the first worker holds the lease', async () => {
    send.mockImplementationOnce(async () => {
      await worker().runOnce();
      return { invalidTokens: [] };
    });
    await worker().runOnce();
    expect(send).toHaveBeenCalledTimes(1);
    expect((await state()).attempts).toBe(1);
    expect((await state()).delivered_at).not.toBeNull();
  });
});
