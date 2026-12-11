import { BadGatewayException, BadRequestException, ForbiddenException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { createHmac } from 'node:crypto';
import axios from 'axios';
import { PlatformService } from '../identity/platform.service';
import { Product } from '../products/product.schema';
import { MetaPublication } from '../meta-import/meta-publication.schema';
import { MarketingDraft } from './marketing.schema';

export function validateDraft(input: unknown) {
  if (!input || typeof input !== 'object') throw new BadRequestException('Campagne invalide.');
  const body = input as Record<string, unknown>;
  const { name, objective, city, platforms, dailyBudget, duration } = body;
  if (typeof name !== 'string' || !name.trim() || name.trim().length > 120 ||
      typeof city !== 'string' || !city.trim() || city.trim().length > 120 ||
      (objective !== 'awareness' && objective !== 'messages') ||
      !Array.isArray(platforms) || platforms.length < 1 || platforms.length > 2 ||
      platforms.some(p => p !== 'facebook' && p !== 'instagram') ||
      new Set(platforms).size !== platforms.length ||
      typeof dailyBudget !== 'number' || !Number.isSafeInteger(dailyBudget) || dailyBudget < 1 || dailyBudget > 100000000 ||
      typeof duration !== 'number' || !Number.isSafeInteger(duration) || duration < 1 || duration > 90) {
    throw new BadRequestException('Vérifiez le nom, l’audience, les plateformes, le budget et la durée (1 à 90 jours).');
  }
  return {
    name: name.trim(), city: city.trim(), objective, platforms: platforms as string[],
    dailyBudget, duration, totalBudget: dailyBudget * duration,
    currency: 'MGA', mode: 'SIMULATION', status: 'DRAFT', actualSpend: 0,
  };
}

@Injectable()
export class MarketingService {
  constructor(
    @InjectModel(MarketingDraft.name) private readonly drafts: Model<MarketingDraft>,
    private readonly platform: PlatformService,
    private readonly config: ConfigService,
    @InjectModel(Product.name) private readonly products: Model<Product>,
    @InjectModel(MetaPublication.name) private readonly publications: Model<MetaPublication>,
  ) {}

  private async activeShop(shopId: string) {
    const shop = await this.platform.findShop(shopId);
    if (shop.status !== 'active') throw new ForbiddenException('Boutique suspendue.');
    return shop;
  }

  async createDraft(shopId: string, input: unknown) {
    const draft = validateDraft(input);
    await this.activeShop(shopId);
    // Simulation only: no Meta campaign, payment or activation endpoint exists.
    const body = input as Record<string, unknown>;
    const extras: Record<string, string | number> = {};
    for (const key of ['productId', 'publicationId'] as const) {
      const id = body[key];
      if (id === undefined || id === '') continue;
      if (typeof id !== 'string' || !/^[a-f0-9]{24}$/i.test(id)) throw new BadRequestException('Identifiant de contenu invalide.');
      if (key === 'productId') {
        if (!await this.products.exists({ _id: id, shopId })) throw new BadRequestException('Produit introuvable.');
      } else {
        const publication = await this.publications.findOne({ _id: id, shopId }).select('platform').lean().exec();
        if (!publication || !draft.platforms.includes(publication.platform)) throw new BadRequestException('Publication introuvable ou plateforme incompatible.');
      }
      extras[key] = id;
    }
    if (body.adAccountId !== undefined && body.adAccountId !== '') {
      if (typeof body.adAccountId !== 'string' || !/^act_\d+$/.test(body.adAccountId)) throw new BadRequestException('Compte publicitaire invalide.');
      const { accounts } = await this.listAdAccounts(shopId, body.userAccessToken);
      const account = accounts.find(a => a.id === body.adAccountId && a.accountStatus === 1);
      if (!account || !account.currency) throw new BadRequestException('Compte publicitaire non accessible ou inactif.');
      extras.adAccountId = account.id;
      extras.adAccountCurrency = account.currency;
    }
    if (body.mgaPerEur !== undefined && body.mgaPerEur !== '') {
      const rate = body.mgaPerEur;
      if (typeof rate !== 'number' || !Number.isFinite(rate) || rate < 1 || rate > 1000000) throw new BadRequestException('Taux indicatif MGA/EUR invalide.');
      extras.mgaPerEur = rate;
      extras.totalEurCents = Math.floor(draft.totalBudget * 100 / rate);
    }
    return this.drafts.create({ ...draft, ...extras, shopId });
  }

  async listDrafts(shopId: string) {
    await this.activeShop(shopId);
    return this.drafts.find({ shopId }).sort({ createdAt: -1 }).limit(50).select('-shopId -__v').lean().exec();
  }

  async listAdAccounts(shopId: string, token: unknown) {
    const shop = await this.activeShop(shopId);
    if (!shop.metaFacebookUserId || !shop.metaPageId) {
      throw new BadRequestException('Connectez d’abord votre Page Facebook dans les paramètres de la boutique.');
    }
    if (this.config.get<string>('META_ADS_READ_ENABLED') !== 'true') {
      throw new ServiceUnavailableException('La lecture publicitaire Meta n’est pas encore activée.');
    }
    if (typeof token !== 'string' || token.length < 20 || token.length > 4096) {
      throw new BadRequestException('Autorisation Facebook invalide.');
    }
    const appId = this.config.get<string>('META_APP_ID')?.trim();
    const secret = this.config.get<string>('META_APP_SECRET')?.trim();
    const version = this.config.get<string>('META_ADS_GRAPH_API_VERSION')?.trim() ||
      this.config.get<string>('META_GRAPH_API_VERSION')?.trim();
    if (!appId || !secret || !version || !/^v\d+\.\d+$/.test(version)) {
      throw new ServiceUnavailableException('Configuration Marketing API incomplète.');
    }
    const graph = 'https://graph.facebook.com/' + version;
    // User token is short-lived and never stored or returned.
    let debug: { is_valid?: boolean; app_id?: string; user_id?: string; scopes?: string[]; type?: string };
    try {
      const { data } = await axios.get<{ data: typeof debug }>(graph + '/debug_token', {
        params: { input_token: token },
        headers: { Authorization: 'Bearer ' + appId + '|' + secret },
        timeout: 12000, maxRedirects: 0,
      });
      debug = data.data;
    } catch {
      throw new BadGatewayException('Impossible de vérifier l’autorisation Meta.');
    }
    if (!debug?.is_valid || debug.app_id !== appId || debug.user_id !== shop.metaFacebookUserId ||
        debug.type !== 'USER' || !debug.scopes?.includes('ads_read')) {
      throw new ForbiddenException('Utilisez le compte Facebook lié à votre boutique et autorisez ads_read.');
    }
    try {
      const { data } = await axios.get<{ data?: Array<{ id: string; name?: string; currency?: string; account_status?: number }>; paging?: { next?: string } }>(graph + '/me/adaccounts', {
        headers: { Authorization: 'Bearer ' + token },
        params: { fields: 'id,name,currency,account_status', limit: 50, appsecret_proof: createHmac('sha256', secret).update(token).digest('hex') },
        timeout: 12000, maxRedirects: 0,
      });
      return {
        accounts: (data.data ?? []).filter(a => /^act_\d+$/.test(a.id)).map(a => ({
          id: a.id, name: a.name ?? a.id, currency: a.currency ?? null, accountStatus: a.account_status ?? null,
        })),
        hasMore: Boolean(data.paging?.next),
      };
    } catch {
      throw new BadGatewayException('Lecture des comptes publicitaires impossible. Vérifiez les droits Meta.');
    }
  }
}
