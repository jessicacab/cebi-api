import { Module } from '@nestjs/common';
import { CampaignsModule } from '../campaigns/campaigns.module.js';
import { FeedController } from './feed.controller.js';
import { FeedService } from './feed.service.js';

/** The Watch screen. */
@Module({ imports: [CampaignsModule], controllers: [FeedController], providers: [FeedService] })
export class FeedModule {}
