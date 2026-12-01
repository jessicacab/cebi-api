import { Body, Controller, Get, Param, Post } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser, Public } from '../../common/decorators/auth.decorators.js';
import type { User } from '../../generated/prisma/client.js';
import { UserDto } from '../users/dto/user.dto.js';
import { CompleteOnboardingDto, OnboardingOptionsDto } from './dto/onboarding.dto.js';
import { onboardingOptions } from './onboarding.options.js';
import { OnboardingService } from './onboarding.service.js';

/** Mobile app sign-up steps: the choices to show, and saving the answers. */
@ApiTags('Onboarding')
@Controller('onboarding')
export class OnboardingController {
  constructor(private readonly onboarding: OnboardingService) {}

  @Public()
  @Get('options')
  @ApiOperation({ summary: 'Roles, platforms, niches and categories for the sign-up steps' })
  @ApiOkResponse({ type: OnboardingOptionsDto })
  options() {
    return onboardingOptions();
  }

  @Get('handles/:handle')
  @ApiOperation({
    summary: 'Check a creator handle (sign-up and Edit profile)',
    description: 'Your own handle counts as available. When not available: the reason, and a free handle close to it.',
  })
  @ApiOkResponse({
    schema: {
      properties: {
        handle: { type: 'string', description: 'Lowercase, without "@"' },
        available: { type: 'boolean' },
        reason: { type: 'string', nullable: true },
        suggestion: { type: 'string', nullable: true },
      },
    },
  })
  handle(@CurrentUser() user: User, @Param('handle') handle: string) {
    return this.onboarding.checkHandle(user, handle.slice(0, 60));
  }

  @Post()
  @ApiOperation({
    summary: 'Finish sign-up (after the code step)',
    description: 'Creators without a handle get one made from their name. Errors: ALREADY_ONBOARDED, ROLE_ALREADY_SET, HANDLE_TAKEN, INVALID_HANDLE, VALIDATION_ERROR.',
  })
  @ApiOkResponse({ type: UserDto })
  complete(@CurrentUser() user: User, @Body() dto: CompleteOnboardingDto) {
    return this.onboarding.complete(user, dto);
  }
}
