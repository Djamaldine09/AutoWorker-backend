import { BadGatewayException, BadRequestException, Controller, Get, Post, Body, Query, Res, Logger, ServiceUnavailableException, UseGuards } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac } from 'node:crypto';
import axios from 'axios';
import type { Response } from 'express';
import { CurrentUser, Roles } from './auth.decorators';
import type { AuthenticatedUser } from './auth.decorators';
import { JwtAuthGuard, RolesGuard } from './auth.guard';
import { PlatformService } from './platform.service';

@Controller('shop/instagram')
export class InstagramOAuthController {
  private readonly logger = new Logger(InstagramOAuthController.name);
  constructor(private readonly config: ConfigService, private readonly platform: PlatformService) {}

  private settings() {
    const appId = this.config.get<string>('META_APP_ID')?.trim();
    const appSecret = this.config.get<string>('META_APP_SECRET')?.trim();
    const configId = this.config.get<string>('META_INSTAGRAM_CONFIG_ID')?.trim();
    const redirectUri = this.config.get<string>('META_INSTAGRAM_REDIRECT_URI')?.trim();
    const version = this.config.get<string>('META_GRAPH_API_VERSION')?.trim() || 'v21.0';
    const frontend = this.config.get<string>('FRONTEND_URL')?.trim();
    if (!appId || !appSecret || !configId || !redirectUri || !frontend || !/^v\d+\.\d+$/.test(version)) {
      throw new ServiceUnavailableException('La connexion Instagram n’est pas encore configurée.');
    }
    return { appId, appSecret, configId, redirectUri, version, frontend, graph: 'https://graph.facebook.com/' + version };
  }

  @Post('start')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('shop_owner')
  async start(@CurrentUser() user: AuthenticatedUser) {
    if (!user.shopId) throw new BadRequestException('Boutique introuvable.');
    const cfg = this.settings();
    const state = await this.platform.startInstagramOAuth(user.shopId, user.id);
    const url = new URL('https://www.facebook.com/' + cfg.version + '/dialog/oauth');
    url.search = new URLSearchParams({ client_id: cfg.appId, config_id: cfg.configId, redirect_uri: cfg.redirectUri, response_type: 'code', override_default_response_type: 'true', state }).toString();
    return { url: url.toString(), state };
  }

  @Get('callback')
  async callback(@Query('state') state: string, @Query('code') code: string, @Query('error') error: string, @Res() res: Response) {
    const cfg = this.settings();
    const target = new URL(cfg.frontend);
    target.searchParams.delete('instagram_state');
    target.searchParams.set('instagram_oauth', 'error');
    if (error) {
      target.searchParams.set('instagram_reason', 'provider_denied');
      this.logger.warn('Instagram OAuth callback: provider declined authorization');
    } else if (typeof state !== 'string' || !/^[a-f0-9]{64}$/.test(state) || typeof code !== 'string' || !code) {
      target.searchParams.set('instagram_reason', 'missing_parameters');
      this.logger.warn('Instagram OAuth callback: missing or invalid state/code');
    } else {
      try {
        await this.platform.storeInstagramOAuthCode(state, code);
        target.searchParams.set('instagram_oauth', 'success');
        target.searchParams.set('instagram_state', state);
        target.searchParams.delete('instagram_reason');
      } catch (err) {
        const reason = err instanceof BadRequestException ? 'expired_state' : 'server_error';
        target.searchParams.set('instagram_reason', reason);
        this.logger.warn('Instagram OAuth callback: ' + reason);
      }
    }
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    return res.redirect(303, target.toString());
  }

  @Post('complete')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('shop_owner')
  async complete(@CurrentUser() user: AuthenticatedUser, @Body() body: { state?: string }) {
    if (!user.shopId || typeof body?.state !== 'string') throw new BadRequestException('Autorisation Instagram invalide.');
    const cfg = this.settings();
    const code = await this.platform.consumeInstagramOAuthCode(user.shopId, user.id, body.state);
    let account: { id: string; username: string; accessToken: string };
    try {
      const { data: token } = await axios.get<{ access_token?: string }>(cfg.graph + '/oauth/access_token', {
        params: { client_id: cfg.appId, client_secret: cfg.appSecret, redirect_uri: cfg.redirectUri, code }, timeout: 20000,
      });
      if (!token.access_token) throw new Error('Token unavailable');
      const accessToken = token.access_token;
      const params = { access_token: accessToken, appsecret_proof: createHmac('sha256', cfg.appSecret).update(accessToken).digest('hex') };
      const { data } = await axios.get<{ data?: Array<{ id?: string; username?: string }>; paging?: { next?: string } }>(cfg.graph + '/me/assigned_instagram_accounts', {
        params: { ...params, fields: 'id,username', limit: 100 }, timeout: 20000,
      });
      const accounts = data.data ?? [];
      if (accounts.length !== 1 || data.paging?.next || !accounts[0].id || !accounts[0].username) {
        throw new BadRequestException('Autorisez exactement un compte Instagram professionnel, puis réessayez.');
      }
      account = { id: accounts[0].id, username: accounts[0].username, accessToken };
    } catch (error) {
      if (error instanceof BadRequestException) throw error;
      throw new BadGatewayException('Impossible de récupérer le compte Instagram autorisé. Vérifiez la configuration et les autorisations Meta.');
    }
    await this.platform.assertInstagramBinding(user.shopId, account.id);
    try {
      const { data } = await axios.post<{ success?: boolean }>(cfg.graph + '/' + encodeURIComponent(account.id) + '/subscribed_apps', undefined, {
        params: { subscribed_fields: 'comments,messages', access_token: account.accessToken, appsecret_proof: createHmac('sha256', cfg.appSecret).update(account.accessToken).digest('hex') }, timeout: 20000,
      });
      if (!data.success) throw new Error('Subscription failed');
    } catch {
      throw new BadGatewayException('Instagram n’a pas confirmé l’abonnement aux commentaires et messages. Vérifiez les autorisations Meta.');
    }
    return this.platform.connectInstagram(user.shopId, account);
  }
}
