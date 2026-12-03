import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional, Matches } from 'class-validator';
import { CATEGORY_IDS } from '../onboarding/onboarding.options.js';

const FILTERS = ['near', ...CATEGORY_IDS];

/** Watch filters: "near" (the viewer's city) or a business category id; leave out for everything. */
export class FeedQuery {
  @ApiPropertyOptional({ enum: FILTERS })
  @IsOptional()
  @IsIn(FILTERS)
  filter?: string;

  @ApiPropertyOptional({ description: 'nextCursor from the previous page' })
  @IsOptional()
  @Matches(/^\d{1,15}_[0-9a-f-]{36}$/, { message: 'cursor must be a nextCursor from Watch' })
  cursor?: string;
}
