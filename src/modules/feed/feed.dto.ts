import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional, IsUUID } from 'class-validator';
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
  @IsUUID()
  cursor?: string;
}
