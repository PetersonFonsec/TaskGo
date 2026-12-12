import { Logger } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { NotificationService } from './notification.service';

import { EventsHandler, IEventHandler } from '@nestjs/cqrs';
import { UserCreatedEvent } from '../user/events/user-created.event';

@EventsHandler(UserCreatedEvent)
export class WelcomeEmailHandler implements IEventHandler<UserCreatedEvent> {
  private readonly logger = new Logger(WelcomeEmailHandler.name);
  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationService,
  ) {}

  async handle({ user }: UserCreatedEvent) {
    const userId = user.id!;
    try {
      const recipient = await this.prisma.user.findUniqueOrThrow({
        where: { id: BigInt(userId) },
        select: { name: true, email: true },
      });
      await this.notifications.notifyWelcome(recipient, userId);
    } catch {
      this.logger.error('Notification recipient lookup failed (welcome)');
    }
  }
}
