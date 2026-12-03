import { Injectable } from '@nestjs/common';
import type { Prisma, User } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { PiecePostingService } from '../campaigns/piece-posting.service.js';
import { toDay, todayInManila } from '../campaigns/campaign-rules.js';
import { BUSINESS_CATEGORIES } from '../onboarding/onboarding.options.js';
import type { FeedQuery } from './feed.dto.js';
import { afterCursor, decodeCursor, encodeCursor, PROJECT_ITEM, projectsWhere, toProjectItem } from './feed-projects.js';

const PAGE = 20;

const ITEM = {
  posts: true,
  campaign: { include: { business: { include: { businessProfile: true } } } },
  application: { include: { creator: { include: { creatorProfile: true } } } },
} satisfies Prisma.CreatorDeliverableInclude;
type FeedPiece = Prisma.CreatorDeliverableGetPayload<{ include: typeof ITEM }>;

/**
 * Pieces shown in Watch: approved files whose Cebi post is out (posted, or
 * its scheduled time has come). Every post from Cebi includes Cebi, so
 * platform posts show too; future ones, hand-posted links and UGC never do.
 */
const piecesWhere = (business: Prisma.UserWhereInput = {}): Prisma.CreatorDeliverableWhereInput => ({
  status: 'APPROVED',
  contentUrl: { not: null },
  application: { creator: { status: 'ACTIVE' } },
  campaign: { business: { status: 'ACTIVE', ...business } },
});
const cebiLive = (now: Date): Prisma.PiecePostWhereInput => ({
  destination: 'CEBI',
  // Scheduled ones show from their time, even before the status is updated.
  status: { in: ['POSTED', 'SCHEDULED'] },
  scheduledFor: { lte: now },
});

const categoryName = (id: string | null | undefined) => BUSINESS_CATEGORIES.find((c) => c.id === id)?.name ?? null;

const toItem = (p: FeedPiece, today: string) => {
  const creator = p.application.creator;
  const cebi = p.posts.find((x) => x.destination === 'CEBI');
  // A live platform post for "View on TikTok": the platform the business asked for first, then the others in order.
  const order = ['TIKTOK', 'INSTAGRAM', 'FACEBOOK', 'YOUTUBE'];
  const live = p.posts
    .filter((x) => x.destination !== 'CEBI' && x.status === 'POSTED' && x.postUrl)
    .sort((a, b) => (a.destination === p.platform ? -1 : b.destination === p.platform ? 1 : order.indexOf(a.destination) - order.indexOf(b.destination)))[0];
  const biz = p.campaign.business;
  const bp = biz.businessProfile;
  return {
    id: p.id,
    source: 'CAMPAIGN' as const,
    kind: p.format === 'PHOTO' ? 'PHOTO' : 'VIDEO',
    mediaUrl: p.contentUrl!,
    caption: p.caption ?? '',
    /** When it went out on Cebi (posted, or its scheduled time). */
    postedAt: cebi?.postedAt ?? cebi?.scheduledFor ?? null,
    platform: live ? live.destination : null,
    /** The live post on a platform, once its link is known. */
    postUrl: live?.postUrl ?? null,
    aiEnhanced: p.aiEnhanced,
    creator: { id: creator.id, name: creator.name, handle: creator.creatorProfile?.handle ?? null, avatarUrl: creator.avatarUrl },
    business: {
      id: biz.id,
      name: biz.name,
      logoUrl: bp?.logoUrl ?? null,
      city: bp?.city ?? null,
      barangay: bp?.barangay ?? null,
      category: bp?.category ?? null,
      categoryName: categoryName(bp?.category),
      latitude: bp?.latitude ?? null,
      longitude: bp?.longitude ?? null,
    },
    campaign: {
      id: p.campaign.id,
      title: p.campaign.title,
      /** Still taking requests, so "See the campaign" makes sense for creators. */
      open: p.campaign.status === 'LIVE' && p.campaign.applyBy >= toDay(today),
    },
  };
};

