import { BadRequestException, Controller, ForbiddenException, Get, Query, UseGuards } from '@nestjs/common';
import { CurrentUser, Roles } from '../identity/auth.decorators';
import type { AuthenticatedUser } from '../identity/auth.decorators';
import { JwtAuthGuard, RolesGuard } from '../identity/auth.guard';
import { CommentsService } from './comments.service';

@Controller('comments')
@UseGuards(JwtAuthGuard, RolesGuard)
export class CommentsController {
  constructor(private readonly commentsService: CommentsService) {}

  @Get()
  @Roles('super_admin', 'shop_owner', 'conseiller')
  findByShop(@CurrentUser() user: AuthenticatedUser, @Query('shopId') requestedShopId?: string) {
    if (user.role === 'super_admin') {
      if (!requestedShopId?.trim()) throw new BadRequestException('shopId est requis.');
      return this.commentsService.findByShop(requestedShopId.trim());
    }
    if (!user.shopId) throw new ForbiddenException('Aucune boutique associée.');
    return this.commentsService.findByShop(user.shopId);
  }
}