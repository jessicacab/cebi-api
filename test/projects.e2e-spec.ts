import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { TokenVerifier } from '../src/auth/token-verifier.service.js';
import { MotionStudio, type MotionRequest } from '../src/integrations/media/motion/motion-studio.js';
import { VideoTools } from '../src/integrations/media/video-tools.js';
import { AiClient, type AiImageEditRequest, type AiJsonRequest } from '../src/integrations/openai/ai-client.js';
import { FileStorage } from '../src/integrations/supabase/file-storage.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

// My projects: Studio content without a campaign. Real app + local test database;
// sign-in, storage, AI, ffmpeg and motion templates are fakes.
const ids = new Map<string, string>();
const idFor = (name: string) => {
  if (!ids.has(name)) ids.set(name, randomUUID());
  return ids.get(name)!;
};
const fakeVerifier = {
  verify: async (token: string) => {
    if (!token.startsWith('test|')) throw new Error('bad token');
    const name = token.slice(5);
    return { sub: idFor(name), email: `${name}@projects.example.com` };
  },
};

const BASE = 'https://files.test/object/public/campaign-media/';
const removed: string[] = [];
const fakeStorage: FileStorage = {
  upload: async (path) => `${BASE}${path}`,
  removeByUrl: async (urls) => void removed.push(...urls),
  isOurs: (url) => url.startsWith(BASE),
  download: async () => Buffer.from('photo'),
};

const fakeAi = {
  enabled: true,
  asked: [] as AiJsonRequest[],
  edits: [] as AiImageEditRequest[],
  json: async (req: AiJsonRequest) => {
    fakeAi.asked.push(req);
    if (req.name === 'caption') return { caption: 'Weekend ube latte, see you there' };
    return {
      hooks: [{ style: 'POV', text: 'POV: your weekend ube latte' }],
      shots: [{ time: '0 to 3s', text: 'Pour shot' }],
      script: 'Line one',
      caption: 'Ube latte this weekend',
    };
  },
  editImage: async (req: AiImageEditRequest) => {
    fakeAi.edits.push(req);
    return [Buffer.from('a'), Buffer.from('b')];
  },
  transcribeSrt: async () => '1\n00:00:00,000 --> 00:00:01,000\nHello Cebu\n',
  generateVideo: async () => Buffer.from('clip'),
};

const fakeVideo = {
  durationSeconds: async () => 20,
  extractAudio: async () => Buffer.from('audio'),
  polish: async () => Buffer.from('mp4'),
  frameForClip: async (image: Buffer) => image,
};

const fakeMotion = {
  requests: [] as MotionRequest[],
  prepare: async (req: MotionRequest) => {
    fakeMotion.requests.push(req);
    return req as never;
  },
  storyboard: async () => Buffer.from('board'),
  video: async (_p: unknown, template: string) => Buffer.from(template),
};

