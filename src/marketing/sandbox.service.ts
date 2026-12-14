import { BadGatewayException, BadRequestException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac } from 'node:crypto';
import axios from 'axios';

interface Account { id: string; currency?: string; account_status?: number; }
interface Campaign { id: string; name?: string; status?: string; objective?: string; }

export function validateSandboxAdSet(input: unknown) {
  if (!input || typeof input !== 'object') throw new BadRequestException('Ad Set invalide.');
  const b = input as Record<string, unknown>;
  const { accountId, campaignId, name, dailyMga, duration, mgaPerEur, country, ageMin, ageMax, platforms } = b;
  if (typeof accountId !== 'string' || !/^act_\d+$/.test(accountId) ||
      typeof campaignId !== 'string' || !/^\d+$/.test(campaignId) ||
      typeof name !== 'string' || !name.trim() || name.trim().length > 100 ||
      typeof dailyMga !== 'number' || !Number.isSafeInteger(dailyMga) || dailyMga < 1 || dailyMga > 1000000 ||
      typeof duration !== 'number' || !Number.isSafeInteger(duration) || duration < 1 || duration > 30 ||
      typeof mgaPerEur !== 'number' || !Number.isFinite(mgaPerEur) || mgaPerEur < 1 || mgaPerEur > 1000000 ||
      typeof country !== 'string' || !['MG','FR','MU','KM','RE'].includes(country) ||
      typeof ageMin !== 'number' || typeof ageMax !== 'number' || !Number.isInteger(ageMin) || !Number.isInteger(ageMax) ||
      ageMin < 18 || ageMax > 65 || ageMin > ageMax || !Array.isArray(platforms) ||
      platforms.length < 1 || platforms.length > 2 || new Set(platforms).size !== platforms.length ||
      platforms.some(v => v !== 'facebook' && v !== 'instagram'))
    throw new BadRequestException('Vérifiez le budget, la durée, le taux, le pays, les âges et les plateformes.');
  const totalMga = dailyMga * duration;
  const totalEurCents = Math.floor(totalMga * 100 / mgaPerEur);
  if (totalEurCents < 1 || totalEurCents > 100000) throw new BadRequestException('Budget test compris entre 0,01 et 1 000 EUR requis.');
  return {accountId,campaignId,name:name.trim(),dailyMga,duration,mgaPerEur,country,ageMin,ageMax,platforms:platforms as string[],totalMga,totalEurCents};
}

@Injectable()
export class SandboxService {
  constructor(private readonly config: ConfigService) {}

  private settings() {
    if (this.config.get<string>('META_ADS_LIVE_ENABLED') !== 'false' ||
        this.config.get<string>('META_ADS_READ_ENABLED') !== 'true') {
      throw new ServiceUnavailableException('La lecture exige META_ADS_READ_ENABLED=true et META_ADS_LIVE_ENABLED=false.');
    }
    const token = this.config.get<string>('META_ADS_SANDBOX_ACCESS_TOKEN')?.trim();
    const rawId = this.config.get<string>('META_ADS_SANDBOX_ACCOUNT_ID')?.trim();
    const version = this.config.get<string>('META_ADS_GRAPH_API_VERSION')?.trim() ||
      this.config.get<string>('META_GRAPH_API_VERSION')?.trim();
    const secret = this.config.get<string>('META_APP_SECRET')?.trim();
    if (!token || !rawId || !/^(act_)?\d+$/.test(rawId) || !version || !/^v\d+\.\d+$/.test(version) || !secret) {
      throw new ServiceUnavailableException('Configuration Sandbox Meta incomplète.');
    }
    return { token, accountId: rawId.startsWith('act_') ? rawId : 'act_' + rawId, version, secret };
  }

  private confirmedAccountId(): string | null {
    const raw = this.config.get<string>('META_ADS_SANDBOX_CONFIRMED_ACCOUNT_ID')?.trim();
    if (!raw || !/^(act_)?\d+$/.test(raw)) return null;
    return raw.startsWith('act_') ? raw : 'act_' + raw;
  }

