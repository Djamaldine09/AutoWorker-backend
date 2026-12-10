import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import { Order, OrderDocument } from '../orders/orders.schema';
import { Conversation, ConversationDocument } from '../conversations/conversations.schema';
import { AuthService } from './auth.service';
import { CryptoService } from './crypto.service';
import { Invitation, Shop, User, PAYMENT_PROVIDERS } from './identity.schema';
import type {
  ShopDocument,
  ShopStatus,
  StoredSubscriptionStatus,
  UserDocument,
} from './identity.schema';
import type { DeliveryZone, ShopPaymentMethod } from './identity.schema';
import type { AuthenticatedUser } from './auth.decorators';

export interface DeliveryZoneInput {
  name: string;
  fee: number;
  currency?: 'EUR' | 'MGA';
  countryCode?: string | null;
  country?: string | null;
  region?: string | null;
  city?: string | null;
  postalCode?: string | null;
  postalRestriction?: boolean;
}

@Injectable()
export class PlatformService {
  constructor(
    @InjectModel(Shop.name)
    private readonly shopModel: Model<ShopDocument>,
    @InjectModel(User.name)
    private readonly userModel: Model<UserDocument>,
    @InjectModel(Invitation.name)
    private readonly invitationModel: Model<Invitation>,
    @InjectModel(Order.name)
    private readonly orderModel: Model<OrderDocument>,
    @InjectModel(Conversation.name)
    private readonly conversationModel: Model<ConversationDocument>,
    private readonly authService: AuthService,
    private readonly cryptoService: CryptoService,
    private readonly configService: ConfigService,
  ) {}

  async createShop(input: { name: string; ownerEmail: string; invitedBy: string }) {
    if (
      typeof input.name !== 'string' ||
      !input.name.trim() ||
      typeof input.ownerEmail !== 'string' ||
      !this.isEmail(input.ownerEmail)
    ) {
      throw new BadRequestException('Nom de boutique ou adresse e-mail invalide.');
    }

    const ownerEmail = input.ownerEmail.trim().toLowerCase();
    if (await this.userModel.exists({ email: ownerEmail })) {
      throw new ConflictException('Un compte existe déjà pour cette adresse e-mail.');
    }
    if (
      await this.invitationModel.exists({
        email: ownerEmail,
        acceptedAt: null,
        expiresAt: { $gt: new Date() },
      })
    ) {
      throw new ConflictException(
        'Une invitation est déjà en attente pour cette adresse e-mail.',
      );
    }

    const shop = await this.shopModel.create({
      name: input.name.trim(),
      ownerEmail,
      status: 'active',
      subscriptionStatus: 'inactive',
    });

    const invite = await this.authService.createInvitation({
      email: ownerEmail,
      role: 'shop_owner',
      shopId: String(shop._id),
      invitedBy: input.invitedBy,
    });

    return {
      shop: this.toSafeShop(shop),
      invitationUrl: this.invitationUrl(invite.token),
      invitationExpiresAt: invite.expiresAt,
    };
  }

  async listShops() {
    const shops = await this.shopModel
      .find()
      .select(
        'name ownerEmail status subscriptionStatus subscriptionPeriodEnd papiPeriodEnd papiLastPaymentReference stripePriceId metaPageId lastWebhookAt lastWebhookStatus createdAt',
      )
      .sort({ createdAt: -1 })
      .limit(200)
      .lean()
      .exec();
    return shops.map((shop) => ({
      ...shop,
      id: String(shop._id),
      metaConnected: Boolean(shop.metaPageId),
    }));
  }

  async listAdminUsers() {
    const users = await this.userModel.find().select('name email role shopId active createdAt').sort({ createdAt: -1 }).limit(200).lean().exec();
    return users.map(user => ({ ...user, id: String(user._id) }));
  }

  async setAdminUserActive(userId: string, active: boolean) {
    const user = await this.userModel.findOneAndUpdate({ _id: userId, role: { $ne: 'super_admin' } }, { $set: { active } }, { new: true }).select('name email role shopId active createdAt').lean().exec();
    if (!user) throw new NotFoundException('Utilisateur modifiable introuvable.');
    return { ...user, id: String(user._id) };
  }

