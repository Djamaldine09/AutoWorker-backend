import { BadGatewayException, BadRequestException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac } from 'node:crypto';
import axios from 'axios';

interface Account { id: string; currency?: string; account_status?: number; }
interface Campaign { id: string; name?: string; status?: string; objective?: string; }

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

  private async read<T>(path: '' | '/campaigns', fields: string) {
    const { token, accountId, version, secret } = this.settings();
    try {
      const { data } = await axios.get<T>('https://graph.facebook.com/' + version + '/' + accountId + path, {
        headers: { Authorization: 'Bearer ' + token },
        params: { fields, appsecret_proof: createHmac('sha256', secret).update(token).digest('hex'), ...(path ? { limit: 25 } : {}) },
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
      const hint = code === 190 ? 'Token invalide ou expiré.' :
        code === 10 || code === 200 ? 'Autorisation ou accès au compte insuffisant.' :
        code === 100 ? 'Identifiant, accès au compte ou paramètre Graph API à vérifier.' :
        'Vérifiez le token, les droits, la version et le compte configuré.';
      throw new BadGatewayException('Lecture Meta impossible. ' + hint +
        ' (HTTP ' + (http ?? 'indisponible') + ', code Meta ' + (code ?? 'indisponible') +
        ', sous-code ' + (subcode ?? 'indisponible') + ', opération ' + (path ? 'campagnes' : 'compte') + ').');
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

  async campaigns() {
    await this.status();
    const data = await this.read<{ data?: Campaign[]; paging?: { next?: string } }>('/campaigns', 'id,name,status,objective');
    return { mode: 'SANDBOX_READ_ONLY', writesEnabled: false,
      campaigns: (data.data ?? []).map(c => ({ id: c.id, name: c.name ?? '', status: c.status ?? null, objective: c.objective ?? null })),
      hasMore: Boolean(data.paging?.next) };
  }
}
