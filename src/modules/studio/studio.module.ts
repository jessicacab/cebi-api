import { Module } from '@nestjs/common';
import { MediaModule } from '../../integrations/media/media.module.js';
import { AiModule } from '../../integrations/openai/ai.module.js';
import { SupabaseModule } from '../../integrations/supabase/supabase.module.js';
import { PlansModule } from '../plans/plans.module.js';
import { CreatorStudioController, EnhanceController } from './studio.controller.js';
import { StudioMotionService } from './studio-motion.service.js';
import { StudioProjectsController } from './studio-projects.controller.js';
import { StudioProjectsService } from './studio-projects.service.js';
import { StudioVideoService } from './studio-video.service.js';
import { StudioService } from './studio.service.js';

/** Cebi Studio: AI plans, captions, photo Enhance, video and My projects (see the cebi-studio skill). */
@Module({
  imports: [AiModule, SupabaseModule, MediaModule, PlansModule],
  controllers: [CreatorStudioController, EnhanceController, StudioProjectsController],
  providers: [StudioService, StudioVideoService, StudioMotionService, StudioProjectsService],
})
export class StudioModule {}
