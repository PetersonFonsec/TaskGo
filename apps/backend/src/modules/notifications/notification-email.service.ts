import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { NotificationService } from '../notification/notification.service';

export type OrderEmail = 'requested' | 'accepted' | 'finished' | 'review';

/** Compatibility adapter for ID-based callers. Content and delivery live in NotificationService. */
@Injectable()
export class NotificationEmailService {
  private readonly logger = new Logger(NotificationEmailService.name);
  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationService,
  ) {}

  async welcome(userId: string) {
    try {
      const user = await this.prisma.user.findUniqueOrThrow({
        where: { id: BigInt(userId) },
        select: { name: true, email: true },
      });
      await this.notifications.notifyWelcome(user, userId);
    } catch {
      this.logger.error('Notification recipient lookup failed (welcome)');
    }
  }

  async order(kind: OrderEmail, orderId: bigint) {
    try {
      const order = await this.prisma.order.findUniqueOrThrow({
        where: { id: orderId },
        select: {
          scheduledFor: true,
          client: { select: { id: true, name: true, email: true } },
          service: {
            select: {
              title: true,
              provider: {
                select: {
                  user: { select: { id: true, name: true, email: true } },
                },
              },
            },
          },
        },
      });
      const details = {
        id: orderId,
        serviceTitle: order.service.title,
        scheduledFor: order.scheduledFor,
      };
      switch (kind) {
        case 'requested':
          return this.notifications.notifyProviderNewOrder(
            order.service.provider.user,
            details,
          );
        case 'accepted':
          return this.notifications.notifyClientOrderAccepted(
            order.client,
            details,
          );
        case 'finished':
          return this.notifications.notifyClientServiceFinished(
            order.client,
            details,
          );
        case 'review':
          return this.notifications.notifyClientReviewRequested(
            order.client,
            details,
          );
      }
    } catch {
      this.logger.error(`Notification recipient lookup failed (${kind})`);
    }
  }
}
