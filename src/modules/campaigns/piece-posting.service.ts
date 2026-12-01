import { HttpStatus, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { apiError } from '../../common/errors.js';
import type { CreatorDeliverable, PiecePost, PostDestination, Prisma, SocialPlatform, User } from '../../generated/prisma/client.js';
import { SocialLinks, type TiktokSettings } from '../../integrations/social/social-links.js';
import { FileStorage } from '../../integrations/supabase/file-storage.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import type { PostPieceDto } from './dto/ongoing.dto.js';
import { NotificationEvents } from '../notifications/notification-events.js';

/** How far ahead a post can be scheduled. */
const MAX_AHEAD_MS = 60 * 24 * 60 * 60 * 1000;
/** A post at most this far ahead counts as "now". */
const NOW_SLACK_MS = 60 * 1000;
/** Statuses are read from the provider at most this often per post. */
const CHECK_EVERY_MS = 30 * 1000;

const PLATFORMS: SocialPlatform[] = ['TIKTOK', 'INSTAGRAM', 'FACEBOOK', 'YOUTUBE'];
const NAMES: Record<string, string> = { CEBI: 'Cebi', TIKTOK: 'TikTok', INSTAGRAM: 'Instagram', FACEBOOK: 'Facebook', YOUTUBE: 'YouTube' };

const PIECE = {
  posts: true,
  campaign: { include: { contentType: true, business: { include: { businessProfile: true } } } },
  application: { include: { creator: { include: { creatorProfile: { include: { socials: true } } } } } },
} satisfies Prisma.CreatorDeliverableInclude;
type PostablePiece = Prisma.CreatorDeliverableGetPayload<{ include: typeof PIECE }>;

type Problem = { code: string; message: string };

const postOf = (p: PiecePost) => ({
  destination: p.destination,
  status: p.status,
  scheduledFor: p.scheduledFor,
  url: p.postUrl,
  postedAt: p.postedAt,
  error: p.error,
});

/** Destinations in the order the apps show them: Cebi first, then platforms. */
const ORDER: PostDestination[] = ['CEBI', 'TIKTOK', 'INSTAGRAM', 'FACEBOOK', 'YOUTUBE'];

/**
 * Where an approved piece went, for the apps. `ready`: approved, a Studio
 * file, on a posting campaign, so the creator can post it (more) from Cebi.
 */
export const postingOf = (p: CreatorDeliverable & { posts: PiecePost[] }, isOurs: (url: string) => boolean, postsOnCreatorAccount: boolean) => ({
  ready: p.status === 'APPROVED' && postsOnCreatorAccount && !!p.contentUrl && isOurs(p.contentUrl),
  posts: [...p.posts].sort((a, b) => ORDER.indexOf(a.destination) - ORDER.indexOf(b.destination)).map(postOf),
});

/**
 * Posting approved pieces (owner, 2026-11-11): always on Cebi's Watch screen,
 * plus any of the creator's connected platforms, now or scheduled. Posting to
 * more platforms later is fine. The file and caption are exactly what the
 * business approved.
 */
@Injectable()
export class PiecePostingService {
  private readonly logger = new Logger('PiecePosting');

  constructor(
    private readonly prisma: PrismaService,
    private readonly links: SocialLinks,
    private readonly storage: FileStorage,
    private readonly notify: NotificationEvents,
  ) {}

  /** For other services that map pieces. */
  isOurs = (url: string) => this.storage.isOurs(url);

  private async piece(creator: User, pieceId: string): Promise<PostablePiece> {
    const piece = await this.prisma.creatorDeliverable.findFirst({
      where: { id: pieceId, application: { creatorId: creator.id, status: 'APPROVED' } },
      include: PIECE,
    });
    if (!piece) throw new NotFoundException('Not found');
    return piece;
  }

  /** Why this piece can't be posted from Cebi at all, or null. */
  private problemOf(p: PostablePiece): Problem | null {
    if (p.status !== 'APPROVED') return { code: 'NOT_APPROVED', message: 'Post it once the business approves it.' };
    if (!p.campaign.contentType.postsOnCreatorAccount) return { code: 'NOT_POSTING_CAMPAIGN', message: 'This campaign gets the files only. Nothing is posted.' };
    if (!p.contentUrl || !this.storage.isOurs(p.contentUrl)) {
      return { code: 'NOT_A_FILE', message: 'Cebi can only post files sent from Studio.' };
    }
    return null;
  }

  /** Why the piece can't go to this platform now, or null. */
  private platformProblem(p: PostablePiece, platform: SocialPlatform): Problem | null {
    const name = NAMES[platform];
    const post = p.posts.find((x) => x.destination === platform);
    if (post?.status === 'POSTED') return { code: 'ALREADY_POSTED', message: `It's already posted on ${name}.` };
    if (post && post.status !== 'FAILED') return { code: 'ALREADY_SCHEDULED', message: `It's already on its way to ${name}.` };
    if (platform === 'YOUTUBE' && p.format !== 'VIDEO') return { code: 'YOUTUBE_VIDEO_ONLY', message: 'YouTube takes videos only.' };
    if (!this.links.enabled) return { code: 'CONNECT_NOT_CONFIGURED', message: 'Posting to platforms is not set up yet.' };
    const cp = p.application.creator.creatorProfile;
    const account = cp?.socials.find((s) => s.platform === platform);
    if (!account || !cp?.socialTeamId) return { code: 'NOT_CONNECTED', message: `Connect your ${name} account on your profile first.` };
    if (account.needsReconnection || cp.socialProvider !== this.links.provider) {
      return { code: 'NEEDS_RECONNECT', message: `Connect ${name} again on your profile first.` };
    }
    return null;
  }

  /** The business's Instagram handle, for the "Paid partnership with" label. */
  private sponsorOf(p: PostablePiece, platform: SocialPlatform) {
    const socials = p.campaign.business.businessProfile?.socials as { instagram?: string } | null;
    return platform === 'INSTAGRAM' ? (socials?.instagram ?? null) : null;
  }

  /** The labels that go on a platform post, in plain words; what the provider can't set, the creator turns on after. */
  private labelsOf(p: PostablePiece, platform: SocialPlatform) {
    const sponsor = this.sponsorOf(p, platform);
    const { instagramPaidPartnership, youtubePaidPromotion } = this.links.labels;
    const labels = {
      TIKTOK: ['Branded content (Paid partnership)'],
      INSTAGRAM: [
        instagramPaidPartnership
          ? sponsor
            ? `Paid partnership with ${sponsor}`
            : 'Paid partnership'
          : `After it posts, turn on "Paid partnership"${sponsor ? ` with ${sponsor}` : ''} in Instagram (it can't be set from apps for this account)`,
      ],
      YOUTUBE: [youtubePaidPromotion ? 'Includes paid promotion' : 'After it posts, tick "Includes paid promotion" in YouTube Studio'],
      // Facebook has no paid-partnership switch for posts sent from apps; the approved caption goes as is.
      FACEBOOK: [],
    }[platform];
    return p.aiEnhanced ? [...labels, 'AI-generated'] : labels;
  }

  /** What the Post screen needs: Cebi plus each platform (connected or not, posted or not), labels and TikTok's choices. */
  async options(creator: User, pieceId: string) {
    const p = await this.piece(creator, pieceId);
    const problem = this.problemOf(p);
    const socials = p.application.creator.creatorProfile?.socials ?? [];
    const cebi = p.posts.find((x) => x.destination === 'CEBI');
    const platforms = PLATFORMS.map((platform) => {
      const issue = this.platformProblem(p, platform);
      const account = socials.find((s) => s.platform === platform);
      const post = p.posts.find((x) => x.destination === platform);
      return {
        platform,
        /** The platform the business asked for in this campaign. */
        requested: p.platform === platform,
        canPost: !problem && !issue,
        problem: issue,
        account: account ? { handle: account.handle, followers: account.followers } : null,
        labels: this.labelsOf(p, platform),
        post: post ? postOf(post) : null,
      };
    });
    let tiktok: TiktokSettings | null = null;
    if (!problem && platforms.find((x) => x.platform === 'TIKTOK')?.canPost) {
      // Live from TikTok (rate limited), so only on this screen. A failure still lets them post with the defaults.
      tiktok = await this.links.tiktokSettings(p.application.creator.creatorProfile!.socialTeamId!).catch(() => null);
    }
    return {
      canPost: !problem,
      problem,
      format: p.format,
      caption: p.caption ?? '',
      cebi: cebi ? postOf(cebi) : null,
      platforms,
      tiktok,
    };
  }

  /**
   * Posts the piece on Cebi (Watch) and to the platforms picked, now or at
   * `at`. Each platform is claimed first, so two taps never post twice; a
   * platform that fails is marked FAILED (try again later) without stopping
   * the others. Returns the options with the new statuses.
   */
  async post(creator: User, pieceId: string, dto: PostPieceDto) {
    const p = await this.piece(creator, pieceId);
    const problem = this.problemOf(p);
    if (problem) throw apiError(HttpStatus.CONFLICT, problem.code, problem.message);
    for (const platform of dto.platforms) {
      const issue = this.platformProblem(p, platform);
      if (issue) throw apiError(HttpStatus.CONFLICT, issue.code, issue.message);
    }

    const now = Date.now();
    const at = dto.at ? new Date(dto.at) : new Date(now);
    if (at.getTime() < now - NOW_SLACK_MS) throw apiError(HttpStatus.BAD_REQUEST, 'POST_TIME_PASSED', 'Pick a time that is still to come.');
    if (at.getTime() > now + MAX_AHEAD_MS) throw apiError(HttpStatus.BAD_REQUEST, 'POST_TIME_TOO_FAR', 'Schedule it within the next 60 days.');
    const later = at.getTime() > now + NOW_SLACK_MS;
    if (dto.platforms.includes('TIKTOK') && !dto.tiktok) throw apiError(HttpStatus.BAD_REQUEST, 'TIKTOK_SETTINGS_REQUIRED', 'Choose who can see it on TikTok.');
    if (dto.tiktok?.privacy === 'SELF_ONLY') {
      throw apiError(HttpStatus.BAD_REQUEST, 'BRANDED_CONTENT_PRIVATE', "TikTok doesn't allow paid partnership posts to be private.");
    }

    // Cebi first: it shows in Watch from `at` (kept as is when it's already there).
    const cebi = p.posts.find((x) => x.destination === 'CEBI');
    if (!cebi || cebi.status === 'FAILED') {
      const data = { status: later ? ('SCHEDULED' as const) : ('POSTED' as const), scheduledFor: at, postedAt: later ? null : new Date(now), error: null };
      await this.prisma.piecePost.upsert({
        where: { pieceId_destination: { pieceId: p.id, destination: 'CEBI' } },
        create: { pieceId: p.id, destination: 'CEBI', ...data },
        update: data,
      });
    }

    if (dto.platforms.length) {
      const teamId = p.application.creator.creatorProfile!.socialTeamId!;
      const claimed: SocialPlatform[] = [];
      for (const platform of dto.platforms) {
        // A unique row per destination: a second tap finds it taken and skips.
        const old = p.posts.find((x) => x.destination === platform);
        const claim = old
          ? await this.prisma.piecePost.updateMany({
              where: { id: old.id, status: 'FAILED' },
              data: { status: 'PUBLISHING', scheduledFor: at, error: null, providerPostId: null, checkedAt: new Date() },
            })
          : await this.prisma.piecePost
              .create({ data: { pieceId: p.id, destination: platform, status: 'PUBLISHING', scheduledFor: at, checkedAt: new Date() } })
              .then(() => ({ count: 1 }))
              .catch(() => ({ count: 0 }));
        if (claim.count) claimed.push(platform);
      }

      let uploadId: string | null = null;
      for (const platform of claimed) {
        try {
          uploadId ??= await this.links.uploadFromUrl(teamId, p.contentUrl!);
          const providerPostId = await this.links.createPost({
            teamId,
            platform,
            uploadId,
            format: p.format === 'PHOTO' ? 'PHOTO' : 'VIDEO',
            caption: p.caption ?? '',
            title: p.campaign.title,
            postDate: at,
            referenceKey: `${p.id}:${platform}`,
            ai: p.aiEnhanced,
            sponsorInstagram: this.sponsorOf(p, platform),
            tiktok: platform === 'TIKTOK' ? dto.tiktok : undefined,
          });
          await this.prisma.piecePost.update({
            where: { pieceId_destination: { pieceId: p.id, destination: platform } },
            data: { providerPostId, status: later ? 'SCHEDULED' : 'PUBLISHING' },
          });
        } catch (e) {
          this.logger.warn(`Posting ${p.id} to ${platform} failed: ${(e as Error).message}`);
          await this.prisma.piecePost.update({
            where: { pieceId_destination: { pieceId: p.id, destination: platform } },
            data: { status: 'FAILED', error: `Couldn't send it to ${NAMES[platform]}. Please try again.` },
          });
        }
      }
    }
    return this.options(creator, pieceId);
  }

  /** Cancels one destination that is still waiting for its time. */
  async cancel(creator: User, pieceId: string, destination: PostDestination) {
    const p = await this.piece(creator, pieceId);
    const post = p.posts.find((x) => x.destination === destination);
    const later = post && post.scheduledFor.getTime() > Date.now() + NOW_SLACK_MS;
    if (!post || post.status !== 'SCHEDULED' || !later) {
      throw apiError(HttpStatus.CONFLICT, 'NOT_SCHEDULED', 'Only a post that is still waiting for its time can be cancelled.');
    }
    if (post.providerPostId) await this.links.deletePost(post.providerPostId);
    await this.prisma.piecePost.delete({ where: { id: post.id } });
    return this.options(creator, pieceId);
  }

  /**
   * Fresh statuses for posts that should have gone out: Cebi ones become
   * POSTED at their time; platform ones are read from the provider (at most
   * every 30 s each). Quiet on errors: the old status stays until next time.
   */
  async refresh(scope: Prisma.CreatorDeliverableWhereInput) {
    const now = new Date();
    await this.prisma.piecePost.updateMany({
      where: { destination: 'CEBI', status: 'SCHEDULED', scheduledFor: { lte: now }, piece: scope },
      data: { status: 'POSTED', postedAt: now },
    });
    if (!this.links.enabled) return;
    const due = await this.prisma.piecePost.findMany({
      where: {
        piece: scope,
        providerPostId: { not: null },
        OR: [{ status: 'PUBLISHING' }, { status: 'SCHEDULED', scheduledFor: { lte: now } }],
        AND: [{ OR: [{ checkedAt: null }, { checkedAt: { lt: new Date(now.getTime() - CHECK_EVERY_MS) } }] }],
      },
      take: 20,
    });
    await Promise.all(
      due.map(async (post) => {
        try {
          const state = await this.links.getPost(post.providerPostId!, post.destination as SocialPlatform);
          // Only the request that moves it on (from the status it read) tells the creator.
          const { count } = await this.prisma.piecePost.updateMany({
            where: { id: post.id, status: post.status },
            data: {
              status: state.status,
              checkedAt: now,
              ...(state.status === 'POSTED' && { postUrl: state.permalink, postedAt: post.postedAt ?? now, error: null }),
              ...(state.status === 'FAILED' && { error: state.error }),
            },
          });
          const settled = state.status === 'POSTED' || state.status === 'FAILED';
          if (count && settled && state.status !== post.status) await this.notify.postSettled(post.id);
        } catch (e) {
          this.logger.warn(`Couldn't read post ${post.providerPostId}: ${(e as Error).message}`);
        }
      }),
    );
  }
}
