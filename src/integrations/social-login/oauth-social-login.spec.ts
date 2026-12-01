import { HttpException } from '@nestjs/common';
import { UnsecuredJWT } from 'jose';
import { OAuthSocialLogin } from './oauth-social-login.js';

// The providers' replies are faked: nothing here reaches the internet.
const values: Record<string, string | undefined> = {
  PUBLIC_API_URL: 'https://api.cebi.test',
  GOOGLE_CLIENT_ID: 'gid',
  GOOGLE_CLIENT_SECRET: 'gsecret',
  FACEBOOK_APP_ID: 'fid',
  FACEBOOK_APP_SECRET: 'fsecret',
  TIKTOK_CLIENT_KEY: 'tkey',
  TIKTOK_CLIENT_SECRET: 'tsecret',
  INSTAGRAM_APP_ID: 'iid',
};
const social = new OAuthSocialLogin({ get: (k: string) => values[k] } as never);

const fetchMock = vi.fn();
const reply = (body: unknown, status = 200) => fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(body), { status }));
const sent = (call: number) => ({
  url: new URL(fetchMock.mock.calls[call][0] as string),
  form: Object.fromEntries((fetchMock.mock.calls[call][1].body ?? new URLSearchParams()) as URLSearchParams),
});
const codeOf = async (promise: Promise<unknown>) => {
  const error = await promise.catch((e: unknown) => e);
  expect(error).toBeInstanceOf(HttpException);
  return ((error as HttpException).getResponse() as { code: string }).code;
};

const googleToken = (claims: Record<string, unknown> = {}) =>
  new UnsecuredJWT({ sub: 'g-1', email: 'Maya@Gmail.com', email_verified: true, nonce: 'n1', iss: 'https://accounts.google.com', aud: 'gid', ...claims })
    .setExpirationTime('1h')
    .encode();

describe('OAuthSocialLogin', () => {
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('is off without both keys', () => {
    expect(social.enabled('GOOGLE')).toBe(true);
    expect(social.enabled('INSTAGRAM')).toBe(false);
    expect(() => social.authUrl('INSTAGRAM', 's', 'n')).toThrow("Instagram login isn't available yet.");
  });

  it('builds the sign-in pages', () => {
    const google = new URL(social.authUrl('GOOGLE', 's1', 'n1'));
    expect(Object.fromEntries(google.searchParams)).toMatchObject({
      client_id: 'gid',
      state: 's1',
      nonce: 'n1',
      scope: 'openid email profile',
      redirect_uri: 'https://api.cebi.test/v1/auth/social/google/callback',
    });
    const tiktok = new URL(social.authUrl('TIKTOK', 's1', 'n1'));
    expect(tiktok.searchParams.get('client_key')).toBe('tkey');
    expect(tiktok.href).not.toContain('tsecret');
  });

  it('trusts a Google email only when Google verified it', async () => {
    reply({ id_token: googleToken() });
    expect(await social.identify('GOOGLE', 'c', 'n1')).toEqual({ id: 'g-1', verifiedEmail: 'maya@gmail.com', label: 'maya@gmail.com' });
    expect(sent(0).form).toMatchObject({ code: 'c', client_secret: 'gsecret', grant_type: 'authorization_code' });

    reply({ id_token: googleToken({ email_verified: false }) });
    expect((await social.identify('GOOGLE', 'c', 'n1')).verifiedEmail).toBeNull();
  });

  it.each([
    ['another attempt', { nonce: 'other' }],
    ['another app', { aud: 'someone-else' }],
    ['another issuer', { iss: 'https://evil.test' }],
  ])('refuses a Google token for %s', async (_name, claims) => {
    reply({ id_token: googleToken(claims) });
    expect(await codeOf(social.identify('GOOGLE', 'c', 'n1'))).toBe('SOCIAL_LOGIN_FAILED');
  });

  it('reads a Facebook account and never trusts its email', async () => {
    reply({ access_token: 'fb' });
    reply({ id: '123', name: 'Maya', email: 'maya@gmail.com' });
    expect(await social.identify('FACEBOOK', 'c', 'n')).toEqual({ id: '123', verifiedEmail: null, label: 'Maya' });
    expect(sent(1).url.searchParams.get('appsecret_proof')).toMatch(/^[0-9a-f]{64}$/);
  });

  it('reads a TikTok account, whose replies say error "ok"', async () => {
    reply({ open_id: 'open-1', access_token: 'tt' });
    reply({ data: { user: { open_id: 'open-1', display_name: 'Maya Eats' } }, error: { code: 'ok' } });
    expect(await social.identify('TIKTOK', 'c', 'n')).toEqual({ id: 'open-1', verifiedEmail: null, label: 'Maya Eats' });
    expect(sent(0).form).toMatchObject({ client_key: 'tkey' });
  });

  it('treats a TikTok error sent with status 200 as a failure', async () => {
    reply({ error: 'invalid_grant', error_description: 'bad code' });
    expect(await codeOf(social.identify('TIKTOK', 'c', 'n'))).toBe('SOCIAL_LOGIN_FAILED');
  });

  describe('Instagram', () => {
    beforeAll(() => (values.INSTAGRAM_APP_SECRET = 'isecret'));
    afterAll(() => (values.INSTAGRAM_APP_SECRET = undefined));

    it.each([
      ['wrapped', (body: object) => ({ data: [body] })],
      ['flat', (body: object) => body],
    ])('reads %s replies', async (_name, shape) => {
      reply(shape({ access_token: 'ig' }));
      reply(shape({ id: '178414', username: 'mayaeats' }));
      expect(await social.identify('INSTAGRAM', 'c', 'n')).toEqual({ id: '178414', verifiedEmail: null, label: '@mayaeats' });
    });

    it('refuses a number as an id, because long ones get rounded', async () => {
      reply({ access_token: 'ig' });
      reply({ id: 17841400000000000, username: 'mayaeats' });
      expect(await codeOf(social.identify('INSTAGRAM', 'c', 'n'))).toBe('SOCIAL_LOGIN_FAILED');
    });
  });

  it('answers SOCIAL_LOGIN_FAILED when the provider is down', async () => {
    fetchMock.mockRejectedValueOnce(new Error('network'));
    expect(await codeOf(social.identify('GOOGLE', 'c', 'n1'))).toBe('SOCIAL_LOGIN_FAILED');
  });
});
