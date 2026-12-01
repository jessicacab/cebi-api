import type { ConfigService } from '@nestjs/config';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../../config/env.js';
import { BundleSocialLinks, platformData, postStateOf } from './bundle-social.js';
import type { PostRequest } from './social-links.js';

const configWith = (key?: string) =>
  ({ get: (name: string) => ({ BUNDLE_SOCIAL_API_KEY: key, BUNDLE_SOCIAL_API_URL: 'https://bundle.test' })[name] }) as unknown as ConfigService<Env, true>;

const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('bundle.social links', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('is off without a key', async () => {
    const links = new BundleSocialLinks(configWith());
    expect(links.enabled).toBe(false);
    await expect(links.createTeam('u1')).rejects.toMatchObject({ response: { code: 'CONNECT_NOT_CONFIGURED' } });
  });

  it('makes one team per creator, with the key in x-api-key', async () => {
    const fetchMock = vi.fn().mockResolvedValue(reply(200, { id: 'team-1', name: 'cebi-creator-u1' }));
    vi.stubGlobal('fetch', fetchMock);
    expect(await new BundleSocialLinks(configWith('key-1')).createTeam('u1')).toBe('team-1');
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://bundle.test/api/v1/team/');
    expect(init.method).toBe('POST');
    expect(init.headers['x-api-key']).toBe('key-1');
    expect(JSON.parse(init.body)).toEqual({ name: 'cebi-creator-u1' });
  });

  it('asks for a hosted connect page for one platform that returns to Cebi', async () => {
    const fetchMock = vi.fn().mockResolvedValue(reply(200, { url: 'https://bundle.social/portal/abc' }));
    vi.stubGlobal('fetch', fetchMock);
    const links = new BundleSocialLinks(configWith('k'));
    expect(
      await links.connectUrl('team-1', 'INSTAGRAM', { appLink: 'cebi://connect/instagram', returnUrl: 'https://api.test/v1/connect/return?to=cebi%3A%2F%2Fconnect%2Finstagram' }, 'Rina'),
    ).toBe(
      'https://bundle.social/portal/abc',
    );
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://bundle.test/api/v1/social-account/create-portal-link');
    expect(JSON.parse(init.body)).toMatchObject({
      teamId: 'team-1',
      redirectUrl: 'https://api.test/v1/connect/return?to=cebi%3A%2F%2Fconnect%2Finstagram',
      socialAccountTypes: ['INSTAGRAM'],
      instagramConnectionMethod: 'INSTAGRAM',
      userName: 'Rina',
    });
  });

  it('reads the team accounts with the latest follower count, and spots ones that lost access', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url.includes('/api/v1/team/')) {
          return reply(200, {
            id: 'team-1',
            socialAccounts: [
              { id: 'a1', type: 'TIKTOK', username: 'rina.eats', displayName: 'Rina' },
              { id: 'a2', type: 'FACEBOOK', username: null, displayName: 'Rina Eats Page', externalId: '123', deleteOn: '2026-12-01T00:00:00Z' },
              { id: 'a3', type: 'LINKEDIN', username: 'rina' },
              { id: 'a4', type: 'YOUTUBE', username: 'old', deletedAt: '2026-11-01T00:00:00Z' },
            ],
          });
        }
        if (url.includes('platformType=TIKTOK')) {
          return reply(200, { items: [{ followers: 24000, createdAt: '2026-11-08' }, { followers: 24800, createdAt: '2026-11-09' }] });
        }
        // Facebook: no analytics on this plan.
        return reply(403, { message: 'Analytics not available' });
      }),
    );
    expect(await new BundleSocialLinks(configWith('k')).accounts('team-1')).toEqual([
      { id: 'a1', platform: 'TIKTOK', username: 'rina.eats', displayName: 'Rina', profileUrl: 'https://www.tiktok.com/@rina.eats', followers: 24800, healthy: true },
      { id: 'a2', platform: 'FACEBOOK', username: null, displayName: 'Rina Eats Page', profileUrl: 'https://www.facebook.com/123', followers: null, healthy: false },
    ]);
  });

  it('disconnects by team and platform, and treats one already gone as done', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(reply(404, { message: 'not found' })).mockResolvedValueOnce(reply(500, { message: 'boom' }));
    vi.stubGlobal('fetch', fetchMock);
    const links = new BundleSocialLinks(configWith('k'));
    await expect(links.disconnect('team-1', 'TIKTOK')).resolves.toBeUndefined();
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://bundle.test/api/v1/social-account/disconnect');
    expect(init.method).toBe('DELETE');
    expect(JSON.parse(init.body)).toEqual({ type: 'TIKTOK', teamId: 'team-1' });
    await expect(links.accounts('team-1')).rejects.toMatchObject({ response: { code: 'CONNECT_UNAVAILABLE' } });
  });

  const base: PostRequest = {
    teamId: 't1',
    platform: 'TIKTOK',
    uploadId: 'up1',
    format: 'VIDEO',
    caption: 'Ube latte! #ad',
    title: 'Ube Latte Week',
    postDate: new Date('2026-11-14T10:00:00Z'),
    referenceKey: 'piece-1',
    ai: false,
    sponsorInstagram: '@kape.kalye',
    tiktok: { privacy: 'FOLLOWER_OF_CREATOR', allowComments: true, allowDuet: false, allowStitch: true },
  };

  it('always turns on each platform\'s paid-partnership label', () => {
    expect(platformData(base)).toMatchObject({
      type: 'VIDEO',
      uploadIds: ['up1'],
      privacy: 'FOLLOWER_OF_CREATOR',
      isBrandContent: true,
      disableComments: false,
      disableDuet: true,
      disableStitch: false,
      isAiGenerated: false,
    });
    expect(platformData({ ...base, platform: 'INSTAGRAM', ai: true })).toMatchObject({
      type: 'REEL',
      isPaidPartnership: true,
      brandedContentSponsors: ['kape.kalye'],
      isAiGenerated: true,
    });
    expect(platformData({ ...base, platform: 'INSTAGRAM', format: 'PHOTO', sponsorInstagram: null })).not.toHaveProperty('brandedContentSponsors');
    expect(platformData({ ...base, platform: 'YOUTUBE' })).toMatchObject({ type: 'SHORT', text: 'Ube Latte Week', description: 'Ube latte! #ad', hasPaidProductPlacement: true });
    expect(platformData({ ...base, platform: 'TIKTOK', format: 'PHOTO' })).toMatchObject({ type: 'IMAGE', title: 'Ube Latte Week' });
  });

  it('reads post statuses in Cebi words', () => {
    const now = new Date('2026-11-14T09:00:00Z');
    expect(postStateOf({ status: 'SCHEDULED', postDate: '2026-11-14T10:00:00Z' }, 'TIKTOK', now).status).toBe('SCHEDULED');
    expect(postStateOf({ status: 'SCHEDULED', postDate: '2026-11-14T08:00:00Z' }, 'TIKTOK', now).status).toBe('PUBLISHING');
    expect(postStateOf({ status: 'PROCESSING' }, 'TIKTOK', now).status).toBe('PUBLISHING');
    expect(postStateOf({ status: 'POSTED', externalData: { TIKTOK: { permalink: 'https://tiktok.com/v/1' } } }, 'TIKTOK', now)).toEqual({
      status: 'POSTED',
      permalink: 'https://tiktok.com/v/1',
      error: null,
    });
    expect(postStateOf({ status: 'ERROR', errors: { TIKTOK: 'TT:40002 privacy not allowed' } }, 'TIKTOK', now)).toEqual({
      status: 'FAILED',
      permalink: null,
      error: 'TT:40002 privacy not allowed',
    });
  });

  it('posts by asking bundle.social to fetch our file, then scheduling it for one platform', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(reply(200, { id: 'up-9' })).mockResolvedValueOnce(reply(200, { id: 'post-9', status: 'SCHEDULED' }));
    vi.stubGlobal('fetch', fetchMock);
    const links = new BundleSocialLinks(configWith('k'));
    expect(await links.uploadFromUrl('t1', 'https://files.test/v.mp4')).toBe('up-9');
    expect(await links.createPost(base)).toBe('post-9');
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ teamId: 't1', url: 'https://files.test/v.mp4' });
    const body = JSON.parse(fetchMock.mock.calls[1][1].body);
    expect(fetchMock.mock.calls[1][0]).toBe('https://bundle.test/api/v1/post/');
    expect(body).toMatchObject({ teamId: 't1', status: 'SCHEDULED', postDate: '2026-11-14T10:00:00.000Z', socialAccountTypes: ['TIKTOK'], referenceKey: 'piece-1' });
    expect(body.data.TIKTOK.isBrandContent).toBe(true);
  });
});
