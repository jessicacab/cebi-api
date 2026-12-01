import { randomInt } from 'node:crypto';
import type { PrismaService } from '../../prisma/prisma.service.js';

/**
 * Cebi handles ("@mayaeats"): one per creator, unique, lowercase. Made from
 * the name at sign-up when the creator doesn't pick one, and changeable later.
 */

export const HANDLE_PATTERN = /^[a-z0-9._]{2,30}$/;
export const HANDLE_RULE = 'Use 2 to 30 letters, numbers, "." or "_"';

/** Names people could mistake for Cebi itself. */
const RESERVED = new Set(['cebi', 'cebiapp', 'cebi.app', 'cebiofficial', 'admin', 'support', 'help', 'official', 'team', 'staff', 'moderator']);

/** "@Maya.Eats " becomes "maya.eats". */
export const normalizeHandle = (value: string) => value.trim().replace(/^@+/, '').toLowerCase();

/** Why a handle can't be used, or null when its shape is fine (not checked against the database). */
export const handleProblem = (handle: string): string | null => {
  if (!HANDLE_PATTERN.test(handle)) return HANDLE_RULE;
  if (RESERVED.has(handle) || handle.startsWith('cebi_') || handle.startsWith('cebi.')) return 'That handle is reserved';
  if (/^[._]|[._]$/.test(handle) || /[._]{2}/.test(handle)) return 'Start and end with a letter or number, with no "..", "__" or "._" in a row';
  return null;
};

/** A starting point from a name: "María Santos" becomes "mariasantos" (at most 20 characters). */
export const handleBaseFrom = (name: string | null | undefined) => {
  const base = (name ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
    .slice(0, 20);
  return base.length >= 2 && !handleProblem(base) ? base : 'creator';
};

/** True when nobody else has the handle (the creator's own handle counts as free). */
export const isHandleFree = async (prisma: PrismaService, handle: string, userId?: string) => {
  const owner = await prisma.creatorProfile.findUnique({ where: { handle }, select: { userId: true } });
  return !owner || owner.userId === userId;
};

/**
 * A free handle near `base`: the base itself, then the base with 2, 3 and
 * finally 4 random digits. Saving still relies on the unique index, in case
 * someone takes it in between.
 */
export const freeHandleFrom = async (prisma: PrismaService, base: string, userId?: string): Promise<string> => {
  const root = base.slice(0, 26);
  const tries = [base, ...[2, 2, 3, 3, 4, 4, 4].map((digits) => `${root}${randomInt(10 ** (digits - 1), 10 ** digits)}`)];
  for (const handle of tries) {
    if (await isHandleFree(prisma, handle, userId)) return handle;
  }
  return `${root}${Date.now().toString().slice(-4)}`;
};
