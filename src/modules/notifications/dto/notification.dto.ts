import { ApiProperty } from '@nestjs/swagger';
import { NotificationType } from '../../../generated/prisma/enums.js';

class NotificationActorDto {
  @ApiProperty({ type: String, nullable: true }) name: string | null;
  @ApiProperty({ type: String, nullable: true, description: "Their photo, or the business's logo" }) avatarUrl: string | null;
}

export class NotificationDto {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({
    enum: NotificationType,
    description:
      'Which screen it opens. Business: APPLICATION_RECEIVED (campaign), PIECE_SUBMITTED (review the piece). ' +
      'Creator: APPLICATION_APPROVED, APPLICATION_DECLINED (campaign), CHANGES_REQUESTED (Studio for the piece), ' +
      'PIECE_APPROVED, CREATOR_PAID (Collabs), POST_LIVE, POST_FAILED (posting for the piece).',
  })
  type: NotificationType;
  @ApiProperty() title: string;
  @ApiProperty() body: string;
  @ApiProperty() read: boolean;
  @ApiProperty() createdAt: Date;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) campaignId: string | null;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) pieceId: string | null;
  @ApiProperty({ type: NotificationActorDto, nullable: true, description: 'Who caused it; null for Cebi itself' })
  actor: NotificationActorDto | null;
}

export class UnreadCountDto {
  @ApiProperty() count: number;
}
