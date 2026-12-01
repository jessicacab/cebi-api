import { Injectable } from '@nestjs/common';
import type { DeliverableStatus, Prisma, User } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { changesAllowed, isLate } from './campaign-pieces.js';
import { fromDay, todayInManila } from './campaign-rules.js';
import { CARD, toCard } from './creator-card.js';
import type { CollabsQuery } from './dto/creator-campaign.dto.js';
import { PiecePostingService, postingOf } from './piece-posting.service.js';

const WITH_CAMPAIGN = {
  campaign: { include: CARD },
  pieces: { include: { posts: true }, orderBy: [{ platform: 'asc' }, { format: 'desc' }, { number: 'asc' }] },
} satisfies Prisma.CampaignApplicationInclude;
type Collab = Prisma.CampaignApplicationGetPayload<{ include: typeof WITH_CAMPAIGN }>;

/** Approved and either paid, or fully approved with no cash to pay. */
export const isDone = (a: Pick<Collab, 'status' | 'paidAt'> & { pieces: { status: DeliverableStatus }[]; campaign: { cashPerCreator: number | null } }) =>
  a.status === 'APPROVED' &&
  (!!a.paidAt || (a.campaign.cashPerCreator === null && a.pieces.length > 0 && a.pieces.every((p) => p.status === 'APPROVED')));

/** The creator's Collabs tab: requests waiting, campaigns they're in, and finished ones. */
@Injectable()
export class CreatorCollabsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly posting: PiecePostingService,
  ) {}

  /** Everything in the tab, or only the campaigns whose title or business name match `q`. */
  async collabs(creator: User, query: CollabsQuery = {}) {
    const today = todayInManila();
    const q = query.q?.trim();
    // Posts that should have gone out: read their status first, so the lists show "Posted".
    await this.posting.refresh({ application: { creatorId: creator.id } });
    const apps = await this.prisma.campaignApplication.findMany({
      where: {
        creatorId: creator.id,
        ...(q && {
          campaign: {
            OR: [
              { title: { contains: q, mode: 'insensitive' } },
              { business: { name: { contains: q, mode: 'insensitive' } } },
            ],
          },
        }),
      },
      include: WITH_CAMPAIGN,
      orderBy: { createdAt: 'desc' },
    });
    const base = (a: Collab) => ({
      applicationId: a.id,
      status: a.status,
      note: a.note,
      visitTime: a.visitTime,
      appliedAt: a.createdAt,
      decidedAt: a.decidedAt,
      paidAt: a.paidAt,
      campaign: toCard(a.campaign, today),
    });

    const ongoing = apps
      .filter((a) => a.status === 'APPROVED' && !isDone(a))
      .map((a) => {
        const contentDue = fromDay(a.campaign.contentDue);
        const allowed = changesAllowed(a.campaign);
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
          changesLeft: Math.max(allowed - p.revisionsUsed, 0),
          approvedAt: p.approvedAt,
          posting: postingOf(p, this.posting.isOurs, a.campaign.contentType.postsOnCreatorAccount),
        }));
        return {
          ...base(a),
          contentDue,
          publishStart: a.campaign.publishStart && fromDay(a.campaign.publishStart),
          publishEnd: a.campaign.publishEnd && fromDay(a.campaign.publishEnd),
          reviewDrafts: a.campaign.reviewDrafts,
          done: pieces.filter((p) => p.status === 'APPROVED').length,
          total: pieces.length,
          late: pieces.some((p) => p.late),
          pieces,
        };
      });

    const done = apps.filter(isDone).map((a) => ({ ...base(a), earned: a.paidAt ? (a.campaign.cashPerCreator ?? 0) : 0 }));

    return {
      pending: apps.filter((a) => a.status === 'PENDING').map(base),
      declined: apps.filter((a) => a.status === 'DECLINED').map(base),
      ongoing,
      done,
    };
  }
}
