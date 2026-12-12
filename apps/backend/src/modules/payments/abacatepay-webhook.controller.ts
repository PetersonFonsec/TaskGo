import {
  Controller,
  Headers,
  HttpCode,
  Post,
  Query,
  RawBodyRequest,
  Req,
} from '@nestjs/common';
import { Request } from 'express';
import { Public } from '../../shared/decorators/public.decorator';
import { AbacatePayWebhookVerifier } from './abacatepay-webhook-verifier';
import { AbacatePayWebhookService } from './abacatepay-webhook.service';

@Controller('payments/webhook/abacatepay')
export class AbacatePayWebhookController {
  constructor(
    private readonly verifier: AbacatePayWebhookVerifier,
    private readonly webhooks: AbacatePayWebhookService,
  ) {}

  @Public()
  @Post()
  @HttpCode(200)
  async webhook(
    @Req() request: RawBodyRequest<Request>,
    @Query('webhookSecret') secret: string,
    @Headers('x-webhook-signature') signature: string,
  ) {
    const event = this.verifier.verify(
      request.body,
      request.rawBody,
      secret,
      signature,
    );
    return this.webhooks.process(event);
  }
}
