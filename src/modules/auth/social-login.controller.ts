import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Post, Query, Res, UseGuards } from '@nestjs/common';
import { ApiExcludeEndpoint, ApiOkResponse, ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import { Throttle, ThrottlerGuard } from '@nestjs/throttler';
import type { Response } from 'express';
import { CurrentUser, Public } from '../../common/decorators/auth.decorators.js';
import type { User } from '../../generated/prisma/client.js';
import { AuthSessionDto } from './dto/auth.dto.js';
import {
  AuthUrlDto,
  FinishSocialLoginDto,
  LOGIN_PROVIDER_SLUGS,
  LoginMethodDto,
  StartSocialLoginDto,
} from './dto/social-login.dto.js';
import { loginProviderOf, SocialLoginService } from './social-login.service.js';

const PerMinute = (limit: number) => Throttle({ default: { limit, ttl: 60_000 } });
const ProviderParam = () => ApiParam({ name: 'provider', enum: LOGIN_PROVIDER_SLUGS });

const EXPIRED_PAGE =
  '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">' +
  '<title>Cebi</title><p>This login has expired. Please go back to Cebi and try again.</p></html>';

/** Mobile app: log in with Google, Facebook, TikTok or Instagram. */
@ApiTags('Auth')
@Public()
@Controller('auth/social')
@UseGuards(ThrottlerGuard)
export class SocialLoginController {
  constructor(private readonly social: SocialLoginService) {}

  @Post('login')
  @HttpCode(HttpStatus.OK)
  @PerMinute(10)
  @ApiOperation({
    summary: 'Finish a social login with the ticket from the link back into the app',
    description:
      'Only for existing accounts; never creates one. Errors: NOT_REGISTERED (show the message and offer sign-up), ' +
      'SOCIAL_LOGIN_EXPIRED, SOCIAL_LOGIN_FAILED, ACCOUNT_SUSPENDED.',
  })
  @ApiOkResponse({ type: AuthSessionDto })
  login(@Body() dto: FinishSocialLoginDto) {
    return this.social.login(dto);
  }

  @Post(':provider/start')
  @HttpCode(HttpStatus.OK)
  @PerMinute(10)
  @ProviderParam()
  @ApiOperation({
    summary: 'Start a social login',
    description:
      'Open authUrl in the in-app browser. It comes back to redirectUrl with ticket, or with error ' +
      '(CANCELLED or SOCIAL_LOGIN_FAILED). Errors: SOCIAL_LOGIN_NOT_CONFIGURED, INVALID_REDIRECT.',
  })
  @ApiOkResponse({ type: AuthUrlDto })
  start(@Param('provider') provider: string, @Body() dto: StartSocialLoginDto) {
    return this.social.start(loginProviderOf(provider), dto);
  }

  /** Where the provider sends the browser back (for logins and links). */
  @Get(':provider/callback')
  @PerMinute(30)
  @ApiExcludeEndpoint()
  async callback(@Param('provider') provider: string, @Query() query: Record<string, unknown>, @Res() res: Response) {
    const appLink = await this.social.callback(loginProviderOf(provider), query);
    res.setHeader('Cache-Control', 'no-store');
    if (appLink) res.redirect(302, appLink);
    else res.status(HttpStatus.BAD_REQUEST).type('html').send(EXPIRED_PAGE);
  }
}

/**
 * Mobile app, Settings: the accounts I can log in with. Not under /auth
 * because the app does not refresh its token for /auth routes.
 */
@ApiTags('Users')
@Controller('users/me/logins')
@UseGuards(ThrottlerGuard)
export class LoginMethodsController {
  constructor(private readonly social: SocialLoginService) {}

  @Get()
  @ApiOperation({ summary: 'The social accounts I can log in with' })
  @ApiOkResponse({ type: LoginMethodDto, isArray: true })
  list(@CurrentUser() user: User) {
    return this.social.methods(user);
  }

  @Post()
  @HttpCode(HttpStatus.OK)
  @PerMinute(10)
  @ApiOperation({
    summary: 'Finish linking a social account with the ticket. Returns the list, like GET',
    description: 'Errors: LOGIN_ALREADY_LINKED, SOCIAL_LOGIN_EXPIRED, SOCIAL_LOGIN_FAILED, EMAIL_REQUIRED.',
  })
  @ApiOkResponse({ type: LoginMethodDto, isArray: true })
  link(@CurrentUser() user: User, @Body() dto: FinishSocialLoginDto) {
    return this.social.link(user, dto);
  }

  @Post(':provider/start')
  @HttpCode(HttpStatus.OK)
  @PerMinute(10)
  @ProviderParam()
  @ApiOperation({
    summary: 'Start linking a social account (same steps as a social login)',
    description: 'Errors: SOCIAL_LOGIN_NOT_CONFIGURED, INVALID_REDIRECT, EMAIL_REQUIRED.',
  })
  @ApiOkResponse({ type: AuthUrlDto })
  start(@CurrentUser() user: User, @Param('provider') provider: string, @Body() dto: StartSocialLoginDto) {
    return this.social.start(loginProviderOf(provider), dto, user);
  }

  @Delete(':provider')
  @ProviderParam()
  @ApiOperation({ summary: 'Unlink a social account. Returns the list, like GET' })
  @ApiOkResponse({ type: LoginMethodDto, isArray: true })
  unlink(@CurrentUser() user: User, @Param('provider') provider: string) {
    return this.social.unlink(user, loginProviderOf(provider));
  }
}
