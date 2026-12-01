import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ThrottlerGuard } from '@nestjs/throttler';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { TokenVerifier } from '../src/auth/token-verifier.service.js';
import type { LoginProvider } from '../src/generated/prisma/client.js';
import { SocialLogin, type SocialPerson } from '../src/integrations/social-login/social-login.js';
import { SupabaseAuth } from '../src/integrations/supabase/supabase-auth.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

// Real app + local test database; Supabase and the providers are fakes.
const RUN = randomUUID().slice(0, 8);
const MAYA = { authId: randomUUID(), email: `maya-${RUN}@social.test` };
const BEN = { authId: randomUUID(), email: `ben-${RUN}@social.test` };
const SUSPENDED = { authId: randomUUID(), email: `sus-${RUN}@social.test` };
const PHONE_ONLY = { authId: randomUUID(), email: undefined };
/** In our database, but its Supabase account now has another email. */
const STALE = { authId: randomUUID(), email: `stale-${RUN}@social.test` };
const everyone = [MAYA, BEN, SUSPENDED, PHONE_ONLY, STALE];

const supabaseEmail = new Map<string, string | undefined>([
  [MAYA.authId, MAYA.email],
  [BEN.authId, BEN.email],
  [SUSPENDED.authId, SUSPENDED.email],
  [STALE.authId, `moved-${RUN}@social.test`],
]);

const fakeSupabase = {
  canSignInAs: true,
  signOut: vi.fn(async () => undefined),
  signInAs: vi.fn(async (authId: string, email?: string) => {
    const current = supabaseEmail.get(authId);
    if (!current || (email && email !== current)) return null;
    return {
      accessToken: `tok|${authId}`,
      refreshToken: `ref|${authId}`,
      expiresAt: new Date(Date.now() + 3600_000),
      identity: { authId, email: current },
    };
  }),
};

/** What each provider code turns into. */
const people = new Map<string, SocialPerson>();
const fakeSocial = {
  enabled: (provider: LoginProvider) => provider !== 'INSTAGRAM',
  authUrl: (provider: LoginProvider, state: string) => `https://${provider.toLowerCase()}.test/auth?state=${state}`,
  identify: vi.fn(async (_provider: LoginProvider, code: string) => people.get(code)!),
};
const personCode = (person: Partial<SocialPerson> & { id: string }) => {
  const code = `code-${randomUUID()}`;
  people.set(code, { verifiedEmail: null, label: null, ...person, id: `${person.id}-${RUN}` });
  return code;
};

