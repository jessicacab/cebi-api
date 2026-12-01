import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsNotEmpty, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { MessageKind, UserRole } from '../../../generated/prisma/enums.js';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class OpenConversationDto {
  @ApiProperty({ format: 'uuid', description: 'The creator (when I am a business) or the business (when I am a creator)' })
  @IsUUID()
  userId: string;
}

export class SendMessageDto {
  @ApiProperty({ maxLength: 2000 })
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  body: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'The campaign it is about (one between these two)' })
  @IsOptional()
  @IsUUID()
  campaignId?: string;
}

/** Multipart fields that come with a photo. */
export class SendPhotoDto {
  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(500)
  caption?: string;
}

export class HistoryQuery {
  @ApiPropertyOptional({ format: 'uuid', description: 'nextCursor from the previous page (older messages)' })
  @IsOptional()
  @IsUUID()
  before?: string;
}

class PersonDto {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({ type: String, nullable: true }) name: string | null;
  @ApiProperty({ type: String, nullable: true, description: "Photo, or the business's logo" }) avatarUrl: string | null;
  @ApiProperty({ type: String, nullable: true, description: 'Creators only, without the "@"' }) handle: string | null;
  @ApiProperty({ enum: UserRole, nullable: true }) role: UserRole | null;
}

class LastMessageDto {
  @ApiProperty({ enum: MessageKind }) kind: MessageKind;
  @ApiProperty() preview: string;
  @ApiProperty() fromMe: boolean;
  @ApiProperty() createdAt: Date;
}

export class ConversationDto {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({ type: PersonDto }) other: PersonDto;
  @ApiProperty({ type: LastMessageDto, nullable: true }) lastMessage: LastMessageDto | null;
  @ApiProperty({ description: 'Messages from them I have not read' }) unread: number;
  @ApiProperty({ type: Date, nullable: true, description: 'They read up to here ("Seen")' }) otherReadAt: Date | null;
  @ApiProperty({ type: Date, nullable: true }) lastMessageAt: Date | null;
}

class ChatCampaignDto {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty() title: string;
  @ApiProperty({ enum: ['DRAFT', 'LIVE', 'PAUSED', 'ENDED'] }) campaignStatus: string;
  @ApiProperty({ enum: ['PENDING', 'APPROVED', 'DECLINED', 'INVITED'] }) requestStatus: string;
}

export class ConversationDetailDto {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({ type: PersonDto }) other: PersonDto;
  @ApiProperty({ type: Date, nullable: true }) otherReadAt: Date | null;
  @ApiProperty({ type: [ChatCampaignDto], description: 'Campaigns between them, newest request first' }) campaigns: ChatCampaignDto[];
}

class MessageCampaignDto {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty() title: string;
}

export class MessageDto {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({ format: 'uuid' }) conversationId: string;
  @ApiProperty({ enum: MessageKind, description: 'EVENT: a line Cebi wrote ("Mia asked to join ..."), shown centered' }) kind: MessageKind;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) senderId: string | null;
  @ApiProperty({ type: String, nullable: true }) body: string | null;
  @ApiProperty({ type: String, nullable: true }) imageUrl: string | null;
  @ApiProperty({ type: MessageCampaignDto, nullable: true }) campaign: MessageCampaignDto | null;
  @ApiProperty() createdAt: Date;
}

export class MessagePageDto {
  @ApiProperty({ type: [MessageDto], description: 'Newest first' }) items: MessageDto[];
  @ApiProperty({ type: String, nullable: true }) nextCursor: string | null;
}
