import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { decodeJwt } from 'jose';
import { createHmac } from 'node:crypto';
import { apiError } from '../../common/errors.js';
import type { Env } from '../../config/env.js';
import type { LoginProvider } from '../../generated/prisma/client.js';
import { PROVIDER_NAMES, SocialLogin, type SocialPerson } from './social-login.js';

/** Meta's Graph API version (Facebook and Instagram). */
const GRAPH = 'v27.0';
const TIMEOUT_MS = 10_000;
const GOOGLE_ISSUERS = ['https://accounts.google.com', 'accounts.google.com'];

const KEYS = {
  GOOGLE: ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET'],
  FACEBOOK: ['FACEBOOK_APP_ID', 'FACEBOOK_APP_SECRET'],
  TIKTOK: ['TIKTOK_CLIENT_KEY', 'TIKTOK_CLIENT_SECRET'],
  INSTAGRAM: ['INSTAGRAM_APP_ID', 'INSTAGRAM_APP_SECRET'],
} as const satisfies Record<LoginProvider, readonly [keyof Env, keyof Env]>;

type Json = Record<string, unknown>;
interface Keys {
  id: string;
  secret: string;
  redirectUri: string;
}

/**
 * Ids and tokens must be text. A long id sent as a JSON number would be
 * rounded, and two people could end up with the same id.
 */
const text = (value: unknown, field: string): string => {
  if (typeof value !== 'string' || !value) throw new Error(`no ${field} in the reply`);
  return value;
};
const optionalText = (value: unknown) => (typeof value === 'string' && value ? value : null);
const withQuery = (url: string, params: Record<string, string>) => `${url}?${new URLSearchParams(params)}`;

/** Instagram's docs wrap some replies as { data: [ {...} ] }; accept both shapes. */
const unwrap = (body: Json): Json => (Array.isArray(body.data) ? ((body.data[0] ?? {}) as Json) : body);

/** The real providers, each with its standard "authorization code" login. */
@Injectable()
export class OAuthSocialLogin extends SocialLogin {
  private readonly logger = new Logger('SocialLogin');

  constructor(private readonly config: ConfigService<Env, true>) {
    super();
  }

  private keys(provider: LoginProvider): Keys | null {
    const [idKey, secretKey] = KEYS[provider];
    const base = this.config.get('PUBLIC_API_URL', { infer: true });
    const id = this.config.get(idKey, { infer: true });
    const secret = this.config.get(secretKey, { infer: true });
    if (!base || !id || !secret) return null;
    // Must match the address saved in the provider's dashboard exactly.
    return { id, secret, redirectUri: `${base}/v1/auth/social/${provider.toLowerCase()}/callback` };
  }

  private requireKeys(provider: LoginProvider): Keys {
    const keys = this.keys(provider);
    if (keys) return keys;
    throw apiError(
      HttpStatus.SERVICE_UNAVAILABLE,
      'SOCIAL_LOGIN_NOT_CONFIGURED',
      `${PROVIDER_NAMES[provider]} login isn't available yet.`,
    );
  }

  enabled(provider: LoginProvider) {
    return !!this.keys(provider);
  }

  authUrl(provider: LoginProvider, state: string, nonce: string): string {
    const { id, redirectUri } = this.requireKeys(provider);
    const common = { redirect_uri: redirectUri, response_type: 'code', state };
    switch (provider) {
      case 'GOOGLE':
        return withQuery('https://accounts.google.com/o/oauth2/v2/auth', {
          ...common,
          client_id: id,
          scope: 'openid email profile',
          nonce,
          // Let people with several Google accounts choose.
          prompt: 'select_account',
        });
      case 'FACEBOOK':
        return withQuery(`https://www.facebook.com/${GRAPH}/dialog/oauth`, { ...common, client_id: id, scope: 'public_profile' });
      case 'TIKTOK':
        return withQuery('https://www.tiktok.com/v2/auth/authorize/', { ...common, client_key: id, scope: 'user.info.basic' });
      case 'INSTAGRAM':
        return withQuery('https://www.instagram.com/oauth/authorize', { ...common, client_id: id, scope: 'instagram_business_basic' });
    }
  }

  async identify(provider: LoginProvider, code: string, nonce: string): Promise<SocialPerson> {
    const keys = this.requireKeys(provider);
    try {
      switch (provider) {
        case 'GOOGLE':
          return await this.google(keys, code, nonce);
        case 'FACEBOOK':
          return await this.facebook(keys, code);
        case 'TIKTOK':
          return await this.tiktok(keys, code);
        case 'INSTAGRAM':
          return await this.instagram(keys, code);
      }
    } catch (error) {
      this.logger.warn(`${provider} login failed: ${error instanceof Error ? error.message : String(error)}`);
      throw apiError(
        HttpStatus.BAD_GATEWAY,
        'SOCIAL_LOGIN_FAILED',
        `${PROVIDER_NAMES[provider]} couldn't finish the login. Please try again.`,
      );
    }
  }

