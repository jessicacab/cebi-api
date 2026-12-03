import { planChangeFor, type PlanChange, type RevenueCatEvent } from './revenuecat.js';

const event = (type: string, extra: Partial<RevenueCatEvent> = {}): RevenueCatEvent => ({
  id: 'evt',
  type,
  app_user_id: 'user',
  product_id: 'cebi_creator_pro_monthly',
  entitlement_ids: ['pro'],
  expiration_at_ms: Date.parse('2027-01-03T00:00:00Z'),
  event_timestamp_ms: Date.parse('2026-12-03T00:00:00Z'),
  store: 'APP_STORE',
  ...extra,
});
const pro: PlanChange = {
  tier: 'PRO',
  source: 'APP_STORE',
  productId: 'cebi_creator_pro_monthly',
  expiresAt: new Date('2027-01-03T00:00:00Z'),
  willRenew: true,
};

describe('planChangeFor', () => {
  it('gives Pro on a purchase or renewal of the pro entitlement', () => {
    expect(planChangeFor(event('INITIAL_PURCHASE'), 'pro', null)).toEqual(pro);
    expect(planChangeFor(event('RENEWAL', { store: 'PLAY_STORE' }), 'pro', pro)).toEqual({ ...pro, source: 'PLAY_STORE' });
  });

  it('ignores other entitlements and unknown events', () => {
    expect(planChangeFor(event('INITIAL_PURCHASE', { entitlement_ids: ['other'] }), 'pro', null)).toBeNull();
    expect(planChangeFor(event('TEST'), 'pro', pro)).toBeNull();
    expect(planChangeFor(event('BILLING_ISSUE'), 'pro', pro)).toBeNull();
  });

  it('keeps Pro until it ends after a cancellation, then ends it on expiration', () => {
    expect(planChangeFor(event('CANCELLATION'), 'pro', pro)).toEqual({ ...pro, willRenew: false });
    expect(planChangeFor(event('EXPIRATION'), 'pro', pro)).toMatchObject({ tier: 'FREE', willRenew: false });
  });

  it("never takes away Pro the Cebi team gave", () => {
    const admin: PlanChange = { ...pro, source: 'ADMIN', expiresAt: null };
    expect(planChangeFor(event('EXPIRATION'), 'pro', admin)).toBeNull();
    expect(planChangeFor(event('CANCELLATION'), 'pro', admin)).toBeNull();
  });
});
