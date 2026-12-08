import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { GoogleGenAI } from '@google/genai';
import axios from 'axios';
import { createHmac } from 'node:crypto';
import type { Model } from 'mongoose';
import { PlatformService } from '../identity/platform.service';
import { ProductService } from '../products/products.service';
import { AiService } from '../ai/ai.service';
import { CommentsService } from '../comments/comments.service';
import { MetaPublication } from './meta-publication.schema';

interface FacebookPostsResponse {
  data?: FacebookPost[];
  paging?: { cursors?: { after?: string } };
}

interface InstagramMediaResponse {
  data?: InstagramMedia[];
  paging?: { cursors?: { after?: string } };
}

interface FacebookPost {
  id?: string;
  message?: string;
  permalink_url?: string;
  created_time?: string;
  full_picture?: string;
}

interface InstagramMedia {
  id?: string;
  caption?: string;
  media_url?: string;
  permalink?: string;
  timestamp?: string;
}

interface ProductExtraction {
  isProduct: boolean;
  name: string | null;
  price: number | null;
  currency: 'EUR' | 'MGA' | 'OTHER' | null;
  description: string | null;
  confidence: number;
}

@Injectable()
export class MetaImportService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(MetaImportService.name);
  private readonly ai: GoogleGenAI | null;
  private poller: NodeJS.Timeout | null = null;
  private syncing = false;

  private readonly syncStates = new Map<string, { state: 'syncing' | 'synced' | 'error'; lastSuccessAt: string | null }>();
  private readonly activeSyncs = new Map<string, Promise<unknown>>();

  async getSyncStatus(shopId: string) {
    const connection = await this.platformService.getMetaConnectionForShop(shopId);
    if (!connection) return { state: 'disconnected', lastSuccessAt: null };
    return this.syncStates.get(shopId) ?? { state: 'waiting', lastSuccessAt: null };
  }

  private async trackedSync<T>(shopId: string, work: () => Promise<T>): Promise<T> {
    const active = this.activeSyncs.get(shopId);
    if (active) {
      await active.catch(() => undefined);
      return this.trackedSync(shopId, work);
    }
    const lastSuccessAt = this.syncStates.get(shopId)?.lastSuccessAt ?? null;
    this.syncStates.set(shopId, { state: 'syncing', lastSuccessAt });
    const task = Promise.resolve().then(work);
    this.activeSyncs.set(shopId, task);
    try {
      const result = await task;
      this.syncStates.set(shopId, { state: 'synced', lastSuccessAt: new Date().toISOString() });
      return result;
    } catch (error) {
      this.syncStates.set(shopId, { state: 'error', lastSuccessAt });
      throw error;
    } finally {
      this.activeSyncs.delete(shopId);
    }
  }

  constructor(
    private readonly configService: ConfigService,
    private readonly commentsService: CommentsService,
    private readonly platformService: PlatformService,
    private readonly productService: ProductService,
    private readonly aiService: AiService,
    @InjectModel(MetaPublication.name)
    private readonly publicationModel: Model<MetaPublication>,
  ) {
    const apiKey = this.configService.get<string>('GEMINI_API_KEY')?.trim();
    this.ai = apiKey ? new GoogleGenAI({ apiKey }) : null;
  }

  onModuleInit(): void {
    // Facebook publications are event-driven through the Page feed webhook.
    // Instagram has no generic new-publication webhook, so check its latest media every minute.
    void this.syncAllConnectedShops();
    this.poller = setInterval(() => {
      void this.syncAllConnectedShops();
    }, 60 * 1000);
    this.poller.unref?.();
  }

  onModuleDestroy(): void {
    if (this.poller) clearInterval(this.poller);
  }

  async syncShop(shopId: string) {
    return this.trackedSync(shopId, () => this.syncShopInternal(shopId));
  }

  private async syncShopInternal(shopId: string) {
    const connection = await this.platformService.getMetaConnectionForShop(shopId);
    if (!connection) {
      return { connected: false, facebookImported: 0, instagramImported: 0, instagramLinked: false };
    }

    const result = {
      connected: true,
      facebookImported: 0,
      instagramImported: 0,
      instagramLinked: Boolean(connection.instagramUserId),
      facebookCommentsImported: 0,
      instagramCommentsImported: 0,
    };

    if (connection.pageId && connection.accessToken) {
      result.facebookImported = await this.syncFacebookPage(shopId, connection.pageId, connection.accessToken);
      result.facebookCommentsImported = await this.syncFacebookComments(shopId, connection.pageId, connection.accessToken);
    }
    if (connection.instagramUserId && connection.instagramAccessToken) {
      result.instagramImported = await this.syncInstagramAccount(shopId, connection.instagramUserId, connection.instagramAccessToken);
      result.instagramCommentsImported = await this.syncInstagramComments(shopId, connection.instagramUserId, connection.instagramAccessToken);
    }
    await this.processPendingComments(shopId, connection.accessToken, connection.instagramAccessToken);

    return result;
  }

  private async processPendingComments(shopId: string, facebookToken: string | null, instagramToken: string | null): Promise<void> {
    const pending = await this.commentsService.findPendingByShop(shopId, 100);
    for (const comment of pending) {
      const accessToken = comment.platform === 'instagram' ? instagramToken : facebookToken;
      if (!accessToken) continue;
      try {
        const linkedProduct = comment.postId
          ? await this.productService.findByLinkedPostId(shopId, comment.postId)
          : null;
        const reply = await this.aiService.generateCustomerReply({
          shopId,
          senderId: comment.commenterId || comment.commentId,
          userMessage: comment.message,
          channel: 'comment',
          contextProductHint: linkedProduct
            ? `${linkedProduct.name} (Prix: ${linkedProduct.price}, Stock: ${linkedProduct.stockQuantity})`
            : undefined,
        });
        if (!reply.trim()) {
          await this.commentsService.markFailed(shopId, comment.commentId, 'Aucune réponse générée par l’assistant IA.');
          continue;
        }
        const replyEdge = comment.platform === 'instagram' ? 'replies' : 'comments';
        await axios.post(
          `${this.getGraphUrl()}/${encodeURIComponent(comment.commentId)}/${replyEdge}`,
          { message: reply },
          { params: this.authParams(accessToken), timeout: 20000 },
        );
        await this.commentsService.markResponded(shopId, comment.commentId, reply);
      } catch (error) {
        await this.commentsService.markFailed(shopId, comment.commentId, this.errorMessage(error));
        this.logger.error(`Réponse automatique impossible pour le commentaire ${comment.commentId}: ${this.errorMessage(error)}`);
      }
    }
  }

  /**
   * Lightweight background sync: only inspect the newest publications.
   * Historical import remains available through syncFacebookPage/syncInstagramAccount.
   */
  async syncRecentFacebookPage(shopId: string, pageId: string, accessToken: string): Promise<number> {
    return this.trackedSync(shopId, () => this.importRecentFacebookPage(shopId, pageId, accessToken));
  }

  private async importRecentFacebookPage(shopId: string, pageId: string, accessToken: string): Promise<number> {
    const { data } = await axios.get<FacebookPostsResponse>(
      `${this.getGraphUrl()}/${encodeURIComponent(pageId)}/published_posts`,
      {
        params: {
          fields: 'id,message,permalink_url,created_time,full_picture',
          limit: 25,
          ...this.authParams(accessToken),
        },
        timeout: 20000,
      },
    );

    let imported = 0;
    for (const post of data.data ?? []) {
      if (!post.id) continue;
      const created = await this.savePublication({
        shopId,
        platform: 'facebook',
        sourcePostId: post.id,
        caption: post.message ?? '',
        mediaUrl: post.full_picture ?? null,
        permalink: post.permalink_url ?? null,
        publishedAt: post.created_time ? new Date(post.created_time) : null,
      });
      if (created) imported += 1;
    }
    return imported;
  }

  private async syncRecentInstagramAccount(
    shopId: string,
    instagramUserId: string,
    accessToken: string,
  ): Promise<number> {
    const { data } = await axios.get<InstagramMediaResponse>(
      `${this.getGraphUrl()}/${encodeURIComponent(instagramUserId)}/media`,
      {
        params: {
          fields: 'id,caption,media_type,media_url,permalink,timestamp',
          limit: 25,
          ...this.authParams(accessToken),
        },
        timeout: 20000,
      },
    );

    let imported = 0;
    for (const media of data.data ?? []) {
      if (!media.id) continue;
      const created = await this.savePublication({
        shopId,
        platform: 'instagram',
        sourcePostId: media.id,
        caption: media.caption ?? '',
        mediaUrl: media.media_url ?? null,
        permalink: media.permalink ?? null,
        publishedAt: media.timestamp ? new Date(media.timestamp) : null,
      });
      if (created) imported += 1;
    }
    return imported;
  }

  async syncFacebookPage(shopId: string, pageId: string, accessToken: string): Promise<number> {
    const url = `${this.getGraphUrl()}/${encodeURIComponent(pageId)}/published_posts`;
    let after: string | undefined;
    let imported = 0;

    // Bound the first import to 10 pages (up to 1,000 posts) to protect API quotas.
    for (let pageNumber = 0; pageNumber < 10; pageNumber += 1) {
      const { data } = await axios.get<FacebookPostsResponse>(url, {
        params: {
          fields: 'id,message,permalink_url,created_time,full_picture',
          limit: 100,
          after,
          ...this.authParams(accessToken),
        },
        timeout: 20000,
      });

      for (const post of data.data ?? []) {
        if (!post.id) continue;
        const created = await this.savePublication({
          shopId,
          platform: 'facebook',
          sourcePostId: post.id,
          caption: post.message ?? '',
          mediaUrl: post.full_picture ?? null,
          permalink: post.permalink_url ?? null,
          publishedAt: post.created_time ? new Date(post.created_time) : null,
        });
        if (created) imported += 1;
      }

      const nextAfter = data.paging?.cursors?.after;
      if (!nextAfter || nextAfter === after || (data.data?.length ?? 0) < 100) break;
      after = nextAfter;
    }
    return imported;
  }

  async syncInstagramAccount(shopId: string, instagramUserId: string, accessToken: string): Promise<number> {
    const url = `${this.getGraphUrl()}/${encodeURIComponent(instagramUserId)}/media`;
    let after: string | undefined;
    let imported = 0;

    for (let pageNumber = 0; pageNumber < 10; pageNumber += 1) {
      const { data } = await axios.get<InstagramMediaResponse>(url, {
        params: {
          fields: 'id,caption,media_type,media_url,permalink,timestamp',
          limit: 100,
          after,
          ...this.authParams(accessToken),
        },
        timeout: 20000,
      });

      for (const media of data.data ?? []) {
        if (!media.id) continue;
        const created = await this.savePublication({
          shopId,
          platform: 'instagram',
          sourcePostId: media.id,
          caption: media.caption ?? '',
          mediaUrl: media.media_url ?? null,
          permalink: media.permalink ?? null,
          publishedAt: media.timestamp ? new Date(media.timestamp) : null,
        });
        if (created) imported += 1;
      }

      const nextAfter = data.paging?.cursors?.after;
      if (!nextAfter || nextAfter === after || (data.data?.length ?? 0) < 100) break;
      after = nextAfter;
    }
    return imported;
  }

  async syncFacebookComments(shopId: string, pageId: string, accessToken: string): Promise<number> {
    const postsUrl = `${this.getGraphUrl()}/${encodeURIComponent(pageId)}/published_posts`;
    let after: string | undefined;
    let imported = 0;
    for (let page = 0; page < 5; page += 1) {
      const { data } = await axios.get<FacebookPostsResponse>(postsUrl, {
        params: { fields: 'id', limit: 50, after, ...this.authParams(accessToken) }, timeout: 20000,
      });
      for (const post of data.data ?? []) {
        if (!post.id) continue;
        let commentAfter: string | undefined;
        for (let commentPage = 0; commentPage < 5; commentPage += 1) {
          const { data: comments } = await axios.get<{ data?: Array<{ id?: string; message?: string; from?: { id?: string; name?: string }; created_time?: string }>; paging?: { cursors?: { after?: string } } }>(
            `${this.getGraphUrl()}/${encodeURIComponent(post.id)}/comments`,
            { params: { fields: 'id,message,from,created_time', limit: 100, after: commentAfter, ...this.authParams(accessToken) }, timeout: 20000 },
          );
          for (const comment of comments.data ?? []) {
            if (!comment.id || !comment.message?.trim() || comment.from?.id === pageId) continue;
            await this.commentsService.upsertIncoming({
              shopId, platform: 'facebook', commentId: comment.id, postId: post.id,
              commenterId: comment.from?.id ?? null, commenterName: comment.from?.name ?? 'Client',
              message: comment.message,
            });
            imported += 1;
          }
          const next = comments.paging?.cursors?.after;
          if (!next || next === commentAfter || (comments.data?.length ?? 0) < 100) break;
          commentAfter = next;
        }
      }
      const next = data.paging?.cursors?.after;
      if (!next || next === after || (data.data?.length ?? 0) < 50) break;
      after = next;
    }
    return imported;
  }

  async syncInstagramComments(shopId: string, instagramUserId: string, accessToken: string): Promise<number> {
    const mediaUrl = `${this.getGraphUrl()}/${encodeURIComponent(instagramUserId)}/media`;
    let after: string | undefined;
    let imported = 0;
    for (let page = 0; page < 5; page += 1) {
      const { data } = await axios.get<InstagramMediaResponse>(mediaUrl, {
        params: { fields: 'id', limit: 50, after, ...this.authParams(accessToken) }, timeout: 20000,
      });
      for (const media of data.data ?? []) {
        if (!media.id) continue;
        let commentAfter: string | undefined;
        for (let commentPage = 0; commentPage < 5; commentPage += 1) {
          const { data: comments } = await axios.get<{ data?: Array<{ id?: string; text?: string; username?: string; timestamp?: string; from?: { id?: string; username?: string } }>; paging?: { cursors?: { after?: string } } }>(
            `${this.getGraphUrl()}/${encodeURIComponent(media.id)}/comments`,
            { params: { fields: 'id,text,username,timestamp,from', limit: 100, after: commentAfter, ...this.authParams(accessToken) }, timeout: 20000 },
          );
          for (const comment of comments.data ?? []) {
            if (!comment.id || !comment.text?.trim() || comment.from?.id === instagramUserId) continue;
            await this.commentsService.upsertIncoming({
              shopId, platform: 'instagram', commentId: comment.id, postId: media.id,
              commenterId: comment.from?.id ?? null, commenterName: comment.from?.username ?? comment.username ?? 'Client', message: comment.text,
            });
            imported += 1;
          }
          const next = comments.paging?.cursors?.after;
          if (!next || next === commentAfter || (comments.data?.length ?? 0) < 100) break;
          commentAfter = next;
        }
      }
      const next = data.paging?.cursors?.after;
      if (!next || next === after || (data.data?.length ?? 0) < 50) break;
      after = next;
    }
    return imported;
  }

  async listRecent(shopId: string) {
    return this.publicationModel
      .find({ shopId })
      .sort({ publishedAt: -1, createdAt: -1 })
      .limit(100)
      .select('-__v')
      .lean()
      .exec();
  }

  private async syncAllConnectedShops(): Promise<void> {
    if (this.syncing) return;
    this.syncing = true;
    try {
      const connections = await this.platformService.listMetaConnectionsForSync();
      for (const connection of connections) {
        try {
          // Keep background requests small: comments are handled by their webhooks
          // and the manual full sync remains available for initial/history recovery.
          if (this.activeSyncs.has(connection.shopId)) continue;
          await this.trackedSync(connection.shopId, async () => {
            if (connection.pageId && connection.accessToken) {
              await this.importRecentFacebookPage(connection.shopId, connection.pageId, connection.accessToken);
            }
            if (connection.instagramUserId && connection.instagramAccessToken) {
              await this.syncRecentInstagramAccount(connection.shopId, connection.instagramUserId, connection.instagramAccessToken);
            }
          });
        } catch (error) {
          this.logger.warn(
            `Synchronisation automatique Meta échouée pour la boutique ${connection.shopId}: ${this.errorMessage(error)}`,
          );
        }
      }
    } catch {
      this.logger.warn('Synchronisation automatique Meta indisponible.');
    } finally {
      this.syncing = false;
    }
  }

  private async savePublication(input: {
    shopId: string;
    platform: 'facebook' | 'instagram';
    sourcePostId: string;
    caption: string;
    mediaUrl: string | null;
    permalink: string | null;
    publishedAt: Date | null;
  }): Promise<boolean> {
    const publicationFilter = {
      shopId: input.shopId,
      platform: input.platform,
      sourcePostId: input.sourcePostId,
    };
    const existing = await this.publicationModel.findOne(publicationFilter).select('_id').lean().exec();

    // Check for an existing publication before calling Gemini: the one-minute
    // poller must never re-analyse the same source post.
    if (existing) return false;

    const extraction = await this.extractProduct(input.caption);
    const extractedFields = {
      ...input,
      isProductCandidate: extraction.isProduct,
      extractedName: extraction.name,
      extractedPrice: extraction.price,
      extractedCurrency: extraction.currency,
      extractedDescription: extraction.description,
      extractionConfidence: extraction.confidence,
      status: extraction.isProduct ? 'pending_review' : 'ignored',
    };

    const result = await this.publicationModel.updateOne(
      publicationFilter,
      { $setOnInsert: extractedFields },
      { upsert: true },
    );
    if (result.upsertedCount !== 1) return false;

    // Only auto-create a catalogue item when a name and an explicit EUR or MGA price are
    // supported by strong evidence. Stock remains zero until the shop confirms it.
    if (
      extraction.isProduct &&
      extraction.name &&
      extraction.price !== null &&
      (extraction.currency === 'EUR' || extraction.currency === 'MGA') &&
      extraction.confidence >= 0.85
    ) {
      try {
        await this.productService.create({
          shopId: input.shopId,
          name: extraction.name,
          price: extraction.price,
          currency: extraction.currency,
          stockQuantity: 0,
          linkedPostIds: [input.sourcePostId],
        });
        await this.publicationModel.updateOne(
          { shopId: input.shopId, platform: input.platform, sourcePostId: input.sourcePostId },
          { $set: { status: 'imported' } },
        );
      } catch (error) {
        this.logger.warn(`Produit détecté mais non ajouté au catalogue: ${this.errorMessage(error)}`);
      }
    }

    return true;
  }

  private async extractProduct(caption: string): Promise<ProductExtraction> {
    const empty: ProductExtraction = {
      isProduct: false,
      name: null,
      price: null,
      currency: null,
      description: null,
      confidence: 0,
    };
    if (!caption.trim()) return empty;

    // Deterministic fallback for clear sale posts. It recognizes common French sale
    // wording and explicit EUR or MGA prices even when the AI response is incomplete.
    const explicitCurrencySale = this.extractExplicitCurrencySale(caption);
    if (!this.ai) return explicitCurrencySale ?? empty;

    try {
      const response = await this.ai.models.generateContent({
        model: 'gemini-3.5-flash-lite',
        contents: [
          'Analyse uniquement le texte de cette publication commerciale. Réponds en JSON strict avec les clés isProduct (boolean), name (string|null), price (number|null), currency (EUR|MGA|OTHER|null), description (string|null), confidence (number entre 0 et 1). Détecte la devise uniquement si elle est explicitement écrite (€ ou EUR, Ar ou MGA ou ariary) ; sinon currency=null. Ne déduis jamais un prix absent. Si le texte ne présente pas clairement un article ou service vendu, isProduct=false. Texte :',
          caption.slice(0, 5000),
        ].join('\n'),
        config: { temperature: 0.1, responseMimeType: 'application/json' },
      });
      const parsed = JSON.parse(response.text ?? '{}') as Partial<ProductExtraction>;
      const price = typeof parsed.price === 'number' && Number.isFinite(parsed.price) && parsed.price >= 0
        ? parsed.price
        : null;
      const currency = parsed.currency === 'EUR' || parsed.currency === 'MGA' || parsed.currency === 'OTHER' ? parsed.currency : null;
      const isProduct = parsed.isProduct === true && typeof parsed.name === 'string' && Boolean(parsed.name.trim());
      const aiExtraction: ProductExtraction = {
        isProduct,
        name: isProduct ? parsed.name!.trim().slice(0, 120) : null,
        price,
        currency,
        description: typeof parsed.description === 'string' ? parsed.description.slice(0, 1000) : null,
        confidence: typeof parsed.confidence === 'number'
          ? Math.min(1, Math.max(0, parsed.confidence))
          : 0,
      };

      if (explicitCurrencySale) {
        return {
          ...aiExtraction,
          isProduct: true,
          name: explicitCurrencySale.name,
          price: explicitCurrencySale.price,
          currency: explicitCurrencySale.currency,
          description: aiExtraction.description ?? caption.slice(0, 1000),
          confidence: Math.max(aiExtraction.confidence, explicitCurrencySale.confidence),
        };
      }
      return aiExtraction;
    } catch (error) {
      this.logger.warn(`Extraction Gemini ignorée: ${this.errorMessage(error)}`);
      return explicitCurrencySale ?? empty;
    }
  }

  private extractExplicitCurrencySale(caption: string): ProductExtraction | null {
    const salePattern = /(?:à\s*vendre|a\s*vendre|mise?\s+en\s+vente|en\s+vente|for\s+sale)/i;
    if (!salePattern.test(caption)) return null;

    const priceMatch = caption.match(/(?:((?:EUR|MGA|Ar|ariary|€))\s*([0-9][0-9 \u00a0\u202f.,]*)|([0-9][0-9 \u00a0\u202f.,]*)\s*(EUR|MGA|ariary|Ar|€)(?![\p{L}]))/iu);
    if (!priceMatch) return null;

    const currency = /^(?:€|EUR)$/i.test(priceMatch[1] ?? priceMatch[4] ?? '') ? 'EUR' : 'MGA';
    const rawPrice = (priceMatch[2] ?? priceMatch[3] ?? '').replace(/\s/g, '');
    let normalizedPrice = rawPrice;
    if (rawPrice.includes(',') && rawPrice.includes('.')) {
      normalizedPrice = rawPrice.lastIndexOf(',') > rawPrice.lastIndexOf('.')
        ? rawPrice.replace(/\./g, '').replace(',', '.')
        : rawPrice.replace(/,/g, '');
    } else if (/[,.]/.test(rawPrice)) {
      const separator = rawPrice.includes(',') ? ',' : '.';
      const parts = rawPrice.split(separator);
      normalizedPrice = parts[parts.length - 1].length === 3
        ? parts.join('')
        : rawPrice.replace(separator, '.');
    }
    const price = Number(normalizedPrice);
    if (!Number.isFinite(price) || price <= 0) return null;

    const lines = caption.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    const saleLine = lines.find((line) => salePattern.test(line)) ?? '';
    const saleMatch = saleLine.match(/(?:à\s*vendre|a\s*vendre|mise?\s+en\s+vente|en\s+vente|for\s+sale)\s*[:：–—-]?\s*(.*)/i);
    const cleanName = (saleMatch?.[1] ?? '')
      .replace(/\p{Extended_Pictographic}/gu, '')
      .replace(/[^\p{L}\p{N} .'-]/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const name = cleanName || lines.find((line) => /[\p{L}]{3}/u.test(line) && !salePattern.test(line))?.slice(0, 120).trim();
    if (!name) return null;

    return {
      isProduct: true,
      name: name.slice(0, 120),
      price,
      currency,
      description: caption.slice(0, 1000),
      confidence: 0.92,
    };
  }

  private authParams(accessToken: string) {
    const appSecret = this.configService.get<string>('META_APP_SECRET')?.trim();
    if (!appSecret) throw new Error('META_APP_SECRET est requis.');
    return {
      access_token: accessToken,
      appsecret_proof: createHmac('sha256', appSecret).update(accessToken).digest('hex'),
    };
  }

  private getGraphUrl(): string {
    const version = this.configService.get<string>('META_GRAPH_API_VERSION')?.trim() || 'v21.0';
    if (!/^v\d+\.\d+$/.test(version)) throw new Error('META_GRAPH_API_VERSION invalide.');
    return `https://graph.facebook.com/${version}`;
  }

  private errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : 'Erreur inconnue';
  }
}
