import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Paginated, type PaginationQuery } from '../../common/dto/pagination.js';
import type { NotificationType, Prisma, User } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';

const WITH_ACTOR = {
  actor: { select: { name: true, avatarUrl: true, businessProfile: { select: { logoUrl: true } } } },
} satisfies Prisma.NotificationInclude;
type Row = Prisma.NotificationGetPayload<{ include: typeof WITH_ACTOR }>;

/** One notification as the apps show it. campaignId and pieceId say which screen it opens. */
const toView = (n: Row) => ({
  id: n.id,
  type: n.type,
  title: n.title,
  body: n.body,
  read: !!n.readAt,
  createdAt: n.createdAt,
  campaignId: n.campaignId,
  pieceId: n.pieceId,
  actor: n.actor && { name: n.actor.name, avatarUrl: n.actor.avatarUrl ?? n.actor.businessProfile?.logoUrl ?? null },
});

export interface NewNotification {
  userId: string;
  type: NotificationType;
  title: string;
  body: string;
  actorId?: string | null;
  campaignId?: string | null;
  pieceId?: string | null;
}

/** The bell: what each user should know about, newest first, and what they have seen. */
@Injectable()
export class NotificationsService {
  private readonly logger = new Logger('Notifications');

  constructor(private readonly prisma: PrismaService) {}

  async list(user: User, query: PaginationQuery) {
    const where = { userId: user.id };
    const [rows, total] = await Promise.all([
      this.prisma.notification.findMany({
        where,
        include: WITH_ACTOR,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: query.skip,
        take: query.pageSize,
      }),
      this.prisma.notification.count({ where }),
    ]);
    return new Paginated(rows.map(toView), total, query.page, query.pageSize);
  }

  async unreadCount(user: User) {
    const count = await this.prisma.notification.count({ where: { userId: user.id, readAt: null } });
    return { count };
  }

  /** Marks one as seen (opening it). Someone else's answers 404, like a missing one. */
  async markRead(user: User, id: string) {
    const found = await this.prisma.notification.findFirst({ where: { id, userId: user.id }, select: { readAt: true } });
    if (!found) throw new NotFoundException('Notification not found');
    if (!found.readAt) await this.prisma.notification.update({ where: { id }, data: { readAt: new Date() } });
    return { ok: true };
  }

  async markAllRead(user: User) {
    await this.prisma.notification.updateMany({ where: { userId: user.id, readAt: null }, data: { readAt: new Date() } });
    return { ok: true };
  }

  /**
   * Saves notifications. Never throws: a notification that fails to save must
   * not undo the approval, payment or post that caused it.
   */
  async send(...items: NewNotification[]) {
    if (!items.length) return;
    try {
      await this.prisma.notification.createMany({ data: items });
    } catch (e) {
      this.logger.warn(`Couldn't save ${items.map((i) => i.type).join(', ')}: ${(e as Error).message}`);
    }
  }
}
