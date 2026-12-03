import type { Prisma } from '../../generated/prisma/client.js';

/**
 * My projects on Watch (owner, 2026-12-03): content a creator or business
 * posted on Cebi without a campaign. Shown next to campaign content, newest
 * first, from active accounts only.
 */
export const PROJECT_ITEM = {
  owner: { include: { creatorProfile: true, businessProfile: true } },
} satisfies Prisma.StudioProjectInclude;
export type FeedProject = Prisma.StudioProjectGetPayload<{ include: typeof PROJECT_ITEM }>;

export const projectsWhere = (now: Date, owner: Prisma.UserWhereInput = {}): Prisma.StudioProjectWhereInput => ({
  postedAt: { not: null, lte: now },
  contentUrl: { not: null },
  owner: { status: 'ACTIVE', ...owner },
});

/** Watch's cursor: the time and id of the last item shown, so both kinds page together. */
export const encodeCursor = (at: Date, id: string) => `${at.getTime()}_${id}`;
export const decodeCursor = (cursor?: string) => {
  const m = cursor?.match(/^(\d{1,15})_([0-9a-f-]{36})$/);
  return m ? { at: new Date(Number(m[1])), id: m[2] } : null;
};
/** Rows after the cursor, newest first (same time: lower id). */
export const afterCursor = <F extends string>(field: F, c: { at: Date; id: string }) => ({
  OR: [{ [field]: { lt: c.at } }, { [field]: c.at, id: { lt: c.id } }],
});

export const toProjectItem = (p: FeedProject, categoryName: (id: string | null | undefined) => string | null) => {
  const o = p.owner;
  const bp = o.role === 'BUSINESS' ? o.businessProfile : null;
  return {
    id: p.id,
    source: 'PROJECT' as const,
    kind: p.format === 'PHOTO' ? 'PHOTO' : 'VIDEO',
    mediaUrl: p.contentUrl!,
    caption: p.caption ?? '',
    postedAt: p.postedAt,
    platform: null,
    postUrl: null,
    aiEnhanced: p.aiEnhanced,
    creator: o.role === 'CREATOR' ? { id: o.id, name: o.name, handle: o.creatorProfile?.handle ?? null, avatarUrl: o.avatarUrl } : null,
    business: bp
      ? {
          id: o.id,
          name: o.name,
          logoUrl: bp.logoUrl,
          city: bp.city,
          barangay: bp.barangay,
          category: bp.category,
          categoryName: categoryName(bp.category),
          latitude: bp.latitude,
          longitude: bp.longitude,
        }
      : null,
    campaign: null,
  };
};
