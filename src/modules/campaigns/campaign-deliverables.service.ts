import { HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import { apiError } from '../../common/errors.js';
import type { Prisma, User } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { changesAllowed, isLate } from './campaign-pieces.js';
import { fromDay, todayInManila } from './campaign-rules.js';
import type { RequestChangesDto, SubmitPieceDto } from './dto/ongoing.dto.js';
import { captionChecks } from '../studio/studio-plan.js';
import { PiecePostingService, postingOf } from './piece-posting.service.js';
import { NotificationEvents } from '../notifications/notification-events.js';

const ONGOING = {
  contentType: true,
  applications: {
    where: { status: 'APPROVED' },
    orderBy: { decidedAt: 'asc' },
    include: {
      creator: { include: { creatorProfile: true } },
      pieces: { include: { posts: true }, orderBy: [{ platform: 'asc' }, { format: 'desc' }, { number: 'asc' }] },
    },
  },
} satisfies Prisma.CampaignInclude;
type OngoingCampaign = Prisma.CampaignGetPayload<{ include: typeof ONGOING }>;

/** A live campaign with its approved creators, their checklists and the numbers the Ongoing tab shows. */
const toOngoing = (c: OngoingCampaign, today: string, isOurs: (url: string) => boolean) => {
  const contentDue = fromDay(c.contentDue);
  const allowed = changesAllowed(c);
  const creators = c.applications.map((a) => {
    const pieces = a.pieces.map((p) => ({
      id: p.id,
      format: p.format,
      platform: p.platform,
      number: p.number,
      minSeconds: p.minSeconds,
      maxSeconds: p.maxSeconds,
      status: p.status,
      late: isLate(p.status, contentDue, today),
      contentUrl: p.contentUrl,
      caption: p.caption,
      originalUrl: p.originalUrl,
      aiEnhanced: p.aiEnhanced,
      submittedAt: p.submittedAt,
      feedback: p.feedback,
      revisionsUsed: p.revisionsUsed,
      changesLeft: Math.max(allowed - p.revisionsUsed, 0),
      approvedAt: p.approvedAt,
      posting: postingOf(p, isOurs, c.contentType.postsOnCreatorAccount),
    }));
    const done = pieces.filter((p) => p.status === 'APPROVED').length;
    return {
      applicationId: a.id,
      paidAt: a.paidAt,
      done,
      total: pieces.length,
      canMarkPaid: !a.paidAt && c.cashPerCreator !== null && pieces.length > 0 && done === pieces.length,
      creator: {
        id: a.creator.id,
        name: a.creator.name,
        avatarUrl: a.creator.avatarUrl,
        handle: a.creator.creatorProfile?.handle ?? null,
        city: a.creator.creatorProfile?.city ?? null,
        platforms: a.creator.creatorProfile?.platforms ?? [],
        niches: a.creator.creatorProfile?.niches ?? [],
      },
      pieces,
    };
  });
  const all = creators.flatMap((x) => x.pieces);
  const cash = c.cashPerCreator ?? 0;
  return {
    id: c.id,
    title: c.title,
    contentTypeName: c.contentType.name,
    contentDue,
    publishStart: c.publishStart && fromDay(c.publishStart),
    publishEnd: c.publishEnd && fromDay(c.publishEnd),
    slots: c.slots,
    cashPerCreator: c.cashPerCreator,
    reviewDrafts: c.reviewDrafts,
    summary: {
      creators: creators.length,
      pieces: all.length,
      approved: all.filter((p) => p.status === 'APPROVED').length,
      needsReview: all.filter((p) => p.status === 'SUBMITTED').length,
      late: all.filter((p) => p.late).length,
      cashTotal: cash * creators.length,
      cashPaid: cash * creators.filter((x) => x.paidAt).length,
    },
    creators,
  };
};

/** After approval: creators send their content, the business reviews it and marks creators paid. */
@Injectable()
export class CampaignDeliverablesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly posting: PiecePostingService,
    private readonly notify: NotificationEvents,
  ) {}

  /** The business's live campaigns, newest first, for the Ongoing tab. */
  async ongoing(business: User) {
    await this.posting.refresh({ campaign: { businessId: business.id } });
    const campaigns = await this.prisma.campaign.findMany({
      where: { businessId: business.id, status: 'LIVE' },
      include: ONGOING,
      orderBy: { publishedAt: 'desc' },
    });
    const today = todayInManila();
    return campaigns.map((c) => toOngoing(c, today, this.posting.isOurs));
  }

  /**
   * One piece for the business's Review screen: the content (a file plays in
   * the app, a link opens outside), the creator, the brief to check it
   * against, and which caption must-haves are there.
   */
  async review(business: User, pieceId: string) {
    const p = await this.prisma.creatorDeliverable.findFirst({
      where: { id: pieceId, campaign: { businessId: business.id } },
      include: { posts: true, campaign: { include: { contentType: true } }, application: { include: { creator: { include: { creatorProfile: true } } } } },
    });
    if (!p) throw new NotFoundException('Not found');
    const c = p.campaign;
    const caption = p.caption ?? '';
    const contentDue = fromDay(c.contentDue);
    return {
      id: p.id,
      format: p.format,
      platform: p.platform,
      number: p.number,
      minSeconds: p.minSeconds,
      maxSeconds: p.maxSeconds,
      status: p.status,
      late: isLate(p.status, contentDue, todayInManila()),
      contentUrl: p.contentUrl,
      /** FILE: sent from Studio, plays in the app. LINK: a post or a shared folder, opens outside. */
      contentKind: p.contentUrl ? (this.posting.isOurs(p.contentUrl) ? 'FILE' : 'LINK') : null,
      caption: p.caption,
      originalUrl: p.originalUrl,
      aiEnhanced: p.aiEnhanced,
      submittedAt: p.submittedAt,
      feedback: p.feedback,
      changesLeft: Math.max(changesAllowed(c) - p.revisionsUsed, 0),
      approvedAt: p.approvedAt,
      posting: postingOf(p, this.posting.isOurs, c.contentType.postsOnCreatorAccount),
      creator: {
        id: p.application.creator.id,
        name: p.application.creator.name,
        handle: p.application.creator.creatorProfile?.handle ?? null,
        avatarUrl: p.application.creator.avatarUrl,
      },
      campaign: {
        id: c.id,
        title: c.title,
        contentTypeName: c.contentType.name,
        postsOnCreatorAccount: c.contentType.postsOnCreatorAccount,
        contentDue,
        hashtags: c.hashtags,
        mentions: c.mentions,
        tagBusiness: c.tagBusiness,
        talkingPoints: c.talkingPoints,
        avoid: c.avoid,
        link: c.link,
      },
      /** Hashtags, mentions and the link or code the caption needs, and whether each is there. */
      checks: captionChecks(caption, { hashtags: c.hashtags, mentions: c.mentions, link: c.link }),
    };
  }

  async approve(business: User, pieceId: string) {
    await this.submittedPiece(business, pieceId);
    const { count } = await this.prisma.creatorDeliverable.updateMany({
      where: { id: pieceId, status: 'SUBMITTED' },
      data: { status: 'APPROVED', approvedAt: new Date() },
    });
    if (count) await this.notify.pieceReviewed(pieceId);
    return { ok: true };
  }

  /** Sends a piece back with what to fix, within the rounds the campaign allows. */
  async requestChanges(business: User, pieceId: string, dto: RequestChangesDto) {
    const piece = await this.submittedPiece(business, pieceId);
    if (piece.revisionsUsed >= changesAllowed(piece.campaign)) {
      throw apiError(HttpStatus.CONFLICT, 'CHANGES_LIMIT_REACHED', 'You already used all the change requests for this piece.');
    }
    const { count } = await this.prisma.creatorDeliverable.updateMany({
      where: { id: pieceId, status: 'SUBMITTED' },
      data: { status: 'CHANGES_REQUESTED', feedback: dto.feedback, revisionsUsed: { increment: 1 } },
    });
    if (count) await this.notify.pieceReviewed(pieceId);
    return { ok: true };
  }

  /** Stage 1: the business paid the creator directly and records it once all their content is approved. */
  async markPaid(business: User, campaignId: string, applicationId: string) {
    const application = await this.prisma.campaignApplication.findFirst({
      where: { id: applicationId, campaignId, status: 'APPROVED', campaign: { businessId: business.id } },
      include: { campaign: true, pieces: { select: { status: true } } },
    });
    if (!application) throw new NotFoundException('Creator not found on this campaign');
    if (application.campaign.cashPerCreator === null) {
      throw apiError(HttpStatus.CONFLICT, 'NOTHING_TO_PAY', 'This campaign has no cash payment.');
    }
    if (application.paidAt) throw apiError(HttpStatus.CONFLICT, 'ALREADY_PAID', 'You already marked this creator paid.');
    if (!application.pieces.length || application.pieces.some((p) => p.status !== 'APPROVED')) {
      throw apiError(HttpStatus.CONFLICT, 'NOT_ALL_APPROVED', 'Approve all their content before marking them paid.');
    }
    await this.prisma.campaignApplication.update({ where: { id: applicationId }, data: { paidAt: new Date() } });
    await this.notify.creatorPaid(applicationId);
    return { ok: true };
  }

  /** A creator sends a piece (or a fixed version) for the business to review. */
  async submit(creator: User, pieceId: string, dto: SubmitPieceDto) {
    const piece = await this.prisma.creatorDeliverable.findFirst({
      where: { id: pieceId, application: { creatorId: creator.id, status: 'APPROVED' } },
      include: { campaign: true },
    });
    if (!piece || piece.campaign.status !== 'LIVE') throw new NotFoundException('Not found');
    if (piece.status !== 'TODO' && piece.status !== 'CHANGES_REQUESTED') {
      throw apiError(HttpStatus.CONFLICT, 'ALREADY_SUBMITTED', 'This is already with the business.');
    }
    await this.prisma.creatorDeliverable.update({
      where: { id: pieceId },
      data: {
        status: 'SUBMITTED',
        contentUrl: dto.contentUrl,
        caption: dto.caption ?? null,
        // Marked AI-enhanced when the creator sends the original alongside (Studio's Enhance).
        originalUrl: dto.originalUrl ?? null,
        aiEnhanced: !!dto.originalUrl,
        submittedAt: new Date(),
        // Kept from the first send, so a fixed version doesn't count as late.
        ...(!piece.firstSubmittedAt && { firstSubmittedAt: new Date() }),
      },
    });
    await this.notify.pieceSubmitted(pieceId);
    return { ok: true };
  }

  /** A piece of one of my live campaigns that is waiting for my review. */
  private async submittedPiece(business: User, pieceId: string) {
    const piece = await this.prisma.creatorDeliverable.findFirst({
      where: { id: pieceId, campaign: { businessId: business.id } },
      include: { campaign: true },
    });
    if (!piece) throw new NotFoundException('Not found');
    if (piece.status !== 'SUBMITTED') {
      throw apiError(HttpStatus.CONFLICT, 'NOT_WAITING_FOR_REVIEW', 'This is not waiting for your review.');
    }
    return piece;
  }
}
