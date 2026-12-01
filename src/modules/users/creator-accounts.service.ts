import { HttpStatus, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { isAppLink } from '../../common/app-link.js';
import { apiError } from '../../common/errors.js';
import type { Env } from '../../config/env.js';
import type { SocialPlatform, User } from '../../generated/prisma/client.js';
import { SocialLinks, type LinkedAccount } from '../../integrations/social/social-links.js';
import { PrismaService } from '../../prisma/prisma.service.js';

/** Follower counts are read from the provider at most this often (they update daily). */
const STATS_MAX_AGE_MS = 12 * 60 * 60 * 1000;

const handleOf = (a: LinkedAccount) => {
  if (!a.username) return a.displayName;
  return a.platform === 'FACEBOOK' ? (a.displayName ?? a.username) : `@${a.username}`;
};

/**
 * Creators' real social accounts, connected through Zernio or bundle.social
 * (one team per creator). Cebi stores the handle and follower count the
 * platform reports; nothing here is typed by the creator.
 */
@Injectable()
export class CreatorAccountsService {
  private readonly logger = new Logger('CreatorAccounts');

  constructor(
    private readonly prisma: PrismaService,
    private readonly links: SocialLinks,
    private readonly config: ConfigService<Env, true>,
  ) {}

  /** False when this server has no bundle.social key. */
  get enabled() {
    return this.links.enabled;
  }

  private async profileOf(creator: User) {
    const profile = await this.prisma.creatorProfile.findUnique({ where: { userId: creator.id } });
    if (!profile) throw new NotFoundException('Finish setting up your creator profile first.');
    return profile;
  }

  /** The creator's team at the current provider, or null when they have none there (or it's at the other provider). */
  teamOf(profile: { socialTeamId: string | null; socialProvider: string | null }) {
    return profile.socialTeamId && profile.socialProvider === this.links.provider ? profile.socialTeamId : null;
  }

  /** True for links back into the app only (cebi://, or Expo Go in development). */
  isAppLink(url: string) {
    return isAppLink(url, this.config.get('CONNECT_REDIRECT_SCHEMES', { infer: true }));
  }

  /**
   * Starts connecting: the page where the creator signs in on the platform.
   * Zernio returns straight to the app link; bundle.social only returns to
   * web addresses, so it goes through this API's /v1/connect/return page
   * (`apiBase`), which sends the browser on to the app.
   */
  async connect(creator: User, platform: SocialPlatform, appLink: string, apiBase: string) {
    if (!this.links.enabled) throw apiError(HttpStatus.SERVICE_UNAVAILABLE, 'CONNECT_NOT_CONFIGURED', 'Connecting accounts is not set up yet.');
    if (!this.isAppLink(appLink)) throw apiError(HttpStatus.BAD_REQUEST, 'INVALID_REDIRECT', 'redirectUrl must be a link back into the Cebi app.');
    const profile = await this.profileOf(creator);
    if (profile.socialTeamId && !this.teamOf(profile)) {
      // Their accounts are at the other provider: start over here.
      await this.prisma.$transaction([
        this.prisma.creatorSocialAccount.deleteMany({ where: { userId: creator.id } }),
        this.prisma.creatorProfile.update({ where: { userId: creator.id }, data: { socialTeamId: null, socialProvider: null } }),
      ]);
    }
    let teamId = this.teamOf(profile);
    if (!teamId) {
      teamId = await this.links.createTeam(creator.id);
      // Two taps at once could both make a team: keep whichever was saved first.
      const saved = await this.prisma.creatorProfile.updateMany({
        where: { userId: creator.id, socialTeamId: null },
        data: { socialTeamId: teamId, socialProvider: this.links.provider },
      });
      if (!saved.count) teamId = (await this.profileOf(creator)).socialTeamId!;
    }
    const returnUrl = `${apiBase}/v1/connect/return?${new URLSearchParams({ to: appLink })}`;
    return { authUrl: await this.links.connectUrl(teamId, platform, { appLink, returnUrl }, creator.name) };
  }

  /**
   * After the sign-in (or when the creator closes the browser): asks the
   * provider which account is now in the creator's team and saves it.
   * The app's word is never trusted; the team decides.
   */
  async sync(creator: User, platform: SocialPlatform) {
    const profile = await this.profileOf(creator);
    const teamId = this.teamOf(profile);
    if (!teamId) throw apiError(HttpStatus.CONFLICT, 'NOT_CONNECTED', `Connect ${platform.toLowerCase()} first.`);
    // The newest healthy one: Zernio can hold several accounts per platform.
    const account = (await this.links.accounts(teamId)).filter((a) => a.platform === platform && a.healthy).at(-1);
    if (!account) throw apiError(HttpStatus.CONFLICT, 'NOT_CONNECTED', "That account didn't connect. Please try again.");

    const saved = await this.prisma.creatorSocialAccount.findUnique({ where: { userId_platform: { userId: creator.id, platform } } });
    const now = new Date();
    const data = {
      providerAccountId: account.id,
      handle: handleOf(account),
      profileUrl: account.profileUrl,
      followers: account.followers,
      needsReconnection: false,
      statsUpdatedAt: now,
    };
    await this.prisma.$transaction([
      this.prisma.creatorSocialAccount.upsert({
        where: { userId_platform: { userId: creator.id, platform } },
        create: { userId: creator.id, platform, ...data, connectedAt: now },
        update: { ...data, ...(saved?.providerAccountId !== account.id && { connectedAt: now }) },
      }),
      // Connecting a platform means they post there, so its campaigns show up.
      ...(profile.platforms.includes(platform)
        ? []
        : [this.prisma.creatorProfile.update({ where: { userId: creator.id }, data: { platforms: [...profile.platforms, platform] } })]),
    ]);
  }

  async disconnect(creator: User, platform: SocialPlatform) {
    const profile = await this.profileOf(creator);
    const saved = await this.prisma.creatorSocialAccount.findUnique({ where: { userId_platform: { userId: creator.id, platform } } });
    if (!saved) throw new NotFoundException('That account is not connected.');
    const teamId = this.teamOf(profile);
    // At the other provider there is nothing to remove from here: forget it locally.
    if (teamId) await this.links.disconnect(teamId, platform);
    await this.prisma.creatorSocialAccount.delete({ where: { userId_platform: { userId: creator.id, platform } } });
  }

  /**
   * Fresh follower counts for the profile screen, at most twice a day. Never
   * fails the screen: when the provider can't be reached, the saved numbers stay.
   */
  async refreshIfStale(creatorId: string, profile: { socialTeamId: string | null; socialProvider: string | null }) {
    if (!profile.socialTeamId || !this.links.enabled) return;
    const teamId = this.teamOf(profile);
    if (!teamId) {
      // Connected through the other provider: they need to connect again here.
      await this.prisma.creatorSocialAccount.updateMany({ where: { userId: creatorId, needsReconnection: false }, data: { needsReconnection: true } });
      return;
    }
    const rows = await this.prisma.creatorSocialAccount.findMany({ where: { userId: creatorId } });
    if (!rows.some((r) => Date.now() - r.statsUpdatedAt.getTime() > STATS_MAX_AGE_MS)) return;
    try {
      const accounts = await this.links.accounts(teamId);
      const now = new Date();
      await this.prisma.$transaction(
        rows.map((row) => {
          const a = accounts.find((x) => x.id === row.providerAccountId);
          return this.prisma.creatorSocialAccount.update({
            where: { userId_platform: { userId: creatorId, platform: row.platform } },
            data: a
              ? { handle: handleOf(a) ?? row.handle, profileUrl: a.profileUrl ?? row.profileUrl, followers: a.followers ?? row.followers, needsReconnection: !a.healthy, statsUpdatedAt: now }
              : { needsReconnection: true, statsUpdatedAt: now },
          });
        }),
      );
    } catch (e) {
      this.logger.warn(`Couldn't refresh stats for ${creatorId}: ${(e as Error).message}`);
    }
  }
}
