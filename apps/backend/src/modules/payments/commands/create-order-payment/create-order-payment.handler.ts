import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import { gatewayPaymentStatus, paidStatuses } from '../../payment-state';
import { ConfigService } from '@nestjs/config';
import { CommandHandler, ICommandHandler } from '@nestjs/cqrs';
import {
  OrderStatus,
  PaymentMethod,
  PaymentStatus,
  Prisma,
  UserType,
} from '@prisma/client';

import { PrismaService } from '../../../../prisma/prisma.service';
import { NotificationService } from '../../../notification/notification.service';
import { toPaymentResponse } from '../../mappers/payment-response.mapper';
import { PaymentGateway, PixDestination } from '../../payment-gateway';
import { resolvePlatformFeePct } from '../../platform-fee';
import { SettlementStrategies } from '../../settlement/settlement-strategies';
import { CreateOrderPaymentCommand } from './create-order-payment.command';

@CommandHandler(CreateOrderPaymentCommand)
export class CreateOrderPaymentHandler
  implements ICommandHandler<CreateOrderPaymentCommand>
{
  constructor(
    private readonly prisma: PrismaService,
    private readonly gateway: PaymentGateway,
    private readonly configService: ConfigService,
    private readonly strategies: SettlementStrategies,
    private readonly notifications: NotificationService,
  ) {}

  async execute({ orderId, clientId, payload }: CreateOrderPaymentCommand) {
    this.validateMethod(payload);
    const order = await this.findPayableOrder(orderId, clientId);

    if (order.payment && order.payment.status !== PaymentStatus.CREATED) {
      if (order.payment.provider !== this.gateway.provider)
        throw new ConflictException(
          'Pagamento legado requer conciliação com o provedor original',
        );
      if (order.payment.method !== payload.method)
        throw new ConflictException(
          'Troca de método exige conciliação da cobrança anterior',
        );
      if (
        order.payment.pixExpiresAt &&
        order.payment.pixExpiresAt <= new Date() &&
        !paidStatuses.includes(order.payment.status)
      )
        throw new ConflictException(
          'PIX expirado. Solicite conciliação antes de gerar nova cobrança',
        );
      return toPaymentResponse(order.payment);
    }

    const feePct = await this.resolveFeePercentage(order.service);
    const amount = Number(order.finalPrice ?? order.service.basePrice);
    const amountCents = Math.round(amount * 100);
    const platformAmountCents = Math.round(amountCents * feePct);
    const providerAmountCents = amountCents - platformAmountCents;
    if (!Number.isSafeInteger(amountCents) || amountCents <= 0)
      throw new BadRequestException('Valor do pedido inválido');
    const settlement = this.strategies.active();
    const profile = order.service.provider.payoutProfile!;
    const destination = {
      key: profile.pixKey!,
      type: profile.pixKeyType!,
    } as PixDestination;
    const gatewayInput = settlement.prepare(
      {
        idempotencyKey: randomUUID(),
        orderId,
        amountCents,
        platformAmountCents,
        providerAmountCents,
        customer: {
          name: order.client.name,
          email: order.client.email,
          cpf: order.client.cpf,
        },
      },
      destination,
    );
    // Persist an immutable request and key before the first network call. Concurrent
    // retries only reconcile this request. A network timeout must never create a second charge.
    const attempt = await this.prisma.$transaction(async (tx) => {
      if (order.payment)
        await tx.$queryRaw`SELECT pg_advisory_xact_lock(${order.payment.id})::text`;
      const currentPayment = await tx.payment.findUnique({
        where: { orderId },
      });
      if (currentPayment && currentPayment.status !== PaymentStatus.CREATED)
        throw new ConflictException(
          'Pagamento já iniciado; consulte seu estado',
        );
      const current = await tx.order.findUniqueOrThrow({
        where: { id: orderId },
      });
      if (
        ![OrderStatus.AGENDADO, OrderStatus.AGUARDANDO_PAGAMENTO].includes(
          current.status as any,
        )
      )
        throw new ConflictException('Pedido não disponível para pagamento');
      return tx.paymentAttempt.upsert({
        where: { orderId },
        create: {
          orderId,
          provider: this.gateway.provider,
          method: payload.method,
          idempotencyKey: gatewayInput.idempotencyKey,
          request: JSON.parse(
            JSON.stringify({
              ...gatewayInput,
              orderId: orderId.toString(),
              settlementStrategy: settlement.code,
              destination,
            }),
          ),
        },
        update: {},
      });
    });
    if (
      attempt.provider !== this.gateway.provider ||
      attempt.method !== payload.method
    )
      throw new ConflictException(
        'Tentativa de outro provedor ou método requer conciliação',
      );
    const stored = attempt.request as any;
    this.strategies.resolve(stored.settlementStrategy);
    const input = {
      ...stored,
      orderId,
      idempotencyKey: attempt.idempotencyKey,
    };
    // Atomic durable claim survives crashes and serializes creation across replicas.
    const claim = await this.prisma.paymentAttempt.updateMany({
      where: { orderId, provider: this.gateway.provider, submittedAt: null },
      data: { submittedAt: new Date() },
    });
    const gateway =
      claim.count === 1
        ? await this.gateway.createPixPayment(input)
        : await this.gateway.findPixPayment(input);
    if (!gateway)
      throw new ConflictException(
        'Tentativa pendente de conciliação. Não crie outra cobrança',
      );
    if (!gateway.chargeId || !gateway.orderId)
      throw new ConflictException(
        'Resposta incompleta; pagamento pendente de conciliação',
      );
    const now = new Date();
    const status = gatewayPaymentStatus(gateway.status);

    let scheduled = false;
    const payment = await this.prisma.$transaction(async (tx) => {
      if (order.payment)
        await tx.$queryRaw`SELECT pg_advisory_xact_lock(${order.payment.id})::text`;
      const existing = await tx.payment.findUnique({ where: { orderId } });
      if (existing && existing.status !== PaymentStatus.CREATED)
        return existing;
      const data = {
        provider: this.gateway.provider,
        settlementStrategy: stored.settlementStrategy,
        settlementDestination: stored.destination,
        method: payload.method,
        status,
        amount: stored.amountCents / 100,
        feePct: stored.platformAmountCents / stored.amountCents,
        platformAmount: stored.platformAmountCents / 100,
        providerAmount: stored.providerAmountCents / 100,
        providerOrderId: gateway.orderId,
        providerChargeId: gateway.chargeId,
        pixQrCode: gateway.qrCode,
        pixQrCodeBase64: gateway.qrCodeBase64,
        pixExpiresAt: gateway.expiresAt,
        authorizedAt: status === PaymentStatus.AUTORIZADO ? now : null,
        paidAt: paidStatuses.includes(status) ? now : null,
        capturedAt: paidStatuses.includes(status) ? now : null,
        failureReason: null,
        rawProviderResponse: gateway.raw as Prisma.InputJsonValue,
      };
      const saved = await tx.payment.upsert({
        where: { orderId },
        create: { orderId, ...data },
        update: data,
      });
      if (status === PaymentStatus.AUTORIZADO) {
        await tx.orderTimeline.create({
          data: {
            orderId,
            event: 'PAYMENT_AUTHORIZED',
            description: 'Pagamento autorizado.',
            createdBy: UserType.CLIENTE,
            createdAt: now,
          },
        });
      }
      if (paidStatuses.includes(status)) {
        const changed = await tx.order.updateMany({
          where: { id: orderId, status: OrderStatus.AGUARDANDO_PAGAMENTO },
          data: { status: OrderStatus.AGENDADO },
        });
        scheduled = changed.count === 1;
      }
      return saved;
    });
    if (scheduled) {
      const summary = {
        id: orderId,
        serviceTitle: order.service.title,
        scheduledFor: order.scheduledFor,
      };
      void this.notifications.notifyClientPaymentConfirmed(
        order.client,
        summary,
      );
      const provider = order.service.provider.user;
      if (provider)
        void this.notifications.notifyProviderBookingConfirmed(
          provider,
          summary,
        );
    }
    return toPaymentResponse(payment);
  }

  private validateMethod(payload: CreateOrderPaymentCommand['payload']) {
    if (payload.method !== PaymentMethod.PIX || payload.card) {
      throw new BadRequestException(
        'Somente PIX está disponível; não envie dados de cartão',
      );
    }
  }

  private async findPayableOrder(orderId: bigint, clientId: bigint) {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      select: {
        clientId: true,
        status: true,
        finalPrice: true,
        scheduledFor: true,
        client: { select: { id: true, name: true, email: true, cpf: true } },
        payment: true,
        service: {
          select: {
            title: true,
            basePrice: true,
            platformFeePct: true,
            category: true,
            provider: {
              select: {
                payoutProfile: true,
                user: { select: { id: true, name: true, email: true } },
              },
            },
          },
        },
      },
    });
    if (!order) throw new NotFoundException('Pedido não encontrado');
    if (order.clientId !== clientId) {
      throw new ForbiddenException(
        'Apenas o cliente deste pedido pode iniciar o pagamento',
      );
    }
    const payableStatuses: OrderStatus[] = [
      OrderStatus.AGENDADO,
      OrderStatus.AGUARDANDO_PAGAMENTO,
    ];
    if (!payableStatuses.includes(order.status)) {
      throw new BadRequestException(
        'Este pedido não está disponível para pagamento',
      );
    }
    if (
      !order.service.provider.payoutProfile?.pixKey ||
      !order.service.provider.payoutProfile.pixKeyType
    ) {
      throw new BadRequestException(
        'Prestador ainda não está habilitado para receber pagamentos',
      );
    }
    return order;
  }

  private resolveFeePercentage(service: {
    category: string;
    platformFeePct: Prisma.Decimal | null;
  }) {
    return resolvePlatformFeePct(
      this.prisma,
      service,
      this.configService.getOrThrow<number>('payment.defaultPlatformFeePct'),
    );
  }

  private isReusable(status: PaymentStatus) {
    const reusable: PaymentStatus[] = [
      PaymentStatus.PENDENTE,
      PaymentStatus.AUTORIZADO,
      PaymentStatus.PAGO,
    ];
    return reusable.includes(status);
  }
}
