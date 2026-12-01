import { Module } from '@nestjs/common';
import { NotificationEvents } from './notification-events.js';
import { NotificationsService } from './notifications.service.js';

/**
 * Saving notifications. Feature modules (campaigns, posting) import this to
 * call NotificationEvents; the routes are in NotificationsRoutesModule so this
 * one depends on nothing and can be imported anywhere without a cycle.
 */
@Module({ providers: [NotificationsService, NotificationEvents], exports: [NotificationsService, NotificationEvents] })
export class NotificationsModule {}
