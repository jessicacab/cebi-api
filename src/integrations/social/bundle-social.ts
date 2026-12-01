import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { apiError } from '../../common/errors.js';
import type { Env } from '../../config/env.js';
import type { SocialPlatform } from '../../generated/prisma/client.js';
import { SocialLinks, type PostRequest, type PostState, type TiktokPrivacy, type TiktokSettings } from './social-links.js';

/**
 * The platform part of a post. Paid campaigns always carry the platform's
 * own disclosure: TikTok branded content, Instagram "Paid partnership" with
 * the business as sponsor, YouTube paid product placement.
 */
export const platformData = (r: PostRequest): Record<string, unknown> => {
  const video = r.format === 'VIDEO';
  const media = { uploadIds: [r.uploadId] };
  switch (r.platform) {
    case 'TIKTOK':
      return {
        type: video ? 'VIDEO' : 'IMAGE',
        text: r.caption,
        ...media,
        ...(!video && { title: r.title.slice(0, 90) }),
        privacy: r.tiktok?.privacy ?? 'PUBLIC_TO_EVERYONE',
        isBrandContent: true,
        disableComments: !(r.tiktok?.allowComments ?? true),
        disableDuet: !(r.tiktok?.allowDuet ?? true),
        disableStitch: !(r.tiktok?.allowStitch ?? true),
        isAiGenerated: r.ai,
      };
    case 'INSTAGRAM':
      return {
        type: video ? 'REEL' : 'POST',
        text: r.caption,
        ...media,
        shareToFeed: true,
        isPaidPartnership: true,
        ...(r.sponsorInstagram && { brandedContentSponsors: [r.sponsorInstagram.replace(/^@+/, '')] }),
        isAiGenerated: r.ai,
      };
    case 'YOUTUBE':
      return {
        type: 'SHORT',
        text: r.title.slice(0, 100),
        description: r.caption,
        ...media,
        privacy: 'PUBLIC',
        madeForKids: false,
        hasPaidProductPlacement: true,
        containsSyntheticMedia: r.ai,
      };
    case 'FACEBOOK':
      return { type: video ? 'REEL' : 'POST', text: r.caption, ...media };
  }
};

type BundlePost = {
  id?: string;
  status?: string;
  postDate?: string;
  error?: string | null;
  errors?: Record<string, string | null>;
  externalData?: Record<string, { permalink?: string | null } | null>;
};

/** bundle.social's post status for one platform, in Cebi's words. */
export const postStateOf = (post: BundlePost, platform: SocialPlatform, now = new Date()): PostState => {
  const permalink = post.externalData?.[platform]?.permalink ?? null;
  const error = post.errors?.[platform] ?? post.error ?? null;
  switch (post.status) {
    case 'POSTED':
      return { status: 'POSTED', permalink, error: null };
    case 'ERROR':
      return { status: 'FAILED', permalink: null, error: error ?? 'The platform refused the post.' };
    case 'DELETED':
      return { status: 'FAILED', permalink: null, error: 'The post was removed before it went out.' };
    case 'DRAFT':
      return { status: 'FAILED', permalink: null, error: 'It was saved as a draft instead of posting.' };
    case 'SCHEDULED':
      return { status: post.postDate && new Date(post.postDate) > now ? 'SCHEDULED' : 'PUBLISHING', permalink: null, error: null };
    default:
      // PROCESSING, REVIEW, RETRYING
      return { status: 'PUBLISHING', permalink: null, error: null };
  }
};

const PLATFORMS: SocialPlatform[] = ['TIKTOK', 'INSTAGRAM', 'FACEBOOK', 'YOUTUBE'];

type BundleAccount = {
  id: string;
  type: string;
  username?: string | null;
  displayName?: string | null;
  externalId?: string | null;
  deleteOn?: string | null;
  deletedAt?: string | null;
};

/** Where each platform shows a profile, from the username bundle.social gives. */
const profileUrlOf = (platform: SocialPlatform, a: BundleAccount) => {
  const u = a.username?.replace(/^@+/, '');
  if (platform === 'TIKTOK' && u) return `https://www.tiktok.com/@${u}`;
  if (platform === 'INSTAGRAM' && u) return `https://www.instagram.com/${u}`;
  if (platform === 'YOUTUBE' && u) return `https://www.youtube.com/@${u}`;
  if (platform === 'FACEBOOK' && a.externalId) return `https://www.facebook.com/${a.externalId}`;
  return null;
};

const unavailable = () => apiError(HttpStatus.BAD_GATEWAY, 'CONNECT_UNAVAILABLE', "Couldn't reach the connection service. Please try again.");

/** bundle.social (https://api.bundle.social/api/v1). One team per creator; Cebi keeps the team id. */
@Injectable()
export class BundleSocialLinks extends SocialLinks {
  readonly provider = 'bundle' as const;
  readonly labels = { instagramPaidPartnership: true, youtubePaidPromotion: true };
  private readonly logger = new Logger('BundleSocial');

  constructor(private readonly config: ConfigService<Env, true>) {
    super();
  }

  get enabled() {
    return !!this.config.get('BUNDLE_SOCIAL_API_KEY', { infer: true });
  }

