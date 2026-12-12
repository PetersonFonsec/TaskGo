import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { NotificationOutboxService } from '../../notification/notification-outbox.service';
import { OrderExpiredEvent } from './order-expired.event';

@Injectable()
export class OrderExpiredHandler {
  constructor(private readonly outbox: NotificationOutboxService) {}
  handle(
    tx: Prisma.TransactionClient,
    { orderId, previousStatus }: OrderExpiredEvent,
  ) {
    return this.outbox.enqueueOrder(
      tx,
      {
        kind: 'expired',
        waitingFor:
          previousStatus === 'AGUARDANDO_APROVACAO' ? 'PROVIDER' : 'PAYMENT',
      },
      orderId,
    );
  }
}
