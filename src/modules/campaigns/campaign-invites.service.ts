import { HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import { apiError } from '../../common/errors.js';
import type { User } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { MessagesService } from '../messages/messages.service.js';
import { NotificationEvents } from '../notifications/notification-events.js';
import { APPROVED_COUNT, hasRoom } from './campaign-open.js';
import { fromDay, todayInManila } from './campaign-rules.js';

/** Why one creator in an invite wasn't invited. */
type Skip = { creatorId: string; code: 'NOT_A_CREATOR' | 'NOT_ON_PLATFORM' | 'ALREADY_APPLIED' | 'ALREADY_INVITED'; message: string };

/**
 * A business inviting creators to one of its live campaigns. The creator gets
 * a notification and the chat opens with the business's note; they answer by
 * asking to join as usual.
 */
@Injectable()
export class CampaignInvitesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notify: NotificationEvents,
    private readonly messages: MessagesService,
  ) {}

  /**
   * Invites each creator it can and says why it skipped the others, so
   * "Invite all" from Quick match works in one call. The campaign must be
   * mine, live, still taking requests and not full.
   */
  async invite(business: User, campaignId: string, creatorIds: string[], message?: string) {
    const campaign = await this.prisma.campaign.findFirst({ where: { id: campaignId, businessId: business.id }, include: { _count: { select: APPROVED_COUNT } } });
    if (!campaign) throw new NotFoundException('Campaign not found');
    if (campaign.status !== 'LIVE') throw apiError(HttpStatus.CONFLICT, 'CAMPAIGN_NOT_LIVE', 'Publish the campaign before inviting creators.');
    if (fromDay(campaign.applyBy) < todayInManila()) {
      throw apiError(HttpStatus.CONFLICT, 'APPLICATIONS_CLOSED', 'Requests for this campaign have closed.');
    }
    if (!hasRoom(campaign)) throw apiError(HttpStatus.CONFLICT, 'CAMPAIGN_FULL', 'All the slots on this campaign are taken.');

    const ids = [...new Set(creatorIds)];
    const [creators, applied, invited] = await Promise.all([
      this.prisma.user.findMany({
        where: { id: { in: ids }, role: 'CREATOR', status: 'ACTIVE', onboardedAt: { not: null } },
        select: { id: true, creatorProfile: { select: { platforms: true } } },
      }),
      this.prisma.campaignApplication.findMany({ where: { campaignId, creatorId: { in: ids } }, select: { creatorId: true } }),
      this.prisma.campaignInvite.findMany({ where: { campaignId, creatorId: { in: ids } }, select: { creatorId: true } }),
    ]);

    const skipped: Skip[] = [];
    const toInvite: string[] = [];
    for (const id of ids) {
      const creator = creators.find((c) => c.id === id);
      if (!creator) skipped.push({ creatorId: id, code: 'NOT_A_CREATOR', message: 'Not a creator on Cebi.' });
      else if (!creator.creatorProfile?.platforms.some((p) => campaign.platforms.includes(p))) {
        skipped.push({ creatorId: id, code: 'NOT_ON_PLATFORM', message: "They don't post on this campaign's platforms." });
      } else if (applied.some((a) => a.creatorId === id)) skipped.push({ creatorId: id, code: 'ALREADY_APPLIED', message: 'They already asked to join.' });
      else if (invited.some((i) => i.creatorId === id)) skipped.push({ creatorId: id, code: 'ALREADY_INVITED', message: 'You already invited them.' });
      else toInvite.push(id);
    }

    const invitedIds: string[] = [];
    for (const creatorId of toInvite) {
      // The unique (campaign, creator) row makes a double tap a no-op.
      const row = await this.prisma.campaignInvite
        .create({ data: { campaignId, businessId: business.id, creatorId, message: message || null } })
        .catch(() => null);
      if (!row) {
        skipped.push({ creatorId, code: 'ALREADY_INVITED', message: 'You already invited them.' });
        continue;
      }
      invitedIds.push(creatorId);
      await this.notify.invited(row.id);
      await this.messages.invited(row.id);
    }
    return { invited: invitedIds, skipped };
  }
}
