import { integrationDatabase } from '../../test/integration-database';

describe('Integration database isolation', () => {
  const validate = (value: string) =>
    integrationDatabase('PROXI_TEST_DATABASE_URL', {
      PROXI_TEST_DATABASE_URL: value,
    });

  it.each([
    'postgresql://taskgo_ci@localhost:5432/proxi_verify?schema=public',
    'postgresql://127.0.0.1:55432/taskgo_abacatepay_verify',
    'postgresql://localhost:55432/taskgo_test',
  ])('allows %s', (value) => expect(validate(value)).toBe(value));

  it.each([
    'postgresql://db.example.com:5432/proxi_verify',
    'postgresql://localhost:5432/taskgo_test',
    'postgresql://localhost:55432/latest',
    'postgresql://localhost:55432/taskgo',
    'postgresql://localhost:55432/taskgo_test?schema=shared',
    'postgresql://localhost:5432/proxi_verify?host=external',
    'https://localhost:5432/proxi_verify',
  ])('rejects %s', (value) => expect(() => validate(value)).toThrow(/Unsafe/));

  it('fails closed in CI instead of skipping a suite', () => {
    expect(() =>
      integrationDatabase('ORDER_TEST_DATABASE_URL', {
        GITHUB_ACTIONS: 'true',
      }),
    ).toThrow(/Missing/);
    expect(
      integrationDatabase('ORDER_TEST_DATABASE_URL', {
        DATABASE_URL: 'production',
      }),
    ).toBeUndefined();
  });
});
