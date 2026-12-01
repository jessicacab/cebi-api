import { Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../common/decorators/auth.decorators.js';
import { PaginationQuery } from '../../common/dto/pagination.js';
import type { User } from '../../generated/prisma/client.js';
import { PiecePostingService } from '../campaigns/piece-posting.service.js';
import { NotificationDto, UnreadCountDto } from './dto/notification.dto.js';
import { NotificationsService } from './notifications.service.js';

/** Mobile app, everyone signed in: the bell. */
@ApiTags('Notifications')
@Controller('notifications')
export class NotificationsController {
  constructor(
    private readonly notifications: NotificationsService,
    private readonly posting: PiecePostingService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'My notifications, newest first (20 per page)' })
  @ApiOkResponse({ type: [NotificationDto] })
  async list(@CurrentUser() user: User, @Query() query: PaginationQuery) {
    await this.checkPosts(user);
    return this.notifications.list(user, query);
  }

  @Get('unread')
  @ApiOperation({ summary: 'How many I have not seen, for the badge on the bell' })
  @ApiOkResponse({ type: UnreadCountDto })
  async unread(@CurrentUser() user: User) {
    await this.checkPosts(user);
    return this.notifications.unreadCount(user);
  }

  @Post('read')
  @HttpCode(200)
  @ApiOperation({ summary: 'Mark all of mine as seen' })
  readAll(@CurrentUser() user: User) {
    return this.notifications.markAllRead(user);
  }

  @Post(':id/read')
  @HttpCode(200)
  @ApiOperation({ summary: 'Mark one as seen (opening it)', description: 'Errors: NOT_FOUND.' })
  read(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string) {
    return this.notifications.markRead(user, id);
  }

  /**
   * Scheduled posts only find out they went live (or failed) when someone
   * asks the provider, so a creator's bell asks first. Cheap when nothing is due.
   */
  private async checkPosts(user: User) {
    if (user.role === 'CREATOR') await this.posting.refresh({ application: { creatorId: user.id } });
  }
}
