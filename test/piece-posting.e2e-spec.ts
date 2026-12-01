import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { TokenVerifier } from '../src/auth/token-verifier.service.js';
import { SocialLinks } from '../src/integrations/social/social-links.js';
import { FileStorage } from '../src/integrations/supabase/file-storage.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { campaignBody, day, fakeLinks, fakeStorage, makeVerifier, PREFIX, signInOn } from './support/creator-fakes.js';

// Posting approved pieces from Cebi, and Watch. Real app + local test database
// (.env.test); sign-in, storage and bundle.social are faked.
const { idFor, verifier } = makeVerifier('posting.example.com');

describe('Posting from Cebi and Watch (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const as = (who: string) => ({ Authorization: `Bearer test|${who}` });
  const http = () => request(app.getHttpServer());

  const liveCampaign = async (title: string, platforms: string[]) => {
    const typeId = (await prisma.contentType.findUniqueOrThrow({ where: { slug: 'sponsored-content' } })).id;
    const res = await http().post('/v1/business/campaigns').set(as('shop')).send(campaignBody(typeId, title, platforms)).expect(201);
    await http().post(`/v1/business/campaigns/${res.body.data.id}/publish`).set(as('shop')).expect(200);
    return res.body.data.id as string;
  };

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
    await prisma.user.deleteMany({ where: { email: { endsWith: '@posting.example.com' } } });

    await http().get('/v1/users/me').set(as('shop')).expect(200);
    await prisma.user.update({
      where: { authId: idFor('shop') },
      data: { name: 'Posting Shop', role: 'BUSINESS', onboardedAt: new Date(), businessProfile: { create: { city: 'Cebu City', category: 'cafe' } } },
    });
    // Rina and Rina 2 are creators; Rina connects her real TikTok.
    for (const [who, handle] of [['rina', 'rina.post'], ['rina2', 'rina.post.two']]) {
      await http().get('/v1/users/me').set(as(who)).expect(200);
      await http().post('/v1/onboarding').set(as(who)).send({ role: 'CREATOR', name: who, handle, platforms: ['TIKTOK'], city: 'Cebu City' }).expect(201);
    }
    await http().post('/v1/creator/profile/accounts/tiktok/connect').set(as('rina')).send({ redirectUrl: 'cebi://connect/tiktok' }).expect(200);
    const team = (await prisma.creatorProfile.findFirstOrThrow({ where: { user: { authId: idFor('rina') } } })).socialTeamId!;
    signInOn(team, { id: 'acc-tt-post', platform: 'TIKTOK', username: 'rina.post', followers: 900 });
    await http().post('/v1/creator/profile/accounts/tiktok/sync').set(as('rina')).send({}).expect(200);
  });

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { email: { endsWith: '@posting.example.com' } } });
    await app.close();
  });

  it('posts an approved file to the connected account, now or scheduled, with the paid-partnership label', async () => {
    const campaignId = await liveCampaign('Posting Week', ['TIKTOK']);
    // Posting window from today, so "now" is allowed.
    await prisma.campaign.update({ where: { id: campaignId }, data: { publishStart: new Date(`${day(0)}T00:00:00Z`), publishEnd: new Date(`${day(10)}T00:00:00Z`) } });
    await http().post(`/v1/campaigns/${campaignId}/applications`).set(as('rina')).send({}).expect(201);
    const list = await http().get(`/v1/business/campaigns/${campaignId}/applications`).set(as('shop')).expect(200);
    const applicationId = list.body.data.applications[0].id;
    await http().post(`/v1/business/campaigns/${campaignId}/applications/${applicationId}/approve`).set(as('shop')).expect(200);
    const piece = await prisma.creatorDeliverable.findFirstOrThrow({ where: { applicationId } });
    const options = (path = '') => http().get(`/v1/creator/deliverables/${piece.id}/post${path}`).set(as('rina'));
    const post = (body: object) => http().post(`/v1/creator/deliverables/${piece.id}/post`).set(as('rina')).send(body);
    const tiktok = { privacy: 'PUBLIC_TO_EVERYONE', allowComments: true, allowDuet: false, allowStitch: true };

    // Not approved yet.
    expect((await options().expect(200)).body.data.problem.code).toBe('NOT_APPROVED');

    // A file from Studio (our storage), approved by the business.
    const file = `${PREFIX}studio/rina/video-1.mp4`;
    await prisma.campaign.update({ where: { id: campaignId }, data: { hashtags: ['#KapeWeek', '#UbeLatte'], mentions: ['@kape'] } });
    await http().post(`/v1/creator/deliverables/${piece.id}/submit`).set(as('rina')).send({ contentUrl: file, caption: 'Ube latte! #KapeWeek' }).expect(200);

    // The business reviews it in the app: the file, the creator and what the caption still misses.
    const review = (await http().get(`/v1/business/deliverables/${piece.id}`).set(as('shop')).expect(200)).body.data;
    expect(review).toMatchObject({
      status: 'SUBMITTED',
      contentKind: 'FILE',
      contentUrl: file,
      creator: { handle: 'rina.post' },
      campaign: { title: 'Posting Week', hashtags: ['#KapeWeek', '#UbeLatte'], postsOnCreatorAccount: true },
      checks: [
        { label: '#KapeWeek', ok: true },
        { label: '#UbeLatte', ok: false },
        { label: 'Mention @kape', ok: false },
      ],
    });
    await http().get(`/v1/business/deliverables/${piece.id}`).set(as('rina')).expect(403);

    await http().post(`/v1/business/deliverables/${piece.id}/approve`).set(as('shop')).expect(200);

    let o = (await options().expect(200)).body.data;
    const plat = (x: { platforms: { platform: string }[] }, name: string) => x.platforms.find((p) => p.platform === name) as Record<string, any>;
    expect(o).toMatchObject({ canPost: true, problem: null, caption: 'Ube latte! #KapeWeek', cebi: null });
    expect(plat(o, 'TIKTOK')).toMatchObject({ requested: true, canPost: true, labels: ['Branded content (Paid partnership)'], account: { handle: '@rina.post' } });
    expect(plat(o, 'INSTAGRAM')).toMatchObject({ requested: false, canPost: false, problem: { code: 'NOT_CONNECTED' } });
    expect(o.tiktok.privacyLevelOptions).toContain('PUBLIC_TO_EVERYONE');

    expect((await post({ platforms: ['TIKTOK'] }).expect(400)).body.error.code).toBe('TIKTOK_SETTINGS_REQUIRED');
    expect((await post({ platforms: ['TIKTOK'], tiktok: { ...tiktok, privacy: 'SELF_ONLY' } }).expect(400)).body.error.code).toBe('BRANDED_CONTENT_PRIVATE');
    expect((await post({ platforms: ['TIKTOK'], tiktok, at: new Date(Date.now() - 3600_000).toISOString() }).expect(400)).body.error.code).toBe('POST_TIME_PASSED');
    expect((await post({ platforms: ['INSTAGRAM'] }).expect(409)).body.error.code).toBe('NOT_CONNECTED');
    // No posting window: any time works, even before the campaign's dates.
    expect((await post({ platforms: ['TIKTOK'], tiktok, at: `${day(12)}T04:00:00Z` }).expect(200)).body.data).toBeTruthy();

    // That scheduled both Cebi and TikTok; cancel both.
    o = (await options().expect(200)).body.data;
    expect(o.cebi).toMatchObject({ destination: 'CEBI', status: 'SCHEDULED' });
    expect(plat(o, 'TIKTOK').post).toMatchObject({ status: 'SCHEDULED', scheduledFor: new Date(`${day(12)}T04:00:00Z`).toISOString() });
    expect(fakeLinks.posts.at(-1)).toMatchObject({ platform: 'TIKTOK', format: 'VIDEO', caption: 'Ube latte! #KapeWeek', referenceKey: `${piece.id}:TIKTOK`, tiktok });
    expect(fakeLinks.uploads.at(-1)).toBe(file);
    expect((await post({ platforms: ['TIKTOK'], tiktok }).expect(409)).body.error.code).toBe('ALREADY_SCHEDULED');
    await http().delete(`/v1/creator/deliverables/${piece.id}/post/tiktok`).set(as('rina')).expect(200);
    expect(fakeLinks.deleted).toContain('post-' + fakeLinks.posts.length);
    o = (await http().delete(`/v1/creator/deliverables/${piece.id}/post/cebi`).set(as('rina')).expect(200)).body.data;
    expect(o.cebi).toBeNull();
    expect(plat(o, 'TIKTOK').post).toBeNull();
    await http().delete(`/v1/creator/deliverables/${piece.id}/post/cebi`).set(as('rina')).expect(409);

    // Cebi only, now: it's on Cebi right away; TikTok can still be added later.
    o = (await post({ platforms: [] }).expect(200)).body.data;
    expect(o.cebi).toMatchObject({ status: 'POSTED' });
    expect(plat(o, 'TIKTOK')).toMatchObject({ canPost: true, post: null });

    // Add TikTok and Instagram now: a failing one doesn't stop the other, and can be tried again.
    const team = (await prisma.creatorProfile.findFirstOrThrow({ where: { handle: 'rina.post' } })).socialTeamId!;
    signInOn(team, { id: 'acc-ig-post', platform: 'INSTAGRAM', username: 'rina.post.ig', followers: 300 });
    await http().post('/v1/creator/profile/accounts/instagram/sync').set(as('rina')).send({}).expect(200);
    fakeLinks.failNextPost = true;
    o = (await post({ platforms: ['TIKTOK', 'INSTAGRAM'], tiktok }).expect(200)).body.data;
    expect(plat(o, 'TIKTOK').post).toMatchObject({ status: 'FAILED', error: "Couldn't send it to TikTok. Please try again." });
    expect(plat(o, 'INSTAGRAM').post).toMatchObject({ status: 'PUBLISHING' });
    expect(fakeLinks.posts.at(-1)).toMatchObject({ platform: 'INSTAGRAM', sponsorInstagram: null });
    o = (await post({ platforms: ['TIKTOK'], tiktok }).expect(200)).body.data;
    expect(plat(o, 'TIKTOK').post).toMatchObject({ status: 'PUBLISHING' });

    // The provider says they're live: Collabs and Ongoing show each destination with its link.
    const collabPiece = async () =>
      (await http().get('/v1/creator/collabs').set(as('rina')).expect(200)).body.data.ongoing
        .flatMap((c: { pieces: { id: string }[] }) => c.pieces)
        .find((x: { id: string }) => x.id === piece.id);
    fakeLinks.postState = { status: 'POSTED', permalink: 'https://www.tiktok.com/@rina.post/video/42', error: null };
    await prisma.piecePost.updateMany({ where: { pieceId: piece.id }, data: { checkedAt: null } });
    const posting = (await collabPiece()).posting;
    expect(posting.ready).toBe(true);
    expect(posting.posts.map((x: { destination: string }) => x.destination)).toEqual(['CEBI', 'TIKTOK', 'INSTAGRAM']);
    expect(posting.posts[1]).toMatchObject({ status: 'POSTED', url: 'https://www.tiktok.com/@rina.post/video/42' });
    const ongoing = (await http().get('/v1/business/campaigns/ongoing').set(as('shop')).expect(200)).body.data;
    const bizPiece = ongoing.flatMap((c: { creators: { pieces: { id: string }[] }[] }) => c.creators.flatMap((x) => x.pieces)).find((x: { id: string }) => x.id === piece.id);
    expect(bizPiece.posting.posts[1]).toMatchObject({ destination: 'TIKTOK', status: 'POSTED' });
    expect(plat((await options().expect(200)).body.data, 'TIKTOK').problem.code).toBe('ALREADY_POSTED');
  });

  it("won't post a link, a UGC piece, or without a connected account", async () => {
    const campaignId = await liveCampaign('Posting Link Week', ['TIKTOK']);
    await http().post(`/v1/campaigns/${campaignId}/applications`).set(as('rina')).send({}).expect(201);
    const list = await http().get(`/v1/business/campaigns/${campaignId}/applications`).set(as('shop')).expect(200);
    await http().post(`/v1/business/campaigns/${campaignId}/applications/${list.body.data.applications[0].id}/approve`).set(as('shop')).expect(200);
    const piece = await prisma.creatorDeliverable.findFirstOrThrow({ where: { applicationId: list.body.data.applications[0].id } });
    await http().post(`/v1/creator/deliverables/${piece.id}/submit`).set(as('rina')).send({ contentUrl: 'https://www.tiktok.com/@rina/video/7' }).expect(200);
    await http().post(`/v1/business/deliverables/${piece.id}/approve`).set(as('shop')).expect(200);
    const problem = async () => (await http().get(`/v1/creator/deliverables/${piece.id}/post`).set(as('rina')).expect(200)).body.data.problem?.code;
    expect(await problem()).toBe('NOT_A_FILE');

    await prisma.creatorDeliverable.update({ where: { id: piece.id }, data: { contentUrl: `${PREFIX}studio/rina/v2.mp4` } });
    const me = (await http().get('/v1/users/me').set(as('rina')).expect(200)).body.data;
    await prisma.creatorSocialAccount.update({ where: { userId_platform: { userId: me.id, platform: 'TIKTOK' } }, data: { needsReconnection: true } });
    const tiktokProblem = (await http().get(`/v1/creator/deliverables/${piece.id}/post`).set(as('rina')).expect(200)).body.data.platforms[0].problem.code;
    expect(tiktokProblem).toBe('NEEDS_RECONNECT');
    await prisma.creatorSocialAccount.update({ where: { userId_platform: { userId: me.id, platform: 'TIKTOK' } }, data: { needsReconnection: false } });
    // Someone else's piece is not found.
    await http().get(`/v1/creator/deliverables/${piece.id}/post`).set(as('rina2')).expect(404);
  });

  it('shows content that went out through Cebi in Watch, from its post time', async () => {
    const feed = async (query: Record<string, string> = {}, who = 'shop') => (await http().get('/v1/feed').query(query).set(as(who)).expect(200)).body.data;
    const ids = (d: { items: { id: string }[] }) => d.items.map((i) => i.id);
    const posted = await prisma.creatorDeliverable.findFirstOrThrow({ where: { campaign: { title: 'Posting Week' } } });
    const other = await prisma.creatorDeliverable.findFirstOrThrow({ where: { campaign: { title: 'Posting Link Week' } } });

    let d = await feed();
    expect(ids(d)).toContain(posted.id);
    expect(ids(d)).not.toContain(other.id);
    const item = d.items.find((i: { id: string }) => i.id === posted.id);
    expect(item).toMatchObject({
      kind: 'VIDEO',
      mediaUrl: `${PREFIX}studio/rina/video-1.mp4`,
      caption: 'Ube latte! #KapeWeek',
      platform: 'TIKTOK',
      postUrl: 'https://www.tiktok.com/@rina.post/video/42',
      creator: { handle: 'rina.post' },
      business: { name: 'Posting Shop', city: 'Cebu City', category: 'cafe', categoryName: 'Café' },
    });
    expect(d.categories.map((c: { id: string }) => c.id)).toContain('cafe');

    // A post scheduled for later shows only once its time comes.
    await prisma.piecePost.create({ data: { pieceId: other.id, destination: 'CEBI', status: 'SCHEDULED', scheduledFor: new Date(Date.now() + 3600_000) } });
    expect(ids(await feed())).not.toContain(other.id);
    await prisma.piecePost.updateMany({ where: { pieceId: other.id }, data: { scheduledFor: new Date(Date.now() - 60_000) } });
    expect(ids(await feed({}, 'rina'))).toContain(other.id);
    // A cancelled one (no Cebi post) never shows.
    await prisma.piecePost.deleteMany({ where: { pieceId: other.id } });
    expect(ids(await feed())).not.toContain(other.id);

    // Filters: the viewer's city, or a category.
    expect(ids(await feed({ filter: 'near' }))).toContain(posted.id);
    expect(ids(await feed({ filter: 'resort' }))).not.toContain(posted.id);
    expect(ids(await feed({ filter: 'cafe' }))).toContain(posted.id);
    await http().get('/v1/feed').query({ filter: 'bakery' }).set(as('shop')).expect(400);

    // Pages: a cursor continues after the last item.
    d = await feed();
    if (d.nextCursor) expect(ids(await feed({ cursor: d.nextCursor }))).not.toContain(d.items[0].id);
  });
});
