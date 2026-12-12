import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { CommandHandler, ICommandHandler } from '@nestjs/cqrs';
import { OrderStatus } from '@prisma/client';

import { PrismaService } from '../../../../prisma/prisma.service';
import { NotificationOutboxService } from '../../../notification/notification-outbox.service';
import { ConfirmOrderByProviderCommand } from './confirm-order-by-provider.command';

@CommandHandler(ConfirmOrderByProviderCommand)
export class ConfirmOrderByProviderHandler
  implements ICommandHandler<ConfirmOrderByProviderCommand>
{
  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationOutboxService,
  ) {}

  async execute({ orderId, providerId }: ConfirmOrderByProviderCommand) {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: {
        service: { include: { provider: true } },
        client: { select: { id: true, email: true, name: true } },
      },
    });
    if (!order) throw new NotFoundException('Order not found');
    if (!order.service || order.service.providerId !== providerId) {
      throw new ForbiddenException(
        'Provider not allowed to confirm this order',
      );
    }
    if (order.service.provider.status !== 'APPROVED')
      throw new ForbiddenException(
        'Sua conta de prestador ainda não foi aprovada para aceitar pedidos.',
      );
    if (order.status !== OrderStatus.AGUARDANDO_APROVACAO) {
      throw new BadRequestException(
        'Only AGUARDANDO_APROVACAO orders can be confirmed',
      );
    }
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.order.update({
        where: { id: orderId, status: OrderStatus.AGUARDANDO_APROVACAO },
        data: {
          status: OrderStatus.AGUARDANDO_PAGAMENTO,
          orderTimeline: {
            create: {
              event: 'ACCEPTED',
              createdBy: 'PRESTADOR',
              createdAt: new Date(),
            },
          },
        },
      });

      await this.notifications.enqueueOrder(tx, 'accepted', orderId);
      return updated;
    });
  }
}
