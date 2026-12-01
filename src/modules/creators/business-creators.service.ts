import { Injectable, NotFoundException } from '@nestjs/common';
import { Paginated } from '../../common/dto/pagination.js';
import type { User } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { APPROVED_COUNT, hasRoom } from '../campaigns/campaign-open.js';
import { fromDay, toDay, todayInManila } from '../campaigns/campaign-rules.js';
import { isDone } from '../campaigns/creator-collabs.service.js';
import {
  accountsOf,
  type Business,
  byFit,
  type Candidate,
  CANDIDATE,
  candidateWhere,
  type Focus,
  fitOf,
  followersOf,
  inSize,
  MAX_CANDIDATES,
  sameCity,
} from './creator-directory.js';
import type { CreatorsQuery, PicksQuery } from './dto/creators.dto.js';

const PICKS = 20;
const RECENT_WORK = 6;

/**
 * Find creators, for businesses: every onboarded creator with real numbers
 * (connected accounts, Cebi track record), a plain-rules match against the
 * business and its campaign (not AI), invites and the shortlist.
 */
@Injectable()
export class BusinessCreatorsService {
  constructor(private readonly prisma: PrismaService) {}

  /** The full list with search and filters, best fit first. */
  async list(business: User, query: CreatorsQuery) {
    const [me, focus] = await Promise.all([this.businessOf(business), this.focus(business, query.campaignId)]);
    const shortlistIds = query.shortlisted ? (await this.prisma.shortlistedCreator.findMany({ where: { businessId: business.id }, select: { creatorId: true } })).map((s) => s.creatorId) : null;
    const rows = await this.prisma.user.findMany({
      where: { ...candidateWhere({ q: query.q, niche: query.niche, city: query.near ? me.city : undefined }), ...(shortlistIds && { id: { in: shortlistIds } }) },
      ...CANDIDATE,
      take: MAX_CANDIDATES,
    });
    const scored = rows
      .map((c) => ({ c, name: c.name, followers: followersOf(c), match: fitOf(c, me, focus) }))
      .filter((x) => inSize(x.followers, query.size ?? 'any'))
      .sort(byFit);
    const page = scored.slice(query.skip, query.skip + query.pageSize);
    const cards = await this.cards(business, me, page.map((x) => x.c), focus);
    return new Paginated(cards, scored.length, query.page, query.pageSize);
  }

  /**
   * "Best for [campaign]" and Quick match: the best fits for one campaign
   * (or my current one) who are on its platforms and haven't asked to join
   * or been invited yet.
   */
  async picks(business: User, query: PicksQuery) {
    const [me, focus, invitable] = await Promise.all([this.businessOf(business), this.focus(business, query.campaignId), this.invitable(business)]);
    const rows = await this.prisma.user.findMany({
      where: {
        ...candidateWhere({}),
        ...(focus && { applications: { none: { campaignId: focus.id } }, invitesReceived: { none: { campaignId: focus.id } } }),
      },
      ...CANDIDATE,
      take: MAX_CANDIDATES,
    });
    const top = rows
      .map((c) => ({ c, name: c.name, followers: followersOf(c), match: fitOf(c, me, focus) }))
      .filter((x) => x.match)
      .sort(byFit)
      .slice(0, PICKS);
    return {
      campaign: focus && { id: focus.id, title: focus.title },
      area: me.city,
      invitable,
      picks: await this.cards(business, me, top.map((x) => x.c), focus),
    };
  }

  /** My live campaigns that can still take creators: the choices when inviting. */
  private async invitable(business: User) {
    const rows = await this.prisma.campaign.findMany({
      where: { businessId: business.id, status: 'LIVE', applyBy: { gte: toDay(todayInManila()) } },
      select: { id: true, title: true, slots: true, applyBy: true, platforms: true, contentType: { select: { name: true } }, _count: { select: APPROVED_COUNT } },
      orderBy: { publishedAt: 'desc' },
    });
    return rows.filter(hasRoom).map((c) => ({
      id: c.id,
      title: c.title,
      contentTypeName: c.contentType.name,
      platforms: c.platforms,
      applyBy: fromDay(c.applyBy),
      slotsLeft: c.slots - c._count.applications,
    }));
  }

  /** One creator's profile: the card plus the content they made through Cebi. */
  async get(business: User, creatorId: string, campaignId?: string) {
    const c = await this.prisma.user.findFirst({ where: { id: creatorId, ...candidateWhere({}) }, ...CANDIDATE });
    if (!c) throw new NotFoundException('Creator not found');
    const [me, focus] = await Promise.all([this.businessOf(business), this.focus(business, campaignId)]);
    const [[card], posts] = await Promise.all([
      this.cards(business, me, [c], focus),
      this.prisma.piecePost.findMany({
        where: { destination: 'CEBI', status: 'POSTED', piece: { application: { creatorId } } },
        include: { piece: { select: { id: true, format: true, contentUrl: true, campaign: { select: { title: true, business: { select: { name: true } } } } } } },
        orderBy: { postedAt: 'desc' },
        take: RECENT_WORK,
      }),
    ]);
    return {
      ...card,
      memberSince: c.creatorProfile?.createdAt ?? null,
      recentWork: posts.map((p) => ({
        pieceId: p.piece.id,
        kind: p.piece.format === 'PHOTO' ? 'PHOTO' : 'VIDEO',
        mediaUrl: p.piece.contentUrl,
        campaignTitle: p.piece.campaign.title,
        businessName: p.piece.campaign.business.name,
        postedAt: p.postedAt,
      })),
    };
  }

