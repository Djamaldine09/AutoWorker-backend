import {
  Body,
  Controller,
  Headers,
  Get,
  HttpCode,
  HttpStatus,
  Logger,
  Post,
  Query,
  Req,
  Res,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import type { RawBodyRequest } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, timingSafeEqual } from 'node:crypto';
import axios from 'axios';
import type { Request, Response } from 'express';
import { ConversationService } from '../conversations/conversations.service';
import { AiService } from '../ai/ai.service';
import { PlatformService } from '../identity/platform.service';
import { ProductService } from '../products/products.service';
import { MetaImportService } from '../meta-import/meta-import.service';
import { CommentsService } from '../comments/comments.service';
import { MetaDirectMessageDedupService } from './meta-direct-message-dedup.service';

interface MetaWebhookPayload {
  object?: string;
  entry?: Array<{
    id?: string;
    messaging?: Array<{
      sender?: { id?: string };
      message?: { mid?: string; text?: string; is_echo?: boolean; attachments?: Array<{ type?: string; payload?: { url?: string } }> };
    }>;
    changes?: Array<{
      field?: string;
      value?: {
        item?: string;
        verb?: string;
        comment_id?: string;
        id?: string;
        post_id?: string;
        message?: string;
        text?: string;
        from?: { id?: string; name?: string; username?: string };
        media?: { id?: string };
      };
    }>;
  }>;
}

@Controller('webhook/meta')
export class WebhookController {
  private readonly logger = new Logger(WebhookController.name);

  constructor(
    private readonly configService: ConfigService,
    private readonly aiService: AiService,
    private readonly productService: ProductService,
    private readonly platformService: PlatformService,
    private readonly metaImportService: MetaImportService,
    private readonly commentsService: CommentsService,
    private readonly dmDedup: MetaDirectMessageDedupService,
    private readonly conversations: ConversationService,
  ) {}

  @Get()
  verifyWebhook(
    @Query('hub.mode') mode: string,
    @Query('hub.verify_token') token: string,
    @Query('hub.challenge') challenge: string,
    @Res() res: Response,
  ) {
    const expectedToken = this.configService.get<string>('META_VERIFY_TOKEN');

    if (mode === 'subscribe' && token === expectedToken) {
      return res.status(HttpStatus.OK).send(challenge);
    }

    return res.status(HttpStatus.FORBIDDEN).send('Token de vérification invalide');
  }

