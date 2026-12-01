import type { ConfigService } from '@nestjs/config';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../../config/env.js';
import type { PostRequest } from './social-links.js';
import { ZernioSocialLinks, zernioPlatformData, zernioStateOf } from './zernio.js';

const configWith = (key?: string) =>
  ({ get: (name: string) => ({ ZERNIO_API_KEY: key, ZERNIO_API_URL: 'https://zernio.test/api' })[name] }) as unknown as ConfigService<Env, true>;
const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const base: PostRequest = {
  teamId: 'p1',
  platform: 'TIKTOK',
  uploadId: 'https://files.test/v.mp4',
  format: 'VIDEO',
  caption: 'Ube latte! #ad',
  title: 'Ube Latte Week',
  postDate: new Date(Date.now() - 1000),
  referenceKey: 'piece-1',
  ai: true,
  sponsorInstagram: '@kape',
  tiktok: { privacy: 'FOLLOWER_OF_CREATOR', allowComments: true, allowDuet: false, allowStitch: true },
};

describe('Zernio social links', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('is off without a key, and says which labels it can set', () => {
    const links = new ZernioSocialLinks(configWith());
    expect(links.enabled).toBe(false);
    expect(links.provider).toBe('zernio');
    expect(links.labels).toEqual({ instagramPaidPartnership: false, youtubePaidPromotion: false });
  });

  it('sends the browser straight back to the app and asks for posting and analytics', async () => {
    const fetchMock = vi.fn().mockResolvedValue(reply(200, { authUrl: 'https://tiktok.example/auth', state: 's' }));
    vi.stubGlobal('fetch', fetchMock);
    const url = await new ZernioSocialLinks(configWith('k')).connectUrl('p1', 'TIKTOK', { appLink: 'cebi://connect/tiktok', returnUrl: 'https://api.test/x' });
    expect(url).toBe('https://tiktok.example/auth');
    const sent = new URL(fetchMock.mock.calls[0][0]);
    expect(sent.pathname).toBe('/api/v1/connect/tiktok');
    expect(Object.fromEntries(sent.searchParams)).toEqual({ profileId: 'p1', redirect_url: 'cebi://connect/tiktok', scopes: 'posting,analytics' });
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe('Bearer k');
  });

  it('reads accounts with followers, and posts with TikTok branded content to the right account', async () => {
    const accounts = reply(200, { accounts: [{ _id: 'a1', platform: 'tiktok', username: '@rina', followersCount: 24800, isActive: true }] });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(accounts)
      .mockResolvedValueOnce(reply(200, { accounts: [{ _id: 'a1', platform: 'tiktok', username: 'rina', isActive: true }] }))
      .mockResolvedValueOnce(reply(201, { post: { _id: 'post-1', status: 'published' } }));
    vi.stubGlobal('fetch', fetchMock);
    const links = new ZernioSocialLinks(configWith('k'));
    expect(await links.accounts('p1')).toEqual([{ id: 'a1', platform: 'TIKTOK', username: 'rina', displayName: null, profileUrl: null, followers: 24800, healthy: true }]);
    expect(await links.createPost(base)).toBe('post-1');
    const body = JSON.parse(fetchMock.mock.calls[2][1].body);
    expect(body).toMatchObject({
      content: 'Ube latte! #ad',
      mediaItems: [{ type: 'video', url: 'https://files.test/v.mp4' }],
      publishNow: true,
      platforms: [{ platform: 'tiktok', accountId: 'a1', platformSpecificData: { privacyLevel: 'FOLLOWER_OF_CREATOR', commercialContentType: 'brand_content', allowDuet: false, videoMadeWithAi: true } }],
    });
  });

  it('schedules later posts instead of posting now', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(reply(200, { accounts: [{ _id: 'a1', platform: 'tiktok' }] }))
      .mockResolvedValueOnce(reply(201, { post: { _id: 'post-2', status: 'scheduled' } }));
    vi.stubGlobal('fetch', fetchMock);
    const at = new Date(Date.now() + 3600_000);
    await new ZernioSocialLinks(configWith('k')).createPost({ ...base, postDate: at });
    const body = JSON.parse(fetchMock.mock.calls[1][1].body);
    expect(body.scheduledFor).toBe(at.toISOString());
    expect(body).not.toHaveProperty('publishNow');
  });

  it('maps platform data and post states', () => {
    expect(zernioPlatformData({ ...base, platform: 'YOUTUBE' })).toEqual({ title: 'Ube Latte Week', madeForKids: false, containsSyntheticMedia: true });
    expect(zernioPlatformData({ ...base, platform: 'FACEBOOK' })).toEqual({ contentType: 'reel', isAiGenerated: true });
    const now = new Date('2026-11-14T09:00:00Z');
    expect(zernioStateOf({ status: 'scheduled', scheduledFor: '2026-11-14T10:00:00Z' }, 'TIKTOK', now).status).toBe('SCHEDULED');
    expect(zernioStateOf({ status: 'publishing' }, 'TIKTOK', now).status).toBe('PUBLISHING');
    expect(zernioStateOf({ status: 'published', platforms: [{ platform: 'tiktok', status: 'published', platformPostUrl: 'https://tiktok.com/v/1' }] }, 'TIKTOK', now)).toEqual({
      status: 'POSTED',
      permalink: 'https://tiktok.com/v/1',
      error: null,
    });
    expect(zernioStateOf({ status: 'failed', platforms: [{ platform: 'tiktok', status: 'failed', errorMessage: 'Video too long' }] }, 'TIKTOK', now)).toMatchObject({
      status: 'FAILED',
      error: 'Video too long',
    });
  });

  it('reads TikTok creator info into posting choices', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(reply(200, { accounts: [{ _id: 'a1', platform: 'tiktok' }] }))
        .mockResolvedValueOnce(
          reply(200, {
            privacyLevels: [{ value: 'PUBLIC_TO_EVERYONE', label: 'Everyone' }, { value: 'SELF_ONLY', label: 'Only me' }],
            postingLimits: { maxVideoDurationSec: 600, interactionSettings: { allow_comment: true, allow_duet: false, allow_stitch: true } },
          }),
        ),
    );
    expect(await new ZernioSocialLinks(configWith('k')).tiktokSettings('p1')).toEqual({
      privacyLevelOptions: ['PUBLIC_TO_EVERYONE', 'SELF_ONLY'],
      commentDisabled: false,
      duetDisabled: true,
      stitchDisabled: false,
      maxVideoPostDurationSec: 600,
    });
  });
});
