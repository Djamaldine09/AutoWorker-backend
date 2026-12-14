import { BadGatewayException, BadRequestException, ConflictException, NotFoundException, ForbiddenException, Injectable, ServiceUnavailableException } from '@nestjs/common';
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
      (typeof objective !== 'string' || !['awareness','messages','traffic','engagement','sales'].includes(objective)) ||
      !Array.isArray(platforms) || platforms.length < 1 || platforms.length > 2 ||
      platforms.some(p => p !== 'facebook' && p !== 'instagram') ||
      new Set(platforms).size !== platforms.length ||
      typeof dailyBudget !== 'number' || !Number.isSafeInteger(dailyBudget) || dailyBudget < 1 || dailyBudget > 100000000 ||
      typeof duration !== 'number' || !Number.isSafeInteger(duration) || duration < 1 || duration > 90) {
    throw new BadRequestException('Vérifiez le nom, l’audience, les plateformes, le budget et la durée (1 à 90 jours).');
  }
  const ageMin = body.ageMin ?? 18, ageMax = body.ageMax ?? 65;
  if (typeof ageMin !== 'number' || typeof ageMax !== 'number' || !Number.isInteger(ageMin) || !Number.isInteger(ageMax) || ageMin < 18 || ageMax > 65 || ageMin > ageMax) throw new BadRequestException('Âges invalides.');
  const country = body.country ?? 'MG';
  if (typeof country !== 'string' || !['MG','FR','MU','KM','RE'].includes(country)) throw new BadRequestException('Pays invalide.');
  const creativeText = body.creativeText ?? '';
  if (typeof creativeText !== 'string' || creativeText.length > 2000) throw new BadRequestException('Texte publicitaire trop long.');
  return {
    country, ageMin, ageMax, creativeText: creativeText.trim(),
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
    this.assertSimulation();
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

  private assertSimulation() {
    if (this.config.get<string>('META_ADS_LIVE_ENABLED') !== 'false') throw new ServiceUnavailableException('Simulation publicitaire désactivée : META_ADS_LIVE_ENABLED=false requis.');
  }

  private draftId(id: string) {
    if (!/^[a-f0-9]{24}$/i.test(id)) throw new BadRequestException('Identifiant de campagne invalide.');
    return id;
  }

  async changeDraft(shopId: string, id: string, input: unknown) {
    this.assertSimulation();
    await this.activeShop(shopId);
    const action = (input as {action?:unknown} | null)?.action;
    const _id = this.draftId(id);
    if (action === 'duplicate') {
      const source = await this.drafts.findOne({_id,shopId,mode:'SIMULATION'}).lean().exec();
      if (!source) throw new NotFoundException('Campagne introuvable.');
      // Explicit allowlist; no external IDs, account authorization or spend copied.
      return this.createDraft(shopId,{name:(source.name.slice(0,110)+' (copie)'),objective:source.objective,city:source.city,
        country:source.country,ageMin:source.ageMin,ageMax:source.ageMax,creativeText:source.creativeText,
        platforms:source.platforms,dailyBudget:source.dailyBudget,duration:source.duration,
        productId:source.productId,publicationId:source.publicationId,mgaPerEur:source.mgaPerEur});
    }
    const transitions: Record<string,{from:string[];to:string}> = {
      prepare:{from:['DRAFT'],to:'PAUSED'}, reopen:{from:['PAUSED'],to:'DRAFT'}, archive:{from:['DRAFT','PAUSED'],to:'ARCHIVED'}, restore:{from:['ARCHIVED'],to:'DRAFT'}
    };
    if (typeof action !== 'string' || !Object.prototype.hasOwnProperty.call(transitions,action)) throw new BadRequestException('Action de simulation invalide.');
    const transition = transitions[action];
    const updated = await this.drafts.findOneAndUpdate({_id,shopId,mode:'SIMULATION',status:{$in:transition.from}},
      {$set:{status:transition.to,actualSpend:0}},{new:true,runValidators:true}).select('-shopId -__v').lean().exec();
    if (!updated) throw new ConflictException('Campagne introuvable ou changement de statut non autorisé.');
    return updated;
  }

  async editDraft(shopId:string,id:string,input:unknown) {
    this.assertSimulation();
    await this.activeShop(shopId);
    const _id=this.draftId(id);
    const draft=validateDraft(input);
    const body=input as Record<string,unknown>;
    const existing=await this.drafts.findOne({_id,shopId,mode:'SIMULATION',status:'DRAFT'}).lean().exec();
    if(!existing)throw new ConflictException('Seul un brouillon de votre boutique peut être modifié.');
    // Account and content selection stay fixed for this edit; check publication compatibility again.
    if(existing.publicationId){
      const publication=await this.publications.findOne({_id:existing.publicationId,shopId}).select('platform').lean().exec();
      if(!publication||!draft.platforms.includes(publication.platform))throw new BadRequestException('Publication incompatible avec les plateformes.');
    }
    const rate=body.mgaPerEur;
    if(rate!==undefined && (typeof rate!=='number'||!Number.isFinite(rate)||rate<1||rate>1000000))throw new BadRequestException('Taux indicatif invalide.');
    const updated=await this.drafts.findOneAndUpdate({_id,shopId,mode:'SIMULATION',status:'DRAFT'},
      {$set:{...draft,...(typeof rate==='number'?{mgaPerEur:rate,totalEurCents:Math.floor(draft.totalBudget*100/rate)}:{})},...(rate===undefined?{$unset:{mgaPerEur:1,totalEurCents:1}}:{})},
      {new:true,runValidators:true}).select('-shopId -__v').lean().exec();
    if(!updated)throw new ConflictException('Le brouillon a changé. Actualisez.');
    return updated;
  }

  async overview(shopId:string) {
    await this.activeShop(shopId);
    const rows=await this.drafts.aggregate<{_id:string;count:number;budget:number}>([{$match:{shopId,mode:'SIMULATION'}},{$group:{_id:'$status',count:{$sum:1},budget:{$sum:'$totalBudget'}}}]).exec();
    return {mode:'SIMULATION',actualSpend:0,impressions:null,clicks:null,rows:rows.map(r=>({status:r._id,count:r.count,plannedBudget:r.budget}))};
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
