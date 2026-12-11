import {
  BadRequestException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { PaymentService } from './payment.service';
import { SettlementService } from './settlement/settlement.service';
import { AbacatePayWebhookEvent } from './abacatepay-webhook-verifier';

@Injectable()
export class AbacatePayWebhookService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly payments: PaymentService,
    private readonly settlements: SettlementService,
  ) {}

  async process(payload: AbacatePayWebhookEvent) {
    const eventId = `abacatepay:${payload.id}`;
    const previous = await this.prisma.paymentWebhookEvent.findUnique({
      where: { id: eventId },
    });
    if (previous?.processedAt) return { received: true };
    let paymentId: bigint | undefined;
    if (payload.event.startsWith('transparent.')) {
      const resource = payload.data?.transparent;
      const id = resource?.id;
      if (typeof id !== 'string')
        throw new BadRequestException('Cobrança inválida');
      const payment = await this.prisma.payment.findFirst({
        where: { provider: 'ABACATEPAY', providerChargeId: id },
      });
      if (!payment)
        throw new ServiceUnavailableException(
          'Cobrança ainda não vinculada; reenviar evento',
        );
      paymentId = payment.id;
      if (
        [
          'transparent.disputed',
          'transparent.lost',
          'transparent.refunded',
        ].includes(payload.event)
      ) {
        await this.prisma.$transaction(async (tx) => {
          await tx.$queryRaw`SELECT pg_advisory_xact_lock(${payment.id})::text`;
          await tx.payment.update({
            where: { id: payment.id },
            data: { settlementBlockedAt: new Date() },
          });
        });
      }
      await this.payments.reconcilePayment(payment.id);
    } else if (
      payload.event === 'transfer.completed' ||
      payload.event === 'transfer.failed'
    ) {
      const externalId = payload.data?.transfer?.externalId;
      if (typeof externalId !== 'string')
        throw new BadRequestException('Transferência inválida');
      const settlement = await this.prisma.paymentSettlement.findUnique({
        where: { externalId },
      });
      if (!settlement)
        throw new ServiceUnavailableException(
          'Repasse ainda não vinculado; reenviar evento',
        );
      paymentId = settlement.paymentId;
      // Canonical lookup, never accept the status/amount from the webhook body.
      await this.settlements.process(paymentId);
    } else return { received: true, ignored: true };
    await this.prisma.paymentWebhookEvent.upsert({
      where: { id: eventId },
      create: {
        id: eventId,
        type: payload.event,
        paymentId,
        payload: { event: payload.event },
        processedAt: new Date(),
      },
      update: { processedAt: new Date(), paymentId },
    });
    return { received: true };
  }
}
