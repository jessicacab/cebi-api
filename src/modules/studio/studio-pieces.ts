import { NotFoundException } from '@nestjs/common';
import type { Prisma, StudioProject, User } from '../../generated/prisma/client.js';
import type { PrismaService } from '../../prisma/prisma.service.js';
import { handleFrom, titleWords } from './motion-words.js';

export const PIECE = {
  application: { include: { creator: { include: { creatorProfile: true } } } },
  campaign: { include: { contentType: true, business: { include: { businessProfile: true } } } },
} satisfies Prisma.CreatorDeliverableInclude;
export type Piece = Prisma.CreatorDeliverableGetPayload<{ include: typeof PIECE }>;

/** A piece the creator owes (approved), with its campaign. Someone else's answers 404. */
export const findMyPiece = async (prisma: PrismaService, creator: User, pieceId: string): Promise<Piece> => {
  const piece = await prisma.creatorDeliverable.findFirst({
    where: { id: pieceId, application: { creatorId: creator.id, status: 'APPROVED' } },
    include: PIECE,
  });
  if (!piece) throw new NotFoundException('Not found');
  return piece;
};

/** A project of mine (My projects); someone else's answers 404 like a missing one. */
export const findMyProject = async (prisma: PrismaService, owner: Pick<User, 'id'>, id: string): Promise<StudioProject> => {
  const project = await prisma.studioProject.findFirst({ where: { id, ownerId: owner.id } });
  if (!project) throw new NotFoundException('Not found');
  return project;
};

/** Files that belong to a project: its own photos, my enhanced photos, and my rendered videos. */
export const isProjectFile = (url: string, owner: Pick<User, 'id'>, projectId: string) =>
  url.includes(`/projects/${projectId}/`) || url.includes(`/enhance/${owner.id}/`) || url.includes(`/videos/${owner.id}/`);

/**
 * Moving ad defaults for a project: words from its title, no CTA (there is no
 * brief), and the end card is the owner's own: a business's name, handle and
 * logo, or the creator's name and Cebi handle. Never another business.
 */
export const projectMotionDefaults = async (prisma: PrismaService, owner: Pick<User, 'id'>, project: Pick<StudioProject, 'title'>) => {
  const user = await prisma.user.findUniqueOrThrow({ where: { id: owner.id }, include: { creatorProfile: true, businessProfile: true } });
  const business = user.role === 'BUSINESS';
  const handle = business ? handleFrom(user.businessProfile?.socials) : user.creatorProfile?.handle ? `@${user.creatorProfile.handle}` : null;
  return {
    words: titleWords(project.title),
    ctaOptions: [] as string[],
    cta: null,
    handle,
    businessName: user.name ?? (business ? 'Our shop' : (handle ?? 'Made on Cebi')),
    logoUrl: business ? (user.businessProfile?.logoUrl ?? null) : null,
  };
};
