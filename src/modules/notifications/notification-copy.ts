import type { NotificationType } from '../../generated/prisma/client.js';

/** What the creator owes, as people say it: "video 2 for TikTok", "photo 1". */
export const pieceLabel = (p: { format: string; number: number; platform: string | null }) => {
  const what = `${p.format === 'PHOTO' ? 'photo' : 'video'} ${p.number}`;
  return p.platform ? `${what} for ${PLATFORM_NAMES[p.platform] ?? p.platform}` : what;
};

export const PLATFORM_NAMES: Record<string, string> = {
  CEBI: 'Cebi',
  TIKTOK: 'TikTok',
  INSTAGRAM: 'Instagram',
  FACEBOOK: 'Facebook',
  YOUTUBE: 'YouTube',
};

const peso = (amount: number) => `₱${amount.toLocaleString('en-PH')}`;

/** Long feedback is cut so the row stays short; the full text is on the piece. */
const clip = (text: string, max = 120) => (text.length > max ? `${text.slice(0, max - 3).trimEnd()}...` : text);

type Copy = { title: string; body: string };

/**
 * The words for each notification. Written once here so the mobile app and
 * any later push or email say exactly the same thing.
 */
export const copyFor = {
  APPLICATION_RECEIVED: (v: { creator: string; campaign: string }): Copy => ({
    title: `${v.creator} wants to join`,
    body: `"${v.campaign}": see their profile and approve or decline.`,
  }),
  APPLICATION_APPROVED: (v: { business: string; campaign: string }): Copy => ({
    title: "You're in!",
    body: `${v.business} approved you for "${v.campaign}". Time to start creating.`,
  }),
  APPLICATION_DECLINED: (v: { business: string; campaign: string }): Copy => ({
    title: 'Not this time',
    body: `${v.business} went with other creators for "${v.campaign}". There are more campaigns waiting for you.`,
  }),
  PIECE_SUBMITTED: (v: { creator: string; campaign: string; piece: string; fixed: boolean }): Copy => ({
    title: `${v.creator} sent ${v.fixed ? `a fixed ${v.piece}` : v.piece}`,
    body: `"${v.campaign}": ready for your review.`,
  }),
  PIECE_APPROVED: (v: { business: string; campaign: string; piece: string; canPost: boolean }): Copy => ({
    title: `${v.business} approved your ${v.piece}`,
    body: v.canPost ? `"${v.campaign}": you can post it now.` : `"${v.campaign}": nice work.`,
  }),
  CHANGES_REQUESTED: (v: { business: string; piece: string; feedback: string }): Copy => ({
    title: `${v.business} asked for changes`,
    body: `${v.piece[0].toUpperCase()}${v.piece.slice(1)}: "${clip(v.feedback)}"`,
  }),
  CREATOR_PAID: (v: { business: string; campaign: string; amount: number | null }): Copy => ({
    title: 'You got paid',
    body: v.amount
      ? `${v.business} marked you paid ${peso(v.amount)} for "${v.campaign}".`
      : `${v.business} marked you paid for "${v.campaign}".`,
  }),
  POST_LIVE: (v: { platform: string; campaign: string; piece: string }): Copy => ({
    title: `Your post is live on ${v.platform}`,
    body: `"${v.campaign}", ${v.piece}.`,
  }),
  CAMPAIGN_INVITE: (v: { business: string; campaign: string }): Copy => ({
    title: `${v.business} invited you`,
    body: `"${v.campaign}": take a look and ask to join if it's for you.`,
  }),
  POST_FAILED: (v: { platform: string; error: string | null }): Copy => ({
    title: `Your post to ${v.platform} didn't go through`,
    body: v.error ? `${clip(v.error)} Open it to try again.` : 'Open it to try again.',
  }),
} satisfies Record<NotificationType, (v: never) => Copy>;
