import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { apiError } from '../../common/errors.js';
import type { Env } from '../../config/env.js';
import type { SocialPlatform } from '../../generated/prisma/client.js';
import { SocialLinks, type LinkedAccount, type PostRequest, type PostState, type TiktokPrivacy, type TiktokSettings } from './social-links.js';

const PLATFORMS: Record<string, SocialPlatform> = { tiktok: 'TIKTOK', instagram: 'INSTAGRAM', facebook: 'FACEBOOK', youtube: 'YOUTUBE' };

type ZernioAccount = {
  _id: string;
  platform: string;
  username?: string | null;
  displayName?: string | null;
  profileUrl?: string | null;
  followersCount?: number | null;
  isActive?: boolean;
  needsReconnection?: boolean;
};

type ZernioPost = {
  _id?: string;
  status?: string;
  scheduledFor?: string;
  platforms?: { platform?: string; status?: string; platformPostUrl?: string | null; errorMessage?: string | null }[];
};

const unavailable = () => apiError(HttpStatus.BAD_GATEWAY, 'CONNECT_UNAVAILABLE', "Couldn't reach the connection service. Please try again.");

/**
 * The platform part of a Zernio post. Paid campaigns carry TikTok's
 * "Branded content" disclosure. Instagram's "Paid partnership" needs an
 * account connected through Facebook Login, and YouTube's paid promotion has
 * no field here, so the creator turns those on after posting (see `labels`).
 */
export const zernioPlatformData = (r: PostRequest): Record<string, unknown> => {
  const video = r.format === 'VIDEO';
  switch (r.platform) {
    case 'TIKTOK':
      return {
        privacyLevel: r.tiktok?.privacy ?? 'PUBLIC_TO_EVERYONE',
        allowComment: r.tiktok?.allowComments ?? false,
        allowDuet: r.tiktok?.allowDuet ?? false,
        allowStitch: r.tiktok?.allowStitch ?? false,
        commercialContentType: 'brand_content',
        // The creator agreed on the Post screen (Branded Content Policy, Music Usage Confirmation).
        expressConsentGiven: true,
        mediaType: video ? 'video' : 'photo',
        ...(video ? { videoMadeWithAi: r.ai } : { description: r.caption }),
      };
    case 'INSTAGRAM':
      return { shareToFeed: true, isAiGenerated: r.ai };
    case 'YOUTUBE':
      return { title: r.title.slice(0, 100), madeForKids: false, containsSyntheticMedia: r.ai };
    case 'FACEBOOK':
      return { ...(video && { contentType: 'reel' }), isAiGenerated: r.ai };
  }
};

/** A Zernio post's state on one platform, in Cebi's words. */
export const zernioStateOf = (post: ZernioPost, platform: SocialPlatform, now = new Date()): PostState => {
  const entry = post.platforms?.find((p) => PLATFORMS[p.platform ?? ''] === platform);
  const status = entry?.status ?? post.status;
  if (status === 'published') return { status: 'POSTED', permalink: entry?.platformPostUrl ?? null, error: null };
  if (status === 'failed' || post.status === 'failed' || post.status === 'cancelled') {
    return { status: 'FAILED', permalink: null, error: entry?.errorMessage ?? (post.status === 'cancelled' ? 'The post was cancelled.' : 'The platform refused the post.') };
  }
  if (post.status === 'draft') return { status: 'FAILED', permalink: null, error: 'It was saved as a draft instead of posting.' };
  const due = post.scheduledFor ? new Date(post.scheduledFor) <= now : true;
  return { status: post.status === 'scheduled' && !due ? 'SCHEDULED' : 'PUBLISHING', permalink: null, error: null };
};

/** Zernio (https://zernio.com/api/v1). One Zernio profile per creator, found by externalId. */
@Injectable()
export class ZernioSocialLinks extends SocialLinks {
  readonly provider = 'zernio' as const;
  readonly labels = { instagramPaidPartnership: false, youtubePaidPromotion: false };
  private readonly logger = new Logger('Zernio');

  constructor(private readonly config: ConfigService<Env, true>) {
    super();
  }

  get enabled() {
    return !!this.config.get('ZERNIO_API_KEY', { infer: true });
  }

  private async call<T>(method: string, path: string, body?: unknown, okStatuses: number[] = []): Promise<{ status: number; data: T }> {
    const key = this.config.get('ZERNIO_API_KEY', { infer: true });
    if (!key) throw apiError(HttpStatus.SERVICE_UNAVAILABLE, 'CONNECT_NOT_CONFIGURED', 'Connecting accounts is not set up yet.');
    let res: Response;
    try {
      res = await fetch(`${this.config.get('ZERNIO_API_URL', { infer: true })}${path}`, {
        method,
        headers: { Authorization: `Bearer ${key}`, ...(body !== undefined && { 'Content-Type': 'application/json' }) },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(30_000),
      });
    } catch (e) {
      this.logger.warn(`${method} ${path.split('?')[0]} failed: ${(e as Error).message}`);
      throw unavailable();
    }
    const data = (await res.json().catch(() => ({}))) as T;
    if (!res.ok && !okStatuses.includes(res.status)) {
      // Never log the key; the provider's own error text is enough to debug.
      this.logger.warn(`${method} ${path.split('?')[0]} answered ${res.status}: ${JSON.stringify(data).slice(0, 300)}`);
      throw unavailable();
    }
    return { status: res.status, data };
  }

