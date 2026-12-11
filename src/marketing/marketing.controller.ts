import { BadRequestException, Body, Controller, Get, Post, UseGuards } from '@nestjs/common';
import { CurrentUser, Roles } from '../identity/auth.decorators';
import type { AuthenticatedUser } from '../identity/auth.decorators';
import { JwtAuthGuard, RolesGuard } from '../identity/auth.guard';
import { MarketingService } from './marketing.service';

@Controller('shop/marketing')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('shop_owner')
export class MarketingController {
  constructor(private readonly marketing: MarketingService) {}

  private shop(user: AuthenticatedUser): string {
    if (!user.shopId) throw new BadRequestException('Aucune boutique associée.');
    return user.shopId;
  }

  @Get('drafts')
  list(@CurrentUser() user: AuthenticatedUser) {
    return this.marketing.listDrafts(this.shop(user));
  }

  @Post('drafts')
  create(@CurrentUser() user: AuthenticatedUser, @Body() body: unknown) {
    return this.marketing.createDraft(this.shop(user), body);
  }

  @Post('ad-accounts')
  accounts(@CurrentUser() user: AuthenticatedUser, @Body() body: { userAccessToken?: unknown }) {
    return this.marketing.listAdAccounts(this.shop(user), body?.userAccessToken);
  }
}
