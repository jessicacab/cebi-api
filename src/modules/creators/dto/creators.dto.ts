import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsBoolean, IsIn, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { PaginationQuery } from '../../../common/dto/pagination.js';
import { SocialPlatform } from '../../../generated/prisma/enums.js';
import { NICHE_IDS } from '../../onboarding/onboarding.options.js';
import { type Size, SIZES } from '../creator-directory.js';

const bool = ({ value }: { value: unknown }) => value === true || value === 'true' || value === '1';

export class PicksQuery {
  @ApiPropertyOptional({ format: 'uuid', description: 'Match against this campaign of mine. Default: my newest live one still taking requests.' })
  @IsOptional()
  @IsUUID()
  campaignId?: string;
}

export class CreatorsQuery extends PaginationQuery {
  @ApiPropertyOptional({ description: 'Name, handle or city' })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  q?: string;

  @ApiPropertyOptional({ enum: NICHE_IDS })
  @IsOptional()
  @IsIn(NICHE_IDS)
  niche?: string;

  @ApiPropertyOptional({ description: 'Only creators in my city' })
  @IsOptional()
  @Transform(bool)
  @IsBoolean()
  near?: boolean;

  @ApiPropertyOptional({ enum: SIZES, description: 'Followers across connected accounts. Creators with none connected show only under any.' })
  @IsOptional()
  @IsIn(SIZES)
  size?: Size;

  @ApiPropertyOptional({ description: 'Only creators I saved' })
  @IsOptional()
  @Transform(bool)
  @IsBoolean()
  shortlisted?: boolean;

  @ApiPropertyOptional({ format: 'uuid', description: 'Match against this campaign of mine (see PicksQuery)' })
  @IsOptional()
  @IsUUID()
  campaignId?: string;
}

class AccountDto {
  @ApiProperty({ enum: SocialPlatform }) platform: SocialPlatform;
  @ApiProperty({ type: String, nullable: true }) handle: string | null;
  @ApiProperty({ type: Number, nullable: true, description: 'As the platform reports it' }) followers: number | null;
  @ApiProperty({ type: String, nullable: true }) profileUrl: string | null;
}

class MatchDto {
  @ApiProperty({ description: '0 to 99, from plain rules (city, interests, platforms), not AI' }) score: number;
  @ApiProperty({ type: [String] }) reasons: string[];
}

class TrackDto {
  @ApiProperty() campaignsDone: number;
  @ApiProperty({ type: Number, nullable: true, description: 'Share of pieces sent by the due day; null before the first' }) onTimePct: number | null;
}

class CreatorCampaignLinkDto {
  @ApiProperty({ format: 'uuid' }) campaignId: string;
  @ApiProperty({ enum: ['PENDING', 'APPROVED', 'DECLINED', 'INVITED'] }) status: string;
}

export class CreatorCardDto {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({ type: String, nullable: true }) name: string | null;
  @ApiProperty({ type: String, nullable: true }) avatarUrl: string | null;
  @ApiProperty({ type: String, nullable: true, description: 'Without the "@"' }) handle: string | null;
  @ApiProperty({ type: String, nullable: true }) city: string | null;
  @ApiProperty({ type: [String], description: 'Niche ids from the onboarding options' }) niches: string[];
  @ApiProperty({ enum: SocialPlatform, isArray: true, description: 'Where they post' }) platforms: SocialPlatform[];
  @ApiProperty({ type: [AccountDto], description: 'Connected accounts only' }) accounts: AccountDto[];
  @ApiProperty({ description: 'Followers across connected accounts' }) followers: number;
  @ApiProperty({ description: 'Same city as my business' }) near: boolean;
  @ApiProperty({ type: MatchDto, nullable: true, description: "Null when they aren't on the campaign's platforms" }) match: MatchDto | null;
  @ApiProperty({ type: TrackDto }) track: TrackDto;
  @ApiProperty() shortlisted: boolean;
  @ApiProperty({ type: [CreatorCampaignLinkDto], description: 'My campaigns with them' }) campaigns: CreatorCampaignLinkDto[];
}

class RecentWorkDto {
  @ApiProperty({ format: 'uuid' }) pieceId: string;
  @ApiProperty({ enum: ['VIDEO', 'PHOTO'] }) kind: string;
  @ApiProperty({ type: String, nullable: true }) mediaUrl: string | null;
  @ApiProperty() campaignTitle: string;
  @ApiProperty({ type: String, nullable: true }) businessName: string | null;
  @ApiProperty({ type: Date, nullable: true }) postedAt: Date | null;
}

export class CreatorProfileDto extends CreatorCardDto {
  @ApiProperty({ type: Date, nullable: true }) memberSince: Date | null;
  @ApiProperty({ type: [RecentWorkDto], description: 'Content they posted through Cebi, newest first' }) recentWork: RecentWorkDto[];
}

class PicksCampaignDto {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty() title: string;
}

class InvitableCampaignDto {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty() title: string;
  @ApiProperty() contentTypeName: string;
  @ApiProperty({ enum: SocialPlatform, isArray: true }) platforms: SocialPlatform[];
  @ApiProperty({ example: '2026-11-20' }) applyBy: string;
  @ApiProperty() slotsLeft: number;
}

export class PicksDto {
  @ApiProperty({ type: PicksCampaignDto, nullable: true, description: 'The campaign they were matched to; null when I have no live one' })
  campaign: PicksCampaignDto | null;
  @ApiProperty({ type: String, nullable: true, description: "My business's city" }) area: string | null;
  @ApiProperty({ type: [InvitableCampaignDto], description: 'My live campaigns still taking creators (the invite choices)' }) invitable: InvitableCampaignDto[];
  @ApiProperty({ type: [CreatorCardDto] }) picks: CreatorCardDto[];
}