/** Watch: campaign content that went out through Cebi, and projects posted on Cebi, newest first. */
@Injectable()
export class FeedService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly posting: PiecePostingService,
  ) {}

  private async cityOf(viewer: User) {
    const [c, b] = await Promise.all([
      this.prisma.creatorProfile.findUnique({ where: { userId: viewer.id }, select: { city: true } }),
      this.prisma.businessProfile.findUnique({ where: { userId: viewer.id }, select: { city: true } }),
    ]);
    return c?.city ?? b?.city ?? null;
  }

  async list(viewer: User, query: FeedQuery) {
    // Read due posts first, so one that failed on the platform drops off.
    if (!query.cursor) await this.posting.refresh({});
    const now = new Date();
    const city = await this.cityOf(viewer);
    const near = query.filter === 'near' && city;
    const sameCity = { equals: city ?? '', mode: 'insensitive' as const };
    const category = query.filter && query.filter !== 'near' ? query.filter : null;
    const business: Prisma.UserWhereInput = near ? { businessProfile: { city: sameCity } } : category ? { businessProfile: { category } } : {};
    // Projects: near is the owner's city (business or creator); a category only matches businesses.
    const owner: Prisma.UserWhereInput = near
      ? { OR: [{ businessProfile: { city: sameCity } }, { creatorProfile: { city: sameCity } }] }
      : category
        ? { role: 'BUSINESS', businessProfile: { category } }
        : {};
    const cursor = decodeCursor(query.cursor);
    // Newest first from both, then merged; the cursor is the last item's time and id.
    const [pieceRows, projectRows] = await Promise.all([
      this.prisma.piecePost.findMany({
        where: { ...cebiLive(now), piece: piecesWhere(business), ...(cursor && afterCursor('scheduledFor', cursor)) },
        include: { piece: { include: ITEM } },
        orderBy: [{ scheduledFor: 'desc' }, { id: 'desc' }],
        take: PAGE + 1,
      }),
      this.prisma.studioProject.findMany({
        where: { ...projectsWhere(now, owner), ...(cursor && afterCursor('postedAt', cursor)) },
        include: PROJECT_ITEM,
        orderBy: [{ postedAt: 'desc' }, { id: 'desc' }],
        take: PAGE + 1,
      }),
    ]);
    const merged = [
      ...pieceRows.map((r) => ({ at: r.scheduledFor, id: r.id, row: { piece: r.piece } as const })),
      ...projectRows.map((r) => ({ at: r.postedAt!, id: r.id, row: { project: r } as const })),
    ].sort((a, b) => b.at.getTime() - a.at.getTime() || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
    const today = todayInManila(now);
    const page = merged.slice(0, PAGE);

    // Chips: "Near me" plus the categories that have something to watch (ignores the current filter).
    const used = await this.prisma.creatorDeliverable.findMany({
      where: { ...piecesWhere(), posts: { some: cebiLive(now) } },
      select: { campaign: { select: { business: { select: { businessProfile: { select: { category: true } } } } } } },
      distinct: ['campaignId'],
      take: 500,
    });
    const usedByProjects = await this.prisma.studioProject.findMany({
      where: projectsWhere(now, { role: 'BUSINESS' }),
      select: { owner: { select: { businessProfile: { select: { category: true } } } } },
      distinct: ['ownerId'],
      take: 500,
    });
    const ids = new Set([
      ...used.map((u) => u.campaign.business.businessProfile?.category),
      ...usedByProjects.map((u) => u.owner.businessProfile?.category),
    ]);

    return {
      city,
      categories: BUSINESS_CATEGORIES.filter((c) => ids.has(c.id)),
      items: page.map(({ row }) => ('piece' in row ? toItem(row.piece, today) : toProjectItem(row.project, categoryName))),
      nextCursor: merged.length > PAGE ? encodeCursor(page.at(-1)!.at, page.at(-1)!.id) : null,
    };
  }
}
