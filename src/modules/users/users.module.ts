import { Module } from '@nestjs/common';
import { SupabaseModule } from '../../integrations/supabase/supabase.module.js';
import { SocialModule } from '../../integrations/social/social.module.js';
import { BusinessProfileController } from './business-profile.controller.js';
import { BusinessProfileService } from './business-profile.service.js';
import { ConnectReturnController } from './connect-return.controller.js';
import { CreatorAccountsService } from './creator-accounts.service.js';
import { CreatorProfileController } from './creator-profile.controller.js';
import { CreatorProfileService } from './creator-profile.service.js';
import { AdminUsersController, UsersController } from './users.controller.js';
import { UsersService } from './users.service.js';

@Module({
  imports: [SupabaseModule, SocialModule],
  controllers: [UsersController, BusinessProfileController, CreatorProfileController, ConnectReturnController, AdminUsersController],
  providers: [UsersService, BusinessProfileService, CreatorProfileService, CreatorAccountsService],
  exports: [UsersService],
})
export class UsersModule {}
