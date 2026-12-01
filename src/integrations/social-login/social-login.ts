import type { LoginProvider } from '../../generated/prisma/client.js';

/** Who the provider says the person is. */
export interface SocialPerson {
  /** The provider's own permanent id for this person (in our app). */
  id: string;
  /**
   * Only when the provider vouches that the person owns this email, because
   * it opens the Cebi account with the same email. Just Google does today:
   * Facebook does not say its emails are verified, and TikTok and Instagram
   * share none.
   */
  verifiedEmail: string | null;
  /** Name or handle, shown in Settings. */
  label: string | null;
}

/**
 * Asks Google, Facebook, TikTok and Instagram who someone is. Only that: it
 * never creates accounts or sessions, and their access tokens are not kept.
 * Tests swap in a fake.
 */
export abstract class SocialLogin {
  /** False when this server has no keys for the provider, or no public address. */
  abstract enabled(provider: LoginProvider): boolean;
  /** The provider's sign-in page. `nonce` ties Google's answer to this attempt. */
  abstract authUrl(provider: LoginProvider, state: string, nonce: string): string;
  /** Trades the one-time code for the person. Throws SOCIAL_LOGIN_FAILED. */
  abstract identify(provider: LoginProvider, code: string, nonce: string): Promise<SocialPerson>;
}

export const PROVIDER_NAMES: Record<LoginProvider, string> = {
  GOOGLE: 'Google',
  FACEBOOK: 'Facebook',
  TIKTOK: 'TikTok',
  INSTAGRAM: 'Instagram',
};
