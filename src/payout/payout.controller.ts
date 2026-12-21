import { BadRequestException, Body, Controller, Get, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { CurrentUser, Roles } from '../identity/auth.decorators';
import type { AuthenticatedUser } from '../identity/auth.decorators';
import { JwtAuthGuard, RolesGuard } from '../identity/auth.guard';
import { PayoutService } from './payout.service';
@Controller('shop/payout')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('shop_owner')
export class ShopPayoutController {
  constructor(private readonly payout:PayoutService){}
  private shop(user:AuthenticatedUser){if(!user.shopId)throw new BadRequestException('Aucune boutique associée.');return user.shopId;}
  @Get('settings') settings(@CurrentUser() user:AuthenticatedUser){return this.payout.getSettings(this.shop(user));}
  @Patch('settings') save(@CurrentUser() user:AuthenticatedUser,@Body() body:{phoneNumber?:unknown}){return this.payout.saveSettings(this.shop(user),body?.phoneNumber);}
  @Get('simulations') list(@CurrentUser() user:AuthenticatedUser){return this.payout.list(this.shop(user));}
  @Post('simulations') create(@CurrentUser() user:AuthenticatedUser,@Body() body:Record<string,unknown>){return this.payout.simulate(this.shop(user),body);}
  @Post('simulations/refresh') refresh(@CurrentUser() user:AuthenticatedUser){return this.payout.refresh(this.shop(user));}
}
@Controller('admin/payout/sandbox')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('super_admin')
export class AdminPayoutController {
  constructor(private readonly payout:PayoutService){}
  @Get('balances') balances(){return this.payout.balances();}
  @Get('fees') fees(@Query('provider') provider:string,@Query('amount') amount:string){return this.payout.fees(provider,amount);}
}
