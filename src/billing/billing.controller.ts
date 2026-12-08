import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { RawBodyRequest } from '@nestjs/common';
import type { Request } from 'express';
import { CurrentUser, Public, Roles } from '../identity/auth.decorators';
import type { AuthenticatedUser } from '../identity/auth.decorators';
import { JwtAuthGuard, RolesGuard } from '../identity/auth.guard';
import { BillingService } from './billing.service';

interface CheckoutBody {
  priceId: string;
}

@Controller('billing')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('shop_owner')
export class BillingController {
  constructor(private readonly billingService: BillingService) {}

  @Get('plans')
  listPlans() {
    return this.billingService.listPlans();
  }

  @Get('subscription')
  getSubscription(@CurrentUser() user: AuthenticatedUser) {
    if (!user.shopId) {
      throw new BadRequestException('Aucune boutique n’est associée à ce compte.');
    }
    return this.billingService.getSubscription(user.shopId);
  }

  @Post('checkout')
  createCheckout(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: CheckoutBody,
  ) {
    if (!user.shopId || typeof body?.priceId !== 'string') {
      throw new BadRequestException('Une offre Stripe est requise.');
    }
    return this.billingService.createCheckout(user.shopId, body.priceId);
  }

  @Post('papi/checkout')
  createPapiCheckout(@CurrentUser() user: AuthenticatedUser) {
    if (!user.shopId) {
      throw new BadRequestException('Aucune boutique n’est associée à ce compte.');
    }
    return this.billingService.createPapiCheckout(user.shopId);
  }

  @Public()
  @Roles()
  @Post('papi/webhook')
  handlePapiWebhook(
    @Req() request: RawBodyRequest<Request>,
    @Headers('x-papi-signature') signature?: string,
  ) {
    return this.billingService.handlePapiWebhook(request, signature);
  }

  @Post('portal')
  createPortal(@CurrentUser() user: AuthenticatedUser) {
    if (!user.shopId) {
      throw new BadRequestException('Aucune boutique n’est associée à ce compte.');
    }
    return this.billingService.createPortal(user.shopId);
  }

  @Public()
  @Roles()
  @Post('webhook')
  handleStripeWebhook(
    @Req() request: RawBodyRequest<Request>,
    @Headers('stripe-signature') signature?: string,
  ) {
    return this.billingService.handleWebhook(request, signature);
  }
}
