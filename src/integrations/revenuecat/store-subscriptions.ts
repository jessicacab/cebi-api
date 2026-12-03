import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { z } from 'zod';
import { apiError } from '../../common/errors.js';
import type { Env } from '../../config/env.js';

/** One person's Pro entitlement as the store service (RevenueCat) sees it right now. */
export interface StoreEntitlement {
  /** True while Pro is paid for (or in a trial or grace period). */
  active: boolean;
  /** Null for lifetime purchases. */
  expiresAt: Date | null;
  productId: string | null;
  /** app_store, play_store, test_store... as RevenueCat names it. */
  store: string | null;
  willRenew: boolean;
}

/**
 * Asks the store service what someone has bought. Used after a purchase in
 * the app ("check my plan"), so Pro shows at once even if the webhook is
 * late or never comes (for example RevenueCat's Test Store). Tests replace it
 * with a fake: they never call RevenueCat.
 */
export abstract class StoreSubscriptions {
  abstract readonly enabled: boolean;
  /** Null when the person never bought the entitlement. */
  abstract entitlement(appUserId: string, entitlement: string): Promise<StoreEntitlement | null>;
}

const SUBSCRIBER = z.object({
  subscriber: z.object({
    entitlements: z.record(
      z.string(),
      z.object({ expires_date: z.string().nullish(), product_identifier: z.string().nullish() }),
    ),
    subscriptions: z
      .record(z.string(), z.object({ store: z.string().nullish(), unsubscribe_detected_at: z.string().nullish() }))
      .nullish(),
  }),
});

/** RevenueCat REST API v1 with the project's secret key (server only). */
@Injectable()
export class RevenueCatSubscriptions extends StoreSubscriptions {
  private readonly logger = new Logger('RevenueCat');
  private readonly key: string | undefined;
  private readonly url = 'https://api.revenuecat.com/v1';

  constructor(config: ConfigService<Env, true>) {
    super();
    this.key = config.get('REVENUECAT_API_KEY', { infer: true });
  }

  get enabled() {
    return !!this.key;
  }

  async entitlement(appUserId: string, entitlement: string): Promise<StoreEntitlement | null> {
    if (!this.key) throw apiError(HttpStatus.SERVICE_UNAVAILABLE, 'STORE_NOT_CONFIGURED', 'In-app purchases are not set up yet.');
    let body: unknown;
    try {
      const res = await fetch(`${this.url}/subscribers/${encodeURIComponent(appUserId)}`, {
        headers: { Authorization: `Bearer ${this.key}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      body = await res.json();
    } catch (error) {
      this.logger.warn(`Could not read subscriber ${appUserId}: ${String(error)}`);
      throw apiError(HttpStatus.BAD_GATEWAY, 'STORE_UNAVAILABLE', "Couldn't check your purchase right now. Try again in a minute.");
    }
    const parsed = SUBSCRIBER.safeParse(body);
    if (!parsed.success) throw apiError(HttpStatus.BAD_GATEWAY, 'STORE_UNAVAILABLE', "Couldn't check your purchase right now. Try again in a minute.");
    const ent = parsed.data.subscriber.entitlements[entitlement];
    if (!ent) return null;
    const expiresAt = ent.expires_date ? new Date(ent.expires_date) : null;
    const sub = ent.product_identifier ? parsed.data.subscriber.subscriptions?.[ent.product_identifier] : undefined;
    return {
      active: !expiresAt || expiresAt > new Date(),
      expiresAt,
      productId: ent.product_identifier ?? null,
      store: sub?.store ?? null,
      willRenew: !!expiresAt && !sub?.unsubscribe_detected_at,
    };
  }
}
