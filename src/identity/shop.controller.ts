import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { CurrentUser, Roles } from './auth.decorators';
import type { AuthenticatedUser } from './auth.decorators';
import { JwtAuthGuard, RolesGuard } from './auth.guard';
import { FacebookOAuthService } from './facebook-oauth.service';
import type { FacebookPageOption } from './facebook-oauth.service';
import { PlatformService } from './platform.service';
import { DeliveryRecognitionService } from './delivery-recognition.service';
import type { DeliveryZoneInput } from './platform.service';
import type { ShopPaymentMethod } from './identity.schema';

interface ShopSettingsBody {
  name?: string;
  deliveryZones?: DeliveryZoneInput[];
  paymentInstructions?: string;
  paymentMethods?: ShopPaymentMethod[];
}

interface DeliveryRecognitionBody {
  address: string;
}

interface FacebookLoginBody {
  userAccessToken: string;
}

interface FacebookPageConnectionBody extends FacebookLoginBody {
  pageId: string;
}

interface CollaboratorInvitationBody {
  email: string;
  role: 'preparateur' | 'conseiller';
}

function requireShopId(user: AuthenticatedUser): string {
  if (!user.shopId) {
    throw new BadRequestException('Aucune boutique n’est associée à ce compte.');
  }
  return user.shopId;
}

@Controller('shop')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('shop_owner')
export class ShopController {
  constructor(
    private readonly platformService: PlatformService,
    private readonly facebookOAuthService: FacebookOAuthService,
    private readonly deliveryRecognitionService: DeliveryRecognitionService,
  ) {}

  @Post('delivery/suggestions')
  suggestDeliveryPlaces(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: { query?: string },
  ) {
    requireShopId(user);
    if (!body || typeof body.query !== 'string' || body.query.trim().length < 3) {
      throw new BadRequestException('Saisissez au moins 3 caractères pour rechercher un lieu.');
    }
    return this.deliveryRecognitionService.suggestPlaces(body.query);
  }

  @Post('delivery/recognize')
  recognizeDeliveryAddress(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: DeliveryRecognitionBody,
  ) {
    if (!body || typeof body.address !== 'string' || !body.address.trim()) {
      throw new BadRequestException('Saisissez une adresse de livraison.');
    }
    return this.deliveryRecognitionService.recognize(requireShopId(user), body.address);
  }

  @Get('dashboard')
  getDashboard(@CurrentUser() user: AuthenticatedUser, @Query('days') rawDays?: string) {
    const days = Number(rawDays ?? 30);
    if (![7, 30, 90].includes(days)) throw new BadRequestException('Période invalide.');
    return this.platformService.getShopDashboard(requireShopId(user), days);
  }

  @Patch('assistant')
  updateAssistant(@CurrentUser() user: AuthenticatedUser, @Body() body: { name?: unknown; tone?: unknown; language?: unknown; rules?: unknown }) {
    return this.platformService.updateAssistantSettings(requireShopId(user), body);
  }

  @Get('settings')
  getSettings(@CurrentUser() user: AuthenticatedUser) {
    return this.platformService.getShopSettings(requireShopId(user));
  }

  @Patch('settings')
  updateSettings(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: ShopSettingsBody,
  ) {
    return this.platformService.updateShopSettings(requireShopId(user), body);
  }

  @Get('payments/papi')
  async getPapiSettings(@CurrentUser() user: AuthenticatedUser) {
    const result = await this.platformService.getMerchantPapiCredentials(requireShopId(user));
    return { enabled: result.enabled, configured: Boolean(result.apiKey && result.secret) };
  }

  @Patch('payments/papi')
  setPapiSettings(@CurrentUser() user: AuthenticatedUser, @Body() body: { enabled: boolean; apiKey?: string; secret?: string }) {
    return this.platformService.setMerchantPapiCredentials(requireShopId(user), body);
  }

  @Post('meta/facebook/pages')
  async listFacebookPages(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: FacebookLoginBody,
  ): Promise<FacebookPageOption[]> {
    requireShopId(user);
    if (
      !body ||
      typeof body !== 'object' ||
      typeof body.userAccessToken !== 'string'
    ) {
      throw new BadRequestException('Reconnectez-vous avec Facebook.');
    }
    return this.facebookOAuthService.listPages(body.userAccessToken);
  }

  @Post('meta/facebook/connect')
  connectFacebookPage(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: FacebookPageConnectionBody,
  ) {
    if (
      !body ||
      typeof body !== 'object' ||
      typeof body.userAccessToken !== 'string' ||
      typeof body.pageId !== 'string'
    ) {
      throw new BadRequestException('Sélectionnez une Page Facebook.');
    }
    return this.facebookOAuthService.connectPage(
      requireShopId(user),
      body.userAccessToken,
      body.pageId,
    );
  }

  @Get('collaborators')
  listCollaborators(@CurrentUser() user: AuthenticatedUser) {
    return this.platformService.listMembers(requireShopId(user));
  }

  @Post('collaborators/invitations')
  inviteCollaborator(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: CollaboratorInvitationBody,
  ) {
    if (!body || typeof body !== 'object') {
      throw new BadRequestException('Adresse e-mail et rôle requis.');
    }
    return this.platformService.inviteCollaborator(
      requireShopId(user),
      user,
      body,
    );
  }
}
