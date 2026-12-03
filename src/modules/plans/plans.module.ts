import { Module } from '@nestjs/common';
import { RevenueCatModule } from '../../integrations/revenuecat/revenuecat.module.js';
import { AiCredits } from './ai-credits.service.js';
import { AdminPlansController, MyPlanController, RevenueCatWebhookController } from './plans.controller.js';
import { PlansService } from './plans.service.js';

/** Free and Pro plans and AI credits (cebi-payments skill, "Subscription plans"). Feature modules import it for `AiCredits`. */
@Module({
  imports: [RevenueCatModule],
  controllers: [MyPlanController, AdminPlansController, RevenueCatWebhookController],
  providers: [AiCredits, PlansService],
  exports: [AiCredits],
})
export class PlansModule {}
