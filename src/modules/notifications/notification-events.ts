import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service.js';
import { copyFor, pieceLabel, PLATFORM_NAMES } from './notification-copy.js';
import { NotificationsService } from './notifications.service.js';

/** Shown when the person hasn't set a name yet. */
const A_CREATOR = 'A creator';
const THE_BUSINESS = 'The business';

/**
 * Turns things that happened into notifications for the other side. Each
 * method reads what it needs by id and never throws, so callers can await it
 * after their own write without risking it.
 */
@Injectable()
export class NotificationEvents {
  private readonly logger = new Logger('NotificationEvents');

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
  ) {}

  /** A creator asked to join: tell the business. */
  applicationReceived(applicationId: string) {
    return this.safely('APPLICATION_RECEIVED', async () => {
      const a = await this.application(applicationId);
      await this.notifications.send({
        userId: a.campaign.businessId,
        type: 'APPLICATION_RECEIVED',
        actorId: a.creatorId,
        campaignId: a.campaignId,
        ...copyFor.APPLICATION_RECEIVED({ creator: a.creator.name ?? A_CREATOR, campaign: a.campaign.title }),
      });
    });
  }

  /** The business approved or declined: tell the creator. */
  applicationDecided(applicationId: string) {
    return this.safely('APPLICATION_DECIDED', async () => {
      const a = await this.application(applicationId);
      if (a.status === 'PENDING') return;
      const type = a.status === 'APPROVED' ? 'APPLICATION_APPROVED' : 'APPLICATION_DECLINED';
      await this.notifications.send({
        userId: a.creatorId,
        type,
        actorId: a.campaign.businessId,
        campaignId: a.campaignId,
        ...copyFor[type]({ business: a.campaign.business.name ?? THE_BUSINESS, campaign: a.campaign.title }),
      });
    });
  }

  /** The business marked the creator paid. */
  creatorPaid(applicationId: string) {
    return this.safely('CREATOR_PAID', async () => {
      const a = await this.application(applicationId);
      await this.notifications.send({
        userId: a.creatorId,
        type: 'CREATOR_PAID',
        actorId: a.campaign.businessId,
        campaignId: a.campaignId,
        ...copyFor.CREATOR_PAID({ business: a.campaign.business.name ?? THE_BUSINESS, campaign: a.campaign.title, amount: a.campaign.cashPerCreator }),
      });
    });
  }

  /** A business invited a creator to a campaign. */
  invited(inviteId: string) {
    return this.safely('CAMPAIGN_INVITE', async () => {
      const i = await this.prisma.campaignInvite.findUniqueOrThrow({ where: { id: inviteId }, include: { campaign: true, business: true } });
      await this.notifications.send({
        userId: i.creatorId,
        type: 'CAMPAIGN_INVITE',
        actorId: i.businessId,
        campaignId: i.campaignId,
        ...copyFor.CAMPAIGN_INVITE({ business: i.business.name ?? THE_BUSINESS, campaign: i.campaign.title }),
      });
    });
  }

  /** A creator sent a piece, or a fixed version: tell the business. */
  pieceSubmitted(pieceId: string) {
    return this.safely('PIECE_SUBMITTED', async () => {
      const p = await this.piece(pieceId);
      await this.notifications.send({
        userId: p.campaign.businessId,
        type: 'PIECE_SUBMITTED',
        actorId: p.application.creatorId,
        campaignId: p.campaignId,
        pieceId: p.id,
        ...copyFor.PIECE_SUBMITTED({
          creator: p.application.creator.name ?? A_CREATOR,
          campaign: p.campaign.title,
          piece: pieceLabel(p),
          fixed: p.revisionsUsed > 0,
        }),
      });
    });
  }

  /** The business approved a piece or asked for changes: tell the creator. */
  pieceReviewed(pieceId: string) {
    return this.safely('PIECE_REVIEWED', async () => {
      const p = await this.piece(pieceId);
      const business = p.campaign.business.name ?? THE_BUSINESS;
      const base = { userId: p.application.creatorId, actorId: p.campaign.businessId, campaignId: p.campaignId, pieceId: p.id };
      if (p.status === 'APPROVED') {
        const canPost = p.campaign.contentType.postsOnCreatorAccount;
        await this.notifications.send({
          ...base,
          type: 'PIECE_APPROVED',
          ...copyFor.PIECE_APPROVED({ business, campaign: p.campaign.title, piece: pieceLabel(p), canPost }),
        });
      } else if (p.status === 'CHANGES_REQUESTED') {
        await this.notifications.send({
          ...base,
          type: 'CHANGES_REQUESTED',
          ...copyFor.CHANGES_REQUESTED({ business, piece: pieceLabel(p), feedback: p.feedback ?? '' }),
        });
      }
    });
  }

  /** A post on a platform went live or failed after it left the app (scheduled, or still publishing). */
  postSettled(postId: string) {
    return this.safely('POST_SETTLED', async () => {
      const post = await this.prisma.piecePost.findUniqueOrThrow({
        where: { id: postId },
        include: { piece: { include: { campaign: true, application: true } } },
      });
      const platform = PLATFORM_NAMES[post.destination] ?? post.destination;
      const p = post.piece;
      const base = { userId: p.application.creatorId, campaignId: p.campaignId, pieceId: p.id };
      if (post.status === 'POSTED') {
        await this.notifications.send({ ...base, type: 'POST_LIVE', ...copyFor.POST_LIVE({ platform, campaign: p.campaign.title, piece: pieceLabel(p) }) });
      } else if (post.status === 'FAILED') {
        await this.notifications.send({ ...base, type: 'POST_FAILED', ...copyFor.POST_FAILED({ platform, error: post.error }) });
      }
    });
  }

  private application(id: string) {
    return this.prisma.campaignApplication.findUniqueOrThrow({
      where: { id },
      include: { creator: true, campaign: { include: { business: true } } },
    });
  }

  private piece(id: string) {
    return this.prisma.creatorDeliverable.findUniqueOrThrow({
      where: { id },
      include: { application: { include: { creator: true } }, campaign: { include: { business: true, contentType: true } } },
    });
  }

  private async safely(what: string, run: () => Promise<void>) {
    try {
      await run();
    } catch (e) {
      this.logger.warn(`Couldn't notify ${what}: ${(e as Error).message}`);
    }
  }
}
