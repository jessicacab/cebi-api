import { randomUUID } from 'node:crypto';
import type { LinkedAccount, PostRequest, PostState } from '../../src/integrations/social/social-links.js';
import type { FileStorage } from '../../src/integrations/supabase/file-storage.js';
import { todayInManila } from '../../src/modules/campaigns/campaign-rules.js';

// Fakes shared by the creator e2e tests: sign-in, storage and bundle.social.
// Each test file gets its own copy (Vitest isolates files).

/** Fake sign-in: a token "test|name" is that person, with an email on `domain`. */
export const makeVerifier = (domain: string) => {
  const ids = new Map<string, string>();
  const idFor = (name: string) => {
    if (!ids.has(name)) ids.set(name, randomUUID());
    return ids.get(name)!;
  };
  const verifier = {
    verify: async (token: string) => {
      if (!token.startsWith('test|')) throw new Error('bad token');
      const name = token.slice(5);
      return { sub: idFor(name), email: `${name}@${domain}` };
    },
  };
  return { idFor, verifier };
};

export const stored = new Set<string>();
export const PREFIX = 'https://files.test/object/public/campaign-media/';
export const fakeStorage: FileStorage = {
  upload: async (path) => {
    stored.add(path);
    return `${PREFIX}${path}`;
  },
  removeByUrl: async (urls) => {
    urls.forEach((u) => stored.delete(u.slice(PREFIX.length)));
  },
  isOurs: (url) => url.startsWith(PREFIX),
  download: async () => Buffer.from('photo'),
};

// A fake bundle.social: tests put accounts in a team as if the creator signed in on the platform.
export const linked = new Map<string, LinkedAccount[]>();
export const removed: string[] = [];
export const fakeLinks = {
  provider: 'bundle' as const,
  enabled: true,
  labels: { instagramPaidPartnership: true, youtubePaidPromotion: true },
  // Unique across test files running at the same time (team ids are unique in the database).
  createTeam: async () => `team-${randomUUID()}`,
  connectUrl: async (teamId: string, platform: string, back: { appLink: string; returnUrl: string }) =>
    `https://portal.test/${platform.toLowerCase()}?team=${teamId}&back=${encodeURIComponent(back.returnUrl)}`,
  accounts: async (teamId: string) => linked.get(teamId) ?? [],
  disconnect: async (teamId: string, platform: string) => {
    removed.push(`${teamId}:${platform}`);
    linked.set(teamId, (linked.get(teamId) ?? []).filter((a) => a.platform !== platform));
  },
  // Posting: what Cebi sent, and what bundle.social says next.
  uploads: [] as string[],
  posts: [] as PostRequest[],
  deleted: [] as string[],
  failNextPost: false,
  postState: { status: 'PUBLISHING', permalink: null, error: null } as PostState,
  uploadFromUrl: async (_teamId: string, url: string) => {
    fakeLinks.uploads.push(url);
    return `up-${fakeLinks.uploads.length}`;
  },
  createPost: async (r: PostRequest) => {
    if (fakeLinks.failNextPost) {
      fakeLinks.failNextPost = false;
      throw new Error('TikTok said no');
    }
    fakeLinks.posts.push(r);
    return `post-${fakeLinks.posts.length}`;
  },
  getPost: async () => fakeLinks.postState,
  deletePost: async (id: string) => {
    fakeLinks.deleted.push(id);
  },
  tiktokSettings: async () => ({
    privacyLevelOptions: ['PUBLIC_TO_EVERYONE', 'FOLLOWER_OF_CREATOR', 'SELF_ONLY'],
    commentDisabled: false,
    duetDisabled: true,
    stitchDisabled: false,
    maxVideoPostDurationSec: 600,
  }),
};
// One account per platform in a team, like bundle.social.
export const signInOn = (teamId: string, account: Partial<LinkedAccount> & Pick<LinkedAccount, 'id' | 'platform'>) =>
  linked.set(teamId, [
    ...(linked.get(teamId) ?? []).filter((a) => a.platform !== account.platform),
    { username: null, displayName: null, profileUrl: null, followers: null, healthy: true, ...account },
  ]);

export const day = (n: number) => {
  const d = new Date(`${todayInManila()}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

/** A cash campaign body for POST /v1/business/campaigns (publishing window from day 7 to 20). */
export const campaignBody = (contentTypeId: string, title: string, platforms: string[]) => ({
  contentTypeId,
  title,
  platforms,
  deliverables: [{ format: 'VIDEO', count: 1, minSeconds: 30, maxSeconds: 60 }],
  hashtags: [],
  tagBusiness: true,
  mentions: [],
  talkingPoints: [],
  avoid: [],
  showLocation: false,
  reviewDrafts: false,
  revisions: 0,
  keepLiveDays: 30,
  payment: 'FIXED',
  cashPerCreator: 1500,
  slots: 2,
  applyBy: day(3),
  contentDue: day(6),
  publishStart: day(7),
  publishEnd: day(20),
  spreadEvenly: false,
  visitTimes: [],
});