  async createTeam(creatorId: string) {
    const externalId = `cebi-creator-${creatorId}`;
    const found = await this.call<{ profiles?: { _id: string }[] }>('GET', `/v1/profiles?externalId=${encodeURIComponent(externalId)}`);
    if (found.data.profiles?.[0]) return found.data.profiles[0]._id;
    const made = await this.call<{ profile?: { _id: string }; details?: { existingProfileId?: string } }>(
      'POST',
      '/v1/profiles',
      { name: externalId, externalId, description: 'A Cebi creator' },
      [409],
    );
    const id = made.data.profile?._id ?? made.data.details?.existingProfileId;
    if (!id) throw unavailable();
    return id;
  }

  async connectUrl(teamId: string, platform: SocialPlatform, back: { appLink: string; returnUrl: string }) {
    // Zernio sends the browser straight to the app link (custom schemes skip its exit page).
    const query = new URLSearchParams({ profileId: teamId, redirect_url: back.appLink, scopes: 'posting,analytics' });
    const { data } = await this.call<{ authUrl?: string }>('GET', `/v1/connect/${platform.toLowerCase()}?${query}`);
    if (!data.authUrl) throw unavailable();
    return data.authUrl;
  }

  private async raw(teamId: string) {
    const { data } = await this.call<{ accounts?: ZernioAccount[] }>('GET', `/v1/accounts?profileId=${encodeURIComponent(teamId)}&limit=50`);
    return (data.accounts ?? []).filter((a) => PLATFORMS[a.platform]);
  }

  async accounts(teamId: string) {
    // Zernio lists older accounts first; the newest one on a platform is the one just connected.
    return (await this.raw(teamId)).map((a) => ({
      id: a._id,
      platform: PLATFORMS[a.platform],
      username: a.username?.replace(/^@+/, '') || null,
      displayName: a.displayName ?? null,
      profileUrl: a.profileUrl ?? null,
      followers: typeof a.followersCount === 'number' ? a.followersCount : null,
      healthy: a.isActive !== false && !a.needsReconnection,
    })) satisfies LinkedAccount[];
  }

  private async accountOn(teamId: string, platform: SocialPlatform) {
    return (await this.raw(teamId)).filter((a) => PLATFORMS[a.platform] === platform).at(-1) ?? null;
  }

  async disconnect(teamId: string, platform: SocialPlatform) {
    // Zernio can hold several accounts per platform: remove them all.
    const all = (await this.raw(teamId)).filter((a) => PLATFORMS[a.platform] === platform);
    await Promise.all(all.map((a) => this.call('DELETE', `/v1/accounts/${encodeURIComponent(a._id)}`, undefined, [404])));
  }

  async uploadFromUrl(_teamId: string, url: string) {
    // Zernio fetches media from a public URL when the post is made: nothing to upload first.
    return url;
  }

  async createPost(r: PostRequest) {
    const account = await this.accountOn(r.teamId, r.platform);
    if (!account) throw apiError(HttpStatus.CONFLICT, 'NOT_CONNECTED', 'Connect the account on your profile first.');
    const now = r.postDate.getTime() <= Date.now() + 60_000;
    const { data } = await this.call<{ post?: ZernioPost }>('POST', '/v1/posts', {
      title: r.title.slice(0, 100),
      content: r.caption,
      mediaItems: [{ type: r.format === 'VIDEO' ? 'video' : 'image', url: r.uploadId }],
      platforms: [{ platform: r.platform.toLowerCase(), accountId: account._id, platformSpecificData: zernioPlatformData(r) }],
      ...(now ? { publishNow: true } : { scheduledFor: r.postDate.toISOString() }),
      metadata: { cebiPieceId: r.referenceKey },
    }, [201, 202, 207]);
    if (!data.post?._id) throw unavailable();
    return data.post._id;
  }

  async getPost(postId: string, platform: SocialPlatform) {
    const { data } = await this.call<{ post?: ZernioPost }>('GET', `/v1/posts/${encodeURIComponent(postId)}`);
    return zernioStateOf(data.post ?? {}, platform);
  }

  async deletePost(postId: string) {
    await this.call('DELETE', `/v1/posts/${encodeURIComponent(postId)}`, undefined, [404]);
  }

  async tiktokSettings(teamId: string): Promise<TiktokSettings> {
    const account = await this.accountOn(teamId, 'TIKTOK');
    if (!account) throw unavailable();
    const { data } = await this.call<{
      privacyLevels?: { value: string }[];
      postingLimits?: { maxVideoDurationSec?: number; interactionSettings?: { allow_comment?: unknown; allow_duet?: unknown; allow_stitch?: unknown } };
    }>('GET', `/v1/accounts/${encodeURIComponent(account._id)}/tiktok/creator-info`);
    const allowed = data.postingLimits?.interactionSettings ?? {};
    return {
      privacyLevelOptions: (data.privacyLevels ?? []).map((p) => p.value as TiktokPrivacy),
      commentDisabled: allowed.allow_comment === false,
      duetDisabled: allowed.allow_duet === false,
      stitchDisabled: allowed.allow_stitch === false,
      maxVideoPostDurationSec: data.postingLimits?.maxVideoDurationSec ?? null,
    };
  }
}
