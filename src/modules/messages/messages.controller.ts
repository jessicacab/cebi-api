import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBody, ApiConsumes, ApiCreatedResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser, Roles } from '../../common/decorators/auth.decorators.js';
import { PaginationQuery } from '../../common/dto/pagination.js';
import type { User } from '../../generated/prisma/client.js';
import type { UploadedImage } from '../users/profile-images.js';
import { ConversationsService } from './conversations.service.js';
import {
  ConversationDetailDto,
  ConversationDto,
  HistoryQuery,
  MessageDto,
  MessagePageDto,
  OpenConversationDto,
  SendMessageDto,
  SendPhotoDto,
} from './dto/message.dto.js';
import { MessagesService } from './messages.service.js';

/** Chat photos straight from a phone camera can be big. */
const CHAT_PHOTO_MAX_BYTES = 5 * 1024 * 1024;

/**
 * Mobile app, businesses and creators: the Inbox. New messages and "Seen"
 * also arrive live on the Socket.IO namespace /chat (see ChatGateway).
 */
@ApiTags('Messages')
@Roles('BUSINESS', 'CREATOR')
@Controller('conversations')
export class MessagesController {
  constructor(
    private readonly conversations: ConversationsService,
    private readonly messages: MessagesService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'My chats with at least one message, newest activity first (20 per page)' })
  @ApiOkResponse({ type: [ConversationDto] })
  list(@CurrentUser() user: User, @Query() query: PaginationQuery) {
    return this.conversations.list(user, query);
  }

  @Get('unread')
  @ApiOperation({ summary: 'How many chats have messages I have not read (the Inbox badge)' })
  unread(@CurrentUser() user: User) {
    return this.conversations.unreadCount(user);
  }

  @Post()
  @HttpCode(200)
  @ApiOperation({
    summary: 'Open my chat with a business or creator (the "Message" button), creating it the first time',
    description: 'Allowed once the creator has asked to join one of the business\'s campaigns. Errors: CHAT_NOT_ALLOWED, NOT_FOUND.',
  })
  @ApiOkResponse({ type: ConversationDetailDto })
  open(@CurrentUser() user: User, @Body() dto: OpenConversationDto) {
    return this.conversations.open(user, dto.userId);
  }

  @Get(':id')
  @ApiOperation({ summary: 'One chat: the other person and the campaigns between us' })
  @ApiOkResponse({ type: ConversationDetailDto })
  get(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string) {
    return this.conversations.get(user, id);
  }

  @Get(':id/messages')
  @ApiOperation({ summary: 'Messages, newest first (30 per page; pass nextCursor as before)' })
  @ApiOkResponse({ type: MessagePageDto })
  history(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string, @Query() query: HistoryQuery) {
    return this.messages.history(user, id, query);
  }

  @Post(':id/messages')
  @ApiOperation({ summary: 'Send a text message', description: 'Errors: VALIDATION_ERROR, NOT_FOUND.' })
  @ApiCreatedResponse({ type: MessageDto })
  send(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string, @Body() dto: SendMessageDto) {
    return this.messages.sendText(user, id, dto);
  }

  @Post(':id/photos')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: CHAT_PHOTO_MAX_BYTES } }))
  @ApiConsumes('multipart/form-data')
  @ApiBody({ schema: { type: 'object', properties: { file: { type: 'string', format: 'binary' }, caption: { type: 'string' } } } })
  @ApiOperation({
    summary: 'Send a photo (PNG, JPEG or WebP, up to 5 MB) with an optional caption',
    description: 'Errors: UNSUPPORTED_FILE, PAYLOAD_TOO_LARGE, STORAGE_NOT_CONFIGURED, NOT_FOUND.',
  })
  @ApiCreatedResponse({ type: MessageDto })
  sendPhoto(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string, @Body() dto: SendPhotoDto, @UploadedFile() file?: UploadedImage) {
    return this.messages.sendPhoto(user, id, file, dto.caption);
  }

  @Post(':id/read')
  @HttpCode(200)
  @ApiOperation({ summary: 'I read this chat up to now (the other side sees "Seen")' })
  read(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string) {
    return this.conversations.markRead(user, id);
  }
}
