import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ArrayUnique, IsArray, IsIn, IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';
import { SocialPlatform } from '../../../generated/prisma/enums.js';
import { TONES, type Tone } from '../studio-plan.js';

export const PROJECT_FORMATS = ['PHOTO', 'VIDEO'] as const;
export type ProjectFormat = (typeof PROJECT_FORMATS)[number];

export class CreateProjectDto {
  @ApiProperty({ enum: PROJECT_FORMATS })
  @IsIn(PROJECT_FORMATS)
  format: ProjectFormat;

  @ApiPropertyOptional({ enum: SocialPlatform, isArray: true, description: 'Where it will be posted (any number, or none)' })
  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @IsIn(Object.values(SocialPlatform), { each: true })
  platforms?: SocialPlatform[];

  @ApiProperty({ example: 'Weekend ube latte', minLength: 1, maxLength: 60 })
  @IsString()
  @MinLength(1)
  @MaxLength(60)
  title: string;

  @ApiProperty({ example: 'A short video of our new ube latte for TikTok', maxLength: 500, description: 'What it is for; the AI plans from this' })
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  about: string;
}

const HTTPS = /^https:\/\/\S+$/;

/** Change the details, or save the finished content (our storage only). */
export class UpdateProjectDto {
  @ApiPropertyOptional({ enum: SocialPlatform, isArray: true, description: 'Where it will be posted (any number, or none)' })
  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @IsIn(Object.values(SocialPlatform), { each: true })
  platforms?: SocialPlatform[];

  @ApiPropertyOptional({ maxLength: 60 })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(60)
  title?: string;

  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  about?: string;

  @ApiPropertyOptional({ description: 'The finished photo or video: a file saved, enhanced or made in Cebi for this project' })
  @IsOptional()
  @Matches(HTTPS, { message: 'contentUrl must be an https link' })
  @MaxLength(500)
  contentUrl?: string;

  @ApiPropertyOptional({ description: 'The own photo, when contentUrl is an AI-enhanced version (marks it AI-enhanced)' })
  @IsOptional()
  @Matches(HTTPS, { message: 'originalUrl must be an https link' })
  @MaxLength(500)
  originalUrl?: string;

  @ApiPropertyOptional({ maxLength: 2200 })
  @IsOptional()
  @IsString()
  @MaxLength(2200)
  caption?: string;
}

export class ProjectPlanDto {
  @ApiPropertyOptional({ enum: TONES, default: 'Natural' })
  @IsOptional()
  @IsIn(TONES)
  tone?: Tone;
}

export class ProjectCaptionDto extends ProjectPlanDto {
  @ApiPropertyOptional({ maxLength: 2200, description: 'The caption to rewrite, if any' })
  @IsOptional()
  @IsString()
  @MaxLength(2200)
  current?: string;
}
