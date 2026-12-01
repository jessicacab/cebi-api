import { Module } from '@nestjs/common';
import { CampaignsModule } from '../campaigns/campaigns.module.js';
import { NotificationsController } from './notifications.controller.js';
import { NotificationsModule } from './notifications.module.js';

/** The /v1/notifications routes (the bell). Separate from NotificationsModule, which CampaignsModule imports. */
@Module({ imports: [NotificationsModule, CampaignsModule], controllers: [NotificationsController] })
export class NotificationsRoutesModule {}
