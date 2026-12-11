import { Controller, Get, UseGuards } from '@nestjs/common';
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
  @Get('campaigns')
  campaigns() { return this.sandbox.campaigns(); }
}
