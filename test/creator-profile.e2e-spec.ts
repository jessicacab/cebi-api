import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { TokenVerifier } from '../src/auth/token-verifier.service.js';
import { SocialLinks } from '../src/integrations/social/social-links.js';
import { FileStorage } from '../src/integrations/supabase/file-storage.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { campaignBody, day, fakeLinks, fakeStorage, linked, makeVerifier, PREFIX, removed, signInOn, stored } from './support/creator-fakes.js';

// Real app + local test database (.env.test); sign-in, storage and bundle.social are faked.
const { idFor, verifier: fakeVerifier } = makeVerifier('profile.example.com');

describe('Creator profile (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const as = (who: string) => ({ Authorization: `Bearer test|${who}` });
  const http = () => request(app.getHttpServer());
  const profile = async (who = 'rina') => (await http().get('/v1/creator/profile').set(as(who)).expect(200)).body.data;
  const png = Buffer.from('89504e470d0a1a0a', 'hex');

  const signUpCreator = async (who: string, name: string, handle?: string) => {
    await http().get('/v1/users/me').set(as(who)).expect(200);
    const res = await http()
      .post('/v1/onboarding')
      .set(as(who))
      .send({ role: 'CREATOR', name, platforms: ['TIKTOK'], niches: ['food'], city: 'Cebu City', ...(handle && { handle }) })
      .expect(201);
    return res.body.data.creatorProfile.handle as string;
  };

  const liveCampaign = async (title: string, platforms: string[]) => {
    const typeId = (await prisma.contentType.findUniqueOrThrow({ where: { slug: 'sponsored-content' } })).id;
    const res = await http().post('/v1/business/campaigns').set(as('shop')).send(campaignBody(typeId, title, platforms)).expect(201);
    await http().post(`/v1/business/campaigns/${res.body.data.id}/publish`).set(as('shop')).expect(200);
    return res.body.data.id as string;
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(TokenVerifier)
      .useValue(fakeVerifier)
      .overrideProvider(FileStorage)
      .useValue(fakeStorage)
      .overrideProvider(SocialLinks)
      .useValue(fakeLinks)
      .compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    await prisma.user.deleteMany({ where: { email: { endsWith: '@profile.example.com' } } });

    await http().get('/v1/users/me').set(as('shop')).expect(200);
    await prisma.user.update({
      where: { authId: idFor('shop') },
      data: { name: 'Profile Shop', role: 'BUSINESS', onboardedAt: new Date(), businessProfile: { create: { city: 'Cebu City', category: 'cafe' } } },
    });
  });

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { email: { endsWith: '@profile.example.com' } } });
    await app.close();
  });

  it('makes a unique handle from the name when the creator skips it', async () => {
    expect(await signUpCreator('rina', 'Rina Profile Cruz')).toBe('rinaprofilecruz');
    expect(await signUpCreator('rina2', 'Rina Profile Cruz')).toMatch(/^rinaprofilecruz\d{2,4}$/);
    expect(await signUpCreator('tomas', 'Tomás Profile', 'tomas.profile')).toBe('tomas.profile');
  });

  it('refuses a taken or reserved handle at sign-up', async () => {
    await http().get('/v1/users/me').set(as('late')).expect(200);
    const base = { role: 'CREATOR', name: 'Late', platforms: ['TIKTOK'] };
    const taken = await http().post('/v1/onboarding').set(as('late')).send({ ...base, handle: '@Tomas.Profile' }).expect(409);
    expect(taken.body.error.code).toBe('HANDLE_TAKEN');
    const reserved = await http().post('/v1/onboarding').set(as('late')).send({ ...base, handle: 'cebi' }).expect(400);
    expect(reserved.body.error).toMatchObject({ code: 'INVALID_HANDLE', message: 'That handle is reserved.' });
  });

  it('starts with a real, empty profile', async () => {
    const p = await profile();
    expect(p).toMatchObject({
      name: 'Rina Profile Cruz',
      handle: 'rinaprofilecruz',
      city: 'Cebu City',
      niches: ['food'],
      reach: 0,
      canConnect: true,
      track: { campaignsDone: 0, piecesSent: 0, onTimePct: null, cashPaid: 0 },
      pastCampaigns: [],
    });
    expect(p.memberSince).toBeTruthy();
    expect(p.accounts.map((a: { platform: string }) => a.platform)).toEqual(['TIKTOK', 'INSTAGRAM', 'FACEBOOK', 'YOUTUBE']);
    expect(p.accounts[0]).toEqual({
      platform: 'TIKTOK',
      postsHere: true,
      connected: false,
      handle: null,
      followers: null,
      profileUrl: null,
      needsReconnection: false,
      statsUpdatedAt: null,
    });
    expect(p.accounts[1]).toMatchObject({ platform: 'INSTAGRAM', postsHere: false, connected: false });
  });

  it('changes the handle only to one that is free and allowed', async () => {
    const taken = await http().patch('/v1/creator/profile').set(as('rina')).send({ handle: 'tomas.profile' }).expect(409);
    expect(taken.body.error.code).toBe('HANDLE_TAKEN');
    const reserved = await http().patch('/v1/creator/profile').set(as('rina')).send({ handle: 'admin' }).expect(400);
    expect(reserved.body.error.details).toContain('That handle is reserved');
    await http().patch('/v1/creator/profile').set(as('rina')).send({ handle: 'rina eats' }).expect(400);

    const check = await http().get('/v1/onboarding/handles/@Tomas.Profile').set(as('rina')).expect(200);
    expect(check.body.data).toMatchObject({ available: false, reason: 'That handle is already on Cebi' });
    expect(check.body.data.suggestion).toMatch(/^tomas\.profile\d{2,4}$/);

    const saved = await http().patch('/v1/creator/profile').set(as('rina')).send({ handle: '@Rina.Eats', city: 'Mandaue' }).expect(200);
    expect(saved.body.data).toMatchObject({ handle: 'rina.eats', city: 'Mandaue' });
    const me = await http().get('/v1/users/me').set(as('rina')).expect(200);
    expect(me.body.data.creatorProfile.handle).toBe('rina.eats');
    // Your own handle counts as available.
    const own = await http().get('/v1/onboarding/handles/rina.eats').set(as('rina')).expect(200);
    expect(own.body.data.available).toBe(true);
  });

  it('connects real accounts through bundle.social, read from bundle.social and never typed', async () => {
    const connect = (who: string, platform: string, redirectUrl = 'cebi://connect/' + platform) =>
      http().post(`/v1/creator/profile/accounts/${platform}/connect`).set(as(who)).send({ redirectUrl });
    const sync = (who: string, platform: string) => http().post(`/v1/creator/profile/accounts/${platform}/sync`).set(as(who)).send({});
    const teamOf = async (who: string) => (await prisma.creatorProfile.findFirstOrThrow({ where: { user: { authId: idFor(who) } } })).socialTeamId!;

    fakeLinks.enabled = false;
    expect((await connect('rina', 'tiktok').expect(503)).body.error.code).toBe('CONNECT_NOT_CONFIGURED');
    fakeLinks.enabled = true;
    expect((await connect('rina', 'tiktok', 'https://evil.example.com/steal').expect(400)).body.error.code).toBe('INVALID_REDIRECT');
    await connect('rina', 'snapchat').expect(400);

    // bundle.social comes back to the API's return page, which knows the app link.
    const appLink = 'exp://192.168.1.5:8081/--/connect/tiktok';
    const started = await connect('rina', 'tiktok', appLink).expect(200);
    const team = await teamOf('rina');
    const authUrl = new URL(started.body.data.authUrl);
    expect(authUrl.searchParams.get('team')).toBe(team);
    const back = new URL(authUrl.searchParams.get('back')!);
    expect(back.pathname).toBe('/v1/connect/return');
    expect(back.searchParams.get('to')).toBe(appLink);
    // A second connect reuses the creator's team.
    await connect('rina', 'tiktok').expect(200);
    expect(await teamOf('rina')).toBe(team);

    // Back without finishing: nothing to save.
    expect((await sync('rina', 'tiktok').expect(409)).body.error.code).toBe('NOT_CONNECTED');

    signInOn(team, { id: 'acc-tt-1', platform: 'TIKTOK', username: 'rina.eats', profileUrl: 'https://www.tiktok.com/@rina.eats', followers: 24800 });
    const p = (await sync('rina', 'tiktok').expect(200)).body.data;
    expect(p.accounts[0]).toMatchObject({ platform: 'TIKTOK', connected: true, handle: '@rina.eats', followers: 24800, profileUrl: 'https://www.tiktok.com/@rina.eats' });
    expect(p.reach).toBe(24800);

    // Connecting Instagram also adds it to the platforms used for matching.
    signInOn(team, { id: 'acc-ig-1', platform: 'INSTAGRAM', username: 'rina.cebu', followers: 12100 });
    expect((await sync('rina', 'instagram').expect(200)).body.data.reach).toBe(36900);
    let account = (await http().get('/v1/users/me').set(as('rina')).expect(200)).body.data;
    expect(account.creatorProfile.platforms).toEqual(['TIKTOK', 'INSTAGRAM']);

    // Another creator only sees their own team.
    await connect('rina2', 'tiktok').expect(200);
    expect(await teamOf('rina2')).not.toBe(team);
    await sync('rina2', 'tiktok').expect(409);

    // A connected platform can't be unticked until it is disconnected.
    const keep = await http().patch('/v1/creator/profile').set(as('rina')).send({ platforms: ['TIKTOK'] }).expect(400);
    expect(keep.body.error.details).toContain('Disconnect your instagram account before removing instagram');
    await http().patch('/v1/creator/profile').set(as('rina')).send({ platforms: [] }).expect(400);
    await http().patch('/v1/creator/profile').set(as('rina')).send({ platforms: ['TIKTOK', 'INSTAGRAM', 'FACEBOOK'] }).expect(200);

    // Signing in with a different TikTok replaces it.
    signInOn(team, { id: 'acc-tt-2', platform: 'TIKTOK', username: 'rina.second', followers: 900 });
    expect((await sync('rina', 'tiktok').expect(200)).body.data.accounts[0]).toMatchObject({ handle: '@rina.second', followers: 900 });

    // Disconnecting removes it at bundle.social but keeps the platform ticked.
    const off = (await http().delete('/v1/creator/profile/accounts/instagram').set(as('rina')).expect(200)).body.data;
    expect(off.accounts[1]).toMatchObject({ platform: 'INSTAGRAM', postsHere: true, connected: false });
    expect(removed).toContain(`${team}:INSTAGRAM`);
    await http().delete('/v1/creator/profile/accounts/instagram').set(as('rina')).expect(404);
    account = (await http().get('/v1/users/me').set(as('rina')).expect(200)).body.data;
    expect(account.creatorProfile.platforms).toEqual(['TIKTOK', 'INSTAGRAM', 'FACEBOOK']);
  });

  it('sends the browser back into the app, and only into the app', async () => {
    const res = await http()
      .get('/v1/connect/return')
      .query({ to: 'cebi://connect/tiktok', success: 'true', socialAccountType: 'TIKTOK' })
      .expect(302);
    expect(res.headers.location).toBe('cebi://connect/tiktok?success=true&socialAccountType=TIKTOK&returned=1');
    await http().get('/v1/connect/return').query({ to: 'https://evil.example.com' }).expect(400);
    await http().get('/v1/connect/return').expect(400);
  });

  it('asks creators to connect again when the provider changes', async () => {
    const me = (await http().get('/v1/users/me').set(as('rina')).expect(200)).body.data;
    const before = await prisma.creatorProfile.findUniqueOrThrow({ where: { userId: me.id } });
    expect(before.socialProvider).toBe('bundle');
    const stale = () => prisma.creatorSocialAccount.updateMany({ where: { userId: me.id }, data: { statsUpdatedAt: new Date(Date.now() - 13 * 3600_000) } });

    // SOCIAL_PROVIDER switched to Zernio: the old accounts need connecting again.
    Object.assign(fakeLinks, { provider: 'zernio' });
    await stale();
    expect((await profile()).accounts[0]).toMatchObject({ platform: 'TIKTOK', connected: true, needsReconnection: true });
    // Connecting starts a new team at the new provider.
    await http().post('/v1/creator/profile/accounts/tiktok/connect').set(as('rina')).send({ redirectUrl: 'cebi://connect/tiktok' }).expect(200);
    const after = await prisma.creatorProfile.findUniqueOrThrow({ where: { userId: me.id } });
    expect(after).toMatchObject({ socialProvider: 'zernio' });
    expect(after.socialTeamId).not.toBe(before.socialTeamId);

    // Back to bundle.social for the rest of the tests, with the old team.
    Object.assign(fakeLinks, { provider: 'bundle' });
    await prisma.creatorProfile.update({ where: { userId: me.id }, data: { socialTeamId: before.socialTeamId, socialProvider: 'bundle' } });
    signInOn(before.socialTeamId!, { id: 'acc-tt-2', platform: 'TIKTOK', username: 'rina.second', followers: 900 });
    await http().post('/v1/creator/profile/accounts/tiktok/sync').set(as('rina')).send({}).expect(200);
  });

  it('refreshes follower counts and flags accounts that need reconnecting', async () => {
    const me = (await http().get('/v1/users/me').set(as('rina')).expect(200)).body.data;
    const team = (await prisma.creatorProfile.findUniqueOrThrow({ where: { userId: me.id } })).socialTeamId!;
    const tiktok = (followers: number, healthy = true) =>
      linked.set(team, [{ id: 'acc-tt-2', platform: 'TIKTOK', username: 'rina.second', displayName: null, profileUrl: null, followers, healthy }]);
    const age = () => prisma.creatorSocialAccount.updateMany({ where: { userId: me.id }, data: { statsUpdatedAt: new Date(Date.now() - 13 * 3600_000) } });

    tiktok(1500);
    // Fresh numbers are not read again.
    expect((await profile()).accounts[0].followers).toBe(900);
    await age();
    expect((await profile()).accounts[0]).toMatchObject({ followers: 1500, needsReconnection: false });

    tiktok(1500, false);
    await age();
    expect((await profile()).accounts[0]).toMatchObject({ connected: true, needsReconnection: true });

    // Connecting again clears it.
    tiktok(1600);
    const back = (await http().post('/v1/creator/profile/accounts/tiktok/sync').set(as('rina')).send({}).expect(200)).body.data;
    expect(back.accounts[0]).toMatchObject({ needsReconnection: false, followers: 1600 });
  });

  it('suggests the platform that would open the most campaigns', async () => {
    await liveCampaign('Profile YouTube vlog', ['YOUTUBE']);
    await liveCampaign('Profile Facebook live', ['FACEBOOK']);
    await liveCampaign('Profile YouTube shorts', ['YOUTUBE']);
    // Other test files may add live campaigns at the same time, so at least ours.
    const hint = (await profile()).unlockHint;
    expect(hint.platform).toBe('YOUTUBE');
    expect(hint.campaigns).toBeGreaterThanOrEqual(2);
  });

  it('counts finished campaigns, on-time content and cash marked paid', async () => {
    const campaignId = await liveCampaign('Profile Ube Week', ['TIKTOK']);
    await http().post(`/v1/campaigns/${campaignId}/applications`).set(as('rina')).send({}).expect(201);
    const list = await http().get(`/v1/business/campaigns/${campaignId}/applications`).set(as('shop')).expect(200);
    const applicationId = list.body.data.applications[0].id;
    await http().post(`/v1/business/campaigns/${campaignId}/applications/${applicationId}/approve`).set(as('shop')).expect(200);

    const piece = await prisma.creatorDeliverable.findFirstOrThrow({ where: { applicationId } });
    const url = 'https://www.tiktok.com/@rina.second/video/1';
    await http().post(`/v1/creator/deliverables/${piece.id}/submit`).set(as('rina')).send({ contentUrl: url }).expect(200);
    let p = await profile();
    expect(p.track).toMatchObject({ campaignsDone: 0, piecesSent: 1, onTimePct: 100 });

    await http().post(`/v1/business/deliverables/${piece.id}/approve`).set(as('shop')).expect(200);
    await http().post(`/v1/business/campaigns/${campaignId}/applications/${applicationId}/paid`).set(as('shop')).expect(200);
    p = await profile();
    expect(p.track).toEqual({ campaignsDone: 1, piecesSent: 1, onTimePct: 100, cashPaid: 1500 });
    expect(p.pastCampaigns).toEqual([
      expect.objectContaining({
        campaignId,
        title: 'Profile Ube Week',
        businessName: 'Profile Shop',
        earned: 1500,
        posts: [{ platform: 'TIKTOK', format: 'VIDEO', url }],
      }),
    ]);
  });

  it('counts a piece first sent after the due day as late, even once fixed', async () => {
    await prisma.creatorDeliverable.updateMany({
      where: { application: { creator: { authId: idFor('rina') } } },
      data: { firstSubmittedAt: new Date(`${day(30)}T03:00:00Z`) },
    });
    expect((await profile()).track.onTimePct).toBe(0);
  });

  it('uploads, replaces and removes the profile photo', async () => {
    const first = await http().post('/v1/creator/profile/photo').set(as('rina')).attach('file', png, { filename: 'me.png', contentType: 'image/png' }).expect(200);
    const url1 = first.body.data.avatarUrl as string;
    expect(url1).toMatch(new RegExp(`creators/${first.body.data.id}/photo-\\d+\\.png$`));

    const second = await http().post('/v1/creator/profile/photo').set(as('rina')).attach('file', png, { filename: 'me.png', contentType: 'image/png' }).expect(200);
    expect(second.body.data.avatarUrl).not.toBe(url1);
    expect(stored.has(url1.slice(PREFIX.length))).toBe(false);

    const wrong = await http().post('/v1/creator/profile/photo').set(as('rina')).attach('file', Buffer.from('hi'), { filename: 'a.txt', contentType: 'text/plain' }).expect(415);
    expect(wrong.body.error.code).toBe('UNSUPPORTED_FILE');

    const removed = await http().delete('/v1/creator/profile/photo').set(as('rina')).expect(200);
    expect(removed.body.data.avatarUrl).toBeNull();
    expect((await profile()).avatarUrl).toBeNull();
  });

  it('is only for creators', async () => {
    await http().get('/v1/creator/profile').set(as('shop')).expect(403);
    await http().patch('/v1/creator/profile').set(as('shop')).send({ city: 'X' }).expect(403);
    await http().post('/v1/creator/profile/accounts/tiktok/connect').set(as('shop')).send({ redirectUrl: 'cebi://x' }).expect(403);
  });
});
