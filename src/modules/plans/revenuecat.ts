import { z } from 'zod';
import type { PlanSource, Subscription } from '../../generated/prisma/client.js';

/** The part of a RevenueCat webhook Cebi reads (it sends more; extra fields are ignored). */
export const REVENUECAT_BODY = z.object({
  event: z.object({
    id: z.string().min(1),
    type: z.string().min(1),
    /** The app logs in to RevenueCat with the Cebi user id. */
    app_user_id: z.string().min(1),
    product_id: z.string().nullish(),
    entitlement_ids: z.array(z.string()).nullish(),
    expiration_at_ms: z.number().nullish(),
    event_timestamp_ms: z.number(),
    store: z.string().nullish(),
  }),
});
export type RevenueCatEvent = z.infer<typeof REVENUECAT_BODY>['event'];

/** Events that start or extend Pro. */
const ACTIVE = new Set([
  'INITIAL_PURCHASE',
  'RENEWAL',
  'PRODUCT_CHANGE',
  'UNCANCELLATION',
  'NON_RENEWING_PURCHASE',
  'SUBSCRIPTION_EXTENDED',
  'TEMPORARY_ENTITLEMENT_GRANT',
]);

const SOURCES: Record<string, PlanSource> = { APP_STORE: 'APP_STORE', MAC_APP_STORE: 'APP_STORE', PLAY_STORE: 'PLAY_STORE' };

/** RevenueCat's store name (APP_STORE in webhooks, app_store in its API) to ours. */
export const sourceOf = (store: string | null | undefined): PlanSource => SOURCES[(store ?? '').toUpperCase()] ?? 'OTHER';

/** The subscription fields an event sets. */
export type PlanChange = Pick<Subscription, 'tier' | 'source' | 'productId' | 'expiresAt' | 'willRenew'>;

/**
 * What a RevenueCat event changes, or null to ignore it (other entitlements,
 * TEST, BILLING_ISSUE: the store retries and Pro lasts until it expires).
 */
export const planChangeFor = (event: RevenueCatEvent, entitlement: string, current: PlanChange | null): PlanChange | null => {
  const expiresAt = event.expiration_at_ms ? new Date(event.expiration_at_ms) : null;
  const source = sourceOf(event.store);
  const productId = event.product_id ?? current?.productId ?? null;
  if (ACTIVE.has(event.type)) {
    if (!event.entitlement_ids?.includes(entitlement)) return null;
    return { tier: 'PRO', source, productId, expiresAt, willRenew: event.type !== 'NON_RENEWING_PURCHASE' };
  }
  // A store ending doesn't take away Pro the Cebi team gave.
  if (!current || current.source === 'ADMIN') return null;
  if (event.type === 'CANCELLATION') return { ...current, willRenew: false, expiresAt: expiresAt ?? current.expiresAt };
  if (event.type === 'EXPIRATION') return { ...current, tier: 'FREE', willRenew: false, expiresAt: expiresAt ?? new Date(event.event_timestamp_ms) };
  return null;
};