  async getAdminActivity() {
    const [shops, users] = await Promise.all([
      this.shopModel.aggregate<{ _id: string; total: number }>([{ $match: { createdAt: { $gte: new Date(Date.now() - 180 * 86400000) } } }, { $group: { _id: { $dateToString: { format: '%Y-%m', date: '$createdAt' } }, total: { $sum: 1 } } }, { $sort: { _id: 1 } }]).exec(),
      this.userModel.aggregate<{ _id: string; total: number }>([{ $match: { createdAt: { $gte: new Date(Date.now() - 180 * 86400000) } } }, { $group: { _id: { $dateToString: { format: '%Y-%m', date: '$createdAt' } }, total: { $sum: 1 } } }, { $sort: { _id: 1 } }]).exec(),
    ]);
    return { shops, users };
  }

  async setShopStatus(shopId: string, status: ShopStatus) {
    if (status !== 'active' && status !== 'suspended') {
      throw new BadRequestException('Statut de boutique invalide.');
    }

    const shop = await this.shopModel
      .findByIdAndUpdate(shopId, { $set: { status } }, { new: true })
      .exec();
    if (!shop) throw new NotFoundException('Boutique introuvable.');
    return this.toSafeShop(shop);
  }

  async getGlobalOverview() {
    const [
      totalShops,
      activeShops,
      suspendedShops,
      totalUsers,
      totalOrders,
      messageTotals,
      connectedShops,
      lastWebhook,
    ] = await Promise.all([
      this.shopModel.countDocuments().exec(),
      this.shopModel.countDocuments({ status: 'active' }).exec(),
      this.shopModel.countDocuments({ status: 'suspended' }).exec(),
      this.userModel.countDocuments({ active: true }).exec(),
      this.orderModel.countDocuments().exec(),
      this.conversationModel
        .aggregate<{ total: number }>([
          { $unwind: '$messages' },
          { $count: 'total' },
        ])
        .exec(),
      this.shopModel
        .countDocuments({
          metaPageId: { $ne: null },
          encryptedMetaAccessToken: { $ne: null },
        })
        .exec(),
      this.shopModel
        .findOne({ lastWebhookAt: { $ne: null } })
        .select('lastWebhookAt lastWebhookStatus metaPageName')
        .sort({ lastWebhookAt: -1 })
        .lean()
        .exec(),
    ]);

    return {
      totalShops,
      activeShops,
      suspendedShops,
      totalUsers,
      totalOrders,
      messagesProcessed: messageTotals[0]?.total ?? 0,
      connectedMetaPages: connectedShops,
      webhooks: {
        configured: Boolean(this.configService.get<string>('META_VERIFY_TOKEN')),
        lastReceivedAt: lastWebhook?.lastWebhookAt ?? null,
        lastStatus: lastWebhook?.lastWebhookStatus ?? 'unknown',
        lastPageName: lastWebhook?.metaPageName ?? null,
      },
      globalConfiguration: this.getGlobalConfigurationStatus(),
    };
  }

  getGlobalConfigurationStatus() {
    return {
      geminiConfigured: Boolean(this.configService.get<string>('GEMINI_API_KEY')),
      metaAppConfigured: Boolean(
        this.configService.get<string>('META_APP_ID') &&
          this.configService.get<string>('META_APP_SECRET') &&
          this.configService.get<string>('META_VERIFY_TOKEN'),
      ),
      stripeConfigured: Boolean(
        this.configService.get<string>('STRIPE_SECRET_KEY') &&
          this.configService.get<string>('STRIPE_PRICE_IDS')?.split(',').some((id) => id.trim()) &&
          this.configService.get<string>('STRIPE_WEBHOOK_SECRET'),
      ),
      papiConfigured: Boolean(this.configService.get<string>('PAPI_API_KEY') && this.configService.get<string>('PAPI_WEBHOOK_SECRET') && this.configService.get<string>('PAPI_NOTIFICATION_URL') && Number(this.configService.get<string>('PAPI_MONTHLY_AMOUNT')) >= 300),
      secretsManagedBy: 'environment',
    };
  }

