import { BadRequestException, HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, randomBytes } from 'node:crypto';
import { isAppLink } from '../../common/app-link.js';
import { apiError } from '../../common/errors.js';
import type { Env } from '../../config/env.js';
import { Prisma, type LoginProvider, type User } from '../../generated/prisma/client.js';
import { PROVIDER_NAMES, SocialLogin, type SocialPerson } from '../../integrations/social-login/social-login.js';
import { SupabaseAuth, type AuthSession } from '../../integrations/supabase/supabase-auth.service.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { AuthService, type AuthResult } from './auth.service.js';
import {
  LOGIN_PROVIDER_SLUGS,
  type FinishSocialLoginDto,
  type LoginMethodDto,
  type StartSocialLoginDto,
} from './dto/social-login.dto.js';

/** Time to sign in at the provider and come back. */
const ATTEMPT_MINUTES = 10;
/** Codes are a few hundred characters; anything much longer is not one. */
const MAX_CODE_LENGTH = 4096;
/** Expo Go opens anyone's project, so a link into it must never carry a login in production. */
const EXPO_GO_SCHEMES = ['exp', 'exps'];

const sha256 = (value: string) => createHash('sha256').update(value).digest('base64url');
const randomSecret = () => randomBytes(32).toString('base64url');

/** "tiktok" in the path to TIKTOK. */
export const loginProviderOf = (slug: string): LoginProvider => {
  if (!(LOGIN_PROVIDER_SLUGS as readonly string[]).includes(slug)) {
    throw new BadRequestException([`provider must be one of ${LOGIN_PROVIDER_SLUGS.join(', ')}`]);
  }
  return slug.toUpperCase() as LoginProvider;
};

/**
 * Logging in with Google, Facebook, TikTok or Instagram, for people who
 * already have a Cebi account. It never creates one: unknown people get
 * NOT_REGISTERED.
 *
 * 1. `start`: the app sends a hash of its secret and gets the sign-in page.
 * 2. `callback`: the provider returns here. The code stays on the server and
 *    the app gets a one-time ticket.
 * 3. `login` (or `link`): the ticket only works with the app's secret, so a
 *    ticket seen by another app or sent to another phone is useless.
 *
 * Who someone is comes from the linked account's id. Only an email the
 * provider vouches for (Google) can open an account that isn't linked yet.
 */
@Injectable()
export class SocialLoginService {
  private readonly schemes: string[];

  constructor(
    private readonly prisma: PrismaService,
    private readonly social: SocialLogin,
    private readonly supabase: SupabaseAuth,
    private readonly auth: AuthService,
    config: ConfigService<Env, true>,
  ) {
    const production = config.get('NODE_ENV', { infer: true }) === 'production';
    this.schemes = config
      .get('CONNECT_REDIRECT_SCHEMES', { infer: true })
      .filter((scheme) => !production || !EXPO_GO_SCHEMES.includes(scheme));
  }

  private available(provider: LoginProvider) {
    return this.supabase.canSignInAs && this.social.enabled(provider);
  }

  /** Starts a login, or a link when `user` is given. */
  async start(provider: LoginProvider, dto: StartSocialLoginDto, user?: User) {
    if (!this.available(provider)) {
      throw apiError(
        HttpStatus.SERVICE_UNAVAILABLE,
        'SOCIAL_LOGIN_NOT_CONFIGURED',
        `${PROVIDER_NAMES[provider]} login isn't available yet.`,
      );
    }
    if (!isAppLink(dto.redirectUrl, this.schemes)) {
      throw apiError(HttpStatus.BAD_REQUEST, 'INVALID_REDIRECT', 'redirectUrl must be a link back into the Cebi app.');
    }
    if (user) this.requireEmail(user);

    const now = Date.now();
    const state = randomSecret();
    const stateHash = sha256(state);
    // Clears out abandoned attempts, so no scheduler is needed.
    await this.prisma.socialLoginAttempt.deleteMany({ where: { expiresAt: { lt: new Date(now) } } });
    await this.prisma.socialLoginAttempt.create({
      data: {
        provider,
        userId: user?.id,
        stateHash,
        codeChallenge: dto.codeChallenge,
        redirectUrl: dto.redirectUrl,
        expiresAt: new Date(now + ATTEMPT_MINUTES * 60_000),
      },
    });
    return { authUrl: this.social.authUrl(provider, state, stateHash) };
  }

  /**
   * The provider sent the browser back. Returns the app link to go to, or
   * null when this attempt is unknown, used or too old.
   */
  async callback(provider: LoginProvider, query: Record<string, unknown>): Promise<string | null> {
    if (typeof query.state !== 'string') return null;
    const attempt = await this.prisma.socialLoginAttempt.findUnique({ where: { stateHash: sha256(query.state) } });
    if (!attempt || attempt.provider !== provider || attempt.ticketHash || attempt.expiresAt <= new Date()) return null;

    const back = new URL(attempt.redirectUrl);
    // Meta adds "#_" or "#_=_", and browsers carry it over unless the link has its own.
    back.hash = 'done';

    const { code } = query;
    if (query.error || typeof code !== 'string' || !code || code.length > MAX_CODE_LENGTH) {
      await this.prisma.socialLoginAttempt.deleteMany({ where: { id: attempt.id } });
      back.searchParams.set('error', query.error === 'access_denied' ? 'CANCELLED' : 'SOCIAL_LOGIN_FAILED');
      return back.toString();
    }

    const ticket = randomSecret();
    const saved = await this.prisma.socialLoginAttempt.updateMany({
      where: { id: attempt.id, ticketHash: null },
      data: { code, ticketHash: sha256(ticket) },
    });
    if (!saved.count) return null;
    back.searchParams.set('ticket', ticket);
    return back.toString();
  }

