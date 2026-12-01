import type { Prisma, SocialPlatform } from '../../generated/prisma/client.js';
import { toDay, todayInManila } from './campaign-rules.js';

/**
 * Live campaigns still taking requests, on one of `platforms`, that the
 * creator hasn't asked to join. Full ones are dropped after the query
 * (approved count against slots), see `hasRoom`.
 */
export const openCampaignWhere = (
  creatorId: string,
  platforms: SocialPlatform[],
  query: { category?: string; q?: string } = {},
): Prisma.CampaignWhereInput => {
  const q = query.q?.trim();
  return {
    status: 'LIVE',
    applyBy: { gte: toDay(todayInManila()) },
    platforms: { hasSome: platforms },
    applications: { none: { creatorId } },
    ...(query.category && { business: { businessProfile: { category: query.category } } }),
    ...(q && {
      OR: [
        { title: { contains: q, mode: 'insensitive' } },
        { business: { name: { contains: q, mode: 'insensitive' } } },
      ],
    }),
  };
};

/** Approved creators per campaign: compare with slots to drop full campaigns. */
export const APPROVED_COUNT = { applications: { where: { status: 'APPROVED' } } } satisfies Prisma.CampaignCountOutputTypeSelect;

export const hasRoom = (c: { slots: number; _count: { applications: number } }) => c._count.applications < c.slots;
