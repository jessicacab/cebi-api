import { BadRequestException, Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Req, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBody, ApiConsumes, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { CurrentUser, Roles } from '../../common/decorators/auth.decorators.js';
import type { SocialPlatform, User } from '../../generated/prisma/client.js';
import { CreatorAccountsService } from './creator-accounts.service.js';
import { CreatorProfileService } from './creator-profile.service.js';
import { ConnectAccountDto, UpdateCreatorProfileDto } from './dto/creator-profile.dto.js';
import { UserDto } from './dto/user.dto.js';
import { IMAGE_MAX_BYTES, type UploadedImage } from './profile-images.js';

const PLATFORMS: SocialPlatform[] = ['TIKTOK', 'INSTAGRAM', 'FACEBOOK', 'YOUTUBE'];

/** "tiktok" in the path to TIKTOK. */
const platformOf = (slug: string): SocialPlatform => {
  const platform = slug.toUpperCase() as SocialPlatform;
  if (!PLATFORMS.includes(platform)) throw new BadRequestException(['platform must be tiktok, instagram, facebook or youtube']);
  return platform;
};

/** Mobile app, creator: their own profile. */
@ApiTags('Creator profile')
@Roles('CREATOR')
@Controller('creator/profile')
export class CreatorProfileController {
  constructor(
    private readonly profiles: CreatorProfileService,
    private readonly accounts: CreatorAccountsService,
  ) {}

  @Get()
  @ApiOperation({
    summary: 'My creator profile: details, connected social accounts (real followers), track record, finished campaigns and an unlock hint',
  })
  @ApiOkResponse({ schema: { type: 'object' } })
  get(@CurrentUser() user: User) {
    return this.profiles.get(user);
  }

  @Patch()
  @ApiOperation({
    summary: 'Update my name, Cebi handle, city, niches or the platforms I post on (only the fields sent)',
    description:
      'Connected platforms must stay in platforms. Check a handle first with GET /v1/onboarding/handles/:handle. ' +
      'Errors: HANDLE_TAKEN, VALIDATION_ERROR (readable details), NOT_FOUND. Returns the profile, like GET.',
  })
  @ApiOkResponse({ schema: { type: 'object' } })
  update(@CurrentUser() user: User, @Body() dto: UpdateCreatorProfileDto) {
    return this.profiles.update(user, dto);
  }

  @Post('photo')
  @HttpCode(200)
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: IMAGE_MAX_BYTES } }))
  @ApiConsumes('multipart/form-data')
  @ApiBody({ schema: { type: 'object', properties: { file: { type: 'string', format: 'binary' } } } })
  @ApiOperation({
    summary: 'Upload my profile photo (PNG, JPEG or WebP, up to 2 MB)',
    description: 'Errors: UNSUPPORTED_FILE, PAYLOAD_TOO_LARGE, STORAGE_NOT_CONFIGURED.',
  })
  @ApiOkResponse({ type: UserDto })
  setPhoto(@CurrentUser() user: User, @UploadedFile() file?: UploadedImage) {
    return this.profiles.setPhoto(user, file);
  }

  @Delete('photo')
  @ApiOperation({ summary: 'Remove my profile photo' })
  @ApiOkResponse({ type: UserDto })
  removePhoto(@CurrentUser() user: User) {
    return this.profiles.removePhoto(user);
  }

  @Post('accounts/:platform/connect')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Start connecting my real account on a platform (through bundle.social)',
    description:
      'Open authUrl in the in-app browser; afterwards the browser comes back through /v1/connect/return to redirectUrl. Then call sync ' +
      '(also when the creator closes the browser, in case they connected before closing). ' +
      'Errors: CONNECT_NOT_CONFIGURED, CONNECT_UNAVAILABLE, INVALID_REDIRECT.',
  })
  @ApiOkResponse({ schema: { properties: { authUrl: { type: 'string' } } } })
  connect(@CurrentUser() user: User, @Param('platform') platform: string, @Body() dto: ConnectAccountDto, @Req() req: Request) {
    // The phone reached the API at this address, so the browser can too.
    return this.accounts.connect(user, platformOf(platform), dto.redirectUrl, `${req.protocol}://${req.get('host')}`);
  }

  @Post('accounts/:platform/sync')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Save the account I just connected, with its follower count (read from bundle.social)',
    description: 'Connecting also adds the platform to the ones I post on. Errors: NOT_CONNECTED, CONNECT_UNAVAILABLE. Returns the profile, like GET.',
  })
  @ApiOkResponse({ schema: { type: 'object' } })
  async sync(@CurrentUser() user: User, @Param('platform') platform: string) {
    await this.accounts.sync(user, platformOf(platform));
    return this.profiles.get(user);
  }

  @Delete('accounts/:platform')
  @ApiOperation({ summary: 'Disconnect my account on a platform (I still post there until I untick it in Edit profile)', description: 'Returns the profile.' })
  @ApiOkResponse({ schema: { type: 'object' } })
  async disconnect(@CurrentUser() user: User, @Param('platform') platform: string) {
    await this.accounts.disconnect(user, platformOf(platform));
    return this.profiles.get(user);
  }
}
