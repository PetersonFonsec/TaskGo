type Variable =
  | 'PROXI_TEST_DATABASE_URL'
  | 'PAYMENT_TEST_DATABASE_URL'
  | 'ORDER_TEST_DATABASE_URL'
  | 'NOTIFICATION_TEST_DATABASE_URL';

/** Never fall back to the application's DATABASE_URL. Verify before creating any client. */
export function integrationDatabase(
  variable: Variable,
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  const value = env[variable];
  if (!value) {
    if (env.GITHUB_ACTIONS === 'true')
      throw new Error(`Missing ${variable} in CI`);
    return undefined;
  }
  const url = new URL(value);
  const verification = url.port === '5432' && url.pathname === '/proxi_verify';
  const local =
    url.port === '55432' &&
    (url.pathname === '/taskgo_abacatepay_verify' ||
      (url.pathname === '/taskgo_test' &&
        variable !== 'PAYMENT_TEST_DATABASE_URL'));
  // Reject connection overrides (host, options, schema, etc.) before passing the URL to Prisma.
  if (
    !['postgresql:', 'postgres:'].includes(url.protocol) ||
    !['127.0.0.1', 'localhost'].includes(url.hostname) ||
    (!verification && !local) ||
    (url.search && url.search !== '?schema=public') ||
    url.hash
  )
    throw new Error(`Unsafe isolated database configuration for ${variable}`);
  return url.toString();
}
