import { HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import { apiError } from '../../common/errors.js';
import { Paginated, type PaginationQuery } from '../../common/dto/pagination.js';
import { Prisma, type User } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { ChatGateway } from './chat.gateway.js';
import { myReadAt, personOf, sideOf, theirReadAt, toConversationView, WITH_CAMPAIGN, WITH_PEOPLE } from './message-views.js';

/** Chats where this user is the business or the creator. */
const mine = (userId: string): Prisma.ConversationWhereInput => ({ OR: [{ businessId: userId }, { creatorId: userId }] });

/**
 * The Inbox: one chat per business and creator pair. Who may chat: a creator
 * and a business once the creator has asked to join one of its campaigns.
 */
@Injectable()
export class ConversationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly gateway: ChatGateway,
  ) {}

  /** Chats with at least one message, newest activity first. */
  async list(user: User, query: PaginationQuery) {
    const where: Prisma.ConversationWhereInput = { ...mine(user.id), lastMessageAt: { not: null } };
    const [rows, total] = await Promise.all([
      this.prisma.conversation.findMany({
        where,
        include: { ...WITH_PEOPLE, messages: { include: WITH_CAMPAIGN, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 1 } },
        orderBy: [{ lastMessageAt: 'desc' }, { id: 'desc' }],
        skip: query.skip,
        take: query.pageSize,
      }),
      this.prisma.conversation.count({ where }),
    ]);
    const unread = await this.unreadByConversation(user.id, rows.map((r) => r.id));
    const items = rows.map((r) => toConversationView(r, user.id, r.messages[0] ?? null, unread.get(r.id) ?? 0));
    return new Paginated(items, total, query.page, query.pageSize);
  }

  /** How many chats have something I haven't read, for the Inbox badge. */
  async unreadCount(user: User) {
    const conversation = this.prisma.conversation.fields;
    const count = await this.prisma.conversation.count({
      where: {
        lastMessageAt: { not: null },
        OR: [
          { businessId: user.id, OR: [{ businessReadAt: null }, { lastMessageAt: { gt: conversation.businessReadAt } }] },
          { creatorId: user.id, OR: [{ creatorReadAt: null }, { lastMessageAt: { gt: conversation.creatorReadAt } }] },
        ],
      },
    });
    return { count };
  }

  /**
   * Opens the chat with this person (a "Message" button), creating it the
   * first time. Answers CHAT_NOT_ALLOWED when they have no campaign together.
   */
  async open(user: User, otherUserId: string) {
    const other = await this.prisma.user.findUnique({ where: { id: otherUserId }, select: { id: true, role: true } });
    if (!other) throw new NotFoundException('Person not found');
    const pair =
      user.role === 'BUSINESS' && other.role === 'CREATOR'
        ? { businessId: user.id, creatorId: other.id }
        : user.role === 'CREATOR' && other.role === 'BUSINESS'
          ? { businessId: other.id, creatorId: user.id }
          : null;
    if (!pair || !(await this.linked(pair.businessId, pair.creatorId))) {
      throw apiError(HttpStatus.FORBIDDEN, 'CHAT_NOT_ALLOWED', 'You can message each other once the creator asks to join, or is invited to, one of the campaigns.');
    }
    const c = await this.ensure(pair.businessId, pair.creatorId);
    return this.get(user, c.id);
  }

  /** One chat's header: the other person and the campaigns between them. */
  async get(user: User, id: string) {
    const c = await this.prisma.conversation.findFirst({ where: { id, ...mine(user.id) }, include: WITH_PEOPLE });
    if (!c) throw new NotFoundException('Chat not found');
    const between = { creatorId: c.creatorId, campaign: { businessId: c.businessId } };
    const campaign = { select: { id: true, title: true, status: true } };
    const [applications, invites] = await Promise.all([
      this.prisma.campaignApplication.findMany({ where: between, select: { status: true, createdAt: true, campaign }, orderBy: { createdAt: 'desc' } }),
      this.prisma.campaignInvite.findMany({ where: between, select: { createdAt: true, campaign }, orderBy: { createdAt: 'desc' } }),
    ]);
    // Invited campaigns the creator hasn't asked to join yet show as INVITED.
    const rows = [
      ...applications.map((a) => ({ at: a.createdAt, campaign: a.campaign, status: a.status as string })),
      ...invites.filter((i) => !applications.some((a) => a.campaign.id === i.campaign.id)).map((i) => ({ at: i.createdAt, campaign: i.campaign, status: 'INVITED' })),
    ].sort((x, y) => y.at.getTime() - x.at.getTime());
    return {
      id: c.id,
      other: personOf(sideOf(c, user.id) === 'business' ? c.creator : c.business),
      otherReadAt: theirReadAt(c, user.id),
      /** Campaigns between them, newest first: PENDING, APPROVED, DECLINED, or INVITED (not asked to join yet). */
      campaigns: rows.map((r) => ({ id: r.campaign.id, title: r.campaign.title, campaignStatus: r.campaign.status, requestStatus: r.status })),
    };
  }

  /** I read the chat up to now. The other side sees "Seen". */
  async markRead(user: User, id: string) {
    const c = await this.mineOrThrow(user, id);
    const readAt = myReadAt(c, user.id);
    if (c.lastMessageAt && (!readAt || c.lastMessageAt > readAt)) {
      const now = new Date();
      await this.prisma.conversation.update({
        where: { id },
        data: sideOf(c, user.id) === 'business' ? { businessReadAt: now } : { creatorReadAt: now },
      });
      this.gateway.emit([c.businessId, c.creatorId], 'read', { conversationId: id, readerId: user.id, readAt: now });
    }
    return { ok: true };
  }

  /** The chat for this pair, created the first time. */
  ensure(businessId: string, creatorId: string) {
    return this.prisma.conversation.upsert({
      where: { businessId_creatorId: { businessId, creatorId } },
      create: { businessId, creatorId },
      update: {},
    });
  }

  /** A chat I'm in; someone else's answers 404 like a missing one. */
  async mineOrThrow(user: User, id: string) {
    const c = await this.prisma.conversation.findFirst({ where: { id, ...mine(user.id) } });
    if (!c) throw new NotFoundException('Chat not found');
    return c;
  }

  /** The creator asked to join, or was invited to, at least one of the business's campaigns. */
  private async linked(businessId: string, creatorId: string) {
    const [applied, invited] = await Promise.all([
      this.prisma.campaignApplication.findFirst({ where: { creatorId, campaign: { businessId } }, select: { id: true } }),
      this.prisma.campaignInvite.findFirst({ where: { creatorId, businessId }, select: { id: true } }),
    ]);
    return !!(applied || invited);
  }

  /** Messages from the other side after I last read, per chat. One query for the whole page. */
  private async unreadByConversation(userId: string, ids: string[]) {
    if (!ids.length) return new Map<string, number>();
    const rows = await this.prisma.$queryRaw<{ conversation_id: string; count: bigint }[]>`
      SELECT m."conversation_id", COUNT(*) AS count
      FROM "messages" m
      JOIN "conversations" v ON v."id" = m."conversation_id"
      WHERE m."conversation_id" IN (${Prisma.join(ids.map((id) => Prisma.sql`${id}::uuid`))})
        AND m."sender_id" IS DISTINCT FROM ${userId}::uuid
        AND m."created_at" > COALESCE(
          CASE WHEN v."business_id" = ${userId}::uuid THEN v."business_read_at" ELSE v."creator_read_at" END,
          'epoch'::timestamp
        )
      GROUP BY m."conversation_id"`;
    return new Map(rows.map((r) => [r.conversation_id, Number(r.count)]));
  }
}
