import { Module } from '@nestjs/common';
import { SocialModule } from '../../integrations/social/social.module.js';
import { AiModule } from '../../integrations/openai/ai.module.js';
import { SupabaseModule } from '../../integrations/supabase/supabase.module.js';
import { NotificationsModule } from '../notifications/notifications.module.js';
import { MessagesModule } from '../messages/messages.module.js';
import { PlansModule } from '../plans/plans.module.js';
import { BusinessApplicationsController, BusinessInvitesController, CreatorApplicationsController } from './campaign-applications.controller.js';
import { CampaignInvitesService } from './campaign-invites.service.js';
import { CampaignApplicationsService } from './campaign-applications.service.js';
import { CampaignSuggestionsService } from './campaign-suggestions.service.js';
import { BusinessDeliverablesController, CreatorDeliverablesController } from './campaign-deliverables.controller.js';
import { CampaignDeliverablesService } from './campaign-deliverables.service.js';
import { AdminCampaignsController, BusinessCampaignsController } from './campaigns.controller.js';
import { CreatorCampaignsController } from './creator-campaigns.controller.js';
import { CreatorCampaignsService } from './creator-campaigns.service.js';
import { CreatorCollabsService } from './creator-collabs.service.js';
import { CampaignsService } from './campaigns.service.js';
import { PiecePostingService } from './piece-posting.service.js';

@Module({
  imports: [SupabaseModule, AiModule, SocialModule, NotificationsModule, MessagesModule, PlansModule],
  controllers: [
    // Before BusinessCampaignsController so /business/campaigns/ongoing is not read as an :id.
    BusinessDeliverablesController,
    BusinessCampaignsController,
    BusinessApplicationsController,
    BusinessInvitesController,
    CreatorApplicationsController,
    CreatorCampaignsController,
    CreatorDeliverablesController,
    AdminCampaignsController,
  ],
  providers: [
    CampaignsService,
    CampaignApplicationsService,
    CampaignInvitesService,
    CampaignDeliverablesService,
    CreatorCampaignsService,
    CreatorCollabsService,
    CampaignSuggestionsService,
    PiecePostingService,
  ],
  exports: [PiecePostingService],
})
export class CampaignsModule {}
