import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { isValidObjectId } from 'mongoose';
import { CurrentUser, Roles } from '../identity/auth.decorators';
import type { AuthenticatedUser } from '../identity/auth.decorators';
import { JwtAuthGuard, RolesGuard } from '../identity/auth.guard';
import { ProductService } from './products.service';
import type { CreateProductInput, UpdateProductInput } from './products.service';

type CreateProductBody = Omit<CreateProductInput, 'shopId'> & { shopId?: string };

@Controller('products')
@UseGuards(JwtAuthGuard, RolesGuard)
export class ProductsController {
  constructor(private readonly productService: ProductService) {}

  @Get()
  @Roles('super_admin', 'shop_owner', 'preparateur')
  findByShop(
    @CurrentUser() user: AuthenticatedUser,
    @Query('shopId') requestedShopId?: string,
  ) {
    return this.productService.findByShop(this.getShopId(user, requestedShopId));
  }

  @Post()
  @Roles('shop_owner')
  create(
    @Body() body: CreateProductBody,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new BadRequestException('Les données du produit sont invalides.');
    }

    return this.productService.create({
      ...body,
      shopId: this.getShopId(user),
    });
  }

  @Patch(':productId')
  @Roles('shop_owner')
  update(
    @Param('productId') productId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: UpdateProductInput,
  ) {
    if (!isValidObjectId(productId)) {
      throw new BadRequestException('Identifiant de produit invalide.');
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new BadRequestException('Les données de mise à jour sont invalides.');
    }

    return this.productService.update(
      this.getShopId(user),
      productId,
      body,
    );
  }

  @Patch(':productId/stock')
  @Roles('shop_owner', 'preparateur')
  updateStock(
    @Param('productId') productId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body('stockQuantity') stockQuantity: unknown,
  ) {
    if (!isValidObjectId(productId)) {
      throw new BadRequestException('Identifiant de produit invalide.');
    }
    if (typeof stockQuantity !== 'number' || !Number.isInteger(stockQuantity)) {
      throw new BadRequestException('La quantité en stock doit être un nombre entier.');
    }

    return this.productService.updateStock(
      this.getShopId(user),
      productId,
      stockQuantity,
    );
  }

  private getShopId(
    user: AuthenticatedUser,
    requestedShopId?: string,
  ): string {
    if (user.role === 'super_admin') {
      if (!requestedShopId?.trim()) {
        throw new BadRequestException('shopId est requis pour consulter les données.');
      }
      return requestedShopId.trim();
    }
    if (!user.shopId) {
      throw new ForbiddenException('Aucune boutique n’est associée à ce compte.');
    }
    return user.shopId;
  }
}
