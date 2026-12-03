import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { apiError } from '../../common/errors.js';
import type { Env } from '../../config/env.js';
import type { AiAction, Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { creditCycle, creditsFor, manilaDayStart, tierOf } from './plan-rules.js';

export interface SpendOptions {
  /** A campaign basic on a campaign: no credits, only the daily fair limit. */
  free?: boolean;
  /** AI clip length, for its per-second cost. */
  seconds?: number;
  /** Images made (Enhance), for cost tracking. */
  units?: number;
}

type Tx = Prisma.TransactionClient;

const LIMIT_MESSAGES: Partial<Record<AiAction, string>> = {
  ENHANCE: "You've used today's photo enhancements. Try again tomorrow.",
  CLIP: "You've used today's AI clips. Try again tomorrow.",
};
const DATE = new Intl.DateTimeFormat('en-PH', { month: 'long', day: 'numeric', timeZone: 'Asia/Manila' });

/**
 * Counts AI use against the person's plan (cebi-payments skill,
 * "Subscription plans"). Stored in the database, so limits survive restarts
 * and the team can see real usage. Call `spend` before the AI work and
 * `refund` when that work fails.
 */
@Injectable()
export class AiCredits {
  private readonly logger = new Logger('AiCredits');
  /** Credits each plan includes per month. */
  readonly included: Record<'FREE' | 'PRO', number>;
  private readonly daily: { basics: number; ENHANCE: number; CLIP: number };

  constructor(
    private readonly prisma: PrismaService,
    config: ConfigService<Env, true>,
  ) {
    this.included = {
      FREE: config.get('AI_CREDITS_FREE', { infer: true }),
      PRO: config.get('AI_CREDITS_PRO', { infer: true }),
    };
    this.daily = {
      basics: config.get('AI_DAILY_LIMIT', { infer: true }),
      ENHANCE: config.get('AI_IMAGE_DAILY_LIMIT', { infer: true }),
      CLIP: config.get('AI_VIDEO_DAILY_LIMIT', { infer: true }),
    };
  }

  /**
   * Credits included, used and left in this person's credit month. Pro with
   * an end date renews on that day; everyone else on the day they joined.
   */
  async balance(userId: string, now = new Date(), tx: Tx = this.prisma) {
    const [sub, user] = await Promise.all([
      tx.subscription.findUnique({ where: { userId } }),
      tx.user.findUniqueOrThrow({ where: { id: userId }, select: { createdAt: true } }),
    ]);
    const tier = tierOf(sub, now);
    const cycle = creditCycle(tier === 'PRO' && sub?.expiresAt ? sub.expiresAt : user.createdAt, now);
    const used = await tx.aiUse.aggregate({ where: { userId, refundedAt: null, createdAt: { gte: cycle.start } }, _sum: { credits: true } });
    const included = this.included[tier];
    const spent = used._sum.credits ?? 0;
    return { tier, sub, included, used: spent, left: Math.max(0, included - spent), resetsAt: cycle.resetsAt };
  }

  /**
   * Records one use, or refuses: AI_LIMIT_REACHED (429) past a daily limit,
   * OUT_OF_CREDITS (402) when the month's credits can't cover it. One person's
   * uses are checked one at a time, so two taps can't overspend.
   * Returns the use id, for `refund`.
   */
  async spend(userId: string, action: AiAction, opts: SpendOptions = {}, now = new Date()): Promise<string> {
    const credits = opts.free ? 0 : creditsFor(action, opts.seconds);
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${userId}))`;
      await this.checkDaily(tx, userId, action, !!opts.free, now);
      if (credits > 0) {
        const { left, resetsAt } = await this.balance(userId, now, tx);
        if (credits > left) {
          throw apiError(
            HttpStatus.PAYMENT_REQUIRED,
            'OUT_OF_CREDITS',
            `You've used this month's AI credits. Go Pro, or wait until ${DATE.format(resetsAt)} for more.`,
          );
        }
      }
      const use = await tx.aiUse.create({
        data: { userId, action, credits, units: action === 'CLIP' ? (opts.seconds ?? 0) : (opts.units ?? 1) },
      });
      return use.id;
    });
  }

  private async checkDaily(tx: Tx, userId: string, action: AiAction, free: boolean, now: Date) {
    const since = manilaDayStart(now);
    const capped = action === 'ENHANCE' || action === 'CLIP';
    if (!free && !capped) return;
    const limit = capped ? this.daily[action] : this.daily.basics;
    const count = await tx.aiUse.count({
      where: { userId, refundedAt: null, createdAt: { gte: since }, ...(capped ? { action } : { credits: 0 }) },
    });
    if (count >= limit) {
      throw apiError(
        HttpStatus.TOO_MANY_REQUESTS,
        'AI_LIMIT_REACHED',
        LIMIT_MESSAGES[action] ?? "You've used today's AI suggestions. Try again tomorrow.",
      );
    }
  }

  /** Spends, runs the AI work, and gives the credits back if the work fails. */
  async run<T>(userId: string, action: AiAction, opts: SpendOptions, work: () => Promise<T>): Promise<T> {
    const useId = await this.spend(userId, action, opts);
    try {
      return await work();
    } catch (error) {
      await this.refund(useId);
      throw error;
    }
  }

  /** Gives the credits back when the AI work failed. Never throws. */
  async refund(useId: string): Promise<void> {
    await this.prisma.aiUse
      .updateMany({ where: { id: useId, refundedAt: null }, data: { refundedAt: new Date() } })
      .catch((error) => this.logger.warn(`Could not refund AI use ${useId}: ${String(error)}`));
  }
}
