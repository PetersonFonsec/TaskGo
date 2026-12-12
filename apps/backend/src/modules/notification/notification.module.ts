import { WelcomeEmailHandler } from './welcome-email.handler';
import { NotificationOutboxService } from './notification-outbox.service';
import { Module } from '@nestjs/common';

import { PushModule } from '../push/push.module';
import { EmailModule } from './email.module';
import { NotificationService } from './notification.service';
import { InAppNotificationService } from './in-app-notification.service';
import { NotificationsController } from './notifications.controller';

@Module({
  imports: [EmailModule, PushModule],
  controllers: [NotificationsController],
  providers: [
    WelcomeEmailHandler,
    NotificationService,
    InAppNotificationService,
    NotificationOutboxService,
  ],
  exports: [NotificationService, NotificationOutboxService],
})
export class NotificationModule {}
