import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../../config/env.js';
import { BundleSocialLinks } from './bundle-social.js';
import { SocialLinks } from './social-links.js';
import { ZernioSocialLinks } from './zernio.js';

/** Creators' connected social accounts and posting: Zernio or bundle.social, picked by SOCIAL_PROVIDER. */
@Module({
  providers: [
    {
      provide: SocialLinks,
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) =>
        config.get('SOCIAL_PROVIDER', { infer: true }) === 'bundle' ? new BundleSocialLinks(config) : new ZernioSocialLinks(config),
    },
  ],
  exports: [SocialLinks],
})
export class SocialModule {}