  private async google(keys: Keys, code: string, nonce: string): Promise<SocialPerson> {
    const token = await this.postForm('https://oauth2.googleapis.com/token', {
      client_id: keys.id,
      client_secret: keys.secret,
      code,
      grant_type: 'authorization_code',
      redirect_uri: keys.redirectUri,
    });
    // It came straight from Google over https, so Google says its signature
    // can be trusted. Still check that it is for us, fresh and for this attempt.
    const claims = decodeJwt(text(token.id_token, 'id_token'));
    if (!GOOGLE_ISSUERS.includes(claims.iss ?? '')) throw new Error('wrong issuer');
    if (claims.aud !== keys.id) throw new Error('wrong audience');
    if (!claims.exp || claims.exp * 1000 <= Date.now()) throw new Error('expired token');
    if (claims.nonce !== nonce) throw new Error('wrong nonce');

    const email = optionalText(claims.email)?.toLowerCase() ?? null;
    // Google's docs show this claim both as true and as "true".
    const verified = claims.email_verified === true || claims.email_verified === 'true';
    return { id: text(claims.sub, 'sub'), verifiedEmail: verified ? email : null, label: email ?? optionalText(claims.name) };
  }

  private async facebook(keys: Keys, code: string): Promise<SocialPerson> {
    const token = await this.postForm(`https://graph.facebook.com/${GRAPH}/oauth/access_token`, {
      client_id: keys.id,
      client_secret: keys.secret,
      redirect_uri: keys.redirectUri,
      code,
    });
    const accessToken = text(token.access_token, 'access_token');
    const me = await this.getJson(
      withQuery(`https://graph.facebook.com/${GRAPH}/me`, {
        fields: 'id,name',
        appsecret_proof: createHmac('sha256', keys.secret).update(accessToken).digest('hex'),
      }),
      accessToken,
    );
    return { id: text(me.id, 'id'), verifiedEmail: null, label: optionalText(me.name) };
  }

  private async tiktok(keys: Keys, code: string): Promise<SocialPerson> {
    const token = await this.postForm('https://open.tiktokapis.com/v2/oauth/token/', {
      client_key: keys.id,
      client_secret: keys.secret,
      code,
      grant_type: 'authorization_code',
      redirect_uri: keys.redirectUri,
    });
    const id = text(token.open_id, 'open_id');
    const info = await this.getJson(
      withQuery('https://open.tiktokapis.com/v2/user/info/', { fields: 'open_id,display_name' }),
      text(token.access_token, 'access_token'),
    );
    const user = ((info.data as Json | undefined)?.user ?? {}) as Json;
    return { id, verifiedEmail: null, label: optionalText(user.display_name) };
  }

  private async instagram(keys: Keys, code: string): Promise<SocialPerson> {
    const token = unwrap(
      await this.postForm('https://api.instagram.com/oauth/access_token', {
        client_id: keys.id,
        client_secret: keys.secret,
        code,
        grant_type: 'authorization_code',
        redirect_uri: keys.redirectUri,
      }),
    );
    const me = unwrap(
      await this.getJson(
        withQuery(`https://graph.instagram.com/${GRAPH}/me`, { fields: 'id,username' }),
        text(token.access_token, 'access_token'),
      ),
    );
    const username = optionalText(me.username);
    return { id: text(me.id, 'id'), verifiedEmail: null, label: username && `@${username}` };
  }

  private postForm(url: string, form: Record<string, string>) {
    return this.call(url, { method: 'POST', body: new URLSearchParams(form) });
  }

  private getJson(url: string, accessToken: string) {
    return this.call(url, { headers: { Authorization: `Bearer ${accessToken}` } });
  }

  /** Errors name the host and the provider's error code only, so no code, token or secret is logged. */
  private async call(url: string, init: RequestInit): Promise<Json> {
    const res = await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
    const body = (await res.json().catch(() => null)) as Json | null;
    const error = body?.error;
    const errorName = typeof error === 'string' ? error : ((error as Json | undefined)?.code ?? body?.error_type);
    // TikTok sends error.code "ok" when all went well.
    const failed = errorName !== undefined && errorName !== 'ok';
    if (!res.ok || !body || failed) {
      throw new Error(`${new URL(url).host} answered ${res.status} ${String(errorName ?? '')}`.trim());
    }
    return body;
  }
}
