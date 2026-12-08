import {
  BadGatewayException,
  BadRequestException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac } from 'node:crypto';
import axios from 'axios';
import { PlatformService } from './platform.service';

export interface FacebookPageOption {
  id: string;
  name: string;
  instagramUserId: string | null;
  instagramUsername: string | null;
}

interface FacebookTokenResponse {
  access_token?: string;
}

interface FacebookPagesResponse {
  data?: Array<{
    id?: string;
    name?: string;
    access_token?: string;
    instagram_business_account?: { id?: string; username?: string };
  }>;
}

@Injectable()
export class FacebookOAuthService {
  constructor(
    private readonly configService: ConfigService,
    private readonly platformService: PlatformService,
  ) {}

  async listPages(userAccessToken: string): Promise<FacebookPageOption[]> {
    const { pages } = await this.getPages(userAccessToken);
    return pages.map(({ id, name, instagram_business_account }) => ({
      id,
      name,
      instagramUserId: instagram_business_account?.id ?? null,
      instagramUsername: instagram_business_account?.username ?? null,
    }));
  }

  async connectPage(
    shopId: string,
    userAccessToken: string,
    pageId: string,
  ) {
    if (typeof pageId !== 'string' || !pageId.trim()) {
      throw new BadRequestException('Sélectionnez une Page Facebook.');
    }

    const { appSecret, graphUrl } = this.getConfiguration();
    const { pages, facebookUserId } = await this.getPages(userAccessToken);
    await this.platformService.assertFacebookBinding(shopId, facebookUserId, pageId.trim());
    const page = pages.find((candidate) => candidate.id === pageId.trim());
    if (!page?.access_token) {
      throw new BadRequestException(
        'Cette Page Facebook n’est pas accessible avec le compte connecté.',
      );
    }

    try {
      const { data } = await axios.post<{ success?: boolean }>(
        `${graphUrl}/${encodeURIComponent(page.id)}/subscribed_apps`,
        undefined,
        {
          params: {
            access_token: page.access_token,
            subscribed_fields: 'messages,feed',
            appsecret_proof: this.createAppSecretProof(
              page.access_token,
              appSecret,
            ),
          },
        },
      );
      if (data.success !== true) {
        throw new Error('Facebook n’a pas confirmé l’abonnement.');
      }
    } catch {
      throw new BadGatewayException(
        'Facebook n’a pas pu abonner cette Page aux webhooks. Vérifiez les autorisations accordées.',
      );
    }

    if (page.instagram_business_account?.id) {
      try {
        const instagramId = page.instagram_business_account.id;
        const { data: instagramSubscription } = await axios.post<{ success?: boolean }>(
          `${graphUrl}/${encodeURIComponent(instagramId)}/subscribed_apps`,
          undefined,
          {
            params: {
              access_token: page.access_token,
              subscribed_fields: 'comments',
              appsecret_proof: this.createAppSecretProof(page.access_token, appSecret),
            },
          },
        );
        if (instagramSubscription.success !== true) {
          throw new Error('Instagram n’a pas confirmé l’abonnement aux commentaires.');
        }
      } catch {
        // La connexion Facebook reste possible ; le statut Instagram doit être vérifié
        // dans Meta si les webhooks Instagram ne sont pas reçus.
      }
    }

    return this.platformService.connectMeta(shopId, {
      facebookUserId,
      pageId: page.id,
      pageName: page.name,
      accessToken: page.access_token,
      instagramUserId: page.instagram_business_account?.id ?? null,
      instagramUsername: page.instagram_business_account?.username ?? null,
    });
  }

  private async getPages(userAccessToken: string) {
    if (
      typeof userAccessToken !== 'string' ||
      userAccessToken.trim().length < 20 ||
      userAccessToken.length > 4096
    ) {
      throw new BadRequestException('Jeton Facebook Login invalide.');
    }

    const { appId, appSecret, graphUrl } = this.getConfiguration();

    let longLivedToken: string;
    try {
      const { data } = await axios.get<FacebookTokenResponse>(
        `${graphUrl}/oauth/access_token`,
        {
          params: {
            grant_type: 'fb_exchange_token',
            client_id: appId,
            client_secret: appSecret,
            fb_exchange_token: userAccessToken.trim(),
          },
        },
      );
      if (typeof data.access_token !== 'string' || !data.access_token) {
        throw new Error('Facebook returned no access token.');
      }
      longLivedToken = data.access_token;
    } catch {
      throw new BadGatewayException(
        'Facebook Login n’a pas pu être vérifié. Reconnectez-vous et réessayez.',
      );
    }

    try {
      const { data: identity } = await axios.get<{ id?: string }>(`${graphUrl}/me`, {
        params: { fields: 'id', access_token: longLivedToken, appsecret_proof: this.createAppSecretProof(longLivedToken, appSecret) },
        timeout: 15000,
      });
      if (typeof identity.id !== 'string' || !/^\d+$/.test(identity.id)) {
        throw new Error('Facebook account identity unavailable.');
      }
      const { data } = await axios.get<FacebookPagesResponse>(
        `${graphUrl}/me/accounts`,
        {
          params: {
            fields: 'id,name,access_token,instagram_business_account{id,username}',
            access_token: longLivedToken,
            appsecret_proof: this.createAppSecretProof(
              longLivedToken,
              appSecret,
            ),
          },
        },
      );

      const pages = (data.data ?? [])
        .filter(
          (page): page is { id: string; name: string; access_token: string; instagram_business_account?: { id?: string; username?: string } } =>
            typeof page.id === 'string' &&
            typeof page.name === 'string' &&
            typeof page.access_token === 'string' &&
            Boolean(page.access_token),
        )
        .map((page) => ({
          id: page.id,
          name: page.name,
          access_token: page.access_token,
          instagram_business_account: page.instagram_business_account,
        }));
      return { pages, facebookUserId: identity.id };
    } catch {
      throw new BadGatewayException(
        'Impossible de récupérer vos Pages Facebook. Vérifiez que vous avez accordé les autorisations de gestion des Pages.',
      );
    }
  }

  private getConfiguration(): {
    appId: string;
    appSecret: string;
    graphUrl: string;
  } {
    const appId = this.configService.get<string>('META_APP_ID')?.trim();
    const appSecret = this.configService.get<string>('META_APP_SECRET')?.trim();
    const version =
      this.configService.get<string>('META_GRAPH_API_VERSION')?.trim() ||
      'v21.0';

    if (!appId || !appSecret) {
      throw new ServiceUnavailableException(
        'META_APP_ID et META_APP_SECRET doivent être configurés pour Facebook Login.',
      );
    }
    if (!/^v\d+\.\d+$/.test(version)) {
      throw new ServiceUnavailableException(
        'META_GRAPH_API_VERSION doit avoir le format vNN.N.',
      );
    }

    return {
      appId,
      appSecret,
      graphUrl: `https://graph.facebook.com/${version}`,
    };
  }

  private createAppSecretProof(accessToken: string, appSecret: string): string {
    return createHmac('sha256', appSecret).update(accessToken).digest('hex');
  }
}
