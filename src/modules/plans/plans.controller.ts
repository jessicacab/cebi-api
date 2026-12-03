import { Body, Controller, Get, Headers, HttpCode, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { ApiExcludeEndpoint, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser, Public, Roles } from '../../common/decorators/auth.decorators.js';
import type { User } from '../../generated/prisma/client.js';
import { AdminSetPlanDto, PlanDto, UsageQuery } from './dto/plan.dto.js';
import { manilaMonth } from './plan-rules.js';
import { PlansService } from './plans.service.js';

/** App: my plan and AI credits. Pro is bought in the app (Apple or Google, through RevenueCat). */
@ApiTags('Plans')
@Controller('users/me/plan')
export class MyPlanController {
  constructor(private readonly plans: PlansService) {}

  @Get()
  @ApiOperation({ summary: 'My plan (Free or Pro) and AI credits this month' })
  @ApiOkResponse({ type: PlanDto })
  mine(@CurrentUser() user: User) {
    return this.plans.view(user.id);
  }

  @Post('sync')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Check my plan with the store (after buying or Restore)',
    description: 'Reads Pro from RevenueCat (app user id = my Cebi user id). Errors: STORE_NOT_CONFIGURED (503), STORE_UNAVAILABLE (502).',
  })
  @ApiOkResponse({ type: PlanDto })
  sync(@CurrentUser() user: User) {
    return this.plans.sync(user.id);
  }
}

/** Admin: see and give plans, and AI usage. */
@ApiTags('Admin · Plans')
@Roles('ADMIN')
@Controller('admin')
export class AdminPlansController {
  constructor(private readonly plans: PlansService) {}

  @Get('users/:id/plan')
  @ApiOperation({ summary: "A user's plan and credits" })
  @ApiOkResponse({ type: PlanDto })
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.plans.adminView(id);
  }

  @Put('users/:id/plan')
  @ApiOperation({ summary: 'Give Pro (testers, partners) or set back to Free' })
  @ApiOkResponse({ type: PlanDto })
  set(@Param('id', ParseUUIDPipe) id: string, @Body() dto: AdminSetPlanDto) {
    return this.plans.adminSet(id, dto);
  }

  @Get('ai-usage')
  @ApiOperation({ summary: 'AI use in a Manila month: per action, refunds and the heaviest users' })
  usage(@Query() query: UsageQuery) {
    return this.plans.usage(query.month ?? manilaMonth().key);
  }
}

/** RevenueCat tells Cebi when someone buys, renews, cancels or loses Pro. */
@ApiTags('Webhooks')
@Public()
@Controller('webhooks')
export class RevenueCatWebhookController {
  constructor(private readonly plans: PlansService) {}

  @Post('revenuecat')
  @HttpCode(200)
  @ApiExcludeEndpoint()
  revenueCat(@Headers('authorization') authorization: string | undefined, @Body() body: unknown) {
    return this.plans.revenueCat(authorization, body);
  }
}
