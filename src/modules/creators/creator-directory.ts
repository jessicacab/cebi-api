import type { Prisma, SocialPlatform } from '../../generated/prisma/client.js';
import { matchFit } from '../campaigns/campaign-match.js';

/** Order platforms show in on cards. */
export const PLATFORM_ORDER: SocialPlatform[] = ['TIKTOK', 'INSTAGRAM', 'FACEBOOK', 'YOUTUBE'];
export const ALL_PLATFORMS = PLATFORM_ORDER;

/** Follower filters on Find creators. Creators with nothing connected only show under "any". */
export const SIZES = ['any', 'under10k', '10k-50k', '50k+'] as const;
export type Size = (typeof SIZES)[number];
const SIZE_RANGE: Record<Size, [number, number]> = { any: [0, Infinity], under10k: [1, 10_000], '10k-50k': [10_000, 50_000], '50k+': [50_000, Infinity] };
export const inSize = (followers: number, size: Size) => size === 'any' || (followers >= SIZE_RANGE[size][0] && followers < SIZE_RANGE[size][1]);

/** Biggest pool sorted in memory per request. Past this, move scoring into SQL. */
export const MAX_CANDIDATES = 1000;

export const CANDIDATE = {
  select: {
    id: true,
    name: true,
    avatarUrl: true,
    creatorProfile: { select: { handle: true, city: true, niches: true, platforms: true, createdAt: true, socials: true } },
  },
} satisfies Prisma.UserDefaultArgs;
export type Candidate = Prisma.UserGetPayload<typeof CANDIDATE>;

/** Onboarded, active creators, with the search and niche filters applied in the database. */
export const candidateWhere = (f: { q?: string; niche?: string; city?: string | null }): Prisma.UserWhereInput => {
  const q = f.q?.trim();
  return {
    role: 'CREATOR',
    status: 'ACTIVE',
    onboardedAt: { not: null },
    creatorProfile: {
      is: {
        ...(f.niche && { niches: { has: f.niche } }),
        ...(f.city && { city: { equals: f.city, mode: 'insensitive' } }),
      },
    },
    ...(q && {
      OR: [
        { name: { contains: q, mode: 'insensitive' } },
        { creatorProfile: { is: { handle: { contains: q.replace(/^@/, ''), mode: 'insensitive' } } } },
        { creatorProfile: { is: { city: { contains: q, mode: 'insensitive' } } } },
      ],
    }),
  };
};

/** Connected accounts in display order, with the followers the platforms report. */
export const accountsOf = (c: Candidate) =>
  [...(c.creatorProfile?.socials ?? [])]
    .sort((a, b) => PLATFORM_ORDER.indexOf(a.platform) - PLATFORM_ORDER.indexOf(b.platform))
    .map((s) => ({ platform: s.platform, handle: s.handle, followers: s.followers, profileUrl: s.profileUrl }));

export const followersOf = (c: Candidate) => (c.creatorProfile?.socials ?? []).reduce((sum, s) => sum + (s.followers ?? 0), 0);

export interface Business {
  city: string | null;
  category: string | null;
}

/** The campaign the screen is about (platforms to match on), or none. */
export interface Focus {
  id: string;
  title: string;
  platforms: SocialPlatform[];
}

/** How well a creator fits the business (and its campaign), with reasons. Null when they aren't on its platforms. */
export const fitOf = (c: Candidate, business: Business, focus: Focus | null) =>
  matchFit({
    campaignPlatforms: focus?.platforms ?? ALL_PLATFORMS,
    businessCity: business.city,
    businessCategory: business.category,
    creatorPlatforms: c.creatorProfile?.platforms ?? [],
    creatorCity: c.creatorProfile?.city ?? null,
    creatorNiches: c.creatorProfile?.niches ?? [],
  });

export const sameCity = (a?: string | null, b?: string | null) => !!a && !!b && a.toLowerCase() === b.toLowerCase();

/** Best fit first, then bigger reach, then name. */
export const byFit = <T extends { match: { score: number } | null; followers: number; name: string | null }>(a: T, b: T) =>
  (b.match?.score ?? -1) - (a.match?.score ?? -1) || b.followers - a.followers || (a.name ?? '').localeCompare(b.name ?? '');