const waitForJob = async (get: () => Promise<{ status: string }>) => {
  for (let i = 0; i < 50; i++) {
    const job = await get();
    if (job.status === 'DONE' || job.status === 'FAILED') return job;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('job did not finish');
};

describe('My projects (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const as = (who: string) => ({ Authorization: `Bearer test|${who}` });
  const http = () => request(app.getHttpServer());
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);
  const used = async (who: string) => (await http().get('/v1/users/me/plan').set(as(who)).expect(200)).body.data.credits.used as number;
  const newProject = async (who: string, body: Record<string, unknown> = {}) =>
    (await http().post('/v1/studio/projects').set(as(who)).send({ format: 'PHOTO', title: 'Ube latte', about: 'Our new ube latte for TikTok', ...body }).expect(201))
      .body.data as { id: string };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(TokenVerifier)
      .useValue(fakeVerifier)
      .overrideProvider(FileStorage)
      .useValue(fakeStorage)
      .overrideProvider(AiClient)
      .useValue(fakeAi)
      .overrideProvider(VideoTools)
      .useValue(fakeVideo)
      .overrideProvider(MotionStudio)
      .useValue(fakeMotion)
      .compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    await prisma.user.deleteMany({ where: { email: { endsWith: '@projects.example.com' } } });

    await http().get('/v1/users/me').set(as('shop')).expect(200);
    await prisma.user.update({
      where: { authId: idFor('shop') },
      data: {
        name: 'Kape Projects',
        role: 'BUSINESS',
        onboardedAt: new Date(),
        businessProfile: { create: { city: 'Cebu City', category: 'cafe', logoUrl: `${BASE}logos/kape.png` } },
      },
    });
    for (const who of ['mia', 'zed']) {
      await http().get('/v1/users/me').set(as(who)).expect(200);
      await prisma.user.update({
        where: { authId: idFor(who) },
        data: { name: who, role: 'CREATOR', onboardedAt: new Date(), creatorProfile: { create: { handle: `${who}_proj`, platforms: ['TIKTOK'], niches: ['food'] } } },
      });
    }
    await http().get('/v1/users/me').set(as('ann')).expect(200);
  });

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { email: { endsWith: '@projects.example.com' } } });
    await app.close();
  });

  it('creates, lists, edits and deletes my projects; others get 404', async () => {
    const p = await newProject('mia', { platforms: ['TIKTOK', 'INSTAGRAM'] });
    expect(p).toMatchObject({ format: 'PHOTO', platforms: ['TIKTOK', 'INSTAGRAM'], title: 'Ube latte', contentUrl: null, aiEnhanced: false });
    await newProject('mia', { format: 'VIDEO', title: 'Second' });

    const list = (await http().get('/v1/studio/projects').set(as('mia')).expect(200)).body;
    expect(list.data[0].title).toBe('Second');
    expect(list.meta.total).toBe(2);
    expect((await http().get('/v1/studio/projects').set(as('zed')).expect(200)).body.meta.total).toBe(0);

    await http().get(`/v1/studio/projects/${p.id}`).set(as('zed')).expect(404);
    await http().patch(`/v1/studio/projects/${p.id}`).set(as('zed')).send({ title: 'Mine now' }).expect(404);
    const edited = (await http().patch(`/v1/studio/projects/${p.id}`).set(as('mia')).send({ title: '  New title ', caption: 'Hi' }).expect(200)).body.data;
    expect(edited).toMatchObject({ title: 'New title', caption: 'Hi' });

    await http().post('/v1/studio/projects').set(as('mia')).send({ format: 'GIF', title: 'x', about: 'abc' }).expect(400);
    await http().post('/v1/studio/projects').set(as('mia')).send({ format: 'PHOTO', title: 'x', about: 'abc', ownerId: 'x' }).expect(400);
    await http().post('/v1/studio/projects').set(as('ann')).send({ format: 'PHOTO', title: 'x', about: 'abc' }).expect(403);

    await http().delete(`/v1/studio/projects/${p.id}`).set(as('zed')).expect(404);
    await http().delete(`/v1/studio/projects/${p.id}`).set(as('mia')).expect(200);
    await http().get(`/v1/studio/projects/${p.id}`).set(as('mia')).expect(404);
  });

  it('saves my own photo, then the finished content; refuses files from elsewhere', async () => {
    const p = await newProject('shop');
    const photo = (
      await http()
        .post(`/v1/studio/projects/${p.id}/photo`)
        .set(as('shop'))
        .attach('file', jpeg, { filename: 'p.jpg', contentType: 'image/jpeg' })
        .expect(200)
    ).body.data.url as string;
    expect(photo).toContain(`projects/${p.id}/`);

    const other = await newProject('shop', { title: 'Other' });
    for (const url of ['https://evil.example.com/x.jpg', `${BASE}projects/${other.id}/a.jpg`, `${BASE}pieces/${randomUUID()}/a.jpg`]) {
      await http().patch(`/v1/studio/projects/${p.id}`).set(as('shop')).send({ contentUrl: url }).expect(400);
    }

    const saved = (await http().patch(`/v1/studio/projects/${p.id}`).set(as('shop')).send({ contentUrl: photo, caption: 'Weekend special' }).expect(200)).body.data;
    expect(saved).toMatchObject({ contentUrl: photo, originalUrl: null, aiEnhanced: false, caption: 'Weekend special' });

    removed.length = 0;
    await http().delete(`/v1/studio/projects/${p.id}`).set(as('shop')).expect(200);
    expect(removed).toEqual([photo]);
  });

  it('only allows light fixes in Enhance, and marks a saved enhanced photo as AI-enhanced', async () => {
    const p = await newProject('mia');
    const styles = (await http().get(`/v1/ai/enhance/styles?projectId=${p.id}`).set(as('mia')).expect(200)).body.data;
    expect(styles).toMatchObject({ level: 'light', styles: [{ id: 'light-fix' }], animate: { allowed: false } });
    expect(styles.motion).toMatchObject({ allowed: true, words: ['Ube', 'latte'], ctaOptions: [] });
    await http().get(`/v1/ai/enhance/styles?projectId=${p.id}`).set(as('zed')).expect(404);

    const full = await http()
      .post('/v1/ai/enhance')
      .set(as('mia'))
      .field('style', 'studio-splash')
      .field('projectId', p.id)
      .attach('file', jpeg, { filename: 'p.jpg', contentType: 'image/jpeg' })
      .expect(400);
    expect(full.body.error.code).toBe('STYLE_NOT_ALLOWED');

    const res = await http()
      .post('/v1/ai/enhance')
      .set(as('mia'))
      .field('style', 'light-fix')
      .field('projectId', p.id)
      .attach('file', jpeg, { filename: 'p.jpg', contentType: 'image/jpeg' })
      .expect(200);
    expect(res.body.data.level).toBe('light');
    const { images, originalUrl } = res.body.data as { images: string[]; originalUrl: string };

    const saved = (await http().patch(`/v1/studio/projects/${p.id}`).set(as('mia')).send({ contentUrl: images[0], originalUrl }).expect(200)).body.data;
    expect(saved).toMatchObject({ contentUrl: images[0], originalUrl, aiEnhanced: true });
  });

  it('plans and writes captions for a project at 1 credit each, with no personal details', async () => {
    const p = await newProject('mia', { platforms: ['INSTAGRAM', 'FACEBOOK'] });
    const before = await used('mia');
    const plan = (await http().post(`/v1/studio/projects/${p.id}/plan`).set(as('mia')).send({ tone: 'Bisaya' }).expect(200)).body.data;
    expect(plan).toMatchObject({ checks: [], tagBusiness: null });
    expect(plan.hooks[0].text).toContain('ube latte');
    const prompt = fakeAi.asked.at(-1)!.user;
    expect(prompt).toContain('Our new ube latte for TikTok');
    expect(prompt).toContain('Instagram and Facebook');
    expect(prompt).not.toContain('mia');

    const cap = (await http().post(`/v1/studio/projects/${p.id}/caption`).set(as('mia')).send({ current: 'old one' }).expect(200)).body.data;
    expect(cap.caption).toContain('ube latte');
    expect(await used('mia')).toBe(before + 2);
    await http().post(`/v1/studio/projects/${p.id}/plan`).set(as('zed')).send({}).expect(404);
  });

  it('polishes a project video (subtitles cost 1 credit) and polls it on the shared jobs route', async () => {
    const p = await newProject('shop', { format: 'VIDEO' });
    const before = await used('shop');
    const res = await http()
      .post(`/v1/studio/projects/${p.id}/videos/polish`)
      .set(as('shop'))
      .field('look', 'warm')
      .field('subtitles', 'true')
      .attach('file', Buffer.from('fake video'), { filename: 'v.mp4', contentType: 'video/mp4' })
      .expect(200);
    expect(res.body.data.kind).toBe('POLISH');
    const job = await waitForJob(async () => (await http().get(`/v1/studio/jobs/${res.body.data.id}`).set(as('shop'))).body.data);
    expect(job.status).toBe('DONE');
    expect(await used('shop')).toBe(before + 1);
    expect((await prisma.mediaJob.findUniqueOrThrow({ where: { id: res.body.data.id } })).projectId).toBe(p.id);
    await http().get(`/v1/studio/jobs/${res.body.data.id}`).set(as('mia')).expect(404);
    await http()
      .post(`/v1/studio/projects/${p.id}/videos/polish`)
      .set(as('mia'))
      .attach('file', Buffer.from('fake video'), { filename: 'v.mp4', contentType: 'video/mp4' })
      .expect(404);
  });

  it("makes a business's moving ad with its own name and logo, no call to action, for 2 credits", async () => {
    const p = await newProject('shop');
    const photo = `${BASE}projects/${p.id}/photo.jpg`;
    const bad = await http().post(`/v1/studio/projects/${p.id}/videos/motion`).set(as('shop')).send({ imageUrl: photo, words: ['Ube'], cta: 'KAPE10' }).expect(400);
    expect(bad.body.error.details[0]).toContain('call to action');
    await http()
      .post(`/v1/studio/projects/${p.id}/videos/motion`)
      .set(as('shop'))
      .send({ imageUrl: `${BASE}pieces/${randomUUID()}/photo.jpg`, words: ['Ube'] })
      .expect(400);

    const before = await used('shop');
    const res = await http().post(`/v1/studio/projects/${p.id}/videos/motion`).set(as('shop')).send({ imageUrl: photo, words: ['Ube', 'Latte'] }).expect(200);
    const get = async () => (await http().get(`/v1/studio/jobs/${res.body.data.id}`).set(as('shop'))).body.data;
    const job = (await waitForJob(get)) as { status: string; variants: unknown[] };
    expect(job.status).toBe('DONE');
    expect(job.variants).toHaveLength(3);
    const drawn = fakeMotion.requests.at(-1)!;
    expect(drawn).toMatchObject({ words: ['Ube', 'Latte'], businessName: 'Kape Projects' });
    expect(drawn.cta).toBeUndefined();
    // The business's own logo file is drawn on the end card.
    expect(drawn.logo).not.toBeNull();
    expect(await used('shop')).toBe(before + 2);

    expect((await http().post(`/v1/studio/motion/${res.body.data.id}/pick`).set(as('shop')).send({ key: 'A' }).expect(200)).body.data.picked).toBe('A');
    await http().post(`/v1/studio/motion/${res.body.data.id}/pick`).set(as('mia')).send({ key: 'A' }).expect(404);
  });

  it('posts saved content on Cebi (Watch) without a campaign, and takes it down', async () => {
    const p = await newProject('mia', { format: 'PHOTO' });
    const nothing = await http().post(`/v1/studio/projects/${p.id}/post`).set(as('mia')).expect(409);
    expect(nothing.body.error.code).toBe('NOTHING_TO_POST');

    const photo = `${BASE}projects/${p.id}/mine.jpg`;
    await http().patch(`/v1/studio/projects/${p.id}`).set(as('mia')).send({ contentUrl: photo, caption: 'Sunday latte' }).expect(200);
    await http().post(`/v1/studio/projects/${p.id}/post`).set(as('zed')).expect(404);
    const posted = (await http().post(`/v1/studio/projects/${p.id}/post`).set(as('mia')).expect(200)).body.data;
    expect(posted.postedAt).not.toBeNull();

    const watch = (await http().get('/v1/feed').set(as('shop')).expect(200)).body.data;
    const item = watch.items.find((i: { id: string }) => i.id === p.id);
    expect(item).toMatchObject({ source: 'PROJECT', kind: 'PHOTO', mediaUrl: photo, caption: 'Sunday latte', campaign: null, business: null });
    expect(item.creator).toMatchObject({ handle: 'mia_proj' });

    // A business's project shows under its category; a creator's doesn't.
    const b = await newProject('shop');
    await http().patch(`/v1/studio/projects/${b.id}`).set(as('shop')).send({ contentUrl: `${BASE}projects/${b.id}/x.jpg` }).expect(200);
    await http().post(`/v1/studio/projects/${b.id}/post`).set(as('shop')).expect(200);
    const cafe = (await http().get('/v1/feed?filter=cafe').set(as('mia')).expect(200)).body.data;
    const ids = cafe.items.map((i: { id: string }) => i.id);
    expect(ids).toContain(b.id);
    expect(ids).not.toContain(p.id);
    expect(cafe.items.find((i: { id: string }) => i.id === b.id).business).toMatchObject({ name: 'Kape Projects', categoryName: expect.any(String) });
    expect(cafe.categories.map((c: { id: string }) => c.id)).toContain('cafe');

    await http().delete(`/v1/studio/projects/${p.id}/post`).set(as('mia')).expect(200);
    const after = (await http().get('/v1/feed').set(as('shop')).expect(200)).body.data;
    expect(after.items.map((i: { id: string }) => i.id)).not.toContain(p.id);
    await http().get('/v1/feed?cursor=not-a-cursor').set(as('shop')).expect(400);
  });
});
