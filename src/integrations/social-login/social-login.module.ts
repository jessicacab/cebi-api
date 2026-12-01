import { Module } from '@nestjs/common';
import { OAuthSocialLogin } from './oauth-social-login.js';
import { SocialLogin } from './social-login.js';

/** Logging in with Google, Facebook, TikTok and Instagram. (Posting accounts are in integrations/social.) */
@Module({
  providers: [{ provide: SocialLogin, useClass: OAuthSocialLogin }],
  exports: [SocialLogin],
})
export class SocialLoginModule {}
