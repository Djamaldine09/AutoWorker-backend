import { BadRequestException, Body, Controller, Get, Post, Patch, Param, UseGuards } from '@nestjs/common';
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

  @Get('overview')
  overview(@CurrentUser() user:AuthenticatedUser){return this.marketing.overview(this.shop(user));}

  @Patch('drafts/:id')
  edit(@CurrentUser() user:AuthenticatedUser,@Param('id') id:string,@Body() body:unknown){return this.marketing.editDraft(this.shop(user),id,body);}

  @Post('drafts/:id/actions')
  action(@CurrentUser() user:AuthenticatedUser,@Param('id') id:string,@Body() body:unknown){return this.marketing.changeDraft(this.shop(user),id,body);}

  @Get('sandbox')
  sandbox(@CurrentUser() user:AuthenticatedUser){return this.marketing.sandboxAvailability(this.shop(user));}
  @Post('drafts/:id/sandbox')
  advance(@CurrentUser() user:AuthenticatedUser,@Param('id') id:string,@Body() body:unknown){return this.marketing.advanceSandbox(this.shop(user),id,body);}
  @Post('drafts/:id/insights')
  insights(@CurrentUser() user:AuthenticatedUser,@Param('id') id:string,@Body() body:unknown){return this.marketing.campaignInsights(this.shop(user),id,body);}
  @Get('drafts/:id/order-links')
  orderLinks(@CurrentUser() user:AuthenticatedUser,@Param('id') id:string){return this.marketing.orderAssociations(this.shop(user),id);}
  @Post('drafts/:id/order-links')
  changeOrderLink(@CurrentUser() user:AuthenticatedUser,@Param('id') id:string,@Body() body:unknown){return this.marketing.changeOrderAssociation(this.shop(user),id,body);}
  @Post('suggest-content')
  suggest(@CurrentUser() user:AuthenticatedUser,@Body() body:unknown){return this.marketing.suggestContent(this.shop(user),body);}
  @Post('ad-accounts')
  accounts(@CurrentUser() user: AuthenticatedUser, @Body() body: { userAccessToken?: unknown }) {
    return this.marketing.listAdAccounts(this.shop(user), body?.userAccessToken);
  }
}
