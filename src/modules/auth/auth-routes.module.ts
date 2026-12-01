import { Module } from '@nestjs/common';
import { ThrottlerModule } from '@nestjs/throttler';
import { SocialLoginModule } from '../../integrations/social-login/social-login.module.js';
import { SupabaseModule } from '../../integrations/supabase/supabase.module.js';
import { UsersModule } from '../users/users.module.js';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { LoginMethodsController, SocialLoginController } from './social-login.controller.js';
import { SocialLoginService } from './social-login.service.js';

/**
 * The /v1/auth endpoints. (src/auth holds the guards that check tokens on
 * every request; this module is where the app gets those tokens.)
 */
@Module({
  imports: [
    // In-memory counters. Move to a shared store (Redis) when running more
    // than one API instance, or each instance counts separately.
    ThrottlerModule.forRoot([{ name: 'default', ttl: 60_000, limit: 20 }]),
    SupabaseModule,
    SocialLoginModule,
    UsersModule,
  ],
  controllers: [AuthController, SocialLoginController, LoginMethodsController],
  providers: [AuthService, SocialLoginService],
})
export class AuthRoutesModule {}
