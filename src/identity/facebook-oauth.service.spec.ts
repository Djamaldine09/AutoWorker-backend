import { BadGatewayException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac } from 'node:crypto';
import axios from 'axios';
import { FacebookOAuthService } from './facebook-oauth.service';
import { PlatformService } from './platform.service';

describe('FacebookOAuthService', () => {
  const configService = new ConfigService({
    META_APP_ID: 'facebook-app-id',
    META_APP_SECRET: 'facebook-app-secret',
    META_GRAPH_API_VERSION: 'v21.0',
  });
  const platformService = {
    connectMeta: jest.fn(),
  };
  let service: FacebookOAuthService;
  let getSpy: jest.SpyInstance;
  let postSpy: jest.SpyInstance;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new FacebookOAuthService(
      configService,
      platformService as PlatformService,
    );
    getSpy = jest.spyOn(axios, 'get');
    postSpy = jest.spyOn(axios, 'post');
  });

  afterEach(() => {
    getSpy.mockRestore();
    postSpy.mockRestore();
  });

  it('returns page names and IDs without exposing page access tokens', async () => {
    getSpy
      .mockResolvedValueOnce({ data: { access_token: 'long-lived-user-token' } } as never)
      .mockResolvedValueOnce({
        data: {
          data: [
            {
              id: 'page-1',
              name: 'Boutique',
              access_token: 'page-access-token',
            },
          ],
        },
      } as never);

    await expect(service.listPages('short-lived-user-token-value')).resolves.toEqual([
      { id: 'page-1', name: 'Boutique' },
    ]);
  });

  it('subscribes the selected page before encrypting and storing its token', async () => {
    const expectedSettings = { meta: { connected: true, pageId: 'page-1' } };
    platformService.connectMeta.mockResolvedValue(expectedSettings);
    getSpy
      .mockResolvedValueOnce({ data: { access_token: 'long-lived-user-token' } } as never)
      .mockResolvedValueOnce({
        data: {
          data: [
            {
              id: 'page-1',
              name: 'Boutique',
              access_token: 'page-access-token',
            },
          ],
        },
      } as never);
    postSpy.mockResolvedValue({ data: { success: true } } as never);

    await expect(
      service.connectPage('shop-1', 'short-lived-user-token-value', 'page-1'),
    ).resolves.toEqual(expectedSettings);

    expect(postSpy).toHaveBeenCalledWith(
      'https://graph.facebook.com/v21.0/page-1/subscribed_apps',
      undefined,
      {
        params: {
          access_token: 'page-access-token',
          subscribed_fields: 'messages,feed',
          appsecret_proof: createHmac('sha256', 'facebook-app-secret')
            .update('page-access-token')
            .digest('hex'),
        },
      },
    );
    expect(platformService.connectMeta).toHaveBeenCalledWith('shop-1', {
      pageId: 'page-1',
      pageName: 'Boutique',
      accessToken: 'page-access-token',
    });
  });

  it('does not save a page when webhook subscription fails', async () => {
    getSpy
      .mockResolvedValueOnce({ data: { access_token: 'long-lived-user-token' } } as never)
      .mockResolvedValueOnce({
        data: {
          data: [
            {
              id: 'page-1',
              name: 'Boutique',
              access_token: 'page-access-token',
            },
          ],
        },
      } as never);
    postSpy.mockRejectedValue(new Error('Graph API error'));

    await expect(
      service.connectPage('shop-1', 'short-lived-user-token-value', 'page-1'),
    ).rejects.toBeInstanceOf(BadGatewayException);
    expect(platformService.connectMeta).not.toHaveBeenCalled();
  });
});
