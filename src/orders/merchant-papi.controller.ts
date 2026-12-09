import { Body, Controller, Headers, HttpCode, Post, Req } from '@nestjs/common';
import type { RawBodyRequest } from '@nestjs/common';
import type { Request } from 'express';
import { MerchantPapiService } from './merchant-papi.service';

@Controller('orders/papi')
export class MerchantPapiController {
  constructor(private readonly papi: MerchantPapiService) {}

  @Post('webhook')
  @HttpCode(200)
  callback(@Req() request: RawBodyRequest<Request>, @Headers('x-papi-signature') signature: string | undefined,
    @Body() body: { merchantPaymentReference?: string; notificationToken?: string }) {
    return this.papi.callback(request.rawBody, signature, body);
  }
}
