import { BadRequestException, Controller, Get, Query, Res } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { Response } from 'express';
import { Public } from '../../common/decorators/auth.decorators.js';
import { CreatorAccountsService } from './creator-accounts.service.js';

/**
 * Where bundle.social sends the browser after a creator connects an account
 * (it only returns to web addresses). Sends the browser on to the app link in
 * `to`, with bundle.social's query params, and only to app links, so it can't
 * be used to send people to other sites.
 */
@ApiExcludeController()
@Public()
@Controller('connect')
export class ConnectReturnController {
  constructor(private readonly accounts: CreatorAccountsService) {}

  @Get('return')
  back(@Query() query: Record<string, string | string[] | undefined>, @Res() res: Response) {
    const to = typeof query.to === 'string' ? query.to : '';
    if (!this.accounts.isAppLink(to)) throw new BadRequestException(['to must be a link back into the Cebi app']);
    const url = new URL(to);
    for (const [key, value] of Object.entries(query)) {
      if (key !== 'to' && typeof value === 'string') url.searchParams.set(key, value);
    }
    // Our own marker, so the app knows it came back from connecting whatever bundle.social adds.
    url.searchParams.set('returned', '1');
    res.redirect(302, url.toString());
  }
}
