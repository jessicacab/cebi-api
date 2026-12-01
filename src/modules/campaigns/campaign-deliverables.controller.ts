import { BadRequestException, Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser, Roles } from '../../common/decorators/auth.decorators.js';
import type { PostDestination, User } from '../../generated/prisma/client.js';
import { CampaignDeliverablesService } from './campaign-deliverables.service.js';
import { CreatorCollabsService } from './creator-collabs.service.js';
import { CollabsQuery } from './dto/creator-campaign.dto.js';
import { OngoingCampaignDto, PostPieceDto, RequestChangesDto, SubmitPieceDto } from './dto/ongoing.dto.js';
import { PiecePostingService } from './piece-posting.service.js';

const OK = { schema: { properties: { ok: { type: 'boolean' } } } };

/** Mobile app, business: the Ongoing tab. */
@ApiTags('Business · Campaigns')
@Roles('BUSINESS')
@Controller('business')
export class BusinessDeliverablesController {
  constructor(private readonly deliverables: CampaignDeliverablesService) {}

  @Get('campaigns/ongoing')
  @ApiOperation({ summary: 'Live campaigns with approved creators, their content and what needs attention' })
  @ApiOkResponse({ type: OngoingCampaignDto, isArray: true })
  ongoing(@CurrentUser() user: User) {
    return this.deliverables.ongoing(user);
  }

  @Get('deliverables/:id')
  @ApiOperation({
    summary: 'One piece to review: the content (file or link), creator, brief and caption must-haves',
    description: 'contentKind FILE plays in the app; LINK opens outside. Errors: NOT_FOUND.',
  })
  @ApiOkResponse({ schema: { type: 'object' } })
  review(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string) {
    return this.deliverables.review(user, id);
  }

  @Post('deliverables/:id/approve')
  @HttpCode(200)
  @ApiOperation({ summary: 'Approve a piece of content', description: 'Errors: NOT_WAITING_FOR_REVIEW, NOT_FOUND.' })
  @ApiOkResponse(OK)
  approve(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string) {
    return this.deliverables.approve(user, id);
  }

  @Post('deliverables/:id/request-changes')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Send a piece back with what to change',
    description: 'Errors: NOT_WAITING_FOR_REVIEW, CHANGES_LIMIT_REACHED, NOT_FOUND.',
  })
  @ApiOkResponse(OK)
  requestChanges(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string, @Body() dto: RequestChangesDto) {
    return this.deliverables.requestChanges(user, id, dto);
  }

  @Post('campaigns/:id/applications/:applicationId/paid')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Record that I paid this creator (stage 1: paid directly)',
    description: 'Errors: NOTHING_TO_PAY, ALREADY_PAID, NOT_ALL_APPROVED, NOT_FOUND.',
  })
  @ApiOkResponse(OK)
  markPaid(
    @CurrentUser() user: User,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('applicationId', ParseUUIDPipe) applicationId: string,
  ) {
    return this.deliverables.markPaid(user, id, applicationId);
  }
}

/** Mobile app, creator: the Collabs tab and sending content for an approved campaign. */
@ApiTags('Campaigns')
@Roles('CREATOR')
@Controller('creator')
export class CreatorDeliverablesController {
  constructor(
    private readonly deliverables: CampaignDeliverablesService,
    private readonly collabs: CreatorCollabsService,
    private readonly posting: PiecePostingService,
  ) {}

  @Get('collabs')
  @ApiOperation({
    summary: 'My Collabs: requests waiting (pending, declined), campaigns I am in (with my checklist) and done ones; q searches campaign title and business name',
  })
  @ApiOkResponse({ schema: { type: 'object' } })
  myCollabs(@CurrentUser() user: User, @Query() query: CollabsQuery) {
    return this.collabs.collabs(user, query);
  }

  @Post('deliverables/:id/submit')
  @HttpCode(200)
  @ApiOperation({ summary: 'Send a piece (or a fixed version) for review', description: 'Errors: ALREADY_SUBMITTED, NOT_FOUND.' })
  @ApiOkResponse(OK)
  submit(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string, @Body() dto: SubmitPieceDto) {
    return this.deliverables.submit(user, id, dto);
  }

  @Get('deliverables/:id/post')
  @ApiOperation({
    summary: 'Posting an approved piece: Cebi (Watch) and each platform (connected, posted, labels), and TikTok choices',
    description:
      'problem.code: NOT_APPROVED, NOT_POSTING_CAMPAIGN, NOT_A_FILE. Per platform: ALREADY_POSTED, ALREADY_SCHEDULED, YOUTUBE_VIDEO_ONLY, CONNECT_NOT_CONFIGURED, NOT_CONNECTED, NEEDS_RECONNECT.',
  })
  @ApiOkResponse({ schema: { type: 'object' } })
  postOptions(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string) {
    return this.posting.options(user, id);
  }

  @Post('deliverables/:id/post')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Post an approved piece on Cebi (Watch) and to the platforms picked (none: Cebi only), now or scheduled',
    description:
      'Posts the approved file and caption with each platform\'s paid-partnership label. A platform that fails is marked FAILED; the others still go. ' +
      'Errors: the problem codes above, POST_TIME_PASSED, POST_TIME_TOO_FAR, TIKTOK_SETTINGS_REQUIRED, BRANDED_CONTENT_PRIVATE.',
  })
  @ApiOkResponse({ schema: { type: 'object' } })
  post(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string, @Body() dto: PostPieceDto) {
    return this.posting.post(user, id, dto);
  }

  @Delete('deliverables/:id/post/:destination')
  @ApiOperation({ summary: 'Cancel one scheduled destination (cebi, tiktok, instagram, facebook, youtube) that has not gone out yet', description: 'Errors: NOT_SCHEDULED.' })
  @ApiOkResponse({ schema: { type: 'object' } })
  cancelPost(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string, @Param('destination') destination: string) {
    const d = destination.toUpperCase() as PostDestination;
    if (!['CEBI', 'TIKTOK', 'INSTAGRAM', 'FACEBOOK', 'YOUTUBE'].includes(d)) throw new BadRequestException(['destination must be cebi, tiktok, instagram, facebook or youtube']);
    return this.posting.cancel(user, id, d);
  }
}
