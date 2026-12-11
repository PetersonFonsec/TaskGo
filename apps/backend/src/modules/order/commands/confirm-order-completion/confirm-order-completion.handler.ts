import {
  confirmationEligibility,
  isPaidForCompletion,
} from '../../policies/confirmation-eligibility.policy';
import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { CommandHandler, ICommandHandler } from '@nestjs/cqrs';
import { OrderStatus, UserType } from '@prisma/client';

import { PrismaService } from '../../../../prisma/prisma.service';
import { PaymentService } from '../../../payments/payment.service';
import { NotificationService } from '../../../notification/notification.service';
import { ConfirmOrderCompletionCommand } from './confirm-order-completion.command';

@CommandHandler(ConfirmOrderCompletionCommand)
export class ConfirmOrderCompletionHandler
  implements ICommandHandler<ConfirmOrderCompletionCommand>
{
  constructor(
    private readonly prisma: PrismaService,
    private readonly paymentService: PaymentService,
    private readonly notifications: NotificationService,
  ) {}

  async execute({ orderId, clientId, payload }: ConfirmOrderCompletionCommand) {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      select: {
        clientId: true,
        client: { select: { id: true, email: true, name: true } },
        status: true,
        providerFinishedAt: true,
        finalPrice: true,
        service: {
          select: {
            title: true,
            provider: {
              select: {
                user: { select: { id: true, email: true, name: true } },
              },
            },
          },
        },
        payment: {
          select: {
            id: true,
            method: true,
            status: true,
            amount: true,
            providerChargeId: true,
            paidAt: true,
            capturedAt: true,
          },
        },
      },
    });

    if (!order)
      throw new NotFoundException(
        `Pedido ${orderId.toString()} não encontrado`,
      );
    if (order.clientId !== clientId)
      throw new ForbiddenException(
        'Apenas o cliente deste pedido pode confirmar a conclusão',
      );
    const openDispute = await this.prisma.orderDispute.findFirst({
      where: { orderId, status: { in: ['OPEN', 'UNDER_REVIEW'] } },
      select: { id: true },
    });
    const eligibility = confirmationEligibility(order, Boolean(openDispute));
    if (!eligibility.canConfirm)
      throw new BadRequestException(eligibility.reason);
    const reconciled = await this.paymentService.reconcilePayment(
      order.payment!.id,
    );
    if (!isPaidForCompletion(reconciled.status))
      throw new BadRequestException('Pagamento não confirmado no gateway');
    const confirmedAt = new Date();

    const response = await this.prisma.$transaction(async (prisma) => {
      await prisma.$queryRaw`SELECT pg_advisory_xact_lock(${order.payment!.id})::text`;
      const currentPayment = await prisma.payment.findUniqueOrThrow({
        where: { id: order.payment!.id },
      });
      await prisma.$queryRaw`SELECT id FROM pedidos WHERE id = ${orderId} FOR UPDATE`;
      const dispute = await prisma.orderDispute.findFirst({
        where: { orderId, status: { in: ['OPEN', 'UNDER_REVIEW'] } },
      });
      const currentOrder = await prisma.order.findUniqueOrThrow({
        where: { id: orderId },
      });
      if (currentOrder.clientId !== clientId) throw new ForbiddenException();
      const currentEligibility = confirmationEligibility(
        { ...currentOrder, payment: currentPayment },
        Boolean(dispute),
      );
      if (!currentEligibility.canConfirm)
        throw new BadRequestException(currentEligibility.reason);
      const changed = await prisma.order.updateMany({
        where: {
          id: orderId,
          clientId,
          status: OrderStatus.AGUARDANDO_CONFIRMACAO_CLIENTE,
        },
        data: { clientConfirmedAt: confirmedAt, status: OrderStatus.CONCLUIDO },
      });
      if (changed.count !== 1)
        throw new BadRequestException('Este pedido já foi confirmado');

      const payment = await this.paymentService.confirmCompletion(
        prisma,
        currentPayment,
      );

      await prisma.orderCompletion.upsert({
        where: { orderId },
        create: {
          orderId,
          confirmedByClientAt: confirmedAt,
          clientNotes: payload.clientNotes?.trim() || null,
        },
        update: {
          confirmedByClientAt: confirmedAt,
          clientNotes: payload.clientNotes?.trim() || null,
        },
      });
      await prisma.orderTimeline.createMany({
        data: [
          {
            orderId,
            event: 'CLIENT_CONFIRMED',
            description: 'Cliente confirmou a conclusão do serviço.',
            createdBy: UserType.CLIENTE,
            createdAt: confirmedAt,
          },
          {
            orderId,
            event: 'PAYMENT_CAPTURED',
            description: 'Pagamento capturado com sucesso.',
            createdBy: UserType.CLIENTE,
            createdAt: payment.paidAt!,
          },
        ],
      });
      return payment;
    });

    await this.notifications.notifyProviderOrderConfirmed(
      order.service.provider.user,
      orderId,
    );
    await this.notifications.notifyClientReviewRequested(order.client, {
      id: orderId,
      serviceTitle: order.service.title,
    });
    return {
      id: orderId.toString(),
      status: OrderStatus.CONCLUIDO,
      clientConfirmedAt: confirmedAt,
      payment: response,
      message: 'Serviço confirmado com sucesso.',
    };
  }
}
