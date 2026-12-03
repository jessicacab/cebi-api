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

/** A Manila calendar month, for admin usage reports (credits use `creditCycle`). */
export const manilaMonth = (now = new Date()) => {
  const [y, m] = todayInManila(now).split('-').map(Number);
  const next = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
  return {
    key: `${y}-${String(m).padStart(2, '0')}`,
    start: manilaMidnight(`${y}-${String(m).padStart(2, '0')}-01`),
    resetsAt: manilaMidnight(`${next}-01`),
  };
};

const daysIn = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();
const dayKey = (y: number, m: number, d: number) => `${y}-${String(m).padStart(2, '0')}-${String(Math.min(d, daysIn(y, m))).padStart(2, '0')}`;

/**
 * Each person's credit month (owner, 2026-12-03): it renews on their own day,
 * not on the 1st. `anchor` is the day it started: the day they joined (Free),
 * or the day Pro renews. Days past a month's end use its last day (31 in
 * February renews on the 28th or 29th). Manila days.
 */
export const creditCycle = (anchor: Date, now = new Date()) => {
  const anchorDay = Number(todayInManila(anchor).slice(8, 10));
  const [y, m, d] = todayInManila(now).split('-').map(Number);
  const thisMonth = Math.min(anchorDay, daysIn(y, m));
  // Started this month on the anchor day, or last month if that day hasn't come yet.
  const [sy, sm] = d >= thisMonth ? [y, m] : m === 1 ? [y - 1, 12] : [y, m - 1];
  const [ny, nm] = sm === 12 ? [sy + 1, 1] : [sy, sm + 1];
  return { start: manilaMidnight(dayKey(sy, sm, anchorDay)), resetsAt: manilaMidnight(dayKey(ny, nm, anchorDay)) };
};

/** "2026-12" to its Manila start and end, for admin reports. */
export const monthRange = (key: string) => manilaMonth(manilaMidnight(`${key}-15`));
