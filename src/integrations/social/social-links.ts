import type { SocialPlatform } from '../../generated/prisma/client.js';

/** A social account connected through the provider. */
export interface LinkedAccount {
  /** The provider's account id. */
  id: string;
  platform: SocialPlatform;
  /** Without the "@". */
  username: string | null;
  displayName: string | null;
  profileUrl: string | null;
  /** Null when the provider has no count (yet, or not on this plan). */
  followers: number | null;
  /** False when the platform revoked access and the creator must connect again. */
  healthy: boolean;
}

/** TikTok's privacy choices (bundle.social names). */
export type TiktokPrivacy = 'PUBLIC_TO_EVERYONE' | 'FOLLOWER_OF_CREATOR' | 'MUTUAL_FOLLOW_FRIENDS' | 'SELF_ONLY';

/** What the creator's TikTok account allows, read live from TikTok. */
export interface TiktokSettings {
  privacyLevelOptions: TiktokPrivacy[];
  commentDisabled: boolean;
  duetDisabled: boolean;
  stitchDisabled: boolean;
  maxVideoPostDurationSec: number | null;
}

/** One approved piece going out on one platform. */
export interface PostRequest {
  teamId: string;
  platform: SocialPlatform;
  /** From uploadFromUrl. */
  uploadId: string;
  format: 'VIDEO' | 'PHOTO';
  caption: string;
  /** YouTube title, TikTok photo title. */
  title: string;
  /** Now, or the time the creator picked. */
  postDate: Date;
  /** Our piece id, to find the post again. */
  referenceKey: string;
  /** AI-enhanced or AI-made: the platform's AI label goes on. */
  ai: boolean;
  /** Instagram handle of the business, tagged as the paid-partnership sponsor. */
  sponsorInstagram: string | null;
  tiktok?: { privacy: TiktokPrivacy; allowComments: boolean; allowDuet: boolean; allowStitch: boolean };
}

/** Where a post stands at bundle.social, in Cebi's words. */
export interface PostState {
  status: 'SCHEDULED' | 'PUBLISHING' | 'POSTED' | 'FAILED';
  permalink: string | null;
  error: string | null;
}

export type SocialProvider = 'zernio' | 'bundle';

/**
 * Creators' real social accounts: connecting them, and posting approved
 * campaign content to them. Zernio or bundle.social (SOCIAL_PROVIDER); tests
 * swap in a fake so they never call either.
 */
export abstract class SocialLinks {
  /** Which provider: saved with each creator's team, so switching providers asks them to connect again. */
  abstract readonly provider: SocialProvider;
  /** False when no key is set: Connect answers CONNECT_NOT_CONFIGURED. */
  abstract readonly enabled: boolean;
  /** Paid-partnership labels this provider can turn on for us; the others the creator turns on after posting. */
  abstract readonly labels: { instagramPaidPartnership: boolean; youtubePaidPromotion: boolean };
  /** The provider's team (profile) that holds one creator's accounts. Cebi saves its id. */
  abstract createTeam(creatorId: string): Promise<string>;
  /**
   * The page where the creator signs in on the platform. Afterwards the
   * browser goes to `appLink` (providers that accept app links) or to our
   * web `returnUrl`, which forwards to the app.
   */
  abstract connectUrl(teamId: string, platform: SocialPlatform, back: { appLink: string; returnUrl: string }, creatorName: string | null): Promise<string>;
  /** Accounts in the team, with follower counts. */
  abstract accounts(teamId: string): Promise<LinkedAccount[]>;
  /** Removes the team's account on that platform. Never throws for one already gone. */
  abstract disconnect(teamId: string, platform: SocialPlatform): Promise<void>;
  /** Lets the provider fetch a file we host (public URL); returns what createPost takes as `uploadId`. */
  abstract uploadFromUrl(teamId: string, url: string): Promise<string>;
  /** Schedules the post (a date now or earlier posts right away); returns the provider's post id. */
  abstract createPost(request: PostRequest): Promise<string>;
  abstract getPost(postId: string, platform: SocialPlatform): Promise<PostState>;
  /** Cancels a scheduled post. Never throws for one already gone. */
  abstract deletePost(postId: string): Promise<void>;
  abstract tiktokSettings(teamId: string): Promise<TiktokSettings>;
}
