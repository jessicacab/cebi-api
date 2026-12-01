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

// The bell: notifications for each side as a campaign moves along. Real app +
// local test database (.env.test); sign-in, storage and the social provider are faked.
const { idFor, verifier } = makeVerifier('notify.example.com');

type Note = { id: string; type: string; title: string; body: string; read: boolean; campaignId: string | null; pieceId: string | null; actor: { name: string | null } | null };

describe('Notifications (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const as = (who: string) => ({ Authorization: `Bearer test|${who}` });
  const http = () => request(app.getHttpServer());
  const list = async (who: string, query: Record<string, number> = {}) => (await http().get('/v1/notifications').query(query).set(as(who)).expect(200)).body;
  const latest = async (who: string): Promise<Note> => (await list(who)).data[0];
  const unread = async (who: string): Promise<number> => (await http().get('/v1/notifications/unread').set(as(who)).expect(200)).body.data.count;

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
    await prisma.user.deleteMany({ where: { email: { endsWith: '@notify.example.com' } } });

    await http().get('/v1/users/me').set(as('shop')).expect(200);
    await prisma.user.update({
      where: { authId: idFor('shop') },
      data: { name: 'Kape Shop', role: 'BUSINESS', onboardedAt: new Date(), businessProfile: { create: { city: 'Cebu City', category: 'cafe' } } },
    });
    for (const [who, name, handle] of [['mia', 'Mia', 'mia.notify'], ['joy', 'Joy', 'joy.notify']]) {
      await http().get('/v1/users/me').set(as(who)).expect(200);
      await http().post('/v1/onboarding').set(as(who)).send({ role: 'CREATOR', name, handle, platforms: ['TIKTOK'], city: 'Cebu City' }).expect(201);
    }
  });

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { email: { endsWith: '@notify.example.com' } } });
    await app.close();
  });

  it('tells each side what the other did, from applying to getting paid', async () => {
    const typeId = (await prisma.contentType.findUniqueOrThrow({ where: { slug: 'sponsored-content' } })).id;
    const created = await http().post('/v1/business/campaigns').set(as('shop')).send(campaignBody(typeId, 'Ube Week', ['TIKTOK'])).expect(201);
    const campaignId = created.body.data.id as string;
    await http().post(`/v1/business/campaigns/${campaignId}/publish`).set(as('shop')).expect(200);
    expect(await unread('shop')).toBe(0);

    // Two creators apply: the business hears about each.
    await http().post(`/v1/campaigns/${campaignId}/applications`).set(as('mia')).send({}).expect(201);
    await http().post(`/v1/campaigns/${campaignId}/applications`).set(as('joy')).send({}).expect(201);
    expect(await unread('shop')).toBe(2);
    expect(await latest('shop')).toMatchObject({
      type: 'APPLICATION_RECEIVED',
      title: 'Joy wants to join',
      body: '"Ube Week": see their profile and approve or decline.',
      read: false,
      campaignId,
      pieceId: null,
      actor: { name: 'Joy' },
    });

    // Mia is approved, Joy declined.
    const apps = (await http().get(`/v1/business/campaigns/${campaignId}/applications`).set(as('shop')).expect(200)).body.data.applications;
    const appOf = (handle: string) => apps.find((a: { creator: { handle: string } }) => a.creator.handle === handle).id;
    await http().post(`/v1/business/campaigns/${campaignId}/applications/${appOf('mia.notify')}/approve`).set(as('shop')).expect(200);
    await http().post(`/v1/business/campaigns/${campaignId}/applications/${appOf('joy.notify')}/decline`).set(as('shop')).expect(200);
    expect(await latest('mia')).toMatchObject({ type: 'APPLICATION_APPROVED', title: "You're in!", campaignId, actor: { name: 'Kape Shop' } });
    expect(await latest('joy')).toMatchObject({ type: 'APPLICATION_DECLINED', title: 'Not this time' });
    expect((await list('joy')).data).toHaveLength(1);

    // Mia sends her video; the business asks for a change; she sends a fixed one.
    const piece = await prisma.creatorDeliverable.findFirstOrThrow({ where: { applicationId: appOf('mia.notify') } });
    const submit = () => http().post(`/v1/creator/deliverables/${piece.id}/submit`).set(as('mia')).send({ contentUrl: `${PREFIX}studio/mia/v1.mp4` }).expect(200);
    await submit();
    expect(await latest('shop')).toMatchObject({ type: 'PIECE_SUBMITTED', title: 'Mia sent video 1 for TikTok', pieceId: piece.id, campaignId });
    await http().post(`/v1/business/deliverables/${piece.id}/request-changes`).set(as('shop')).send({ feedback: 'Show the ube latte up close.' }).expect(200);
    expect(await latest('mia')).toMatchObject({
      type: 'CHANGES_REQUESTED',
      title: 'Kape Shop asked for changes',
      body: 'Video 1 for TikTok: "Show the ube latte up close."',
      pieceId: piece.id,
    });
    await submit();
    expect((await latest('shop')).title).toBe('Mia sent a fixed video 1 for TikTok');

    // Approved, then paid.
    await http().post(`/v1/business/deliverables/${piece.id}/approve`).set(as('shop')).expect(200);
    expect(await latest('mia')).toMatchObject({ type: 'PIECE_APPROVED', title: 'Kape Shop approved your video 1 for TikTok', body: '"Ube Week": you can post it now.' });
    await http().post(`/v1/business/campaigns/${campaignId}/applications/${appOf('mia.notify')}/paid`).set(as('shop')).expect(200);
    expect(await latest('mia')).toMatchObject({ type: 'CREATOR_PAID', body: 'Kape Shop marked you paid ₱1,500 for "Ube Week".' });
    expect(await unread('mia')).toBe(4);

    // A TikTok post that was still publishing goes live: the creator hears once.
    await prisma.piecePost.create({
      data: { pieceId: piece.id, destination: 'TIKTOK', status: 'PUBLISHING', scheduledFor: new Date(), providerPostId: `notify-${piece.id}` },
    });
    fakeLinks.postState = { status: 'POSTED', permalink: 'https://www.tiktok.com/@mia/video/1', error: null };
    expect(await unread('mia')).toBe(5);
    expect(await latest('mia')).toMatchObject({ type: 'POST_LIVE', title: 'Your post is live on TikTok', pieceId: piece.id });
    await prisma.piecePost.updateMany({ where: { pieceId: piece.id }, data: { checkedAt: null } });
    expect(await unread('mia')).toBe(5);
  });

  it('pages newest first and marks one or all as seen, only for their owner', async () => {
    const page = await list('mia', { page: 1, pageSize: 2 });
    expect(page.data.map((n: Note) => n.type)).toEqual(['POST_LIVE', 'CREATOR_PAID']);
    expect(page.meta).toMatchObject({ total: 5, page: 1, pageSize: 2, totalPages: 3 });

    const first = page.data[0] as Note;
    // Someone else's is not found, and a bad id is a validation error.
    expect((await http().post(`/v1/notifications/${first.id}/read`).set(as('joy')).expect(404)).body.error.code).toBe('NOT_FOUND');
    await http().post('/v1/notifications/nope/read').set(as('mia')).expect(400);

    await http().post(`/v1/notifications/${first.id}/read`).set(as('mia')).expect(200);
    await http().post(`/v1/notifications/${first.id}/read`).set(as('mia')).expect(200);
    expect(await unread('mia')).toBe(4);
    expect((await latest('mia')).read).toBe(true);

    await http().post('/v1/notifications/read').set(as('mia')).expect(200);
    expect(await unread('mia')).toBe(0);
    // Joy's stay unread.
    expect(await unread('joy')).toBe(1);

    await http().get('/v1/notifications').expect(401);
  });
});
