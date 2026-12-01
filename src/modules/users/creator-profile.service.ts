import { BadRequestException, HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import { apiError } from '../../common/errors.js';
import { Prisma, type SocialPlatform, type User } from '../../generated/prisma/client.js';
import { FileStorage } from '../../integrations/supabase/file-storage.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { APPROVED_COUNT, hasRoom, openCampaignWhere } from '../campaigns/campaign-open.js';
import { fromDay, todayInManila } from '../campaigns/campaign-rules.js';
import { isDone } from '../campaigns/creator-collabs.service.js';
import { CreatorAccountsService } from './creator-accounts.service.js';
import { freeHandleFrom, handleBaseFrom, handleProblem, isHandleFree } from './creator-handles.js';
import type { UpdateCreatorProfileDto } from './dto/creator-profile.dto.js';
import { IMAGE_TYPES, type UploadedImage } from './profile-images.js';
import { UsersService } from './users.service.js';

/** The order platforms show in, everywhere on the profile. */
const PLATFORM_ORDER: SocialPlatform[] = ['TIKTOK', 'INSTAGRAM', 'FACEBOOK', 'YOUTUBE'];
const PAST_LIMIT = 10;

const DONE_APPS = {
  campaign: { include: { contentType: { select: { imageUrl: true } }, business: { select: { name: true } } } },
  pieces: { include: { posts: true }, orderBy: [{ platform: 'asc' }, { format: 'desc' }, { number: 'asc' }] },
} satisfies Prisma.CampaignApplicationInclude;
type DoneApp = Prisma.CampaignApplicationGetPayload<{ include: typeof DONE_APPS }>;

type ProfileWithSocials = Prisma.CreatorProfileGetPayload<{ include: { socials: true } }>;

const isTaken = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';
const handleTaken = () => apiError(HttpStatus.CONFLICT, 'HANDLE_TAKEN', 'That handle is already on Cebi.');

/** When a finished campaign ended for the creator: paid, or the last piece approved. */
const finishedAt = (a: DoneApp) =>
  a.paidAt ?? a.pieces.reduce<Date | null>((last, p) => (p.approvedAt && (!last || p.approvedAt > last) ? p.approvedAt : last), null);

/**
 * The creator's own profile: who they are, their connected social accounts
 * (real follower counts through bundle.social), their track record on Cebi
 * and finished campaigns.
 */
@Injectable()
export class CreatorProfileService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: FileStorage,
    private readonly users: UsersService,
    private readonly accounts: CreatorAccountsService,
  ) {}

  private async profileOf(creator: User): Promise<ProfileWithSocials> {
    const profile = await this.prisma.creatorProfile.findUnique({ where: { userId: creator.id }, include: { socials: true } });
    if (!profile) throw new NotFoundException('Finish setting up your creator profile first.');
    if (profile.handle) return profile;
    // Older accounts made without one get a handle the first time they look.
    const handle = await freeHandleFrom(this.prisma, handleBaseFrom(creator.name), creator.id);
    try {
      return await this.prisma.creatorProfile.update({ where: { userId: creator.id }, data: { handle }, include: { socials: true } });
    } catch (e) {
      if (isTaken(e)) return this.profileOf(creator);
      throw e;
    }
  }

  async get(creator: User) {
    let profile = await this.profileOf(creator);
    if (profile.socialTeamId && profile.socials.length) {
      await this.accounts.refreshIfStale(creator.id, profile);
      profile = await this.profileOf(creator);
    }
    const [apps, sent, unlockHint] = await Promise.all([
      this.prisma.campaignApplication.findMany({
        where: { creatorId: creator.id, status: 'APPROVED' },
        include: DONE_APPS,
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.creatorDeliverable.findMany({
        where: { application: { creatorId: creator.id }, firstSubmittedAt: { not: null } },
        select: { firstSubmittedAt: true, campaign: { select: { contentDue: true } } },
      }),
      this.unlockHint(creator.id, profile.platforms),
    ]);

    const done = apps.filter(isDone);
    const earnedOf = (a: DoneApp) => (a.paidAt ? (a.campaign.cashPerCreator ?? 0) : 0);
    const onTime = sent.filter((p) => todayInManila(p.firstSubmittedAt!) <= fromDay(p.campaign.contentDue)).length;
    // Every platform, connected or not, so the screen can offer Connect.
    const accounts = PLATFORM_ORDER.map((platform) => {
      const row = profile.socials.find((s) => s.platform === platform);
      return {
        platform,
        postsHere: profile.platforms.includes(platform),
        connected: !!row,
        handle: row?.handle ?? null,
        followers: row?.followers ?? null,
        profileUrl: row?.profileUrl ?? null,
        needsReconnection: row?.needsReconnection ?? false,
        statsUpdatedAt: row?.statsUpdatedAt ?? null,
      };
    });

    return {
      name: creator.name,
      avatarUrl: creator.avatarUrl,
      handle: profile.handle!,
      city: profile.city,
      niches: profile.niches,
      memberSince: profile.createdAt,
      accounts,
      /** Followers across connected accounts, as the platforms report them. */
      reach: accounts.reduce((sum, a) => sum + (a.connected ? (a.followers ?? 0) : 0), 0),
      /** False when connecting is not set up on this server (no provider key). */
      canConnect: this.accounts.enabled,
      track: {
        campaignsDone: done.length,
        piecesSent: sent.length,
        /** Share of pieces first sent by the content due day; null before the first one. */
        onTimePct: sent.length ? Math.round((onTime / sent.length) * 100) : null,
        /** Cash businesses marked as paid (Cebi doesn't hold money yet). */
        cashPaid: done.reduce((sum, a) => sum + earnedOf(a), 0),
      },
      pastCampaigns: done
        .map((a) => ({ a, at: finishedAt(a) }))
        .sort((x, y) => (y.at?.getTime() ?? 0) - (x.at?.getTime() ?? 0))
        .slice(0, PAST_LIMIT)
        .map(({ a, at }) => ({
          applicationId: a.id,
          campaignId: a.campaignId,
          title: a.campaign.title,
          imageUrl: a.campaign.coverUrl ?? a.campaign.contentType.imageUrl,
          businessName: a.campaign.business.name,
          finishedAt: at,
          earned: earnedOf(a),
          // The live posts when Cebi posted them, else what the creator sent.
          posts: a.pieces.flatMap((p) => {
            const live = p.posts.filter((x) => x.destination !== 'CEBI' && x.postUrl).map((x) => ({ platform: x.destination as SocialPlatform, format: p.format, url: x.postUrl! }));
            return live.length ? live : p.contentUrl ? [{ platform: p.platform, format: p.format, url: p.contentUrl }] : [];
          }),
        })),
      unlockHint,
    };
  }

  /** The platform the creator doesn't post on yet that would open the most campaigns they can't see today. */
  private async unlockHint(creatorId: string, platforms: SocialPlatform[]) {
    const missing = PLATFORM_ORDER.filter((p) => !platforms.includes(p));
    if (!missing.length) return null;
    const rows = await this.prisma.campaign.findMany({
      where: { ...openCampaignWhere(creatorId, missing), NOT: { platforms: { hasSome: platforms } } },
      select: { platforms: true, slots: true, _count: { select: APPROVED_COUNT } },
    });
    const open = rows.filter(hasRoom);
    const best = missing
      .map((platform) => ({ platform, campaigns: open.filter((c) => c.platforms.includes(platform)).length }))
      .sort((a, b) => b.campaigns - a.campaigns)[0];
    return best && best.campaigns > 0 ? best : null;
  }

  /** Saves the fields sent. Returns the profile, like GET. */
  async update(creator: User, dto: UpdateCreatorProfileDto) {
    const profile = await this.profileOf(creator);
    const problems: string[] = [];

    if (dto.handle !== undefined && dto.handle !== profile.handle) {
      const reason = handleProblem(dto.handle);
      if (reason) problems.push(reason);
      else if (!(await isHandleFree(this.prisma, dto.handle, creator.id))) throw handleTaken();
    }

    // A connected platform stays in the list until the creator disconnects it.
    const dropped = dto.platforms ? profile.socials.map((s) => s.platform).filter((p) => !dto.platforms!.includes(p)) : [];
    for (const p of dropped) problems.push(`Disconnect your ${p.toLowerCase()} account before removing ${p.toLowerCase()}`);
    if (problems.length) throw new BadRequestException(problems);

    const platforms = dto.platforms && PLATFORM_ORDER.filter((p) => dto.platforms!.includes(p));
    try {
      await this.prisma.$transaction([
        this.prisma.creatorProfile.update({
          where: { userId: creator.id },
          data: { handle: dto.handle, city: dto.city, niches: dto.niches, platforms },
        }),
        ...(dto.name ? [this.prisma.user.update({ where: { id: creator.id }, data: { name: dto.name } })] : []),
      ]);
    } catch (e) {
      if (isTaken(e)) throw handleTaken();
      throw e;
    }
    return this.get(await this.prisma.user.findUniqueOrThrow({ where: { id: creator.id } }));
  }

  /** Saves a new profile photo and removes the old file. Returns the account. */
  async setPhoto(creator: User, file?: UploadedImage) {
    if (!file) throw new BadRequestException(['file is required']);
    const ext = IMAGE_TYPES[file.mimetype];
    if (!ext) throw apiError(HttpStatus.UNSUPPORTED_MEDIA_TYPE, 'UNSUPPORTED_FILE', 'Use a PNG, JPEG or WebP photo.');
    await this.profileOf(creator);
    // A new name each time, so phones never show a cached old photo.
    const url = await this.storage.upload(`creators/${creator.id}/photo-${Date.now()}.${ext}`, file.buffer, file.mimetype);
    await this.prisma.user.update({ where: { id: creator.id }, data: { avatarUrl: url } });
    if (creator.avatarUrl && this.storage.isOurs(creator.avatarUrl)) await this.storage.removeByUrl([creator.avatarUrl]);
    return this.users.getAccount(creator.id);
  }

  async removePhoto(creator: User) {
    if (creator.avatarUrl) {
      await this.prisma.user.update({ where: { id: creator.id }, data: { avatarUrl: null } });
      if (this.storage.isOurs(creator.avatarUrl)) await this.storage.removeByUrl([creator.avatarUrl]);
    }
    return this.users.getAccount(creator.id);
  }
}
