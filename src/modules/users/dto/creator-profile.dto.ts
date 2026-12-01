import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsEnum,
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';
import { SocialPlatform } from '../../../generated/prisma/enums.js';
import { MAX_NICHES, NICHE_IDS } from '../../onboarding/onboarding.options.js';
import { normalizeHandle } from '../creator-handles.js';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

/** Starting a connection: where the app wants the browser to come back. */
export class ConnectAccountDto {
  @ApiProperty({ example: 'cebi://connect/tiktok', description: "The app's own link (Linking.createURL), where the browser ends up. Only the app's schemes are accepted." })
  @IsString()
  @MaxLength(200)
  redirectUrl: string;
}

/** What a creator can change on their profile. Only the fields sent change. */
export class UpdateCreatorProfileDto {
  @ApiPropertyOptional({ maxLength: 80, example: 'Maya Reyes' })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  name?: string;

  @ApiPropertyOptional({ example: 'mayaeats', description: 'Cebi handle, with or without "@". Must be free.' })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? normalizeHandle(value) : value))
  @IsString()
  @MaxLength(30)
  handle?: string;

  @ApiPropertyOptional({ maxLength: 80, example: 'Cebu City', description: 'Used to match nearby campaigns' })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  city?: string;

  @ApiPropertyOptional({ enum: NICHE_IDS, isArray: true, maxItems: MAX_NICHES })
  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @ArrayMaxSize(MAX_NICHES)
  @IsIn(NICHE_IDS, { each: true })
  niches?: string[];

  @ApiPropertyOptional({
    enum: SocialPlatform,
    isArray: true,
    description: 'Every platform you post on (at least one). Decides which campaigns you see. Connected platforms must stay in.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayUnique()
  @IsEnum(SocialPlatform, { each: true })
  platforms?: SocialPlatform[];
}