  private async read<T>(path: '' | '/campaigns' | '/adsets' | '/adcreatives' | '/ads' | '/insights', fields: string, insightAttempt = 0): Promise<T> {
    const { token, accountId, version, secret } = this.settings();
    try {
      const { data } = await axios.get<T>('https://graph.facebook.com/' + version + '/' + accountId + path, {
        headers: { Authorization: 'Bearer ' + token },
        params: { fields, appsecret_proof: createHmac('sha256', secret).update(token).digest('hex'), ...(path ? { limit: 25 } : {}), ...(path === '/insights' ? { date_preset: 'last_30d', level: 'account' } : {}) },
        timeout: 12000, maxRedirects: 0,
      });
      return data;
    } catch (error: unknown) {
      // Expose only numeric provider diagnostics, never raw messages, URLs or credentials.
      const response = axios.isAxiosError(error) ? error.response : undefined;
      const meta = response?.data?.error;
      const code = typeof meta?.code === 'number' && Number.isSafeInteger(meta.code) ? meta.code : null;
      const subcode = typeof meta?.error_subcode === 'number' && Number.isSafeInteger(meta.error_subcode) ? meta.error_subcode : null;
      const http = typeof response?.status === 'number' ? response.status : null;
      if (path === '/insights' && code === 2 && subcode === 1504043) {
        if (insightAttempt === 0) {
          // One bounded retry, only for this read-only reporting operation.
          await new Promise<void>(resolve => setTimeout(resolve, 1500));
          return this.read<T>(path, fields, 1);
        }
        throw new ServiceUnavailableException('Statistiques Meta temporairement indisponibles (code 2, sous-code 1504043). Réessayez ultérieurement. Les campagnes ne sont pas affectées par cette erreur de lecture.');
      }
      const hint = code === 190 ? 'Token invalide ou expiré.' :
        code === 10 || code === 200 ? 'Autorisation ou accès au compte insuffisant.' :
        code === 100 ? 'Identifiant, accès au compte ou paramètre Graph API à vérifier.' :
        'Vérifiez le token, les droits, la version et le compte configuré.';
      throw new BadGatewayException('Lecture Meta impossible. ' + hint +
        ' (HTTP ' + (http ?? 'indisponible') + ', code Meta ' + (code ?? 'indisponible') +
        ', sous-code ' + (subcode ?? 'indisponible') + ', opération ' + (path || 'compte') + ').');
    }
  }

  async status() {
    const account = await this.read<Account>('', 'id,currency,account_status');
    if (account?.id !== this.settings().accountId) {
      throw new BadGatewayException('Le compte retourné ne correspond pas au compte configuré.');
    }
    return { connected: true, mode: 'SANDBOX_READ_ONLY', accountId: account.id,
      currency: account.currency ?? null, accountStatus: account.account_status ?? null,
      sandboxVerified: false, confirmationConfigured: this.confirmedAccountId() !== null, confirmationMatches: this.confirmedAccountId() === account.id, writesEnabled: this.confirmedAccountId() === account.id };
  }

  private async verifyWriteToken(settings: ReturnType<SandboxService['settings']>) {
    const appId = this.config.get<string>('META_APP_ID')?.trim();
    if (!appId) throw new ServiceUnavailableException('META_APP_ID manquant.');
    let verified = false;
    try {
      const { data } = await axios.get<{ data?: { is_valid?: boolean; app_id?: string; scopes?: string[] } }>(
        'https://graph.facebook.com/' + settings.version + '/debug_token', {
          headers: { Authorization: 'Bearer ' + appId + '|' + settings.secret },
          params: { input_token: settings.token }, timeout: 12000, maxRedirects: 0,
        });
      verified = data.data?.is_valid === true && data.data.app_id === appId &&
        data.data.scopes?.includes('ads_management') === true;
    } catch {
      throw new BadGatewayException('Impossible de vérifier le token Sandbox.');
    }
    if (!verified) throw new BadRequestException('Le token Sandbox doit appartenir à AutoWorker et autoriser ads_management.');
    if (this.confirmedAccountId() !== settings.accountId) {
      throw new ServiceUnavailableException('Confirmez le compte Sandbox dans Meta puis configurez META_ADS_SANDBOX_CONFIRMED_ACCOUNT_ID avec son identifiant act_.');
    }
  }