  /** Signs in the Cebi user behind the ticket, or says to register first. */
  async login(dto: FinishSocialLoginDto): Promise<AuthResult> {
    const { provider, person } = await this.redeem(dto, null);
    const session = await this.sessionFor(provider, person);
    if (!session) {
      const name = PROVIDER_NAMES[provider];
      throw apiError(
        HttpStatus.NOT_FOUND,
        'NOT_REGISTERED',
        `This ${name} account isn't linked to a Cebi account. New to Cebi? Please register first. ` +
          `Already registered? Log in with your email, then link ${name} in Settings.`,
      );
    }
    return this.auth.finish(session);
  }

  /** Every provider, and which ones this user can log in with. */
  async methods(user: User): Promise<LoginMethodDto[]> {
    const linked = await this.prisma.loginIdentity.findMany({ where: { userId: user.id } });
    return LOGIN_PROVIDER_SLUGS.map((slug) => {
      const provider = loginProviderOf(slug);
      const identity = linked.find((l) => l.provider === provider);
      return { provider: slug, available: this.available(provider), linked: !!identity, label: identity?.label ?? null };
    });
  }

  /** Links the account behind the ticket, replacing another one from the same provider. */
  async link(user: User, dto: FinishSocialLoginDto): Promise<LoginMethodDto[]> {
    this.requireEmail(user);
    const { provider, person } = await this.redeem(dto, user.id);
    const account = { providerAccountId: person.id, label: person.label };
    try {
      await this.prisma.loginIdentity.upsert({
        where: { userId_provider: { userId: user.id, provider } },
        create: { userId: user.id, provider, ...account },
        update: account,
      });
    } catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') throw error;
      throw apiError(
        HttpStatus.CONFLICT,
        'LOGIN_ALREADY_LINKED',
        `That ${PROVIDER_NAMES[provider]} account is already linked to another Cebi account.`,
      );
    }
    return this.methods(user);
  }

  async unlink(user: User, provider: LoginProvider): Promise<LoginMethodDto[]> {
    const { count } = await this.prisma.loginIdentity.deleteMany({ where: { userId: user.id, provider } });
    if (!count) throw new NotFoundException(`${PROVIDER_NAMES[provider]} is not linked.`);
    return this.methods(user);
  }

  /** Sessions are started through the account's email (see SupabaseAuth.signInAs). */
  private requireEmail(user: User) {
    if (user.email) return;
    throw apiError(HttpStatus.CONFLICT, 'EMAIL_REQUIRED', 'Social login only works with accounts that use an email.');
  }

  /** Uses up the ticket and asks the provider who the person is. */
  private async redeem(dto: FinishSocialLoginDto, userId: string | null) {
    const attempt = await this.prisma.socialLoginAttempt.findUnique({ where: { ticketHash: sha256(dto.ticket) } });
    const valid =
      attempt?.code &&
      attempt.expiresAt > new Date() &&
      attempt.userId === userId &&
      attempt.codeChallenge === sha256(dto.codeVerifier);
    // Deleting is what uses it up, so two requests at once can't both pass.
    const used = valid ? await this.prisma.socialLoginAttempt.deleteMany({ where: { id: attempt.id } }) : null;
    if (!attempt?.code || !used?.count) {
      throw apiError(HttpStatus.BAD_REQUEST, 'SOCIAL_LOGIN_EXPIRED', 'That took too long. Please try again.');
    }
    const person = await this.social.identify(attempt.provider, attempt.code, attempt.stateHash);
    return { provider: attempt.provider, person };
  }

  private async sessionFor(provider: LoginProvider, person: SocialPerson): Promise<AuthSession | null> {
    const linked = await this.prisma.loginIdentity.findUnique({
      where: { provider_providerAccountId: { provider, providerAccountId: person.id } },
      include: { user: true },
    });
    // A linked account only ever opens its own user, whatever its email says now.
    if (linked) return this.supabase.signInAs(linked.user.authId);
    if (!person.verifiedEmail) return null;

    // Our copy of the email can be old or left over from a deleted account,
    // so Supabase checks it is still this user's confirmed email. Not saved
    // as a link: links are only made by the user, in Settings.
    const candidates = await this.prisma.user.findMany({
      where: { email: person.verifiedEmail },
      orderBy: { createdAt: 'desc' },
      take: 5,
    });
    for (const user of candidates) {
      const session = await this.supabase.signInAs(user.authId, person.verifiedEmail);
      if (session) return session;
    }
    return null;
  }
}
