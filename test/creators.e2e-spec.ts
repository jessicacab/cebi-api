import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { TokenVerifier } from '../src/auth/token-verifier.service.js';
import { SocialLinks } from '../src/integrations/social/social-links.js';
import { FileStorage } from '../src/integrations/supabase/file-storage.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { campaignBody, fakeLinks, fakeStorage, makeVerifier, PREFIX } from './support/creator-fakes.js';

// Find creators for businesses: the directory, picks, invites and shortlist.
// Other test files add creators at the same time, so lists are narrowed with
// q=crtest (our handles) and the business is in its own city.
const { idFor, verifier } = makeVerifier('creators.example.com');
const CITY = 'Testville';

type Card = { id: string; handle: string; followers: number; near: boolean; match: { score: number; reasons: string[] } | null; shortlisted: boolean; campaigns: { campaignId: string; status: string }[]; track: { campaignsDone: number; onTimePct: number | null } };

describe('Find creators (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const ids: Record<string, string> = {};
  let campaignId: string;
  const as = (who: string) => ({ Authorization: `Bearer test|${who}` });
  const http = () => request(app.getHttpServer());
  const list = async (query: Record<string, string | boolean> = {}) =>
    (await http().get('/v1/business/creators').query({ q: 'crtest', ...query }).set(as('shop')).expect(200)).body;
  const handles = (cards: Card[]) => cards.map((c) => c.handle);
  const card = async (handle: string): Promise<Card> => (await list()).data.find((c: Card) => c.handle === handle);

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(TokenVerifier)
      .useValue(verifier)
      .overrideProvider(FileStorage)
      .useValue(fakeStorage)
      .overrideProvider(SocialLinks)
      .useValue(fakeLinks)
      .compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    await prisma.user.deleteMany({ where: { email: { endsWith: '@creators.example.com' } } });

    for (const [who, name, city] of [['shop', 'Test Shop', CITY], ['shop2', 'Other Shop', 'Cebu City']]) {
      await http().get('/v1/users/me').set(as(who)).expect(200);
      await prisma.user.update({
        where: { authId: idFor(who) },
        data: { name, role: 'BUSINESS', onboardedAt: new Date(), businessProfile: { create: { city, category: 'cafe' } } },
      });
    }
    // Mia: food in our city, 12k on TikTok. Ben: travel in our city, 60k. Joy: beauty elsewhere, Instagram, nothing connected.
    const creators: [string, string, string, string[], string[], [string, number][]][] = [
      ['mia', 'Mia', CITY, ['food'], ['TIKTOK'], [['TIKTOK', 12000]]],
      ['ben', 'Ben', CITY, ['travel'], ['TIKTOK', 'YOUTUBE'], [['TIKTOK', 40000], ['YOUTUBE', 20000]]],
      ['joy', 'Joy', 'Mandaue', ['beauty'], ['INSTAGRAM'], []],
    ];
    for (const [who, name, city, niches, platforms, accounts] of creators) {
      await http().get('/v1/users/me').set(as(who)).expect(200);
      await http().post('/v1/onboarding').set(as(who)).send({ role: 'CREATOR', name, handle: `crtest.${who}`, city, niches, platforms }).expect(201);
      ids[who] = (await http().get('/v1/users/me').set(as(who)).expect(200)).body.data.id;
      for (const [platform, followers] of accounts) {
        await prisma.creatorSocialAccount.create({
          data: { userId: ids[who], platform: platform as 'TIKTOK', providerAccountId: `crtest-${who}-${platform}`, handle: `@${who}`, followers },
        });
      }
    }
    ids.shop2 = (await http().get('/v1/users/me').set(as('shop2')).expect(200)).body.data.id;
    ids.shop = (await http().get('/v1/users/me').set(as('shop')).expect(200)).body.data.id;
  });

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { email: { endsWith: '@creators.example.com' } } });
    await app.close();
  });

  it('lists real creators, best fit first, with their numbers', async () => {
    const res = await list();
    expect(handles(res.data)).toEqual(['crtest.mia', 'crtest.ben', 'crtest.joy']);
    expect(res.meta).toMatchObject({ total: 3, page: 1 });
    const [mia, ben, joy] = res.data as Card[];
    expect(mia).toMatchObject({
      name: 'Mia',
      city: CITY,
      niches: ['food'],
      platforms: ['TIKTOK'],
      accounts: [{ platform: 'TIKTOK', followers: 12000 }],
      followers: 12000,
      near: true,
      match: { score: 95, reasons: [`In ${CITY}`, 'Fits your food content', expect.stringContaining('TikTok')] },
      track: { campaignsDone: 0, onTimePct: null },
      shortlisted: false,
      campaigns: [],
    });
    expect(ben.followers).toBe(60000);
    expect(ben.match!.score).toBeLessThan(mia.match!.score);
    expect(joy).toMatchObject({ near: false, followers: 0, accounts: [] });
  });

  it('filters by niche, near me and followers', async () => {
    expect(handles((await list({ niche: 'food' })).data)).toEqual(['crtest.mia']);
    expect(handles((await list({ near: true })).data)).toEqual(['crtest.mia', 'crtest.ben']);
    expect(handles((await list({ size: '50k+' })).data)).toEqual(['crtest.ben']);
    expect(handles((await list({ size: '10k-50k' })).data)).toEqual(['crtest.mia']);
    // Nothing connected: only under "any".
    expect(handles((await list({ size: 'under10k' })).data)).toEqual([]);
    expect(handles((await list({ q: 'crtest.jo' })).data)).toEqual(['crtest.joy']);
    await http().get('/v1/business/creators').query({ niche: 'cooking' }).set(as('shop')).expect(400);
    await http().get('/v1/business/creators').set(as('mia')).expect(403);
  });

  it('invites creators to a live campaign and leaves out who it cannot', async () => {
    const typeId = (await prisma.contentType.findUniqueOrThrow({ where: { slug: 'sponsored-content' } })).id;
    const created = await http().post('/v1/business/campaigns').set(as('shop')).send(campaignBody(typeId, 'Kape Week', ['TIKTOK'])).expect(201);
    campaignId = created.body.data.id;
    const invite = (body: object, who = 'shop', id = campaignId) => http().post(`/v1/business/campaigns/${id}/invites`).set(as(who)).send(body);

    // Drafts can't be invited to.
    expect((await invite({ creatorIds: [ids.mia] }).expect(409)).body.error.code).toBe('CAMPAIGN_NOT_LIVE');
    await http().post(`/v1/business/campaigns/${campaignId}/publish`).set(as('shop')).expect(200);

    // Picks for the campaign: on TikTok, not Joy (Instagram only). Mia first: same city and food.
    const picks = (await http().get('/v1/business/creators/picks').set(as('shop')).expect(200)).body.data;
    expect(picks.campaign).toEqual({ id: campaignId, title: 'Kape Week' });
    expect(picks.area).toBe(CITY);
    expect(picks.invitable).toEqual([{ id: campaignId, title: 'Kape Week', contentTypeName: expect.any(String), platforms: ['TIKTOK'], applyBy: expect.any(String), slotsLeft: 2 }]);
    expect(picks.picks[0].handle).toBe('crtest.mia');
    expect(handles(picks.picks)).not.toContain('crtest.joy');

    const res = await invite({ creatorIds: [ids.mia, ids.ben, ids.joy, ids.shop2], message: 'We would love to have you!' }).expect(200);
    expect(res.body.data.invited).toEqual([ids.mia, ids.ben]);
    expect(res.body.data.skipped).toEqual([
      { creatorId: ids.joy, code: 'NOT_ON_PLATFORM', message: expect.any(String) },
      { creatorId: ids.shop2, code: 'NOT_A_CREATOR', message: expect.any(String) },
    ]);
    expect((await invite({ creatorIds: [ids.mia] }).expect(200)).body.data.skipped[0].code).toBe('ALREADY_INVITED');
    await invite({ creatorIds: [ids.mia] }, 'shop2').expect(404);
    await invite({ creatorIds: [] }).expect(400);

    // Mia hears about it, and the chat opens with the note.
    const note = (await http().get('/v1/notifications').set(as('mia')).expect(200)).body.data[0];
    expect(note).toMatchObject({ type: 'CAMPAIGN_INVITE', title: 'Test Shop invited you', campaignId });
    const chat = (await http().get('/v1/conversations').set(as('mia')).expect(200)).body.data[0];
    expect(chat).toMatchObject({ other: { name: 'Test Shop' }, lastMessage: { preview: 'We would love to have you!' } });
    const detail = (await http().get(`/v1/conversations/${chat.id}`).set(as('mia')).expect(200)).body.data;
    expect(detail.campaigns).toEqual([{ id: campaignId, title: 'Kape Week', campaignStatus: 'LIVE', requestStatus: 'INVITED' }]);
    // Ben was only invited, and can message the business.
    await http().post('/v1/conversations').set(as('ben')).send({ userId: ids.shop }).expect(200);

    // Invited creators drop out of picks; cards show where they stand.
    const after = (await http().get('/v1/business/creators/picks').set(as('shop')).expect(200)).body.data;
    expect(handles(after.picks)).not.toContain('crtest.mia');
    expect((await card('crtest.mia')).campaigns).toEqual([{ campaignId, status: 'INVITED' }]);
    await http().post(`/v1/campaigns/${campaignId}/applications`).set(as('mia')).send({}).expect(201);
    expect((await card('crtest.mia')).campaigns).toEqual([{ campaignId, status: 'PENDING' }]);
  });

  it('saves a shortlist', async () => {
    await http().put(`/v1/business/creators/${ids.joy}/shortlist`).set(as('shop')).expect(200);
    await http().put(`/v1/business/creators/${ids.joy}/shortlist`).set(as('shop')).expect(200);
    expect(handles((await list({ shortlisted: true })).data)).toEqual(['crtest.joy']);
    expect((await card('crtest.joy')).shortlisted).toBe(true);
    // Another business's shortlist is its own.
    expect((await http().get('/v1/business/creators').query({ q: 'crtest', shortlisted: true }).set(as('shop2')).expect(200)).body.data).toEqual([]);
    await http().delete(`/v1/business/creators/${ids.joy}/shortlist`).set(as('shop')).expect(200);
    expect((await list({ shortlisted: true })).data).toEqual([]);
    await http().put(`/v1/business/creators/${ids.shop2}/shortlist`).set(as('shop')).expect(404);
  });

  it('shows a profile with their Cebi track record and content', async () => {
    // Mia is approved, sends on time, gets approved and paid, and it goes out on Cebi.
    const apps = (await http().get(`/v1/business/campaigns/${campaignId}/applications`).set(as('shop')).expect(200)).body.data.applications;
    await http().post(`/v1/business/campaigns/${campaignId}/applications/${apps[0].id}/approve`).set(as('shop')).expect(200);
    const piece = await prisma.creatorDeliverable.findFirstOrThrow({ where: { applicationId: apps[0].id } });
    await http().post(`/v1/creator/deliverables/${piece.id}/submit`).set(as('mia')).send({ contentUrl: `${PREFIX}studio/mia/kape.mp4` }).expect(200);
    await http().post(`/v1/business/deliverables/${piece.id}/approve`).set(as('shop')).expect(200);
    await http().post(`/v1/business/campaigns/${campaignId}/applications/${apps[0].id}/paid`).set(as('shop')).expect(200);
    await prisma.piecePost.create({ data: { pieceId: piece.id, destination: 'CEBI', status: 'POSTED', scheduledFor: new Date(), postedAt: new Date() } });

    const profile = (await http().get(`/v1/business/creators/${ids.mia}`).set(as('shop')).expect(200)).body.data;
    expect(profile).toMatchObject({
      handle: 'crtest.mia',
      track: { campaignsDone: 1, onTimePct: 100 },
      memberSince: expect.any(String),
      recentWork: [{ pieceId: piece.id, kind: 'VIDEO', mediaUrl: `${PREFIX}studio/mia/kape.mp4`, campaignTitle: 'Kape Week', businessName: 'Test Shop' }],
    });
    await http().get(`/v1/business/creators/${ids.shop2}`).set(as('shop')).expect(404);
  });
});
