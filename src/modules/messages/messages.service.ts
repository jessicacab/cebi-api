import { BadRequestException, HttpStatus, Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { apiError } from '../../common/errors.js';
import type { Conversation, MessageKind, User } from '../../generated/prisma/client.js';
import { FileStorage } from '../../integrations/supabase/file-storage.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { IMAGE_TYPES, type UploadedImage } from '../users/profile-images.js';
import { ChatGateway } from './chat.gateway.js';
import { ConversationsService } from './conversations.service.js';
import { toMessageView, WITH_CAMPAIGN } from './message-views.js';
import type { HistoryQuery, SendMessageDto } from './dto/message.dto.js';

/** Messages per page when scrolling back. */
const PAGE = 30;

interface NewMessage {
  senderId: string | null;
  kind: MessageKind;
  body?: string | null;
  imageUrl?: string | null;
  campaignId?: string | null;
}

/** What's said in a chat: history, sending text and photos, and the lines Cebi adds. */
@Injectable()
export class MessagesService {
  private readonly logger = new Logger('Messages');

  constructor(
    private readonly prisma: PrismaService,
    private readonly conversations: ConversationsService,
    private readonly gateway: ChatGateway,
    private readonly storage: FileStorage,
  ) {}

  /** Newest first, 30 at a time; pass nextCursor as `before` for older ones. */
  async history(user: User, conversationId: string, query: HistoryQuery) {
    await this.conversations.mineOrThrow(user, conversationId);
    const rows = await this.prisma.message.findMany({
      where: { conversationId },
      include: WITH_CAMPAIGN,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: PAGE + 1,
      ...(query.before && { cursor: { id: query.before }, skip: 1 }),
    });
    const items = rows.slice(0, PAGE);
    return { items: items.map(toMessageView), nextCursor: rows.length > PAGE ? items.at(-1)!.id : null };
  }

  async sendText(user: User, conversationId: string, dto: SendMessageDto) {
    const c = await this.conversations.mineOrThrow(user, conversationId);
    await this.checkCampaign(c, dto.campaignId);
    return this.post(c, { senderId: user.id, kind: 'TEXT', body: dto.body, campaignId: dto.campaignId ?? null });
  }

  /** A photo, with an optional caption. Saved in our storage under the chat. */
  async sendPhoto(user: User, conversationId: string, file: UploadedImage | undefined, caption?: string) {
    if (!file) throw new BadRequestException(['file is required']);
    const ext = IMAGE_TYPES[file.mimetype];
    if (!ext) throw apiError(HttpStatus.UNSUPPORTED_MEDIA_TYPE, 'UNSUPPORTED_FILE', 'Use a PNG, JPEG or WebP photo.');
    const c = await this.conversations.mineOrThrow(user, conversationId);
    const imageUrl = await this.storage.upload(`chats/${c.id}/${randomUUID()}.${ext}`, file.buffer, file.mimetype);
    return this.post(c, { senderId: user.id, kind: 'PHOTO', body: caption || null, imageUrl });
  }

  /**
   * A creator asked to join: opens the chat (first time) with an "asked to
   * join" line, then their note as their first message. Never throws, so a
   * chat problem can't undo the request.
   */
  async applied(applicationId: string) {
    await this.safely('applied', async () => {
      const a = await this.application(applicationId);
      const c = await this.conversations.ensure(a.campaign.businessId, a.creatorId);
      const creator = a.creator.name ?? 'A creator';
      await this.post(c, { senderId: a.creatorId, kind: 'EVENT', body: `${creator} asked to join "${a.campaign.title}"`, campaignId: a.campaignId });
      if (a.note) await this.post(c, { senderId: a.creatorId, kind: 'TEXT', body: a.note, campaignId: a.campaignId });
    });
  }

  /** The business invited the creator: opens the chat with an "invited" line, then their note. Never throws. */
  async invited(inviteId: string) {
    await this.safely('invited', async () => {
      const i = await this.prisma.campaignInvite.findUniqueOrThrow({
        where: { id: inviteId },
        include: { campaign: { select: { title: true } }, business: { select: { name: true } }, creator: { select: { name: true } } },
      });
      const c = await this.conversations.ensure(i.businessId, i.creatorId);
      const line = `${i.business.name ?? 'The business'} invited ${i.creator.name ?? 'the creator'} to "${i.campaign.title}"`;
      await this.post(c, { senderId: i.businessId, kind: 'EVENT', body: line, campaignId: i.campaignId });
      if (i.message) await this.post(c, { senderId: i.businessId, kind: 'TEXT', body: i.message, campaignId: i.campaignId });
    });
  }

  /** The business approved the creator: a line in their chat. Never throws. */
  async approved(applicationId: string) {
    await this.safely('approved', async () => {
      const a = await this.application(applicationId);
      const c = await this.conversations.ensure(a.campaign.businessId, a.creatorId);
      const business = a.campaign.business.name ?? 'The business';
      const creator = a.creator.name ?? 'the creator';
      await this.post(c, { senderId: a.campaign.businessId, kind: 'EVENT', body: `${business} approved ${creator} for "${a.campaign.title}"`, campaignId: a.campaignId });
    });
  }

  /**
   * Saves a message, moves the chat to the top for both, counts it as read
   * by the sender, and pushes it live to both people's phones.
   */
  private async post(c: Conversation, m: NewMessage) {
    const message = await this.prisma.$transaction(async (tx) => {
      const created = await tx.message.create({ data: { conversationId: c.id, ...m }, include: WITH_CAMPAIGN });
      const senderRead = m.senderId === c.businessId ? { businessReadAt: created.createdAt } : m.senderId === c.creatorId ? { creatorReadAt: created.createdAt } : {};
      await tx.conversation.update({
        where: { id: c.id },
        data: { lastMessageAt: created.createdAt, lastSenderId: m.senderId, ...senderRead },
      });
      return created;
    });
    const view = toMessageView(message);
    this.gateway.emit([c.businessId, c.creatorId], 'message', { conversationId: c.id, message: view });
    return view;
  }

  /** A message can be tagged with a campaign only if it's one between these two. */
  private async checkCampaign(c: Conversation, campaignId?: string) {
    if (!campaignId) return;
    const where = { creatorId: c.creatorId, campaignId, campaign: { businessId: c.businessId } };
    const [applied, invited] = await Promise.all([
      this.prisma.campaignApplication.findFirst({ where, select: { id: true } }),
      this.prisma.campaignInvite.findFirst({ where, select: { id: true } }),
    ]);
    if (!applied && !invited) throw new BadRequestException(['campaignId must be a campaign between you two']);
  }

  private application(id: string) {
    return this.prisma.campaignApplication.findUniqueOrThrow({
      where: { id },
      include: { creator: { select: { name: true } }, campaign: { include: { business: { select: { name: true } } } } },
    });
  }

  private async safely(what: string, run: () => Promise<void>) {
    try {
      await run();
    } catch (e) {
      this.logger.warn(`Couldn't add the ${what} line to the chat: ${(e as Error).message}`);
    }
  }
}