  @Post()
  @HttpCode(HttpStatus.OK)
  async handleWebhook(
    @Req() request: RawBodyRequest<Request>,
    @Headers('x-hub-signature-256') signature: string | undefined,
    @Body() payload: MetaWebhookPayload,
  ) {
    this.verifySignature(request.rawBody, signature);

    if (payload.object !== 'page' && payload.object !== 'instagram') {
      return { status: 'ignored' };
    }

    const entries = payload.entry ?? [];

    for (const entry of entries) {
      const pageId = entry.id;
      if (!pageId) continue;

      const eventPlatform = payload.object === 'instagram' ? 'instagram' : 'facebook';
      const shop = await this.platformService.findShopByMetaPageId(pageId, eventPlatform);
      const accessToken = await this.platformService.getMetaAccessToken(pageId, eventPlatform);
      if (!shop || !accessToken) {
        this.logger.warn(`Webhook reçu pour une page Meta non connectée (${pageId}).`);
        continue;
      }

      const shopId = String(shop._id);
      let processingFailed = false;
      await this.platformService.recordWebhook(shopId, 'received');

      // Facebook feed changes trigger a fresh, deduplicated publication sync.
      if (
        payload.object === 'page' &&
        (entry.changes ?? []).some((change) => change.field === 'feed')
      ) {
        try {
          await this.metaImportService.syncRecentFacebookPage(shopId, pageId, accessToken);
        } catch (error) {
          processingFailed = true;
          this.logger.error(`Erreur synchronisation des publications Facebook (${pageId})`, error);
        }
      }

      // 1. Messages directs (Messenger / Instagram DM)
      for (const event of entry.messaging ?? []) {
        const senderId = event.sender?.id;
        const text = event.message?.text;
        const isEcho = event.message?.is_echo;

        const image = event.message?.attachments?.find(attachment => attachment.type === 'image' && typeof attachment.payload?.url === 'string');
        const imageUrl = image?.payload?.url;
        if (!senderId || senderId === pageId || (!text && !imageUrl) || isEcho) continue;
        const mid = event.message?.mid;
        if (typeof mid !== 'string' || !mid.trim()) {
          this.logger.warn(`DM Meta ignoré : identifiant de message absent (${eventPlatform}).`);
          continue;
        }
        // Claim before touching conversation history, AI, orders or Graph API.
        // A database failure propagates so Meta can retry the webhook.
        const receiptId = await this.dmDedup.claim(eventPlatform, pageId, mid);
        if (!receiptId) {
          this.logger.debug(`DM Meta déjà reçu : ${eventPlatform}.`);
          continue;
        }
        let receiptState: 'processed' | 'failed' = 'failed';

        try {
          try {
            await this.conversations.refreshCustomerProfile(shopId, senderId, eventPlatform, async () => {
              const graph = this.getGraphUrl();
              const base = eventPlatform === 'instagram' && (await this.platformService.getShopSettings(shopId)).meta.instagramIndependent
                ? graph.replace('graph.facebook.com', 'graph.instagram.com') : graph;
              const { data } = await axios.get<{ first_name?: string; last_name?: string; name?: string; username?: string; profile_pic?: string }>(
                base + '/' + encodeURIComponent(senderId),
                { params: { fields: eventPlatform === 'instagram' ? 'name,username,profile_pic' : 'first_name,last_name,profile_pic' }, headers: { Authorization: 'Bearer ' + accessToken }, timeout: 3000, maxRedirects: 0 },
              );
              const name = (data.name || [data.first_name, data.last_name].filter(Boolean).join(' ') || data.username || '').trim().slice(0, 150);
              let picture: string | null = null;
              if (typeof data.profile_pic === 'string' && data.profile_pic.length <= 4096) {
                try {
                  const url = new URL(data.profile_pic);
                  if (url.protocol === 'https:' && !url.username && !url.password && /(^|\.)(fbcdn\.net|fbsbx\.com|cdninstagram\.com|facebook\.com|instagram\.com)$/i.test(url.hostname) && !url.searchParams.has('access_token')) picture = url.href;
                } catch { /* Invalid profile image: keep default avatar. */ }
              }
              return { name: name || null, picture };
            });
          } catch (error) {
            // Never log tokens, request URLs, raw responses or customer details.
            if (axios.isAxiosError(error)) {
              const graphError = error.response?.data?.error;
              const code = typeof graphError?.code === 'number' ? graphError.code : 'unknown';
              const subcode = typeof graphError?.error_subcode === 'number' ? graphError.error_subcode : 'unknown';
              this.logger.warn(`Meta profile unavailable (${eventPlatform}): HTTP ${error.response?.status ?? 'network'}, code ${code}, subcode ${subcode}`);
            } else {
              this.logger.warn(`Meta profile enrichment failed (${eventPlatform}); DM processing continues.`);
            }
          }
          const reply = imageUrl ? await this.aiService.handlePaymentImage({
            shopId, senderId, imageUrl, caption: text,
            messageId: `${eventPlatform}:${pageId}:${mid}`,
          }) : await this.aiService.generateCustomerReply({
            shopId,
            senderId,
            userMessage: text ?? '',
            channel: 'direct_message',
            paymentChannel: eventPlatform,
            paymentPageId: pageId,
          });
          if (reply.trim()) {
            await this.sendDirectMessage(senderId, reply, accessToken, payload.object === 'instagram' ? pageId : undefined);
          }
          receiptState = 'processed';
        } catch (error) {
          processingFailed = true;
          this.logger.error(`Erreur traitement DM (${senderId})`, error);
        } finally {
          // Do not replay uncertain AI/order/send side effects after an error.
          // The receipt stays unique even if the status write itself fails.
          try {
            await this.dmDedup.finish(receiptId, receiptState);
          } catch (error) {
            processingFailed = true;
            this.logger.error('Impossible de finaliser le reçu DM Meta', error);
          }
        }
      }

      // 2. Commentaires sous une publication
      for (const change of entry.changes ?? []) {
        const value = change.value;
        if (
          !(
            change.field === 'comments' ||
            (change.field === 'feed' && value?.item === 'comment')
          ) ||
          (payload.object !== 'instagram' && value?.verb !== 'add') ||
          !(value?.comment_id || value?.id) ||
          !(value?.message || value?.text)
        ) {
          continue;
        }

        // Ignore les commentaires publiés par la page elle-même
        if (value.from?.id === pageId) continue;

        try {
          const commentId = value.comment_id ?? value.id!;
          const commentText = (value.message ?? value.text ?? '').trim();
          if (!commentText) continue;
          const commentPostId = value.post_id ?? value.media?.id ?? null;
          const platform = payload.object === 'instagram' ? 'instagram' : 'facebook';
          const storedComment = await this.commentsService.upsertIncoming({
            shopId,
            platform,
            commentId,
            postId: commentPostId,
            commenterId: value.from?.id ?? null,
            commenterName: value.from?.name ?? value.from?.username ?? 'Client',
            message: commentText,
          });
          // Meta peut renvoyer plusieurs fois le même événement : ne pas répondre deux fois.
          if (storedComment.status === 'responded') continue;
          const linkedProduct = commentPostId
            ? await this.productService.findByLinkedPostId(shopId, commentPostId)
            : null;

          const reply = await this.aiService.generateCustomerReply({
            shopId,
            senderId: value.from?.id ?? commentId,
            userMessage: commentText,
            channel: 'comment',
            contextProductHint: linkedProduct
              ? `${linkedProduct.name} (Prix: ${linkedProduct.price}, Stock: ${linkedProduct.stockQuantity})`
              : undefined,
          });

          if (reply.trim()) {
            await this.replyToComment(commentId, reply, accessToken, platform);
            await this.commentsService.markResponded(shopId, commentId, reply);
          } else {
            await this.commentsService.markFailed(shopId, commentId, 'Aucune réponse générée par l’assistant IA.');
          }
        } catch (error) {
          processingFailed = true;
          const commentId = value.comment_id ?? value.id;
          if (commentId) {
            await this.commentsService.markFailed(shopId, commentId, error instanceof Error ? error.message : 'Erreur inconnue');
          }
          this.logger.error(`Erreur traitement commentaire (${value.comment_id ?? value.id})`, error);
        }
      }

      await this.platformService.recordWebhook(
        shopId,
        processingFailed ? 'processed_with_errors' : 'processed',
      );
    }

    return { status: 'received' };
  }

