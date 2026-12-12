import { ConfigService } from '@nestjs/config';

/** One URL policy for all notification channels and compatibility adapters. */
export function resolveNotificationFrontendUrl(config?: ConfigService): string {
  const base =
    config?.get<string>('NOTIFICATION_FRONTEND_URL')?.trim() ||
    config?.get<string>('FRONTEND_URL')?.trim() ||
    config
      ?.get<string>('PUBLIC_FRONTEND_ORIGINS')
      ?.split(',')
      .map((v) => v.trim())
      .find(Boolean) ||
    'http://localhost:4200';
  const url = new URL(base);
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    (config?.get('NODE_ENV') === 'production' && url.protocol !== 'https:')
  ) {
    throw new Error('Invalid notification frontend URL');
  }
  return url.toString().replace(/\/+$/, '');
}