  async shortlist(business: User, creatorId: string, on: boolean) {
    const exists = await this.prisma.user.findFirst({ where: { id: creatorId, role: 'CREATOR' }, select: { id: true } });
    if (!exists) throw new NotFoundException('Creator not found');
    if (on) {
      await this.prisma.shortlistedCreator.upsert({
        where: { businessId_creatorId: { businessId: business.id, creatorId } },
        create: { businessId: business.id, creatorId },
        update: {},
      });
    } else {
      await this.prisma.shortlistedCreator.deleteMany({ where: { businessId: business.id, creatorId } });
    }
    return { shortlisted: on };
  }

  /** Cards for one page: the cheap fields plus track record, shortlist and my campaigns with them. */
  private async cards(business: User, me: Business, creators: Candidate[], focus: Focus | null) {
    const ids = creators.map((c) => c.id);
    if (!ids.length) return [];
    const mine = { campaign: { businessId: business.id } };
    const [approved, sent, saved, applications, invites] = await Promise.all([
      this.prisma.campaignApplication.findMany({
        where: { creatorId: { in: ids }, status: 'APPROVED' },
        select: { creatorId: true, status: true, paidAt: true, campaign: { select: { cashPerCreator: true } }, pieces: { select: { status: true } } },
      }),
      this.prisma.creatorDeliverable.findMany({
        where: { application: { creatorId: { in: ids } }, firstSubmittedAt: { not: null } },
        select: { firstSubmittedAt: true, campaign: { select: { contentDue: true } }, application: { select: { creatorId: true } } },
      }),
      this.prisma.shortlistedCreator.findMany({ where: { businessId: business.id, creatorId: { in: ids } }, select: { creatorId: true } }),
      this.prisma.campaignApplication.findMany({ where: { creatorId: { in: ids }, ...mine }, select: { creatorId: true, campaignId: true, status: true } }),
      this.prisma.campaignInvite.findMany({ where: { creatorId: { in: ids }, businessId: business.id }, select: { creatorId: true, campaignId: true } }),
    ]);

    return creators.map((c) => {
      const mySent = sent.filter((p) => p.application.creatorId === c.id);
      const onTime = mySent.filter((p) => todayInManila(p.firstSubmittedAt!) <= fromDay(p.campaign.contentDue)).length;
      const asked = applications.filter((a) => a.creatorId === c.id);
      return {
        id: c.id,
        name: c.name,
        avatarUrl: c.avatarUrl,
        handle: c.creatorProfile?.handle ?? null,
        city: c.creatorProfile?.city ?? null,
        niches: c.creatorProfile?.niches ?? [],
        platforms: c.creatorProfile?.platforms ?? [],
        accounts: accountsOf(c),
        followers: followersOf(c),
        near: sameCity(c.creatorProfile?.city, me.city),
        match: fitOf(c, me, focus),
        track: {
          campaignsDone: approved.filter((a) => a.creatorId === c.id && isDone(a)).length,
          onTimePct: mySent.length ? Math.round((onTime / mySent.length) * 100) : null,
        },
        shortlisted: saved.some((s) => s.creatorId === c.id),
        /** My campaigns with them: their request status, or INVITED when they haven't asked yet. */
        campaigns: [
          ...asked.map((a) => ({ campaignId: a.campaignId, status: a.status as string })),
          ...invites.filter((i) => i.creatorId === c.id && !asked.some((a) => a.campaignId === i.campaignId)).map((i) => ({ campaignId: i.campaignId, status: 'INVITED' })),
        ],
      };
    });
  }

  private async businessOf(business: User): Promise<Business> {
    const p = await this.prisma.businessProfile.findUnique({ where: { userId: business.id }, select: { city: true, category: true } });
    return { city: p?.city ?? null, category: p?.category ?? null };
  }

  /**
   * The campaign to match against: the one asked for (must be mine), else my
   * newest live one still taking requests, else none (match on the business only).
   */
  private async focus(business: User, campaignId?: string): Promise<Focus | null> {
    const select = { id: true, title: true, platforms: true };
    if (campaignId) {
      const c = await this.prisma.campaign.findFirst({ where: { id: campaignId, businessId: business.id }, select });
      if (!c) throw new NotFoundException('Campaign not found');
      return c;
    }
    return this.prisma.campaign.findFirst({
      where: { businessId: business.id, status: 'LIVE', applyBy: { gte: toDay(todayInManila()) } },
      select,
      orderBy: { publishedAt: 'desc' },
    });
  }
}