  private verifySignature(
    rawBody: Buffer | undefined,
    signature: string | undefined,
  ): void {
    const appSecret = this.configService.get<string>('META_APP_SECRET');
    if (!appSecret) {
      throw new ServiceUnavailableException(
        'META_APP_SECRET est requis pour vérifier les webhooks Meta.',
      );
    }

    if (!rawBody || !signature) {
      throw new UnauthorizedException('Signature Meta ou corps brut manquant.');
    }

    const match = /^sha256=([a-f\d]{64})$/i.exec(signature);
    if (!match) {
      throw new UnauthorizedException('Signature Meta invalide.');
    }

    const expected = createHmac('sha256', appSecret).update(rawBody).digest();
    const received = Buffer.from(match[1], 'hex');
    if (!timingSafeEqual(expected, received)) {
      throw new UnauthorizedException('Signature Meta invalide.');
    }
  }

  private async sendDirectMessage(
    recipientId: string,
    text: string,
    accessToken: string,
    instagramAccountId?: string,
  ): Promise<void> {
    const endpoint = instagramAccountId
      ? `${this.getGraphUrl()}/${encodeURIComponent(instagramAccountId)}/messages`
      : `${this.getGraphUrl()}/me/messages`;
    await axios.post(
      endpoint,
      {
        recipient: { id: recipientId },
        message: { text },
      },
      {
        params: this.getMetaAuthParams(accessToken),
      },
    );
  }

  private async replyToComment(
    commentId: string,
    message: string,
    accessToken: string,
    platform: 'facebook' | 'instagram' = 'facebook',
  ): Promise<void> {
    const replyEdge = platform === 'instagram' ? 'replies' : 'comments';
    await axios.post(
      `${this.getGraphUrl()}/${commentId}/${replyEdge}`,
      { message },
      {
        params: this.getMetaAuthParams(accessToken),
      },
    );
  }

  private getMetaAuthParams(accessToken: string): {
    access_token: string;
    appsecret_proof: string;
  } {
    const appSecret = this.configService.get<string>('META_APP_SECRET')?.trim();
    if (!appSecret) {
      throw new ServiceUnavailableException(
        'META_APP_SECRET est requis pour appeler l’API Graph Meta.',
      );
    }
    return {
      access_token: accessToken,
      appsecret_proof: createHmac('sha256', appSecret)
        .update(accessToken)
        .digest('hex'),
    };
  }

  private getGraphUrl(): string {
    const version =
      this.configService.get<string>('META_GRAPH_API_VERSION')?.trim() ||
      'v21.0';
    if (!/^v\d+\.\d+$/.test(version)) {
      throw new ServiceUnavailableException(
        'META_GRAPH_API_VERSION doit avoir le format vNN.N.',
      );
    }
    return `https://graph.facebook.com/${version}`;
  }
}