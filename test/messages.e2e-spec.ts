import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { io, type Socket } from 'socket.io-client';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { TokenVerifier } from '../src/auth/token-verifier.service.js';
import { SocialLinks } from '../src/integrations/social/social-links.js';
import { FileStorage } from '../src/integrations/supabase/file-storage.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { campaignBody, fakeLinks, fakeStorage, makeVerifier, PREFIX } from './support/creator-fakes.js';

// The Inbox: chats between a business and a creator, over REST and live on
// Socket.IO. Real app + local test database (.env.test); sign-in and storage are faked.
const { idFor, verifier } = makeVerifier('chat.example.com');

/** Resolves with the next `event` the socket gets (or fails after 3 s). */
const next = <T>(socket: Socket, event: string) =>
  new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no ${event} event`)), 3000);
    socket.once(event, (payload: T) => {
      clearTimeout(timer);
      resolve(payload);
    });
  });

describe('Messages (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let url: string;
  const sockets: Socket[] = [];
  const userIds: Record<string, string> = {};
  let campaignId: string;
  let chatId: string;
  const as = (who: string) => ({ Authorization: `Bearer test|${who}` });
  const http = () => request(app.getHttpServer());
  const connect = async (token: string) => {
    const socket = io(`${url}/chat`, { auth: { token }, transports: ['websocket'], reconnection: false });
    sockets.push(socket);
    return socket;
  };
  const connected = async (who: string) => {
    const socket = await connect(`test|${who}`);
    await next(socket, 'connect');
    // Joining the room happens right after connecting; give it a moment.
    await new Promise((r) => setTimeout(r, 50));
    return socket;
  };
  const inbox = async (who: string) => (await http().get('/v1/conversations').set(as(who)).expect(200)).body;
  const badge = async (who: string): Promise<number> => (await http().get('/v1/conversations/unread').set(as(who)).expect(200)).body.data.count;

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
    await app.listen(0);
    url = await app.getUrl();
    prisma = app.get(PrismaService);
    await prisma.user.deleteMany({ where: { email: { endsWith: '@chat.example.com' } } });

    for (const [who, name] of [['shop', 'Kape Shop'], ['shop2', 'Other Shop']]) {
      await http().get('/v1/users/me').set(as(who)).expect(200);
      await prisma.user.update({
        where: { authId: idFor(who) },
        data: { name, role: 'BUSINESS', onboardedAt: new Date(), businessProfile: { create: { city: 'Cebu City', category: 'cafe' } } },
      });
    }
    for (const [who, name, handle] of [['mia', 'Mia', 'mia.chat'], ['joy', 'Joy', 'joy.chat']]) {
      await http().get('/v1/users/me').set(as(who)).expect(200);
      await http().post('/v1/onboarding').set(as(who)).send({ role: 'CREATOR', name, handle, platforms: ['TIKTOK'], city: 'Cebu City' }).expect(201);
    }
    for (const who of ['shop', 'shop2', 'mia', 'joy']) {
      userIds[who] = (await http().get('/v1/users/me').set(as(who)).expect(200)).body.data.id;
    }
    const typeId = (await prisma.contentType.findUniqueOrThrow({ where: { slug: 'sponsored-content' } })).id;
    campaignId = (await http().post('/v1/business/campaigns').set(as('shop')).send(campaignBody(typeId, 'Ube Week', ['TIKTOK'])).expect(201)).body.data.id;
    await http().post(`/v1/business/campaigns/${campaignId}/publish`).set(as('shop')).expect(200);
  });

  afterAll(async () => {
    sockets.forEach((s) => s.disconnect());
    await prisma.user.deleteMany({ where: { email: { endsWith: '@chat.example.com' } } });
    await app.close();
  });

  it('opens a chat when a creator asks to join, starting with their note', async () => {
    // No campaign together yet: no chat.
    const refused = await http().post('/v1/conversations').set(as('mia')).send({ userId: userIds.shop }).expect(403);
    expect(refused.body.error.code).toBe('CHAT_NOT_ALLOWED');
    expect((await inbox('shop')).data).toHaveLength(0);

    await http().post(`/v1/campaigns/${campaignId}/applications`).set(as('mia')).send({ note: 'Hi! I love your ube latte.' }).expect(201);

    const list = await inbox('shop');
    expect(list.meta.total).toBe(1);
    expect(list.data[0]).toMatchObject({
      other: { id: userIds.mia, name: 'Mia', handle: 'mia.chat', role: 'CREATOR' },
      lastMessage: { kind: 'TEXT', preview: 'Hi! I love your ube latte.', fromMe: false },
      unread: 2,
      otherReadAt: expect.any(String),
    });
    chatId = list.data[0].id;
    expect(await badge('shop')).toBe(1);
    // Her own messages are read for her.
    expect((await inbox('mia')).data[0]).toMatchObject({ id: chatId, other: { name: 'Kape Shop', role: 'BUSINESS' }, unread: 0, lastMessage: { fromMe: true } });
    expect(await badge('mia')).toBe(0);

    const history = (await http().get(`/v1/conversations/${chatId}/messages`).set(as('shop')).expect(200)).body.data;
    expect(history.items.map((m: { kind: string; body: string }) => [m.kind, m.body])).toEqual([
      ['TEXT', 'Hi! I love your ube latte.'],
      ['EVENT', 'Mia asked to join "Ube Week"'],
    ]);
    expect(history.items[1].campaign).toEqual({ id: campaignId, title: 'Ube Week' });

    // "Message" from either side finds the same chat, with the campaigns between them.
    const opened = (await http().post('/v1/conversations').set(as('shop')).send({ userId: userIds.mia }).expect(200)).body.data;
    expect(opened).toMatchObject({ id: chatId, other: { name: 'Mia' }, campaigns: [{ id: campaignId, title: 'Ube Week', campaignStatus: 'LIVE', requestStatus: 'PENDING' }] });
    expect((await http().post('/v1/conversations').set(as('mia')).send({ userId: userIds.shop }).expect(200)).body.data.id).toBe(chatId);
  });

  it('delivers messages and "Seen" live to both phones', async () => {
    const shop = await connected('shop');
    const mia = await connected('mia');

    const shopGets = next<{ conversationId: string; message: { body: string; senderId: string } }>(shop, 'message');
    const miaGets = next<{ conversationId: string }>(mia, 'message');
    const sent = await http().post(`/v1/conversations/${chatId}/messages`).set(as('mia')).send({ body: '  When can I visit?  ', campaignId }).expect(201);
    expect(sent.body.data).toMatchObject({ kind: 'TEXT', body: 'When can I visit?', senderId: userIds.mia, campaign: { id: campaignId } });
    expect(await shopGets).toMatchObject({ conversationId: chatId, message: { body: 'When can I visit?', senderId: userIds.mia } });
    expect((await miaGets).conversationId).toBe(chatId);
    expect((await inbox('shop')).data[0].unread).toBe(3);

    // The business reads it: Mia sees "Seen".
    const seen = next<{ conversationId: string; readerId: string; readAt: string }>(mia, 'read');
    await http().post(`/v1/conversations/${chatId}/read`).set(as('shop')).expect(200);
    expect(await seen).toMatchObject({ conversationId: chatId, readerId: userIds.shop });
    expect(await badge('shop')).toBe(0);
    const forMia = (await inbox('mia')).data[0];
    expect(new Date(forMia.otherReadAt).getTime()).toBeGreaterThanOrEqual(new Date(sent.body.data.createdAt).getTime());

    // Someone who isn't signed in is turned away.
    const stranger = await connect('nope');
    await next(stranger, 'disconnect');
  });

  it('sends photos and adds a line when the creator is approved', async () => {
    const photo = await http()
      .post(`/v1/conversations/${chatId}/photos`)
      .set(as('shop'))
      .field('caption', 'Our counter')
      .attach('file', Buffer.from('png'), { filename: 'counter.png', contentType: 'image/png' })
      .expect(201);
    expect(photo.body.data).toMatchObject({ kind: 'PHOTO', body: 'Our counter', imageUrl: expect.stringContaining(`${PREFIX}chats/${chatId}/`) });
    expect((await inbox('mia')).data[0].lastMessage).toMatchObject({ kind: 'PHOTO', preview: 'Photo: Our counter' });
    const bad = await http()
      .post(`/v1/conversations/${chatId}/photos`)
      .set(as('shop'))
      .attach('file', Buffer.from('gif'), { filename: 'a.gif', contentType: 'image/gif' })
      .expect(415);
    expect(bad.body.error.code).toBe('UNSUPPORTED_FILE');

    const apps = (await http().get(`/v1/business/campaigns/${campaignId}/applications`).set(as('shop')).expect(200)).body.data.applications;
    await http().post(`/v1/business/campaigns/${campaignId}/applications/${apps[0].id}/approve`).set(as('shop')).expect(200);
    const latest = (await http().get(`/v1/conversations/${chatId}/messages`).set(as('mia')).expect(200)).body.data.items[0];
    expect(latest).toMatchObject({ kind: 'EVENT', body: 'Kape Shop approved Mia for "Ube Week"', senderId: userIds.shop });
    expect(await badge('mia')).toBe(1);
  });

  it('keeps chats private and checks what is sent', async () => {
    // Not theirs: answers like a missing chat.
    await http().get(`/v1/conversations/${chatId}`).set(as('joy')).expect(404);
    await http().get(`/v1/conversations/${chatId}/messages`).set(as('shop2')).expect(404);
    await http().post(`/v1/conversations/${chatId}/messages`).set(as('joy')).send({ body: 'hi' }).expect(404);
    // Another business with no campaign Mia joined, and two creators, can't start one.
    expect((await http().post('/v1/conversations').set(as('shop2')).send({ userId: userIds.mia }).expect(403)).body.error.code).toBe('CHAT_NOT_ALLOWED');
    await http().post('/v1/conversations').set(as('joy')).send({ userId: userIds.mia }).expect(403);

    await http().post(`/v1/conversations/${chatId}/messages`).set(as('mia')).send({ body: '   ' }).expect(400);
    await http().post(`/v1/conversations/${chatId}/messages`).set(as('mia')).send({ body: 'x'.repeat(2001) }).expect(400);
    const typeId = (await prisma.contentType.findUniqueOrThrow({ where: { slug: 'sponsored-content' } })).id;
    const otherCampaign = (await http().post('/v1/business/campaigns').set(as('shop2')).send(campaignBody(typeId, 'Not Theirs', ['TIKTOK'])).expect(201)).body.data.id;
    await http().post(`/v1/conversations/${chatId}/messages`).set(as('mia')).send({ body: 'hi', campaignId: otherCampaign }).expect(400);
    await http().get('/v1/conversations').expect(401);
  });

  it('pages back through older messages', async () => {
    const base = Date.now() - 3600_000;
    await prisma.message.createMany({
      data: Array.from({ length: 35 }, (_, i) => ({ conversationId: chatId, senderId: userIds.mia, kind: 'TEXT' as const, body: `old ${i}`, createdAt: new Date(base + i * 1000) })),
    });
    const page1 = (await http().get(`/v1/conversations/${chatId}/messages`).set(as('shop')).expect(200)).body.data;
    expect(page1.items).toHaveLength(30);
    expect(page1.nextCursor).toBe(page1.items[29].id);
    const page2 = (await http().get(`/v1/conversations/${chatId}/messages`).query({ before: page1.nextCursor }).set(as('shop')).expect(200)).body.data;
    const all = [...page1.items, ...page2.items].map((m: { id: string }) => m.id);
    expect(new Set(all).size).toBe(all.length);
    // 5 real messages plus 35 older ones: 40 in all, the oldest last.
    expect(all).toHaveLength(40);
    expect(page2.items.at(-1).body).toBe('old 0');
    expect(page2.nextCursor).toBeNull();
  });
});
