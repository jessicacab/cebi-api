import { Controller, Delete, Get, Param, ParseUUIDPipe, Put, Query } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser, Roles } from '../../common/decorators/auth.decorators.js';
import type { User } from '../../generated/prisma/client.js';
import { BusinessCreatorsService } from './business-creators.service.js';
import { CreatorCardDto, CreatorProfileDto, CreatorsQuery, PicksDto, PicksQuery } from './dto/creators.dto.js';

/** Mobile app, business: Find creators and Quick match. Invites are under business/campaigns/:id/invites. */
@ApiTags('Business · Creators')
@Roles('BUSINESS')
@Controller('business/creators')
export class BusinessCreatorsController {
  constructor(private readonly creators: BusinessCreatorsService) {}

  @Get()
  @ApiOperation({ summary: 'Creators on Cebi, best fit first (20 per page)', description: 'Filters: q, niche, near, size, shortlisted.' })
  @ApiOkResponse({ type: [CreatorCardDto] })
  list(@CurrentUser() user: User, @Query() query: CreatorsQuery) {
    return this.creators.list(user, query);
  }

  @Get('picks')
  @ApiOperation({ summary: 'Best fits for a campaign who have not asked to join or been invited (up to 20)' })
  @ApiOkResponse({ type: PicksDto })
  picks(@CurrentUser() user: User, @Query() query: PicksQuery) {
    return this.creators.picks(user, query);
  }

  @Get(':id')
  @ApiOperation({ summary: "A creator's profile, with what they posted through Cebi", description: 'Errors: NOT_FOUND.' })
  @ApiOkResponse({ type: CreatorProfileDto })
  get(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string, @Query() query: PicksQuery) {
    return this.creators.get(user, id, query.campaignId);
  }

  @Put(':id/shortlist')
  @ApiOperation({ summary: 'Save a creator to my shortlist' })
  add(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string) {
    return this.creators.shortlist(user, id, true);
  }

  @Delete(':id/shortlist')
  @ApiOperation({ summary: 'Remove a creator from my shortlist' })
  remove(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string) {
    return this.creators.shortlist(user, id, false);
  }
}
