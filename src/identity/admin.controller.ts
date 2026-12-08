import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { isValidObjectId } from 'mongoose';
import { CurrentUser, Roles } from './auth.decorators';
import type { AuthenticatedUser } from './auth.decorators';
import { JwtAuthGuard, RolesGuard } from './auth.guard';
import { PlatformService } from './platform.service';

interface CreateShopBody {
  name: string;
  ownerEmail: string;
}

@Controller('admin')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('super_admin')
export class AdminController {
  constructor(private readonly platformService: PlatformService) {}

  @Get('overview')
  getOverview() {
    return this.platformService.getGlobalOverview();
  }

  @Get('configuration')
  getConfigurationStatus() {
    return this.platformService.getGlobalConfigurationStatus();
  }

  @Get('users')
  listUsers() {
    return this.platformService.listAdminUsers();
  }

  @Patch('users/:userId/active')
  setUserActive(@Param('userId') userId: string, @Body('active') active: unknown) {
    if (!isValidObjectId(userId) || typeof active !== 'boolean') {
      throw new BadRequestException('Identifiant ou statut utilisateur invalide.');
    }
    return this.platformService.setAdminUserActive(userId, active);
  }

  @Get('activity')
  activity() {
    return this.platformService.getAdminActivity();
  }

  @Get('shops')
  listShops() {
    return this.platformService.listShops();
  }

  @Post('shops')
  createShop(
    @Body() body: CreateShopBody,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    if (
      !body ||
      typeof body !== 'object' ||
      typeof body.name !== 'string' ||
      typeof body.ownerEmail !== 'string'
    ) {
      throw new BadRequestException('Nom de boutique et e-mail du propriétaire requis.');
    }
    return this.platformService.createShop({
      name: body.name,
      ownerEmail: body.ownerEmail,
      invitedBy: user.id,
    });
  }

  @Patch('shops/:shopId/status')
  setShopStatus(
    @Param('shopId') shopId: string,
    @Body('status') status: unknown,
  ) {
    if (!isValidObjectId(shopId)) {
      throw new BadRequestException('Identifiant de boutique invalide.');
    }
    if (status !== 'active' && status !== 'suspended') {
      throw new BadRequestException('Le statut doit être active ou suspended.');
    }
    return this.platformService.setShopStatus(shopId, status);
  }
}
