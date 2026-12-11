import { BadGatewayException, Injectable, ServiceUnavailableException } from '@nestjs/common';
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

  private async read<T>(path: '' | '/campaigns', fields: string) {
    const { token, accountId, version, secret } = this.settings();
    try {
      const { data } = await axios.get<T>('https://graph.facebook.com/' + version + '/' + accountId + path, {
        headers: { Authorization: 'Bearer ' + token },
        params: { fields, appsecret_proof: createHmac('sha256', secret).update(token).digest('hex'), ...(path ? { limit: 25 } : {}) },
        timeout: 12000, maxRedirects: 0,
      });
      return data;
    } catch {
      throw new BadGatewayException('Lecture Meta impossible. Vérifiez le token, les droits, la version et le compte configuré.');
    }
  }

  async status() {
    const account = await this.read<Account>('', 'id,currency,account_status');
    if (account?.id !== this.settings().accountId) {
      throw new BadGatewayException('Le compte retourné ne correspond pas au compte configuré.');
    }
    return { connected: true, mode: 'SANDBOX_READ_ONLY', accountId: account.id,
      currency: account.currency ?? null, accountStatus: account.account_status ?? null,
      sandboxVerified: false, writesEnabled: false };
  }

  async campaigns() {
    await this.status();
    const data = await this.read<{ data?: Campaign[]; paging?: { next?: string } }>('/campaigns', 'id,name,status,objective');
    return { mode: 'SANDBOX_READ_ONLY', writesEnabled: false,
      campaigns: (data.data ?? []).map(c => ({ id: c.id, name: c.name ?? '', status: c.status ?? null, objective: c.objective ?? null })),
      hasMore: Boolean(data.paging?.next) };
  }
}
