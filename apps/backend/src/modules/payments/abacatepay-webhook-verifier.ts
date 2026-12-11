import {
  BadRequestException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, timingSafeEqual } from 'crypto';

export interface AbacatePayWebhookEvent {
  id: string;
  event: string;
  apiVersion: 2;
  devMode: boolean;
  data?: {
    transparent?: { id?: unknown };
    transfer?: { externalId?: unknown };
  };
}

// Published verification key: https://docs.abacatepay.com/pages/webhooks/security
export const ABACATEPAY_PUBLIC_KEY =
  't9dXRhHHo3yDEj5pVDYz0frf7q6bMKyMRmxxCPIPp3RCplBfXRxqlC6ZpiWmOqj4L63qEaeUOtrCI8P0VMUgo6iIga2ri9ogaHFs0WIIywSMg0q7RmBfybe1E5XJcfC4IW3alNqym0tXoAKkzvfEjZxV6bE0oG2zJrNNYmUCKZyV0KZ3JS8Votf9EAWWYdiDkMkpbMdPggfh1EqHlVkMiTady6jOR3hyzGEHrIz2Ret0xHKMbiqkr9HS1JhNHDX9';
function equal(a: string, b: unknown) {
  if (typeof b !== 'string') return false;
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

@Injectable()
export class AbacatePayWebhookVerifier {
  constructor(private readonly config: ConfigService) {}

  verify(
    body: unknown,
    rawBody: Buffer | undefined,
    secret: string,
    signature: string,
  ): AbacatePayWebhookEvent {
    const expected = this.config.get<string>('payment.webhookSecret');
    if (
      !expected ||
      !equal(expected, secret) ||
      !rawBody ||
      !equal(
        createHmac('sha256', ABACATEPAY_PUBLIC_KEY)
          .update(rawBody)
          .digest('base64'),
        signature,
      )
    )
      throw new UnauthorizedException('Webhook inválido');
    const payload = body as Partial<AbacatePayWebhookEvent> | null;
    if (
      !payload ||
      typeof payload.id !== 'string' ||
      !payload.id ||
      payload.id.length > 128 ||
      typeof payload.event !== 'string' ||
      payload.apiVersion !== 2 ||
      typeof payload.devMode !== 'boolean'
    )
      throw new BadRequestException('Evento inválido');
    if (payload.devMode !== this.config.get<boolean>('payment.devMode'))
      throw new BadRequestException('Ambiente do webhook divergente');
    return payload as AbacatePayWebhookEvent;
  }
}
