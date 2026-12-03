import type { Tone } from './studio-plan.js';

/**
 * AI plans for My projects (no campaign). Same safety as campaign plans: only
 * the facts given, no invented prices or claims, and never a person's name or
 * handle (cebi-studio skill, "How the AI is used").
 */
export const PROJECT_PLAN_SYSTEM = [
  'You are a content coach for creators and small businesses in Cebu, Philippines.',
  'Plan real content the person will film or photograph themselves.',
  'Use only the facts given. Never invent prices, discounts, dates, menu items, brands or claims.',
  'No emojis in the script or shots. Do not use em dashes or en dashes.',
].join(' ');

export interface ProjectPlanContext {
  /** A business making its own post, or a creator making their own content. */
  owner: 'creator' | 'business';
  businessName: string | null;
  businessCategory: string | null;
  city: string | null;
  title: string;
  about: string;
  format: 'PHOTO' | 'VIDEO';
  /** Platform names, e.g. TikTok. Empty when not decided. */
  platforms: string[];
  interests: string[];
  tone: Tone;
}

const TONE_NOTES: Record<Tone, string> = {
  Natural: 'Natural and friendly, like talking to followers.',
  Shorter: 'As short and punchy as possible.',
  Funnier: 'Playful and funny, but still clear.',
  Bisaya: 'Mostly in Bisaya (Cebuano) with a little English, natural for Cebu followers.',
};

const what = (c: ProjectPlanContext) => `${c.format === 'VIDEO' ? 'a video' : 'a photo'}${c.platforms.length ? ` for ${c.platforms.join(' and ')}` : ''}`;

export const projectPlanPrompt = (c: ProjectPlanContext) =>
  [
    c.owner === 'business'
      ? `A business${c.businessName ? ` called ${c.businessName}` : ''}${c.businessCategory ? ` (${c.businessCategory})` : ''}${c.city ? ` in ${c.city}` : ''} is making its own post.`
      : `A local creator${c.city ? ` in ${c.city}` : ''} is making their own content (not sponsored).`,
    `Project: ${c.title}. It is ${what(c)}.`,
    `In their words: ${c.about}`,
    c.interests.length && `Their interests: ${c.interests.join(', ')}.`,
    `Tone: ${TONE_NOTES[c.tone]}`,
    'Give 3 hooks (each with a short style name like POV or Taste test), 4 to 6 shots with times for a video or angles for photos, a short script (or photo notes for photos), and one caption without hashtags.',
  ]
    .filter(Boolean)
    .join('\n');

export const projectCaptionPrompt = (c: ProjectPlanContext, current?: string) =>
  [
    `Write one ${c.tone} caption for ${what(c)}: ${c.title}.`,
    `In their words: ${c.about}`,
    current && `Rewrite this one, keeping its meaning: ${current}`,
    'No hashtags.',
  ]
    .filter(Boolean)
    .join('\n');