  async createCampaign(input: unknown) {
    const body = input as { name?: unknown; accountId?: unknown } | null;
    const settings = this.settings();
    if (!body || typeof body.name !== 'string' || !body.name.trim() || body.name.trim().length > 100 ||
        body.accountId !== settings.accountId) {
      throw new BadRequestException('Nom ou compte Sandbox incorrect.');
    }
    await this.status();
    // Only create a paused campaign container. No ad sets, creatives, ads, budget or activation.
    // The configured account is operator-attested; identity matching alone does not prove Sandbox.
    await this.verifyWriteToken(settings);
    try {
      const { data } = await axios.post<{ id?: string }>(
        'https://graph.facebook.com/' + settings.version + '/' + settings.accountId + '/campaigns',
        { name: '[AutoWorker TEST] ' + body.name.trim(), objective: 'OUTCOME_AWARENESS', status: 'PAUSED', buying_type: 'AUCTION', special_ad_categories: [], is_adset_budget_sharing_enabled: false },
        { headers: { Authorization: 'Bearer ' + settings.token }, params: { appsecret_proof: createHmac('sha256', settings.secret).update(settings.token).digest('hex') }, timeout: 12000, maxRedirects: 0 });
      if (!data.id || !/^\d+$/.test(data.id)) throw new Error('Missing campaign id');
      return { id: data.id, requestedStatus: 'PAUSED', accountId: settings.accountId, deliveryEnabled: false };
    } catch (error: unknown) {
      const response = axios.isAxiosError(error) ? error.response : undefined;
      const meta = response?.data?.error;
      const numeric = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : 'indisponible';
      throw new BadGatewayException('Création non confirmée. Consultez la liste des campagnes avant de réessayer. (HTTP ' +
        numeric(response?.status) + ', code Meta ' + numeric(meta?.code) + ', sous-code ' +
        numeric(meta?.error_subcode) + ', opération création).');
    }
  }

  async createAdSet(input: unknown) {
    const settings = this.settings();
    const draft = validateSandboxAdSet(input);
    if (draft.accountId !== settings.accountId || this.confirmedAccountId() !== settings.accountId)
      throw new BadRequestException('Compte Sandbox non confirmé ou différent.');
    const account = await this.status();
    if (account.currency !== 'EUR' || account.accountStatus !== 1)
      throw new BadRequestException('Un compte Sandbox actif en EUR est requis.');
    await this.verifyWriteToken(settings);
    // Read parent directly; never trust client-supplied campaign state or ownership.
    let parent: { id?: string; account_id?: string; name?: string; status?: string; objective?: string; special_ad_categories?: string[] };
    const headers = { Authorization: 'Bearer ' + settings.token };
    const proof = createHmac('sha256', settings.secret).update(settings.token).digest('hex');
    try {
      const response = await axios.get<typeof parent>('https://graph.facebook.com/' + settings.version + '/' + draft.campaignId, {
        headers, params: { fields: 'id,account_id,name,status,objective,special_ad_categories', appsecret_proof: proof },
        timeout: 12000, maxRedirects: 0,
      });
      parent = response.data;
    } catch { throw new BadGatewayException('Impossible de vérifier la campagne parente.'); }
    if (parent?.id !== draft.campaignId || parent.account_id !== settings.accountId.slice(4) ||
        parent.status !== 'PAUSED' || parent.objective !== 'OUTCOME_AWARENESS' ||
        !parent.name?.startsWith('[AutoWorker TEST] ') || !Array.isArray(parent.special_ad_categories) ||
        parent.special_ad_categories.length !== 0)
      throw new BadRequestException('Campagne de test PAUSED, visibilité, sans catégorie spéciale et appartenant au Sandbox requise.');
    const start = new Date(Date.now() + 3600000);
    const end = new Date(start.getTime() + draft.duration * 86400000);
    const payload = {
      name: '[AutoWorker TEST] ' + draft.name,
      campaign_id: draft.campaignId,
      status: 'PAUSED',
      lifetime_budget: String(draft.totalEurCents),
      start_time: start.toISOString(), end_time: end.toISOString(),
      optimization_goal: 'IMPRESSIONS', billing_event: 'IMPRESSIONS',
      bid_strategy: 'LOWEST_COST_WITHOUT_CAP',
      targeting: { geo_locations: { countries: [draft.country] }, age_min: draft.ageMin, age_max: draft.ageMax,
        publisher_platforms: draft.platforms, targeting_automation: { advantage_audience: 0 } },
    };
    try {
      const { data } = await axios.post<{ id?: string }>('https://graph.facebook.com/' + settings.version + '/' + settings.accountId + '/adsets',
        payload, { headers, params: { appsecret_proof: proof }, timeout: 12000, maxRedirects: 0 });
      if (!data.id || !/^\d+$/.test(data.id)) throw new Error('Missing adset id');
      return { id: data.id, requestedStatus: 'PAUSED', deliveryEnabled: false, totalMga: draft.totalMga,
        totalEurCents: draft.totalEurCents, startTime: start.toISOString(), endTime: end.toISOString() };
    } catch (error: unknown) {
      const response = axios.isAxiosError(error) ? error.response : undefined;
      const meta = response?.data?.error;
      const numeric = (v: unknown) => typeof v === 'number' && Number.isSafeInteger(v) ? String(v) : 'indisponible';
      throw new BadGatewayException('Création Ad Set non confirmée. Consultez la liste avant de réessayer. (HTTP ' +
        numeric(response?.status) + ', code Meta ' + numeric(meta?.code) + ', sous-code ' + numeric(meta?.error_subcode) + ').');
    }
  }

