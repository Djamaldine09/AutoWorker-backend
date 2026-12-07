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
import { CONVERSATION_STATUSES } from './conversations.schema';
import type { ConversationStatus } from './conversations.schema';
import { ConversationService } from './conversations.service';

interface CreateConversationBody {
  shopId?: string;
  senderId: string;
}

function isConversationStatus(status: unknown): status is ConversationStatus {
  return CONVERSATION_STATUSES.some((allowedStatus) => allowedStatus === status);
}

@Controller('conversations')
@UseGuards(JwtAuthGuard, RolesGuard)
export class ConversationsController {
  constructor(private readonly conversationService: ConversationService) {}

  @Get()
  @Roles('super_admin', 'shop_owner', 'conseiller')
  findByShop(
    @CurrentUser() user: AuthenticatedUser,
    @Query('shopId') requestedShopId?: string,
  ) {
    return this.conversationService.findByShop(this.getShopId(user, requestedShopId));
  }

  @Post()
  @Roles('shop_owner')
  create(
    @Body() body: CreateConversationBody,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    if (
      !body ||
      typeof body !== 'object' ||
      Array.isArray(body) ||
      typeof body.senderId !== 'string' ||
      !body.senderId.trim()
    ) {
      throw new BadRequestException('Identifiant de contact requis.');
    }

    return this.conversationService.getOrCreate(
      this.getShopId(user),
      body.senderId.trim(),
    );
  }

  @Patch(':conversationId')
  @Roles('shop_owner', 'conseiller')
  updateStatus(
    @Param('conversationId') conversationId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body('status') status: unknown,
  ) {
    if (!isValidObjectId(conversationId)) {
      throw new BadRequestException('Identifiant de conversation invalide.');
    }
    if (!isConversationStatus(status)) {
      throw new BadRequestException('Statut de conversation invalide.');
    }

    return this.conversationService.updateStatus(
      this.getShopId(user),
      conversationId,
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
