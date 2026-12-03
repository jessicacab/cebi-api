import { Controller, Get, Query } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../common/decorators/auth.decorators.js';
import type { User } from '../../generated/prisma/client.js';
import { FeedQuery } from './feed.dto.js';
import { FeedService } from './feed.service.js';

/** Mobile app, everyone signed in: the Watch screen. */
@ApiTags('Feed')
@Controller('feed')
export class FeedController {
  constructor(private readonly feed: FeedService) {}

  @Get()
  @ApiOperation({
    summary: 'Watch: campaign content that went out through Cebi, and projects posted on Cebi, newest first (20 per page)',
    description:
      'Shows from the post time (now, or the scheduled time). source: CAMPAIGN or PROJECT (no campaign; creator or business may be null). filter: near (your city) or a business category id.',
  })
  @ApiOkResponse({ schema: { type: 'object' } })
  list(@CurrentUser() user: User, @Query() query: FeedQuery) {
    return this.feed.list(user, query);
  }
}
