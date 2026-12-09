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
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import { isValidObjectId } from 'mongoose';
import { CurrentUser, Roles } from '../identity/auth.decorators';
import type { AuthenticatedUser } from '../identity/auth.decorators';
import { JwtAuthGuard, RolesGuard } from '../identity/auth.guard';
import { ORDER_STATUSES } from './orders.schema';
import type { OrderStatus } from './orders.schema';
import { OrderService } from './orders.service';
import { PaymentProofService } from './payment-proof.service';
import type { CreateOrderInput } from './orders.service';

type CreateOrderBody = Omit<CreateOrderInput, 'shopId'> & { shopId?: string };

function isOrderStatus(status: unknown): status is OrderStatus {
  return ORDER_STATUSES.some((allowedStatus) => allowedStatus === status);
}

@Controller('orders')
@UseGuards(JwtAuthGuard, RolesGuard)
export class OrdersController {
  constructor(private readonly orderService: OrderService, private readonly payments: PaymentProofService) {}

  @Get()
  @Roles('super_admin', 'shop_owner', 'preparateur', 'conseiller')
  findByShop(
    @CurrentUser() user: AuthenticatedUser,
    @Query('shopId') requestedShopId?: string,
  ) {
    return this.orderService.findByShop(this.getShopId(user, requestedShopId));
  }

  @Post('quote')
  @Roles('shop_owner', 'preparateur')
  quote(@Body() body: Pick<CreateOrderBody, 'deliveryAddress' | 'items'>, @CurrentUser() user: AuthenticatedUser) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new BadRequestException('Devis invalide.');
    return this.orderService.quoteOrder({ shopId: this.getShopId(user), deliveryAddress: body.deliveryAddress, items: body.items });
  }

  @Post()
  @Roles('shop_owner', 'preparateur')
  create(
    @Body() body: CreateOrderBody,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new BadRequestException('Les données de la commande sont invalides.');
    }

    return this.orderService.createOrder({
      ...body,
      shopId: this.getShopId(user),
    });
  }

  @Get(':orderId/payment-proof')
  @Roles('shop_owner')
  async getPaymentProof(@Param('orderId') orderId: string, @CurrentUser() user: AuthenticatedUser, @Res() res: Response) {
    if (!isValidObjectId(orderId)) throw new BadRequestException('Identifiant invalide.');
    const image = await this.payments.getImage(this.getShopId(user), orderId);
    res.setHeader('Content-Type', image.mime);
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(image.bytes);
  }

  @Patch(':orderId/payment')
  @Roles('shop_owner')
  reviewPayment(@Param('orderId') orderId: string, @CurrentUser() user: AuthenticatedUser,
    @Body() body: { decision?: string; proofHash?: string; receivedFunds?: boolean }) {
    if (!isValidObjectId(orderId) || (body?.decision !== 'verified' && body?.decision !== 'rejected') ||
        typeof body.proofHash !== 'string' || !/^[a-f0-9]{64}$/.test(body.proofHash) ||
        (body.decision === 'verified' && body.receivedFunds !== true)) {
      throw new BadRequestException('Confirmez la réception réelle des fonds et la référence du justificatif.');
    }
    return this.payments.review(this.getShopId(user), orderId, body.decision, body.proofHash);
  }

  @Patch(':orderId')
  @Roles('shop_owner', 'preparateur')
  updateStatus(
    @Param('orderId') orderId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body('status') status: unknown,
  ) {
    if (!isValidObjectId(orderId)) {
      throw new BadRequestException('Identifiant de commande invalide.');
    }
    if (!isOrderStatus(status)) {
      throw new BadRequestException('Statut de commande invalide.');
    }

    return this.orderService.updateStatus(
      this.getShopId(user),
      orderId,
      status,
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
