import type { AiAction, PlanTier, Subscription } from '../../generated/prisma/client.js';
import { todayInManila } from '../campaigns/campaign-rules.js';

/** Credits per AI use (cebi-payments skill, "Subscription plans"). AI clips cost per second. */
export const CREDIT_COSTS: Record<Exclude<AiAction, 'CLIP'>, number> = {
  SUGGESTION: 1,
  PLAN: 1,
  CAPTION: 1,
  SUBTITLES: 1,
  MOTION: 2,
  ENHANCE: 5,
};
export const CLIP_CREDITS_PER_SECOND = 5;

/** Campaign basics: free on a campaign (only a fair daily limit), credits elsewhere. */
export const CAMPAIGN_BASICS: readonly AiAction[] = ['SUGGESTION', 'PLAN', 'CAPTION', 'SUBTITLES'];

/** What one use costs. */
export const creditsFor = (action: AiAction, seconds = 0): number =>
  action === 'CLIP' ? CLIP_CREDITS_PER_SECOND * seconds : CREDIT_COSTS[action];

/** Pro while the plan hasn't ended. Admin grants without an end never end. */
export const tierOf = (sub: Pick<Subscription, 'tier' | 'expiresAt'> | null, now = new Date()): PlanTier =>
  sub?.tier === 'PRO' && (!sub.expiresAt || sub.expiresAt > now) ? 'PRO' : 'FREE';

/** Manila midnight of a "2026-12-01" day (the Philippines has no daylight saving). */
const manilaMidnight = (day: string) => new Date(`${day}T00:00:00+08:00`);

/** Start of today in Manila, for daily limits. */
export const manilaDayStart = (now = new Date()): Date => manilaMidnight(todayInManila(now));

/** The credit month: Manila calendar month, and when the next one starts. */
export const manilaMonth = (now = new Date()) => {
  const [y, m] = todayInManila(now).split('-').map(Number);
  const next = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
  return {
    key: `${y}-${String(m).padStart(2, '0')}`,
    start: manilaMidnight(`${y}-${String(m).padStart(2, '0')}-01`),
    resetsAt: manilaMidnight(`${next}-01`),
  };
};

/** "2026-12" to its Manila start and end, for admin reports. */
export const monthRange = (key: string) => manilaMonth(manilaMidnight(`${key}-15`));