  async adSets() {
    await this.status();
    const data = await this.read<{data?: Array<{id:string; name?:string; status?:string; campaign_id?:string; lifetime_budget?:string}>; paging?:{next?:string}}>('/adsets', 'id,name,status,campaign_id,lifetime_budget');
    return { adSets: (data.data ?? []).map(a => ({id:a.id,name:a.name??'',status:a.status??null,campaignId:a.campaign_id??null,lifetimeBudget:a.lifetime_budget??null})), hasMore: Boolean(data.paging?.next) };
  }

  private async readNode<T>(id: string, fields: string): Promise<T> {
    if (!/^\d+(?:_\d+)?$/.test(id)) throw new BadRequestException('Identifiant Meta invalide.');
    const { token, version, secret } = this.settings();
    try {
      const { data } = await axios.get<T>('https://graph.facebook.com/' + version + '/' + id, {
        headers: { Authorization: 'Bearer ' + token }, params: { fields, appsecret_proof: createHmac('sha256', secret).update(token).digest('hex') }, timeout: 12000, maxRedirects: 0,
      });
      return data;
    } catch { throw new BadGatewayException('Lecture de l’objet Meta impossible. Vérifiez son identifiant et les droits du token.'); }
  }

  private async writeContext(input: unknown) {
    const settings = this.settings();
    if (!input || typeof input !== 'object') throw new BadRequestException('Requête invalide.');
    const body = input as Record<string, unknown>;
    if (body.accountId !== settings.accountId || this.confirmedAccountId() !== settings.accountId ||
        typeof body.name !== 'string' || !body.name.trim() || body.name.trim().length > 80)
      throw new BadRequestException('Compte Sandbox confirmé et nom de 1 à 80 caractères requis.');
    const account = await this.status();
    if (account.accountStatus !== 1) throw new BadRequestException('Compte publicitaire inactif.');
    await this.verifyWriteToken(settings);
    return { settings, body, name: '[AutoWorker TEST] ' + body.name.trim() };
  }

  private sandboxPage() {
    const id = this.config.get<string>('META_ADS_SANDBOX_PAGE_ID')?.trim();
    return id && /^\d+$/.test(id) ? id : null;
  }

  private async writeTest(path: '/adcreatives' | '/ads', payload: Record<string, unknown>) {
    const { token, accountId, version, secret } = this.settings();
    if (this.confirmedAccountId() !== accountId) throw new BadRequestException('Compte Sandbox non confirmé.');
    try {
      const { data } = await axios.post<{id?:string}>('https://graph.facebook.com/' + version + '/' + accountId + path, payload, {
        headers: { Authorization: 'Bearer ' + token }, params: { appsecret_proof: createHmac('sha256', secret).update(token).digest('hex') }, timeout: 12000, maxRedirects: 0,
      });
      if (typeof data.id !== 'string' || !/^\d+$/.test(data.id)) throw new Error('Missing id');
      return data.id;
    } catch(error:unknown) {
      const response = axios.isAxiosError(error) ? error.response : undefined;
      const meta = response?.data?.error;
      const n = (v:unknown) => typeof v === 'number' && Number.isSafeInteger(v) ? String(v) : 'indisponible';
      throw new BadGatewayException('Création non confirmée. Vérifiez la liste avant de réessayer. (HTTP '+n(response?.status)+', Meta '+n(meta?.code)+', sous-code '+n(meta?.error_subcode)+').');
    }
  }

  async createCreative(input: unknown) {
    const { body, name } = await this.writeContext(input);
    const page = this.sandboxPage();
    if (!page) throw new ServiceUnavailableException('Configurez META_ADS_SANDBOX_PAGE_ID avec la Page de test Meta.');
    const post = body.postId;
    if (typeof post !== 'string' || !/^\d+_\d+$/.test(post) || !post.startsWith(page + '_'))
      throw new BadRequestException('Publication existante de la Page Sandbox requise (PAGE_ID_POST_ID).');
    const checked = await this.readNode<{id?:string;from?:{id?:string}}>(post,'id,from');
    if (checked.id !== post || checked.from?.id !== page) throw new BadRequestException('Origine de la publication non confirmée.');
    const id = await this.writeTest('/adcreatives', { name, object_story_id: post });
    return { id, deliveryEnabled:false };
  }

