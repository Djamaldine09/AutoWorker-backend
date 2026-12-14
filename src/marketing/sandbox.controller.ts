import { Body, Controller, Get, Post, UseGuards } from '@nestjs/common';
import { Roles } from '../identity/auth.decorators';
import { JwtAuthGuard, RolesGuard } from '../identity/auth.guard';
import { SandboxService } from './sandbox.service';

@Controller('admin/marketing/sandbox')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('super_admin')
export class SandboxController {
  constructor(private readonly sandbox: SandboxService) {}
  @Get('status')
  status() { return this.sandbox.status(); }
  @Post('campaigns')
  create(@Body() body: unknown) { return this.sandbox.createCampaign(body); }
  @Post('adsets')
  createAdSet(@Body() body: unknown) { return this.sandbox.createAdSet(body); }
  @Get('adsets')
  adSets() { return this.sandbox.adSets(); }
  @Post('creatives')
  createCreative(@Body() body: unknown) { return this.sandbox.createCreative(body); }
  @Post('ads')
  createAd(@Body() body: unknown) { return this.sandbox.createAd(body); }
  @Get('assets')
  assets() { return this.sandbox.assets(); }
  @Get('insights')
  insights() { return this.sandbox.insights(); }
  @Get('campaigns')
  campaigns() { return this.sandbox.campaigns(); }
}
