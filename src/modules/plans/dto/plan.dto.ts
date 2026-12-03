import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsISO8601, IsOptional, Matches } from 'class-validator';
import { AiAction, PlanSource, PlanTier } from '../../../generated/prisma/enums.js';

export class AdminSetPlanDto {
  @ApiProperty({ enum: ['FREE', 'PRO'], description: 'PRO gives Pro (source ADMIN); FREE removes any plan' })
  @IsIn(['FREE', 'PRO'])
  tier: 'FREE' | 'PRO';

  @ApiPropertyOptional({ format: 'date-time', description: 'When Pro ends. Leave out for no end' })
  @IsOptional()
  @IsISO8601()
  expiresAt?: string;
}

export class UsageQuery {
  @ApiPropertyOptional({ example: '2026-12', description: 'Manila month; defaults to this month' })
  @IsOptional()
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/, { message: 'month must look like 2026-12' })
  month?: string;
}

export class CreditsDto {
  @ApiProperty({ example: 50 }) included: number;
  @ApiProperty({ example: 12 }) used: number;
  @ApiProperty({ example: 38 }) left: number;
  @ApiProperty({ format: 'date-time', description: 'Start of the next Manila month' }) resetsAt: Date;
}

export class PlanDto {
  @ApiProperty({ enum: PlanTier }) tier: PlanTier;
  @ApiProperty({ enum: PlanSource, nullable: true, description: 'Where Pro came from; null on Free' }) source: PlanSource | null;
  @ApiProperty({ type: Date, nullable: true, description: 'When Pro ends; null on Free or with no end' }) expiresAt: Date | null;
  @ApiProperty({ description: 'False after cancelling (Pro lasts until expiresAt)' }) willRenew: boolean;
  @ApiProperty({ type: CreditsDto }) credits: CreditsDto;
  @ApiProperty({ type: Object, example: { FREE: 50, PRO: 500 }, description: 'Credits each plan includes per month' })
  plans: Record<'FREE' | 'PRO', number>;
  @ApiProperty({
    type: Object,
    example: { SUGGESTION: 1, PLAN: 1, CAPTION: 1, SUBTITLES: 1, MOTION: 2, ENHANCE: 5, CLIP_PER_SECOND: 5 },
    description: 'Credits per AI use',
  })
  costs: Record<string, number>;
  @ApiProperty({ enum: AiAction, isArray: true, description: 'Free (daily limit only) when used on a campaign piece' })
  freeOnCampaigns: AiAction[];
}