describe('Social login (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const api = () => request(app.getHttpServer());
  const bearer = (u: { authId: string }) => ({ Authorization: `Bearer tok|${u.authId}` });

  const REDIRECT = 'cebi://social-return';
  const newSecret = () => {
    const codeVerifier = randomBytes(32).toString('hex');
    return { codeVerifier, codeChallenge: createHash('sha256').update(codeVerifier).digest('base64url') };
  };

  /** Starts an attempt (a link when `as` is given). */
  const start = async (provider: string, as?: { authId: string }) => {
    const { codeVerifier, codeChallenge } = newSecret();
    const path = as ? `/v1/users/me/logins/${provider}/start` : `/v1/auth/social/${provider}/start`;
    const res = await api().post(path).set(as ? bearer(as) : {}).send({ redirectUrl: REDIRECT, codeChallenge }).expect(200);
    return { codeVerifier, state: new URL(res.body.data.authUrl).searchParams.get('state')! };
  };
  const callback = (provider: string, query: Record<string, string>) => api().get(`/v1/auth/social/${provider}/callback`).query(query);
  /** Up to the point where the app holds a ticket. */
  const getTicket = async (provider: string, code: string, as?: { authId: string }) => {
    const { codeVerifier, state } = await start(provider, as);
    const res = await callback(provider, { state, code }).expect(302);
    return { codeVerifier, ticket: new URL(res.headers.location).searchParams.get('ticket')! };
  };
  // Get the ticket before creating the request: supertest opens its server when a request is created.
  const login = async (provider: string, code: string) => {
    const body = await getTicket(provider, code);
    return api().post('/v1/auth/social/login').send(body);
  };
  const link = async (provider: string, code: string, as: { authId: string }) => {
    const body = await getTicket(provider, code, as);
    return api().post('/v1/users/me/logins').set(bearer(as)).send(body);
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(SupabaseAuth)
      .useValue(fakeSupabase)
      .overrideProvider(SocialLogin)
      .useValue(fakeSocial)
      .overrideProvider(TokenVerifier)
      .useValue({
        verify: async (token: string) => {
          const user = everyone.find((u) => token === `tok|${u.authId}`);
          if (!user) throw new Error('bad token');
          return { sub: user.authId, email: user.email };
        },
      })
      // These tests make more calls a minute than one phone may.
      .overrideGuard(ThrottlerGuard)
      .useValue({ canActivate: () => true })
      .compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    await prisma.user.createMany({
      data: everyone.map((u) => ({ ...u, status: u === SUSPENDED ? ('SUSPENDED' as const) : ('ACTIVE' as const) })),
    });
  });

  afterAll(async () => {
    await prisma.socialLoginAttempt.deleteMany({ where: { redirectUrl: REDIRECT } });
    await prisma.user.deleteMany({ where: { authId: { in: everyone.map((u) => u.authId) } } });
    await app.close();
  });

  describe('logging in', () => {
    it.each(['google', 'facebook', 'tiktok'])('tells an unknown %s user to register first, and creates nothing', async (provider) => {
      const email = `nobody-${RUN}@social.test`;
      const res = await login(provider, personCode({ id: 'nobody', verifiedEmail: email }));
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('NOT_REGISTERED');
      expect(res.body.error.message).toContain('Please register first');
      // Other test files add users too, so look for this person only.
      expect(await prisma.user.count({ where: { email } })).toBe(0);
      expect(await prisma.loginIdentity.count({ where: { providerAccountId: `nobody-${RUN}` } })).toBe(0);
    });

    it('opens the account with the same verified email, without linking it', async () => {
      const res = await login('google', personCode({ id: 'g-maya', verifiedEmail: MAYA.email }));
      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({ accessToken: `tok|${MAYA.authId}`, user: { email: MAYA.email } });
      expect(await prisma.loginIdentity.count({ where: { user: { authId: MAYA.authId } } })).toBe(0);
    });

    it("does not match our copy of an email Supabase no longer has for that user", async () => {
      const res = await login('google', personCode({ id: 'g-stale', verifiedEmail: STALE.email }));
      expect(res.body.error.code).toBe('NOT_REGISTERED');
    });

    it('keeps suspended users out', async () => {
      const res = await login('google', personCode({ id: 'g-sus', verifiedEmail: SUSPENDED.email }));
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('ACCOUNT_SUSPENDED');
      expect(fakeSupabase.signOut).toHaveBeenCalled();
    });
  });

  describe('linking in Settings', () => {
    it('needs a signed-in user', async () => {
      await api().get('/v1/users/me/logins').expect(401);
    });

    it('links TikTok, which then logs in to that account', async () => {
      const linked = await link('tiktok', personCode({ id: 't-maya', label: 'Maya Eats' }), MAYA);
      expect(linked.status).toBe(200);
      expect(linked.body.data).toEqual([
        { provider: 'google', available: true, linked: false, label: null },
        { provider: 'facebook', available: true, linked: false, label: null },
        { provider: 'tiktok', available: true, linked: true, label: 'Maya Eats' },
        { provider: 'instagram', available: false, linked: false, label: null },
      ]);
      const res = await login('tiktok', personCode({ id: 't-maya' }));
      expect(res.body.data.accessToken).toBe(`tok|${MAYA.authId}`);
    });

    it('follows the link over the email', async () => {
      await link('google', personCode({ id: 'g-shared' }), BEN);
      const res = await login('google', personCode({ id: 'g-shared', verifiedEmail: MAYA.email }));
      expect(res.body.data.accessToken).toBe(`tok|${BEN.authId}`);
    });

    it('refuses an account another user linked', async () => {
      const res = await link('tiktok', personCode({ id: 't-maya' }), BEN);
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('LOGIN_ALREADY_LINKED');
    });

    it('replaces the linked account, so the old one stops working', async () => {
      await link('facebook', personCode({ id: 'f-old' }), MAYA);
      await link('facebook', personCode({ id: 'f-new' }), MAYA);
      expect((await login('facebook', personCode({ id: 'f-old' }))).body.error.code).toBe('NOT_REGISTERED');
      expect((await login('facebook', personCode({ id: 'f-new' }))).status).toBe(200);
    });

    it('unlinks', async () => {
      const res = await api().delete('/v1/users/me/logins/tiktok').set(bearer(MAYA)).expect(200);
      expect(res.body.data[2]).toMatchObject({ provider: 'tiktok', linked: false });
      expect((await login('tiktok', personCode({ id: 't-maya' }))).body.error.code).toBe('NOT_REGISTERED');
      await api().delete('/v1/users/me/logins/tiktok').set(bearer(MAYA)).expect(404);
    });

    it('needs an account with an email', async () => {
      const res = await api()
        .post('/v1/users/me/logins/google/start')
        .set(bearer(PHONE_ONLY))
        .send({ redirectUrl: REDIRECT, codeChallenge: newSecret().codeChallenge })
        .expect(409);
      expect(res.body.error.code).toBe('EMAIL_REQUIRED');
    });
  });

  describe('keeping logins safe', () => {
    const mayaCode = () => personCode({ id: 'g-safe', verifiedEmail: MAYA.email });
    const finish = (body: object) => api().post('/v1/auth/social/login').send(body);

    it('refuses a ticket without the secret of the app that started', async () => {
      const { ticket } = await getTicket('google', mayaCode());
      const res = await finish({ ticket, codeVerifier: newSecret().codeVerifier }).expect(400);
      expect(res.body.error.code).toBe('SOCIAL_LOGIN_EXPIRED');
    });

    it('uses a ticket once, even when sent twice at the same time', async () => {
      const body = await getTicket('google', mayaCode());
      const results = await Promise.all([finish(body), finish(body)]);
      expect(results.map((r) => r.status).sort()).toEqual([200, 400]);
    });

    it('keeps login and link tickets apart, and links only for the user who started', async () => {
      const forMaya = await getTicket('google', mayaCode(), MAYA);
      await finish(forMaya).expect(400);
      await api().post('/v1/users/me/logins').set(bearer(BEN)).send(forMaya).expect(400);
      const forLogin = await getTicket('google', mayaCode());
      await api().post('/v1/users/me/logins').set(bearer(MAYA)).send(forLogin).expect(400);
    });

    it('never puts the provider code in the link to the app', async () => {
      const { state } = await start('google');
      const code = mayaCode();
      const res = await callback('google', { state, code }).expect(302);
      expect(res.headers.location).toMatch(/^cebi:\/\/social-return\?ticket=[\w-]{43}#done$/);
      expect(res.headers.location).not.toContain(code);
      // The same return can't be replayed for a second ticket.
      await callback('google', { state, code }).expect(400);
    });

    it('refuses unknown, mixed-up and expired returns', async () => {
      await callback('google', { state: 'made-up', code: 'x' }).expect(400);
      const { state } = await start('google');
      await callback('facebook', { state, code: 'x' }).expect(400);
      await prisma.socialLoginAttempt.updateMany({
        where: { stateHash: createHash('sha256').update(state).digest('base64url') },
        data: { expiresAt: new Date(Date.now() - 1000) },
      });
      const page = await callback('google', { state, code: 'x' }).expect(400);
      expect(page.text).toContain('This login has expired');
    });

    it('goes back to the app when the person cancels', async () => {
      const { state } = await start('facebook');
      const res = await callback('facebook', { state, error: 'access_denied' }).expect(302);
      expect(new URL(res.headers.location).searchParams.get('error')).toBe('CANCELLED');
    });

    it('only returns to the app, only knows four providers, and says when one is off', async () => {
      const { codeChallenge } = newSecret();
      const begin = (provider: string, redirectUrl: string) =>
        api().post(`/v1/auth/social/${provider}/start`).send({ redirectUrl, codeChallenge });
      expect((await begin('google', 'https://evil.test')).body.error.code).toBe('INVALID_REDIRECT');
      expect((await begin('myspace', REDIRECT)).body.error.code).toBe('VALIDATION_ERROR');
      const off = await begin('instagram', REDIRECT);
      expect(off.status).toBe(503);
      expect(off.body.error.code).toBe('SOCIAL_LOGIN_NOT_CONFIGURED');
    });
  });
});
