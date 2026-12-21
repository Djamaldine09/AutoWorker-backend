import { Body, Controller, Get, Headers, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import type { RawBodyRequest } from '@nestjs/common';
import type { Request } from 'express';
import { Roles } from '../identity/auth.decorators';
import { JwtAuthGuard, RolesGuard } from '../identity/auth.guard';
import { PapiSandboxService } from './papi-sandbox.service';
@Controller('admin/payout/remote')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('super_admin')
export class PapiSandboxController {
  constructor(private readonly service:PapiSandboxService){}
  @Get('status') status(){return this.service.status();}
  @Get('quote') quote(@Query('provider') provider:string,@Query('amount') amount:string){return this.service.quote(provider,amount);}
  @Get('transactions') list(){return this.service.list();}
  @Post('transactions') create(@Body() body:Record<string,unknown>){return this.service.create(body);}
  @Post('transactions/:reference/refresh') refresh(@Param('reference') reference:string){return this.service.refresh(reference);}
}
@Controller('papi/payout/sandbox')
export class PapiSandboxWebhookController {
  constructor(private readonly service:PapiSandboxService){}
  @Post('webhook') webhook(@Req() req:RawBodyRequest<Request>,@Headers('x-papi-signature') signature:string|undefined,@Body() body:Record<string,unknown>){return this.service.webhook(req.rawBody,signature,body);}
}
