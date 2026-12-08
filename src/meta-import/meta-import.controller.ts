import { Controller, Get, Post, UseGuards, BadRequestException } from '@nestjs/common';
import { CurrentUser, Roles } from '../identity/auth.decorators';
import type { AuthenticatedUser } from '../identity/auth.decorators';
import { JwtAuthGuard, RolesGuard } from '../identity/auth.guard';
import { MetaImportService } from './meta-import.service';

@Controller('shop/meta')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('shop_owner')
export class MetaImportController {
  constructor(private readonly metaImportService: MetaImportService) {}

  @Post('sync')
  sync(@CurrentUser() user: AuthenticatedUser) {
    if (!user.shopId) throw new BadRequestException('Aucune boutique associée à ce compte.');
    return this.metaImportService.syncShop(user.shopId);
  }

  @Get('sync/status')
  status(@CurrentUser() user: AuthenticatedUser) {
    if (!user.shopId) throw new BadRequestException('Aucune boutique associée à ce compte.');
    return this.metaImportService.getSyncStatus(user.shopId);
  }

  @Get('imports')
  list(@CurrentUser() user: AuthenticatedUser) {
    if (!user.shopId) throw new BadRequestException('Aucune boutique associée à ce compte.');
    return this.metaImportService.listRecent(user.shopId);
  }
}