  private async call<T>(method: string, path: string, body?: unknown, okStatuses: number[] = []): Promise<{ status: number; data: T }> {
    const key = this.config.get('BUNDLE_SOCIAL_API_KEY', { infer: true });
    if (!key) throw apiError(HttpStatus.SERVICE_UNAVAILABLE, 'CONNECT_NOT_CONFIGURED', 'Connecting accounts is not set up yet.');
    let res: Response;
    try {
      res = await fetch(`${this.config.get('BUNDLE_SOCIAL_API_URL', { infer: true })}${path}`, {
        method,
        headers: { 'x-api-key': key, ...(body !== undefined && { 'Content-Type': 'application/json' }) },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(15_000),
      });
    } catch (e) {
      this.logger.warn(`${method} ${path} failed: ${(e as Error).message}`);
      throw unavailable();
    }
    const data = (await res.json().catch(() => ({}))) as T;
    if (!res.ok && !okStatuses.includes(res.status)) {
      // Never log the key; the provider's own error text is enough to debug.
      this.logger.warn(`${method} ${path} answered ${res.status}: ${JSON.stringify(data).slice(0, 300)}`);
      throw unavailable();
    }
    return { status: res.status, data };
  }

  async createTeam(creatorId: string) {
    const { data } = await this.call<{ id?: string }>('POST', '/api/v1/team/', { name: `cebi-creator-${creatorId}` });
    if (!data.id) throw unavailable();
    return data.id;
  }

  async connectUrl(teamId: string, platform: SocialPlatform, back: { appLink: string; returnUrl: string }, creatorName: string | null) {
    // bundle.social only returns to web addresses: our return page forwards to the app.
    const returnUrl = back.returnUrl;
    // bundle.social's hosted page: it handles each platform's sign-in, and
    // picking the Page on Facebook, then sends the browser back to returnUrl.
    const { data } = await this.call<{ url?: string }>('POST', '/api/v1/social-account/create-portal-link', {
      teamId,
      redirectUrl: returnUrl,
      socialAccountTypes: [platform],
      ...(platform === 'INSTAGRAM' && { instagramConnectionMethod: 'INSTAGRAM' }),
      goBackButtonText: 'Back to Cebi',
      ...(creatorName && { userName: creatorName }),
      expiresIn: 30,
    });
    if (!data.url) throw unavailable();
    return data.url;
  }

  private analyticsOffLogged = false;

  /** Latest follower count; null on plans without analytics, or before the first daily read. */
  private async followers(teamId: string, platform: SocialPlatform): Promise<number | null> {
    try {
      const { status, data } = await this.call<{ items?: { followers?: number | null; createdAt?: string }[] }>(
        'GET',
        `/api/v1/analytics/social-account?${new URLSearchParams({ teamId, platformType: platform })}`,
        undefined,
        [403],
      );
      if (status === 403) {
        // The free plan has no analytics: say it once, plainly, instead of a warning on every refresh.
        if (!this.analyticsOffLogged) this.logger.warn('Follower counts need bundle.social Pro: analytics is off on this plan.');
        this.analyticsOffLogged = true;
        return null;
      }
      const latest = [...(data.items ?? [])]
        .filter((i) => typeof i.followers === 'number')
        .sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? ''))[0];
      return latest?.followers ?? null;
    } catch {
      return null;
    }
  }

  async accounts(teamId: string) {
    const { data } = await this.call<{ socialAccounts?: BundleAccount[] }>('GET', `/api/v1/team/${encodeURIComponent(teamId)}`);
    const found = (data.socialAccounts ?? []).filter((a) => PLATFORMS.includes(a.type as SocialPlatform) && !a.deletedAt);
    return Promise.all(
      found.map(async (a) => {
        const platform = a.type as SocialPlatform;
        return {
          id: a.id,
          platform,
          username: a.username?.replace(/^@+/, '') || null,
          displayName: a.displayName ?? null,
          profileUrl: profileUrlOf(platform, a),
          followers: await this.followers(teamId, platform),
          // bundle.social sets deleteOn when the platform cut access.
          healthy: !a.deleteOn,
        };
      }),
    );
  }

  async disconnect(teamId: string, platform: SocialPlatform) {
    await this.call('DELETE', '/api/v1/social-account/disconnect', { type: platform, teamId }, [404]);
  }

  async uploadFromUrl(teamId: string, url: string) {
    const { data } = await this.call<{ id?: string }>('POST', '/api/v1/upload/from-url', { teamId, url });
    if (!data.id) throw unavailable();
    return data.id;
  }

  async createPost(r: PostRequest) {
    const { data } = await this.call<BundlePost>('POST', '/api/v1/post/', {
      teamId: r.teamId,
      title: r.title.slice(0, 100),
      referenceKey: r.referenceKey,
      postDate: r.postDate.toISOString(),
      status: 'SCHEDULED',
      socialAccountTypes: [r.platform],
      data: { [r.platform]: platformData(r) },
    });
    if (!data.id) throw unavailable();
    return data.id;
  }

  async getPost(postId: string, platform: SocialPlatform) {
    const { data } = await this.call<BundlePost>('GET', `/api/v1/post/${encodeURIComponent(postId)}`);
    return postStateOf(data, platform);
  }

  async deletePost(postId: string) {
    await this.call('DELETE', `/api/v1/post/${encodeURIComponent(postId)}`, undefined, [404]);
  }

  async tiktokSettings(teamId: string) {
    const { data } = await this.call<Partial<TiktokSettings>>('GET', `/api/v1/misc/tiktok/post-settings?${new URLSearchParams({ teamId })}`);
    return {
      privacyLevelOptions: (data.privacyLevelOptions ?? []) as TiktokPrivacy[],
      commentDisabled: !!data.commentDisabled,
      duetDisabled: !!data.duetDisabled,
      stitchDisabled: !!data.stitchDisabled,
      maxVideoPostDurationSec: data.maxVideoPostDurationSec ?? null,
    };
  }
}
