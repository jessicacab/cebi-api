import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { TokenVerifier } from '../src/auth/token-verifier.service.js';
import { StoreSubscriptions, type StoreEntitlement } from '../src/integrations/revenuecat/store-subscriptions.js';
import { AiCredits } from '../src/modules/plans/ai-credits.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

// Real app + local test database (.env.test); sign-in is faked and no store is called.
const SECRET = 'Bearer test-revenuecat-secret';
process.env.REVENUECAT_WEBHOOK_SECRET = SECRET;

const ids = new Map<string, string>();
const idFor = (name: string) => {
  if (!ids.has(name)) ids.set(name, randomUUID());
  return ids.get(name)!;
};
const fakeVerifier = {
  verify: async (token: string) => {
    if (!token.startsWith('test|')) throw new Error('bad token');
    const name = token.slice(5);
    return { sub: idFor(name), email: `${name}@plans.example.com` };
  },
};

/** Stands in for RevenueCat: what each Cebi user id has bought. */
const fakeStore = {
  enabled: true,
  bought: new Map<string, StoreEntitlement>(),
  entitlement: async (appUserId: string) => fakeStore.bought.get(appUserId) ?? null,
};

describe('Plans and AI credits (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let credits: AiCredits;
  const as = (who: string) => ({ Authorization: `Bearer test|${who}` });
  const http = () => request(app.getHttpServer());
  const userId = async (who: string) => (await prisma.user.findUniqueOrThrow({ where: { authId: idFor(who) } })).id;
  const plan = async (who: string) => (await http().get('/v1/users/me/plan').set(as(who)).expect(200)).body.data;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(TokenVerifier)
      .useValue(fakeVerifier)
      .overrideProvider(StoreSubscriptions)
      .useValue(fakeStore)
      .compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    credits = app.get(AiCredits);
    await prisma.user.deleteMany({ where: { email: { endsWith: '@plans.example.com' } } });
    for (const who of ['ana', 'ben', 'cy', 'dee', 'boss']) await http().get('/v1/users/me').set(as(who)).expect(200);
    await prisma.user.update({ where: { authId: idFor('boss') }, data: { role: 'ADMIN' } });
  });

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { email: { endsWith: '@plans.example.com' } } });
    await app.close();
  });

  it('starts everyone on Free with 50 credits, and lists what each use costs', async () => {
    const p = await plan('ana');
    expect(p).toMatchObject({ tier: 'FREE', source: null, willRenew: false, credits: { included: 50, used: 0, left: 50 } });
    expect(p.costs).toMatchObject({ PLAN: 1, MOTION: 2, ENHANCE: 5, CLIP_PER_SECOND: 5 });
    expect(p.freeOnCampaigns).toEqual(['SUGGESTION', 'PLAN', 'CAPTION', 'SUBTITLES']);
    expect(p.plans).toEqual({ FREE: 50, PRO: 500 });
  });

  it('counts credits, refuses past the month with OUT_OF_CREDITS, and gives them back on refund', async () => {
    const id = await userId('ana');
    const clip = await credits.spend(id, 'CLIP', { seconds: 8 }); // 40
    await credits.spend(id, 'ENHANCE'); // 45
    await credits.spend(id, 'ENHANCE'); // 50
    expect((await plan('ana')).credits).toMatchObject({ used: 50, left: 0 });
    await expect(credits.spend(id, 'MOTION')).rejects.toMatchObject({ response: { code: 'OUT_OF_CREDITS', statusCode: 402 } });

    await credits.refund(clip);
    await credits.refund(clip); // twice is harmless
    expect((await plan('ana')).credits).toMatchObject({ used: 10, left: 40 });
  });

  it('keeps campaign basics free, with their own daily limit', async () => {
    const id = await userId('ana'); // out of nothing: free uses don't touch credits
    await credits.spend(id, 'PLAN', { free: true });
    expect((await plan('ana')).credits.used).toBe(10);
    const day = new Date();
    await prisma.aiUse.createMany({ data: Array.from({ length: 39 }, () => ({ userId: id, action: 'CAPTION' as const, credits: 0, createdAt: day })) });
    await expect(credits.spend(id, 'CAPTION', { free: true })).rejects.toMatchObject({ response: { code: 'AI_LIMIT_REACHED' } });
  });

  it('stops Enhance at its daily limit even with credits left', async () => {
    await prisma.subscription.create({ data: { userId: await userId('ben'), tier: 'PRO', source: 'ADMIN' } });
    const id = await userId('ben');
    for (let i = 0; i < 10; i++) await credits.spend(id, 'ENHANCE');
    await expect(credits.spend(id, 'ENHANCE')).rejects.toMatchObject({ response: { code: 'AI_LIMIT_REACHED' } });
    expect((await plan('ben')).credits).toMatchObject({ included: 500, used: 50 });
  });

  it("doesn't let two taps at once overspend", async () => {
    const id = await userId('dee');
    await credits.spend(id, 'CLIP', { seconds: 8 }); // 40 used, 10 left
    const tries = await Promise.allSettled([credits.spend(id, 'ENHANCE'), credits.spend(id, 'ENHANCE'), credits.spend(id, 'ENHANCE')]);
    expect(tries.filter((t) => t.status === 'fulfilled')).toHaveLength(2);
    expect((await plan('dee')).credits.left).toBe(0);
  });

  it('lets admins give Pro (with or without an end) and take it back; others get 403', async () => {
    const cy = await userId('cy');
    await http().put(`/v1/admin/users/${cy}/plan`).set(as('ana')).send({ tier: 'PRO' }).expect(403);
    const given = await http().put(`/v1/admin/users/${cy}/plan`).set(as('boss')).send({ tier: 'PRO' }).expect(200);
    expect(given.body.data).toMatchObject({ tier: 'PRO', source: 'ADMIN', expiresAt: null, credits: { included: 500 } });

    const past = await http().put(`/v1/admin/users/${cy}/plan`).set(as('boss')).send({ tier: 'PRO', expiresAt: '2020-01-01T00:00:00Z' }).expect(400);
    expect(past.body.error.code).toBe('VALIDATION_ERROR');

    const back = await http().put(`/v1/admin/users/${cy}/plan`).set(as('boss')).send({ tier: 'FREE' }).expect(200);
    expect(back.body.data).toMatchObject({ tier: 'FREE', credits: { included: 50 } });
    await http().get(`/v1/admin/users/${randomUUID()}/plan`).set(as('boss')).expect(404);
  });

  it('reports AI use per action for admins', async () => {
    const res = await http().get('/v1/admin/ai-usage').set(as('boss')).expect(200);
    const enhance = res.body.data.byAction.find((a: { action: string }) => a.action === 'ENHANCE');
    expect(enhance.uses).toBeGreaterThanOrEqual(14);
    expect(res.body.data.refunded).toBeGreaterThanOrEqual(1);
    await http().get('/v1/admin/ai-usage?month=2026-13').set(as('boss')).expect(400);
    await http().get('/v1/admin/ai-usage').set(as('ana')).expect(403);
  });

  it('checks my plan with the store after a purchase, and ends Pro when the store says so', async () => {
    const id = await userId('dee');
    expect((await http().post('/v1/users/me/plan/sync').set(as('dee')).expect(200)).body.data).toMatchObject({ tier: 'FREE' });

    const expiresAt = new Date(Date.now() + 30 * 86400_000);
    fakeStore.bought.set(id, { active: true, expiresAt, productId: 'cebi_creator_pro_monthly', store: 'test_store', willRenew: true });
    const pro = (await http().post('/v1/users/me/plan/sync').set(as('dee')).expect(200)).body.data;
    expect(pro).toMatchObject({ tier: 'PRO', source: 'OTHER', willRenew: true, credits: { included: 500 } });

    fakeStore.bought.set(id, { active: false, expiresAt: new Date(Date.now() - 1000), productId: 'cebi_creator_pro_monthly', store: 'app_store', willRenew: false });
    expect((await http().post('/v1/users/me/plan/sync').set(as('dee')).expect(200)).body.data).toMatchObject({ tier: 'FREE' });
  });

  it('never lets the store check take away Pro the Cebi team gave', async () => {
    // ben has Pro from an admin and never bought anything.
    expect((await http().post('/v1/users/me/plan/sync').set(as('ben')).expect(200)).body.data).toMatchObject({ tier: 'PRO', source: 'ADMIN' });
  });

  describe('RevenueCat webhook', () => {
    let cyId = '';
    beforeAll(async () => {
      cyId = await userId('cy');
    });
    const hook = (body: object, auth = SECRET) => http().post('/v1/webhooks/revenuecat').set({ Authorization: auth }).send(body);
    const evt = (id: string, type: string, at: number, extra: object = {}) => ({
      api_version: '1.0',
      event: {
        id,
        type,
        app_user_id: cyId,
        product_id: 'cebi_creator_pro_monthly',
        entitlement_ids: ['pro'],
        expiration_at_ms: Date.now() + 30 * 86400_000,
        event_timestamp_ms: at,
        store: 'APP_STORE',
        environment: 'SANDBOX',
        ...extra,
      },
    });

    it('refuses a wrong secret', async () => {
      await hook(evt('e0', 'INITIAL_PURCHASE', Date.now()), 'Bearer nope').expect(401);
    });

    it('gives Pro on purchase, ignores repeats and older events, and ends it on expiration', async () => {
      const t = Date.now();
      expect((await hook(evt('e1', 'INITIAL_PURCHASE', t)).expect(200)).body.data).toEqual({ applied: true });
      expect(await plan('cy')).toMatchObject({ tier: 'PRO', source: 'APP_STORE', willRenew: true });
      expect((await hook(evt('e1', 'INITIAL_PURCHASE', t)).expect(200)).body.data).toEqual({ applied: false });

      await hook(evt('e2', 'CANCELLATION', t + 1000)).expect(200);
      expect(await plan('cy')).toMatchObject({ tier: 'PRO', willRenew: false });
      // An older event arriving late changes nothing.
      expect((await hook(evt('e0b', 'UNCANCELLATION', t - 1000)).expect(200)).body.data).toEqual({ applied: false });

      await hook(evt('e3', 'EXPIRATION', t + 2000, { expiration_at_ms: t + 2000 })).expect(200);
      expect(await plan('cy')).toMatchObject({ tier: 'FREE' });
    });

    it('acknowledges unknown people and rejects bodies that are not events', async () => {
      const res = await hook({ event: { ...evt('e4', 'INITIAL_PURCHASE', Date.now()).event, app_user_id: '$RCAnonymousID:abc' } }).expect(200);
      expect(res.body.data).toEqual({ applied: false });
      await hook({ hello: 'world' }).expect(400);
    });
  });
});
