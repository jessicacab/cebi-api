import { RevenueCatSubscriptions } from './store-subscriptions.js';

const reply = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });
const make = (key?: string) => new RevenueCatSubscriptions({ get: () => key } as never);

describe('RevenueCatSubscriptions', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('reads the Pro entitlement with the secret key', async () => {
    const future = new Date(Date.now() + 86400_000).toISOString();
    const fetchMock = vi.fn().mockResolvedValue(
      reply(200, {
        subscriber: {
          entitlements: { pro: { expires_date: future, product_identifier: 'cebi_pro_monthly' } },
          subscriptions: { cebi_pro_monthly: { store: 'app_store', unsubscribe_detected_at: null } },
        },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const ent = await make('sk_test').entitlement('user-1', 'pro');
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.revenuecat.com/v1/subscribers/user-1');
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe('Bearer sk_test');
    expect(ent).toEqual({ active: true, expiresAt: new Date(future), productId: 'cebi_pro_monthly', store: 'app_store', willRenew: true });
  });

  it('says not active once expired, not renewing once cancelled, and null when never bought', async () => {
    const past = new Date(Date.now() - 86400_000).toISOString();
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        reply(200, {
          subscriber: {
            entitlements: { pro: { expires_date: past, product_identifier: 'p' } },
            subscriptions: { p: { store: 'play_store', unsubscribe_detected_at: past } },
          },
        }),
      ),
    );
    expect(await make('sk').entitlement('u', 'pro')).toMatchObject({ active: false, willRenew: false, store: 'play_store' });
    expect(await make('sk').entitlement('u', 'other')).toBeNull();
  });

  it('answers STORE_NOT_CONFIGURED without a key and STORE_UNAVAILABLE when RevenueCat fails', async () => {
    await expect(make().entitlement('u', 'pro')).rejects.toMatchObject({ response: { code: 'STORE_NOT_CONFIGURED' } });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(reply(500, {})));
    await expect(make('sk').entitlement('u', 'pro')).rejects.toMatchObject({ response: { code: 'STORE_UNAVAILABLE' } });
  });
});