  async getShopDashboard(shopId: string, days: number) {
    const end = new Date();
    const start = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), end.getUTCDate() - days + 1));
    const dateRange = { $gte: start, $lte: end };
    const [orders, paid, messages, statuses, recent] = await Promise.all([
      this.orderModel.aggregate<{ _id: { day: string; status: string }; count: number }>([
        { $match: { shopId, createdAt: dateRange } },
        { $group: { _id: { day: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt', timezone: 'UTC' } }, status: '$status' }, count: { $sum: 1 } } },
      ]).exec(),
      this.orderModel.aggregate<{ _id: { day: string; currency: string }; amount: number; count: number }>([
        { $match: { shopId, paymentStatus: 'verified', status: { $ne: 'cancelled' }, paymentVerifiedAt: dateRange } },
        { $group: { _id: { day: { $dateToString: { format: '%Y-%m-%d', date: '$paymentVerifiedAt', timezone: 'UTC' } }, currency: { $ifNull: ['$currency', 'EUR'] } }, amount: { $sum: '$totalAmount' }, count: { $sum: 1 } } },
      ]).exec(),
      this.conversationModel.aggregate<{ _id: string; count: number }>([
        { $match: { shopId, 'messages.timestamp': dateRange } },
        { $unwind: '$messages' },
        { $match: { 'messages.timestamp': dateRange } },
        { $group: { _id: '$messages.role', count: { $sum: 1 } } },
      ]).exec(),
      this.conversationModel.aggregate<{ _id: string; count: number }>([
        { $match: { shopId } },
        { $group: { _id: '$status', count: { $sum: 1 } } },
      ]).exec(),
      this.orderModel.find({ shopId, createdAt: dateRange })
        .select('_id customerName status paymentStatus totalAmount currency createdAt')
        .sort({ createdAt: -1 }).limit(6).lean().exec(),
    ]);
    return {
      days, asOf: end.toISOString(), timezone: 'UTC',
      orders, paid, messages, statuses, recent,
    };
  }

  async updateAssistantSettings(shopId: string, input: { name?: unknown; tone?: unknown; language?: unknown; rules?: unknown }) {
    if (!input || typeof input.name !== 'string' || !input.name.trim() || input.name.length > 60 ||
        !['professional', 'friendly', 'formal', 'concise'].some(value => value === input.tone) ||
        !['auto', 'fr', 'mg', 'en'].some(value => value === input.language) ||
        typeof input.rules !== 'string' || input.rules.length > 3000) {
      throw new BadRequestException('Paramètres de l’assistant invalides.');
    }
    const shop = await this.shopModel.findByIdAndUpdate(shopId, { $set: {
      assistantName: input.name.trim(), assistantTone: input.tone,
      assistantLanguage: input.language, assistantRules: input.rules.trim(),
    } }, { new: true, runValidators: true }).exec();
    if (!shop) throw new NotFoundException('Boutique introuvable.');
    return { name: shop.assistantName, tone: shop.assistantTone, language: shop.assistantLanguage, rules: shop.assistantRules };
  }

  async getShopSettings(shopId: string) {
    const shop = await this.shopModel.findById(shopId).select('+encryptedMetaAccessToken +encryptedInstagramAccessToken').exec();
    if (!shop) throw new NotFoundException('Boutique introuvable.');
    return {
      id: String(shop._id),
      name: shop.name,
      ownerEmail: shop.ownerEmail,
      status: shop.status,
      subscriptionStatus: shop.subscriptionStatus,
      deliveryZones: shop.deliveryZones,
      assistant: {
        name: shop.assistantName ?? 'AutoWorker',
        tone: shop.assistantTone ?? 'professional',
        language: shop.assistantLanguage ?? 'fr',
        rules: shop.assistantRules ?? '',
      },
      paymentInstructions: shop.paymentInstructions,
      paymentMethods: shop.paymentMethods ?? [],
      merchantPapiEnabled: Boolean(shop.merchantPapiEnabled),
      meta: {
        connected: Boolean(shop.metaPageId && shop.encryptedMetaAccessToken),
        accountBound: Boolean(shop.metaFacebookUserId),
        pageId: shop.metaPageId,
        pageName: shop.metaPageName,
        instagramUserId: shop.metaInstagramUserId ?? null,
        instagramUsername: shop.metaInstagramUsername ?? null,
        instagramConnected: Boolean(shop.metaInstagramUserId && (shop.encryptedInstagramAccessToken || shop.encryptedMetaAccessToken)),
        instagramIndependent: Boolean(shop.encryptedInstagramAccessToken),
        connectedAt: shop.metaConnectedAt,
      },
    };
  }

  async updateShopSettings(
    shopId: string,
    input: {
      name?: string;
      deliveryZones?: DeliveryZoneInput[];
      paymentInstructions?: string;
      paymentMethods?: ShopPaymentMethod[];
    },
  ) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new BadRequestException('Paramètres de boutique invalides.');
    }

    const update: {
      name?: string;
      deliveryZones?: DeliveryZone[];
      paymentInstructions?: string;
      paymentMethods?: ShopPaymentMethod[];
    } = {};

    if (input.name !== undefined) {
      if (typeof input.name !== 'string' || !input.name.trim()) {
        throw new BadRequestException('Le nom de la boutique ne peut pas être vide.');
      }
      update.name = input.name.trim();
    }

    if (input.paymentInstructions !== undefined) {
      if (
        typeof input.paymentInstructions !== 'string' ||
        input.paymentInstructions.length > 2000
      ) {
        throw new BadRequestException('Les instructions de paiement sont invalides.');
      }
      update.paymentInstructions = input.paymentInstructions.trim();
    }

    if (input.paymentMethods !== undefined) {
      const methods = input.paymentMethods;
      const validText = (value: unknown, max: number) => typeof value === 'string' && value.trim().length > 0 && value.length <= max && !/[\u0000-\u001f\u007f]/u.test(value);
      if (!Array.isArray(methods) || methods.length > 20 || methods.some(method =>
        !method || typeof method !== 'object' ||
        !validText(method.id, 80) || !/^[a-zA-Z0-9_-]+$/.test(method.id) ||
        !PAYMENT_PROVIDERS.includes(method.provider) ||
        !validText(method.account, 200) || !validText(method.beneficiary, 150) ||
        !['EUR', 'MGA'].includes(method.currency) || typeof method.enabled !== 'boolean' ||
        typeof method.instructions !== 'string' || method.instructions.length > 500 ||
        (['mvola', 'orange_money', 'airtel_money', 'papi'].includes(method.provider) && method.currency !== 'MGA')
      ) || new Set(methods.map(method => method.id)).size !== methods.length) {
        throw new BadRequestException('Moyens de paiement invalides. Vérifiez les comptes, les devises et les bénéficiaires.');
      }
      update.paymentMethods = methods.map(method => ({
        id: method.id, provider: method.provider, account: method.account.trim(),
        beneficiary: method.beneficiary.trim(), currency: method.currency,
        enabled: method.enabled, instructions: method.instructions.trim(),
      }));
    }

    if (input.deliveryZones !== undefined) {
      if (
        !Array.isArray(input.deliveryZones) ||
        input.deliveryZones.length > 50 ||
        input.deliveryZones.some(
          (zone) =>
            !zone ||
            typeof zone.name !== 'string' ||
            !zone.name.trim() ||
            typeof zone.fee !== 'number' ||
            !Number.isFinite(zone.fee) ||
            zone.fee < 0 ||
            (zone.currency !== undefined && zone.currency !== 'EUR' && zone.currency !== 'MGA') ||
            (zone.countryCode !== undefined && zone.countryCode !== null && typeof zone.countryCode !== 'string') ||
            (zone.country !== undefined && zone.country !== null && typeof zone.country !== 'string') ||
            (zone.region !== undefined && zone.region !== null && typeof zone.region !== 'string') ||
            (zone.city !== undefined && zone.city !== null && typeof zone.city !== 'string') ||
            (zone.postalCode !== undefined && zone.postalCode !== null && typeof zone.postalCode !== 'string') ||
            (zone.postalRestriction !== undefined && typeof zone.postalRestriction !== 'boolean'),
        )
      ) {
        throw new BadRequestException('Les zones et tarifs de livraison sont invalides.');
      }
      update.deliveryZones = input.deliveryZones.map((zone) => ({
        name: zone.name.trim(),
        fee: zone.fee,
        currency: zone.currency ?? 'EUR',
        countryCode: zone.countryCode?.trim().toLowerCase() || null,
        country: zone.country?.trim() || null,
        region: zone.region?.trim() || null,
        city: zone.city?.trim() || null,
        postalCode: zone.postalCode?.trim() || null,
        postalRestriction: zone.postalRestriction,
      }));
    }

    if (Object.keys(update).length === 0) {
      throw new BadRequestException('Aucun paramètre à modifier.');
    }

    const shop = await this.shopModel
      .findByIdAndUpdate(shopId, { $set: update }, { new: true })
      .exec();
    if (!shop) throw new NotFoundException('Boutique introuvable.');
    return this.getShopSettings(String(shop._id));
  }

  async getMerchantPapiCredentials(shopId: string) {
    const shop = await this.shopModel.findById(shopId).select('+encryptedMerchantPapiKey +encryptedMerchantPapiSecret').exec();
    if (!shop) throw new NotFoundException('Boutique introuvable.');
    return { enabled: Boolean(shop.merchantPapiEnabled), apiKey: shop.encryptedMerchantPapiKey ? this.cryptoService.decrypt(shop.encryptedMerchantPapiKey) : null, secret: shop.encryptedMerchantPapiSecret ? this.cryptoService.decrypt(shop.encryptedMerchantPapiSecret) : null };
  }

  async setMerchantPapiCredentials(shopId: string, input: { enabled: boolean; apiKey?: string; secret?: string }) {
    if (!input || typeof input.enabled !== 'boolean') throw new BadRequestException('Configuration Papi invalide.');
    if ((input.apiKey !== undefined && (typeof input.apiKey !== 'string' || !input.apiKey.trim() || input.apiKey.length > 512 || /\s/.test(input.apiKey.trim()))) ||
        (input.secret !== undefined && (typeof input.secret !== 'string' || !/^pwhsec_[a-f0-9]{64}$/.test(input.secret.trim())))) throw new BadRequestException('Clé API ou secret Papi invalide.');
    const previous = await this.getMerchantPapiCredentials(shopId);
    const apiKey = input.apiKey?.trim() || previous.apiKey;
    const secret = input.secret?.trim() || previous.secret;
    if (input.enabled && (!apiKey || !secret)) throw new BadRequestException('Renseignez la clé API et le secret de signature Papi.');
    const set: { merchantPapiEnabled: boolean; encryptedMerchantPapiKey?: string; encryptedMerchantPapiSecret?: string } = { merchantPapiEnabled: input.enabled };
    if (input.apiKey && apiKey) set.encryptedMerchantPapiKey = this.cryptoService.encrypt(apiKey);
    if (input.secret && secret) set.encryptedMerchantPapiSecret = this.cryptoService.encrypt(secret);
    await this.shopModel.updateOne({ _id: shopId }, { $set: set }).exec();
    return { enabled: input.enabled, configured: Boolean(apiKey && secret) };
  }

  async assertFacebookBinding(shopId: string, facebookUserId: string, pageId?: string) {
    const shop = await this.findShop(shopId);
    if (shop.metaFacebookUserId && shop.metaFacebookUserId !== facebookUserId) {
      throw new ConflictException('Cette boutique est déjà liée à un autre compte Facebook. Contactez l’assistance pour modifier cette liaison.');
    }
    if (pageId && shop.metaPageId && shop.metaPageId !== pageId) {
      throw new ConflictException('Cette boutique est déjà liée à une autre Page Facebook.');
    }
    if (await this.shopModel.exists({ metaFacebookUserId: facebookUserId, _id: { $ne: shopId } })) {
      throw new ConflictException('Ce compte Facebook est déjà associé à une autre boutique AutoWorker.');
    }
    if (pageId && await this.shopModel.exists({ metaPageId: pageId, _id: { $ne: shopId } })) {
      throw new ConflictException('Cette Page Facebook est déjà associée à une autre boutique AutoWorker.');
    }
  }

  async connectMeta(
    shopId: string,
    input: { facebookUserId: string; pageId: string; pageName: string; accessToken: string; instagramUserId?: string | null; instagramUsername?: string | null },
  ) {
    if (
      !input ||
      typeof input.facebookUserId !== 'string' ||
      !input.facebookUserId.trim() ||
      typeof input.pageId !== 'string' ||
      !input.pageId.trim() ||
      typeof input.pageName !== 'string' ||
      !input.pageName.trim() ||
      typeof input.accessToken !== 'string' ||
      input.accessToken.length < 20
    ) {
      throw new BadRequestException('Les informations de connexion Meta sont invalides.');
    }

    const facebookUserId = input.facebookUserId.trim();
    const pageId = input.pageId.trim();
    const existing = await this.shopModel.findById(shopId).select('+encryptedInstagramAccessToken').exec();
    if (!existing) throw new NotFoundException('Boutique introuvable.');
    const instagramId = existing.metaInstagramUserId || input.instagramUserId?.trim() || null;
    if (instagramId && await this.shopModel.exists({ metaInstagramUserId: instagramId, _id: { $ne: shopId } })) throw new ConflictException('Ce compte Instagram est déjà associé à une autre boutique.');
    await this.assertFacebookBinding(shopId, facebookUserId, pageId);
    try {
      const updated = await this.shopModel.findOneAndUpdate({
        _id: shopId,
        metaInstagramUserId: existing.metaInstagramUserId ?? null,
        $and: [
          { $or: [{ metaFacebookUserId: facebookUserId }, { metaFacebookUserId: null }] },
          { $or: [{ metaPageId: pageId }, { metaPageId: null }] },
        ],
      }, { $set: {
        metaFacebookUserId: facebookUserId,
        metaPageId: pageId,
        metaPageName: input.pageName.trim(),
        metaInstagramUserId: instagramId,
        metaInstagramUsername: existing.metaInstagramUserId ? (existing.metaInstagramUsername || (input.instagramUserId === instagramId ? input.instagramUsername : null)) : input.instagramUsername?.trim() || null,
        encryptedMetaAccessToken: this.cryptoService.encrypt(input.accessToken),
        metaConnectedAt: new Date(),
      } }, { new: true, runValidators: true }).exec();
      if (!updated) throw new ConflictException('Une autre liaison Facebook existe déjà pour cette boutique.');
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === 11000) {
        throw new ConflictException('Ce compte ou cette Page Facebook est déjà associé à une autre boutique AutoWorker.');
      }
      throw error;
    }
    return this.getShopSettings(shopId);
  }

  async inviteCollaborator(
    shopId: string,
    invitedBy: AuthenticatedUser,
    input: { email: string; role: 'preparateur' | 'conseiller' },
  ) {
    if (
      !input ||
      typeof input.email !== 'string' ||
      !this.isEmail(input.email) ||
      (input.role !== 'preparateur' && input.role !== 'conseiller')
    ) {
      throw new BadRequestException('Adresse e-mail ou rôle de collaborateur invalide.');
    }

    await this.findShop(shopId);
    const invite = await this.authService.createInvitation({
      email: input.email,
      role: input.role,
      shopId,
      invitedBy: invitedBy.id,
    });

    return {
      email: input.email.trim().toLowerCase(),
      role: input.role,
      expiresAt: invite.expiresAt,
      invitationUrl: this.invitationUrl(invite.token),
    };
  }

  async listMembers(shopId: string) {
    await this.findShop(shopId);
    const [users, invitations] = await Promise.all([
      this.userModel
        .find({ shopId })
        .select('email name role active createdAt')
        .sort({ createdAt: 1 })
        .lean()
        .exec(),
      this.invitationModel
        .find({ shopId, acceptedAt: null, expiresAt: { $gt: new Date() } })
        .select('email role expiresAt createdAt')
        .sort({ createdAt: -1 })
        .lean()
        .exec(),
    ]);
    return { users, pendingInvitations: invitations };
  }

  async findShop(shopId: string): Promise<ShopDocument> {
    const shop = await this.shopModel.findById(shopId).exec();
    if (!shop) throw new NotFoundException('Boutique introuvable.');
    return shop;
  }

  async findShopByMetaPageId(pageId: string, platform?: 'facebook' | 'instagram'): Promise<ShopDocument | null> {
    return this.shopModel
      .findOne({
        status: 'active',
        ...(platform === 'facebook' ? { metaPageId: pageId } : platform === 'instagram' ? { metaInstagramUserId: pageId } : { $or: [{ metaPageId: pageId }, { metaInstagramUserId: pageId }] }),
      })
      .exec();
  }

  async startInstagramOAuth(shopId: string, userId: string): Promise<string> {
    const state = randomBytes(32).toString('hex');
    const result = await this.shopModel.updateOne({ _id: shopId, status: 'active' }, {
      $set: { instagramOAuthStateHash: createHash('sha256').update(state).digest('hex'), instagramOAuthUserId: userId, instagramOAuthExpiresAt: new Date(Date.now() + 10 * 60_000) },
      $unset: { encryptedInstagramOAuthCode: 1 },
    }).exec();
    if (!result.matchedCount) throw new BadRequestException('Boutique indisponible.');
    return state;
  }

  async storeInstagramOAuthCode(state: string, code: string): Promise<void> {
    if (!/^[a-f0-9]{64}$/.test(state) || !code || code.length > 8192) throw new BadRequestException('Autorisation invalide.');
    const result = await this.shopModel.updateOne({
      status: 'active', instagramOAuthStateHash: createHash('sha256').update(state).digest('hex'),
      instagramOAuthExpiresAt: { $gt: new Date() }, encryptedInstagramOAuthCode: { $exists: false },
    }, { $set: { encryptedInstagramOAuthCode: this.cryptoService.encrypt(code) } }).exec();
    if (!result.matchedCount) throw new BadRequestException('Autorisation expirée ou déjà utilisée.');
  }

  async consumeInstagramOAuthCode(shopId: string, userId: string, state: string): Promise<string> {
    if (!/^[a-f0-9]{64}$/.test(state)) throw new BadRequestException('Autorisation invalide.');
    const shop = await this.shopModel.findOneAndUpdate({
      _id: shopId, status: 'active', instagramOAuthStateHash: createHash('sha256').update(state).digest('hex'),
      instagramOAuthUserId: userId, instagramOAuthExpiresAt: { $gt: new Date() }, encryptedInstagramOAuthCode: { $exists: true },
    }, { $unset: { instagramOAuthStateHash: 1, instagramOAuthUserId: 1, instagramOAuthExpiresAt: 1, encryptedInstagramOAuthCode: 1 } }, { new: false }).select('+encryptedInstagramOAuthCode').exec();
    if (!shop?.encryptedInstagramOAuthCode) throw new BadRequestException('Autorisation expirée ou déjà utilisée.');
    return this.cryptoService.decrypt(shop.encryptedInstagramOAuthCode);
  }

  async assertInstagramBinding(shopId: string, instagramId: string): Promise<void> {
    const shop = await this.findShop(shopId);
    if (shop.metaInstagramUserId && shop.metaInstagramUserId !== instagramId) throw new ConflictException('Cette boutique est déjà liée à un autre compte Instagram.');
    if (await this.shopModel.exists({ metaInstagramUserId: instagramId, _id: { $ne: shopId } })) throw new ConflictException('Ce compte Instagram est déjà associé à une autre boutique.');
  }

  async connectInstagram(shopId: string, account: { id: string; username: string; accessToken: string }) {
    await this.assertInstagramBinding(shopId, account.id);
    try {
      const updated = await this.shopModel.findOneAndUpdate({
        _id: shopId, status: 'active', $or: [{ metaInstagramUserId: account.id }, { metaInstagramUserId: null }],
      }, { $set: { metaInstagramUserId: account.id, metaInstagramUsername: account.username, encryptedInstagramAccessToken: this.cryptoService.encrypt(account.accessToken) } }, { new: true }).exec();
      if (!updated) throw new ConflictException('La liaison Instagram a changé.');
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === 11000) throw new ConflictException('Ce compte Instagram est déjà associé à une autre boutique.');
      throw error;
    }
    return this.getShopSettings(shopId);
  }

  async getMetaAccessToken(pageId: string, platform?: 'facebook' | 'instagram'): Promise<string | null> {
    const shop = await this.shopModel.findOne({
      status: 'active', ...(platform === 'facebook' ? { metaPageId: pageId } : platform === 'instagram' ? { metaInstagramUserId: pageId } : { $or: [{ metaPageId: pageId }, { metaInstagramUserId: pageId }] }),
    }).select('+encryptedMetaAccessToken +encryptedInstagramAccessToken').exec();
    const encrypted = shop && ((platform === 'instagram' || (platform !== 'facebook' && shop.metaInstagramUserId === pageId)) ? shop.encryptedInstagramAccessToken || shop.encryptedMetaAccessToken : shop.encryptedMetaAccessToken);
    return encrypted ? this.cryptoService.decrypt(encrypted) : null;
  }

  private toMetaConnection(shop: ShopDocument) {
    const pageId = shop.metaPageId && shop.encryptedMetaAccessToken ? shop.metaPageId : null;
    const instagramEncrypted = shop.encryptedInstagramAccessToken || (pageId ? shop.encryptedMetaAccessToken : undefined);
    const instagramUserId = shop.metaInstagramUserId && instagramEncrypted ? shop.metaInstagramUserId : null;
    if (!pageId && !instagramUserId) return null;
    return {
      shopId: String(shop._id),
      pageId,
      accessToken: pageId && shop.encryptedMetaAccessToken ? this.cryptoService.decrypt(shop.encryptedMetaAccessToken) : null,
      instagramUserId,
      instagramAccessToken: instagramUserId && instagramEncrypted ? this.cryptoService.decrypt(instagramEncrypted) : null,
    };
  }

  async getMetaConnectionForShop(shopId: string) {
    const shop = await this.shopModel.findOne({ _id: shopId, status: 'active' }).select('+encryptedMetaAccessToken +encryptedInstagramAccessToken').exec();
    return shop ? this.toMetaConnection(shop) : null;
  }

  async listMetaConnectionsForSync() {
    const shops = await this.shopModel.find({ status: 'active', $or: [{ encryptedMetaAccessToken: { $exists: true } }, { encryptedInstagramAccessToken: { $exists: true } }] }).select('+encryptedMetaAccessToken +encryptedInstagramAccessToken').exec();
    return shops.flatMap(shop => {
      const connection = this.toMetaConnection(shop);
      return connection ? [connection] : [];
    });
  }

  async recordWebhook(shopId: string, status: string): Promise<void> {
    await this.shopModel
      .updateOne(
        { _id: shopId },
        { $set: { lastWebhookAt: new Date(), lastWebhookStatus: status } },
      )
      .exec();
  }

  async storeStripeSubscription(input: {
    shopId: string;
    customerId: string;
    subscriptionId: string;
    priceId: string | null;
    status: StoredSubscriptionStatus;
    periodEnd: Date | null;
  }): Promise<void> {
    const shop = await this.shopModel
      .findByIdAndUpdate(
        input.shopId,
        {
          $set: {
            stripeCustomerId: input.customerId,
            stripeSubscriptionId: input.subscriptionId,
            stripePriceId: input.priceId,
            subscriptionStatus: input.status,
            subscriptionPeriodEnd: input.periodEnd,
          },
        },
        { new: true, runValidators: true },
      )
      .exec();
    if (!shop) throw new NotFoundException('Boutique introuvable.');
  }

  async setStripeCustomer(shopId: string, customerId: string): Promise<void> {
    await this.shopModel
      .updateOne({ _id: shopId }, { $set: { stripeCustomerId: customerId } })
      .exec();
  }

  private toSafeShop(shop: ShopDocument) {
    return {
      id: String(shop._id),
      name: shop.name,
      ownerEmail: shop.ownerEmail,
      status: shop.status,
      subscriptionStatus: shop.subscriptionStatus,
      stripePriceId: shop.stripePriceId,
      metaConnected: Boolean(shop.metaPageId && shop.encryptedMetaAccessToken),
      metaPageName: shop.metaPageName,
      createdAt: shop.createdAt,
    };
  }

  private invitationUrl(token: string): string {
    const frontendUrl = (
      this.configService.get<string>('FRONTEND_URL') || 'http://localhost:5173'
    ).replace(/\/+$/, '');
    return `${frontendUrl}/accept-invitation?token=${encodeURIComponent(token)}`;
  }

  private isEmail(value: string): boolean {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());
  }
}