  async createAd(input: unknown) {
    const { settings, body, name } = await this.writeContext(input);
    if (typeof body.adSetId !== 'string' || !/^\d+$/.test(body.adSetId) ||
        typeof body.creativeId !== 'string' || !/^\d+$/.test(body.creativeId))
      throw new BadRequestException('Ad Set et Creative requis.');
    const owner = settings.accountId.slice(4);
    const set = await this.readNode<{id?:string;account_id?:string;campaign_id?:string;status?:string;name?:string}>(body.adSetId,'id,account_id,campaign_id,status,name');
    const creative = await this.readNode<{id?:string;account_id?:string;name?:string;object_story_id?:string}>(body.creativeId,'id,account_id,name,object_story_id');
    const page = this.sandboxPage();
    if (set.id !== body.adSetId || set.account_id !== owner || set.status !== 'PAUSED' || !set.name?.startsWith('[AutoWorker TEST] ') ||
        !set.campaign_id || creative.id !== body.creativeId || creative.account_id !== owner ||
        !creative.name?.startsWith('[AutoWorker TEST] ') || !page || !creative.object_story_id?.startsWith(page+'_'))
      throw new BadRequestException('Ad Set PAUSED et Creative de test du compte configuré requis.');
    const parent = await this.readNode<{id?:string;account_id?:string;status?:string;name?:string}>(set.campaign_id,'id,account_id,status,name');
    if (parent.id !== set.campaign_id || parent.account_id !== owner || parent.status !== 'PAUSED' || !parent.name?.startsWith('[AutoWorker TEST] '))
      throw new BadRequestException('Campagne parente de test PAUSED requise.');
    const id = await this.writeTest('/ads',{name,adset_id:body.adSetId,creative:{creative_id:body.creativeId},status:'PAUSED'});
    return { id, requestedStatus:'PAUSED', deliveryEnabled:false };
  }

  async assets() {
    await this.status();
    const creatives = await this.read<{data?:Array<{id:string;name?:string;object_story_id?:string}>;paging?:{next?:string}}>('/adcreatives','id,name,object_story_id');
    const ads = await this.read<{data?:Array<{id:string;name?:string;status?:string;effective_status?:string;adset_id?:string}>;paging?:{next?:string}}>('/ads','id,name,status,effective_status,adset_id');
    return { pageId:this.sandboxPage(), creatives:(creatives.data??[]).map(c=>({id:c.id,name:c.name??'',postId:c.object_story_id??null})),
      ads:(ads.data??[]).map(a=>({id:a.id,name:a.name??'',status:a.status??null,effectiveStatus:a.effective_status??null,adSetId:a.adset_id??null})), hasMore:Boolean(creatives.paging?.next||ads.paging?.next) };
  }

  async insights() {
    const account = await this.status();
    const data = await this.read<{data?:Array<{impressions?:string;reach?:string;clicks?:string;spend?:string;date_start?:string;date_stop?:string}>}>('/insights','impressions,reach,clicks,spend,date_start,date_stop');
    const row = data.data?.[0];
    const number = (v:unknown) => typeof v === 'string' && /^\d+(?:\.\d+)?$/.test(v) && Number.isFinite(Number(v)) ? Number(v) : null;
    const impressions = number(row?.impressions), clicks = number(row?.clicks);
    return {currency:account.currency, period:'last_30d', sandbox:true, hasData:Boolean(row),
      impressions, reach:number(row?.reach), clicks, spend:number(row?.spend),
      ctr:impressions && clicks !== null ? clicks/impressions*100 : null,
      dateStart:row?.date_start??null,dateStop:row?.date_stop??null,
      recommendation: 'Les données Sandbox ne permettent pas de mesurer la rentabilité réelle. Vérifiez le ciblage et les contenus avant toute future diffusion autorisée.'};
  }

  async campaigns() {
    await this.status();
    const data = await this.read<{ data?: Campaign[]; paging?: { next?: string } }>('/campaigns', 'id,name,status,objective');
    return { mode: 'SANDBOX_READ_ONLY', writesEnabled: false,
      campaigns: (data.data ?? []).map(c => ({ id: c.id, name: c.name ?? '', status: c.status ?? null, objective: c.objective ?? null })),
      hasMore: Boolean(data.paging?.next) };
  }
}
