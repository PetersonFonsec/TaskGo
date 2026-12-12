import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';

import { integrationDatabase } from '../../../test/integration-database';
import { EmailTransport } from './email-transport';
import { NotificationOutboxService } from './notification-outbox.service';
import { NotificationService } from './notification.service';
import { ResendEmailTransport } from './resend-email.transport';

const url = integrationDatabase('NOTIFICATION_TEST_DATABASE_URL');
const suite = url ? describe : describe.skip;

suite('Persisted email retry decisions', () => {
  const schema = 'email_retry_' + randomUUID().replaceAll('-', '');
  let owner: PrismaClient;
  let db: PrismaClient;
  let created = false;
  const fetchFn = jest.fn();
  const sendToUserOrThrow = jest.fn();
  const worker = (
    email: EmailTransport = new ResendEmailTransport(
      'test',
      'noreply@example.test',
      { fetchFn },
    ),
  ) =>
    new NotificationOutboxService(
      db as any,
      new NotificationService(email),
      email,
      { sendToUserOrThrow } as any,
      { get: () => 'test' } as any,
    );
  const response = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status });
  const add = async (id: string, channel = 'email') => {
    const payload = {
      userId: '1',
      orderId: '1',
      email: { to: 'a@example.test', subject: 's', text: 't' },
      push: { title: 't', body: 'b' },
    };
    await db.$executeRaw`INSERT INTO notification_outbox(id,channel,payload) VALUES (${id},${channel},${JSON.stringify(payload)}::jsonb)`;
  };
  const state = async (id: string) =>
    (
      await db.$queryRaw<
        any[]
      >`SELECT * FROM notification_outbox WHERE id=${id}`
    )[0];
  const retry = async (id: string) => {
    await db.$executeRaw`UPDATE notification_outbox SET available_at=now() WHERE id=${id}`;
    await worker().runOnce();
  };

  beforeAll(async () => {
    owner = new PrismaClient({ datasourceUrl: url! });
    await owner.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);
    created = true;
    await owner.$executeRawUnsafe(
      `CREATE TABLE "${schema}".notification_outbox (LIKE public.notification_outbox INCLUDING ALL)`,
    );
    const isolated = new URL(url!);
    isolated.searchParams.set('schema', schema);
    db = new PrismaClient({ datasourceUrl: isolated.toString() });
  });
  afterAll(async () => {
    await db?.$disconnect();
    if (created)
      await owner.$executeRawUnsafe(`DROP SCHEMA "${schema}" CASCADE`);
    await owner?.$disconnect();
  });

  beforeEach(async () => {
    await owner.$executeRawUnsafe(
      `DELETE FROM "${schema}".notification_outbox`,
    );
    fetchFn.mockReset();
    sendToUserOrThrow.mockReset();
  });
  it.each([
    [429, 'rate_limit_exceeded'],
    [409, 'concurrent_idempotent_requests'],
  ] as const)(
    'retries %i with identical request after restart',
    async (status, name) => {
      await add('transient');
      fetchFn
        .mockResolvedValueOnce(response(status, { name }))
        .mockResolvedValueOnce(response(200, { id: 'confirmed' }));
      await worker().runOnce();
      expect(await state('transient')).toMatchObject({
        attempts: 1,
        delivered_at: null,
        email_review_at: null,
        email_ambiguous_at: null,
      });
      await retry('transient');
      expect(fetchFn).toHaveBeenCalledTimes(2);
      for (const [, init] of fetchFn.mock.calls) {
        expect(init.headers['Idempotency-Key']).toBe('transient');
        expect(init.body).toBe(fetchFn.mock.calls[0][1].body);
      }
      expect((await state('transient')).delivered_at).toBeInstanceOf(Date);
    },
  );

  it.each([
    [422, 'validation_error'],
    [409, 'invalid_idempotent_request'],
    [403, 'a@example.test'],
  ] as const)(
    'quarantines %i without retrying or leaking error details',
    async (status, name) => {
      await add('permanent');
      await add('other', 'push');
      fetchFn.mockResolvedValueOnce(
        response(status, { name, message: 'a@example.test' }),
      );
      await worker().runOnce();
      await retry('permanent');
      expect(fetchFn).toHaveBeenCalledTimes(1);
      const job = await state('permanent');
      expect(job.email_review_at).toBeInstanceOf(Date);
      expect(job.email_last_error).not.toContain('a@example.test');
      expect(job.delivered_at).toBeNull();
      expect((await state('other')).delivered_at).toBeInstanceOf(Date);
    },
  );

  it('retains a timeout and refuses to replay after the safe horizon even with an expired lease', async () => {
    await add('timeout');
    fetchFn.mockRejectedValueOnce(new DOMException('timeout', 'TimeoutError'));
    await worker().runOnce();
    const job = await state('timeout');
    expect(job.email_ambiguous_at).toBeInstanceOf(Date);
    expect(job.email_review_at).toBeNull();
    expect(job.delivered_at).toBeNull();
    await db.$executeRaw`UPDATE notification_outbox SET email_first_attempt_at=now()-interval '23 hours',lease_until=now()-interval '1 minute',lease_token='old' WHERE id='timeout'`;
    await retry('timeout');
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(await state('timeout')).toMatchObject({
      delivered_at: null,
      email_review_at: expect.any(Date),
      email_last_error: 'window_elapsed',
      email_ambiguous_at: job.email_ambiguous_at,
    });
  });

  it('treats a response with no receipt as ambiguous and recovers within the window', async () => {
    await add('receipt');
    fetchFn
      .mockResolvedValueOnce(response(200, {}))
      .mockResolvedValueOnce(response(200, { id: 'confirmed' }));
    await worker().runOnce();
    expect(await state('receipt')).toMatchObject({
      delivered_at: null,
      email_ambiguous_at: expect.any(Date),
    });
    await retry('receipt');
    expect((await state('receipt')).delivered_at).toBeInstanceOf(Date);
  });

  it('bounds attempts even after repeated 5xx responses', async () => {
    await add('budget');
    await db.$executeRaw`UPDATE notification_outbox SET attempts=23,email_transport='resend',email_first_attempt_at=now() WHERE id='budget'`;
    fetchFn.mockResolvedValueOnce(response(503, {}));
    await worker().runOnce();
    await retry('budget');
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(await state('budget')).toMatchObject({
      attempts: 24,
      delivered_at: null,
      email_review_at: expect.any(Date),
    });
  });

  it('does not replay an already attempted legacy job lacking provider metadata', async () => {
    await add('legacy');
    await db.$executeRaw`UPDATE notification_outbox SET attempts=1 WHERE id='legacy'`;
    await worker().runOnce();
    expect(fetchFn).not.toHaveBeenCalled();
    expect(await state('legacy')).toMatchObject({
      delivered_at: null,
      email_review_at: expect.any(Date),
    });
  });

  it('never automatically retries an ambiguous SMTP delivery', async () => {
    await add('smtp');
    const send = jest.fn().mockRejectedValue(new Error('unknown'));
    await worker({ configured: true, provider: 'smtp', send }).runOnce();
    await retry('smtp');
    expect(send).toHaveBeenCalledTimes(1);
    expect(fetchFn).not.toHaveBeenCalled();
    expect(await state('smtp')).toMatchObject({
      delivered_at: null,
      email_review_at: expect.any(Date),
    });
  });
});
