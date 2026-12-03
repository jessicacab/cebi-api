import { BadRequestException, HttpStatus, Injectable, Logger, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, timingSafeEqual } from 'node:crypto';
import { apiError } from '../../common/errors.js';
import type { Env } from '../../config/env.js';
import { StoreSubscriptions } from '../../integrations/revenuecat/store-subscriptions.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { AiCredits } from './ai-credits.service.js';
import type { AdminSetPlanDto } from './dto/plan.dto.js';
import { CAMPAIGN_BASICS, CLIP_CREDITS_PER_SECOND, CREDIT_COSTS, monthRange } from './plan-rules.js';
import { planChangeFor, REVENUECAT_BODY, sourceOf } from './revenuecat.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const sameSecret = (a: string, b: string) =>
  timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest());

/** Plans, credits and store events (cebi-payments skill, "Subscription plans"). */
@Injectable()
export class PlansService {
  private readonly logger = new Logger('Plans');
  private readonly webhookSecret: string | undefined;
  private readonly entitlement: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly credits: AiCredits,
    private readonly store: StoreSubscriptions,
    config: ConfigService<Env, true>,
  ) {
    this.webhookSecret = config.get('REVENUECAT_WEBHOOK_SECRET', { infer: true });
    this.entitlement = config.get('REVENUECAT_ENTITLEMENT', { infer: true });
  }

  /** My plan and credits, plus what each AI use costs (the app shows these, never its own numbers). */
  async view(userId: string, now = new Date()) {
    const b = await this.credits.balance(userId, now);
    return {
      tier: b.tier,
      source: b.tier === 'PRO' ? (b.sub?.source ?? null) : null,
      expiresAt: b.tier === 'PRO' ? (b.sub?.expiresAt ?? null) : null,
      willRenew: b.tier === 'PRO' ? (b.sub?.willRenew ?? false) : false,
      credits: { included: b.included, used: b.used, left: b.left, resetsAt: b.resetsAt },
      // Both plans' monthly credits, for the Go Pro screen.
      plans: { FREE: this.credits.included.FREE, PRO: this.credits.included.PRO },
      costs: { ...CREDIT_COSTS, CLIP_PER_SECOND: CLIP_CREDITS_PER_SECOND },
      freeOnCampaigns: CAMPAIGN_BASICS,
    };
  }

  /**
   * "Check my plan": right after a purchase (or Restore) the app asks Cebi to
   * read the person's Pro from RevenueCat, so it shows at once even before
   * the webhook arrives. Never changes Pro the Cebi team gave.
   */
  async sync(userId: string) {
    const ent = await this.store.entitlement(userId, this.entitlement);
    const current = await this.prisma.subscription.findUnique({ where: { userId } });
    if (current?.source !== 'ADMIN') {
      if (ent?.active) {
        const data = { tier: 'PRO' as const, source: sourceOf(ent.store), productId: ent.productId, expiresAt: ent.expiresAt, willRenew: ent.willRenew };
        await this.prisma.subscription.upsert({ where: { userId }, create: { userId, ...data }, update: data });
      } else if (current) {
        await this.prisma.subscription.update({ where: { userId }, data: { tier: 'FREE', willRenew: false } });
      }
    }
    return this.view(userId);
  }

  async adminView(userId: string) {
    await this.mustExist(userId);
    return this.view(userId);
  }

  /** The Cebi team gives Pro (testers, partners), or takes it back. */
  async adminSet(userId: string, dto: AdminSetPlanDto) {
    await this.mustExist(userId);
    if (dto.tier === 'FREE') {
      await this.prisma.subscription.deleteMany({ where: { userId } });
    } else {
      const expiresAt = dto.expiresAt ? new Date(dto.expiresAt) : null;
      if (expiresAt && expiresAt <= new Date()) throw new BadRequestException(['expiresAt must be in the future']);
      const data = { tier: 'PRO' as const, source: 'ADMIN' as const, productId: null, expiresAt, willRenew: false };
      await this.prisma.subscription.upsert({ where: { userId }, create: { userId, ...data }, update: data });
    }
    return this.view(userId);
  }

  /** AI use in a Manila month: per action, refunds, and the 20 heaviest users. */
  async usage(monthKey: string) {
    const { start, resetsAt } = monthRange(monthKey);
    const range = { createdAt: { gte: start, lt: resetsAt } };
    const [byAction, refunded, top] = await Promise.all([
      this.prisma.aiUse.groupBy({
        by: ['action'],
        where: { ...range, refundedAt: null },
        _count: { _all: true },
        _sum: { credits: true, units: true },
      }),
      this.prisma.aiUse.count({ where: { ...range, refundedAt: { not: null } } }),
      this.prisma.aiUse.groupBy({
        by: ['userId'],
        where: { ...range, refundedAt: null },
        _count: { _all: true },
        _sum: { credits: true },
        orderBy: { _sum: { credits: 'desc' } },
        take: 20,
      }),
    ]);
    const users = await this.prisma.user.findMany({
      where: { id: { in: top.map((t) => t.userId) } },
      select: { id: true, name: true, email: true, role: true, subscription: true },
    });
    const byId = new Map(users.map((u) => [u.id, u]));
    return {
      month: monthKey,
      byAction: byAction.map((a) => ({ action: a.action, uses: a._count._all, credits: a._sum.credits ?? 0, units: a._sum.units ?? 0 })),
      refunded,
      topUsers: top.map((t) => {
        const u = byId.get(t.userId);
        return { userId: t.userId, name: u?.name ?? null, email: u?.email ?? null, role: u?.role ?? null, uses: t._count._all, credits: t._sum.credits ?? 0 };
      }),
    };
  }

  /** RevenueCat webhook: checks the secret, then applies the event once and in order. */
  async revenueCat(authorization: string | undefined, body: unknown) {
    if (!this.webhookSecret) {
      throw apiError(HttpStatus.SERVICE_UNAVAILABLE, 'WEBHOOK_NOT_CONFIGURED', 'Store webhooks are not set up yet.');
    }
    if (!authorization || !sameSecret(authorization, this.webhookSecret)) throw new UnauthorizedException('Unauthorized');
    const parsed = REVENUECAT_BODY.safeParse(body);
    if (!parsed.success) throw new BadRequestException(['Not a RevenueCat event']);
    const event = parsed.data.event;
    // Unknown people (or RevenueCat's anonymous ids) are acknowledged, so RevenueCat stops retrying.
    if (!UUID.test(event.app_user_id)) return { applied: false };
    const user = await this.prisma.user.findUnique({ where: { id: event.app_user_id }, include: { subscription: true } });
    if (!user) return { applied: false };

    const current = user.subscription;
    const at = new Date(event.event_timestamp_ms);
    if (current?.lastEventId === event.id || (current?.lastEventAt && current.lastEventAt > at)) return { applied: false };
    const change = planChangeFor(event, this.entitlement, current);
    if (!change) return { applied: false };
    const data = { ...change, lastEventId: event.id, lastEventAt: at };
    await this.prisma.subscription.upsert({ where: { userId: user.id }, create: { userId: user.id, ...data }, update: data });
    this.logger.log(`RevenueCat ${event.type} for ${user.id}: ${change.tier}`);
    return { applied: true };
  }

  private async mustExist(userId: string) {
    const found = await this.prisma.user.count({ where: { id: userId } });
    if (!found) throw new NotFoundException('Not found');
  }
}
