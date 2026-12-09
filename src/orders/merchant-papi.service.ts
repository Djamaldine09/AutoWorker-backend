import { Injectable, Logger, BadGatewayException, UnauthorizedException, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Model } from 'mongoose';
import { Order } from './orders.schema';
import type { OrderDocument } from './orders.schema';
import { PlatformService } from '../identity/platform.service';
import { CryptoService } from '../identity/crypto.service';
import { ConversationService } from '../conversations/conversations.service';

type Channel = 'facebook' | 'instagram';
type PapiLink = { amount: number; currency: string; paymentReference?: string; merchantPaymentReference?: string; notificationToken?: string; paymentLink?: string; linkStatus?: string; paymentStatus?: string; papiPaymentReference?: string; paymentMethod?: string; isTestMode?: boolean };
const endpoint = 'https://app.papi.mg/engine/api/payment-links';
const privateFields = '+papiOrderApiKey +papiOrderSecret +papiOrderToken +papiOrderLink';
const hash = (value: string) => createHash('sha256').update(value).digest('hex');

@Injectable()
export class MerchantPapiService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(MerchantPapiService.name);
  private timer?: ReturnType<typeof setInterval>;
  private running = false;
  constructor(@InjectModel(Order.name) private readonly orders: Model<OrderDocument>, private readonly platform: PlatformService,
    private readonly crypto: CryptoService, private readonly config: ConfigService, private readonly conversations: ConversationService) {}

  onModuleInit() {
    this.timer = setInterval(() => { void this.tick(); }, 60000);
    this.timer.unref();
  }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }

  private async request(key: string, method: 'GET' | 'POST', reference: string, body?: object): Promise<PapiLink | null> {
    const response = await fetch(method === 'GET' ? endpoint + '/' + encodeURIComponent(reference) : endpoint, {
      method, redirect: 'error', headers: { Token: key, 'Content-Type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(12000),
    });
    if (method === 'GET' && response.status === 404) return null;
    if (!response.ok) throw new BadGatewayException('Papi a refusé la requête de paiement.');
    const payload = await response.json() as { data?: PapiLink };
    if (!payload.data) throw new BadGatewayException('Réponse Papi invalide.');
    return payload.data;
  }

  private validLink(order: OrderDocument, link: PapiLink, creation = false): boolean {
    const ref = creation ? link.paymentReference : link.merchantPaymentReference;
    return ref === order.papiOrderReference && link.currency === 'MGA' && order.currency === 'MGA' &&
      link.amount === order.totalAmount && typeof link.notificationToken === 'string' && Boolean(link.notificationToken) &&
      (!order.papiOrderToken || order.papiOrderToken === link.notificationToken);
  }

  private async load(orderId: string) {
    return this.orders.findById(orderId).select(privateFields).exec();
  }

  async checkout(order: OrderDocument, channel?: Channel, pageId?: string): Promise<string | null> {
    if (order.currency !== 'MGA' || !channel || !pageId) return null;
    const creds = await this.platform.getMerchantPapiCredentials(order.shopId);
    if (!creds.enabled) return null;
    if (!creds.apiKey || !creds.secret) throw new BadGatewayException('Compte marchand Papi incomplet.');
    if (!Number.isSafeInteger(order.totalAmount) || order.totalAmount < 300) throw new BadGatewayException('Papi nécessite un total entier d’au moins 300 Ar.');
    // Persist the unique reference and credentials before calling Papi; callbacks and
    // polling can recover even when the creation response is lost.
    const reference = 'aw-order-' + String(order._id) + '-' + randomBytes(12).toString('hex');
    await this.orders.updateOne({ _id: order._id, shopId: order.shopId, status: 'pending', papiOrderReference: { $exists: false } }, { $set: {
      papiOrderReference: reference, papiOrderApiKey: this.crypto.encrypt(creds.apiKey), papiOrderSecret: this.crypto.encrypt(creds.secret),
      paymentChannel: channel, paymentPageId: pageId, papiNextCheck: new Date(Date.now() + 120000),
    } }).exec();
    const stored = await this.load(String(order._id));
    if (!stored?.papiOrderReference || !stored.papiOrderApiKey || stored.status !== 'pending') throw new BadGatewayException('Impossible d’initialiser le paiement.');
    if (stored.papiOrderLink) return this.crypto.decrypt(stored.papiOrderLink);
    const key = this.crypto.decrypt(stored.papiOrderApiKey);
    const existing = await this.request(key, 'GET', stored.papiOrderReference);
    if (existing) {
      if (!this.validLink(stored, existing)) throw new BadGatewayException('Référence Papi incohérente.');
      if (existing.linkStatus === 'PAID') {
        await this.reconcile(stored, existing);
        throw new BadGatewayException('Ce paiement a déjà été traité.');
      }
      if (existing.linkStatus !== 'ACTIVE') throw new BadGatewayException('Lien de paiement expiré ou désactivé.');
    }
    const callback = this.config.get<string>('MERCHANT_PAPI_CALLBACK_URL')?.trim() || 'https://autoworker-backend.onrender.com/orders/papi/webhook';
    const link = await this.request(key, 'POST', stored.papiOrderReference, {
      amount: stored.totalAmount, currency: 'MGA', displayCurrency: 'MGA', reference: stored.papiOrderReference,
      clientName: stored.customerName, description: 'Commande AutoWorker #' + String(stored._id).slice(-6),
      notificationUrl: callback, validDuration: 24, lang: 'fr',
    });
    if (!link || !this.validLink(stored, link, true) || (existing && existing.notificationToken !== link.notificationToken) ||
      !link.paymentLink || !link.paymentLink.startsWith('https://payment-form.papi.mg/')) throw new BadGatewayException('Lien Papi invalide.');
    await this.orders.updateOne({ _id: stored._id, status: 'pending', papiOrderReference: stored.papiOrderReference }, { $set: {
      papiOrderToken: link.notificationToken, papiOrderLink: this.crypto.encrypt(link.paymentLink), papiLinkStatus: 'ACTIVE',
      papiNextCheck: new Date(Date.now() + 120000),
    } }).exec();
    return link.paymentLink;
  }

  private async reconcile(order: OrderDocument, link: PapiLink): Promise<void> {
    if (!this.validLink(order, link)) throw new BadGatewayException('Les informations Papi ne correspondent pas à la commande.');
    if (link.linkStatus === 'PAID' && link.paymentStatus === 'SUCCESS' && link.isTestMode === false &&
        typeof link.papiPaymentReference === 'string' && link.papiPaymentReference.trim()) {
      const transaction = link.papiPaymentReference;
      // Same unique index as the receipt verifier. A payment can settle only one order.
      await this.orders.collection.createIndex({ paymentVerifiedKey: 1 }, { unique: true, partialFilterExpression: { paymentVerifiedKey: { $type: 'string' } } });
      await this.orders.collection.createIndex({ paymentReferenceKey: 1 }, { unique: true, partialFilterExpression: { paymentReferenceKey: { $type: 'string' } } });
      await this.orders.updateOne({ _id: order._id, shopId: order.shopId, status: 'pending', paymentStatus: { $ne: 'verified' }, papiOrderReference: order.papiOrderReference }, { $set: {
        status: 'confirmed', paymentStatus: 'verified', paymentVerifiedBy: 'provider', paymentVerifiedAt: new Date(),
        paymentReference: transaction, paymentProvider: link.paymentMethod || 'Papi', paymentVerifiedKey: hash('provider:' + transaction),
        paymentReferenceKey: hash(order.shopId + ':' + transaction.normalize('NFKC').toUpperCase().replace(/[^\p{L}\p{N}]/gu, '')),
        papiOrderToken: link.notificationToken, papiLinkStatus: 'PAID',
      }, $unset: { papiNextCheck: 1, paymentReviewReason: 1 } }).exec();
      return;
    }
    const terminal = link.linkStatus === 'PAID' || (['EXPIRED', 'DISABLED'].includes(link.linkStatus ?? '') && link.paymentStatus !== 'PENDING');
    await this.orders.updateOne({ _id: order._id, status: 'pending', papiOrderReference: order.papiOrderReference }, {
      $set: { papiOrderToken: link.notificationToken, papiLinkStatus: link.linkStatus || 'UNKNOWN',
        ...(terminal ? { paymentReviewReason: link.isTestMode ? 'Paiement de test : non confirmé.' : 'Lien terminé sans paiement réel vérifié.' } : { papiNextCheck: new Date(Date.now() + 120000) }) },
      ...(terminal ? { $unset: { papiNextCheck: 1 } } : {}),
    }).exec();
  }

  async callback(raw: Buffer | undefined, signature: string | undefined, body: { merchantPaymentReference?: string; notificationToken?: string }) {
    if (!raw || typeof body?.merchantPaymentReference !== 'string' || !/^aw-order-[a-f0-9]{24}-[a-f0-9]{24}$/.test(body.merchantPaymentReference)) throw new UnauthorizedException('Notification Papi invalide.');
    const order = await this.orders.findOne({ papiOrderReference: body.merchantPaymentReference }).select(privateFields).exec();
    if (!order?.papiOrderSecret || !order.papiOrderApiKey) throw new UnauthorizedException('Notification Papi inconnue.');
    const match = /^t=(\d+),v1=([a-f0-9]{64})$/.exec(signature ?? '');
    if (!match || Math.abs(Date.now() / 1000 - Number(match[1])) > 300) throw new UnauthorizedException('Signature Papi invalide.');
    const expected = createHmac('sha256', this.crypto.decrypt(order.papiOrderSecret)).update(match[1] + '.').update(raw).digest();
    if (!timingSafeEqual(expected, Buffer.from(match[2], 'hex')) || !body.notificationToken ||
        (order.papiOrderToken && body.notificationToken !== order.papiOrderToken)) throw new UnauthorizedException('Signature ou jeton Papi invalide.');
    if (order.status !== 'pending') return { received: true };
    const link = await this.request(this.crypto.decrypt(order.papiOrderApiKey), 'GET', body.merchantPaymentReference);
    if (!link || link.notificationToken !== body.notificationToken) throw new BadGatewayException('Paiement Papi introuvable.');
    await this.reconcile(order, link);
    // Payment is persisted first. Notification is retried by the background job.
    const confirmed = await this.load(String(order._id));
    if (confirmed?.paymentStatus === 'verified') await this.notify(confirmed).catch(() => this.logger.warn('Papi confirmation notification deferred'));
    return { received: true };
  }

  private async notify(order: OrderDocument) {
    if (!order.paymentChannel || !order.paymentPageId || order.papiNotificationSentAt) return;
    const now = new Date();
    const claimed = await this.orders.findOneAndUpdate({ _id: order._id, paymentStatus: 'verified',
      papiNotificationSentAt: { $exists: false }, $or: [{ papiNotificationClaimedAt: { $exists: false } }, { papiNotificationClaimedAt: { $lt: new Date(Date.now() - 300000) } }],
    }, { $set: { papiNotificationClaimedAt: now } }, { returnDocument: 'after' }).exec();
    if (!claimed) return;
    try {
      const connection = await this.platform.getMetaConnectionForShop(order.shopId);
      const instagram = order.paymentChannel === 'instagram';
      const page = instagram ? connection?.instagramUserId : connection?.pageId;
      const token = instagram ? connection?.instagramAccessToken : connection?.accessToken;
      const secret = this.config.get<string>('META_APP_SECRET')?.trim();
      const version = this.config.get<string>('META_GRAPH_API_VERSION')?.trim() || 'v21.0';
      if (!token || !secret || !page || page !== order.paymentPageId || !/^v\d+\.\d+$/.test(version)) throw new Error('Meta account unavailable');
      const message = 'Merci ! Votre paiement de ' + new Intl.NumberFormat('fr-FR').format(order.totalAmount) + ' Ar a été vérifié auprès de Papi. Votre commande #' + String(order._id).slice(-6).toUpperCase() + ' est confirmée et va être préparée.';
      const url = new URL('https://graph.facebook.com/' + version + '/' + (instagram ? encodeURIComponent(page) : 'me') + '/messages');
      url.searchParams.set('appsecret_proof', createHmac('sha256', secret).update(token).digest('hex'));
      const sent = await fetch(url, { method: 'POST', redirect: 'error', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ recipient: { id: order.customerSenderId }, message: { text: message }, ...(instagram ? {} : { messaging_type: 'RESPONSE' }) }),
        signal: AbortSignal.timeout(10000) });
      if (!sent.ok) throw new Error('Meta rejected payment notification');
      await this.orders.updateOne({ _id: order._id, papiNotificationClaimedAt: now }, { $set: { papiNotificationSentAt: new Date() }, $unset: { papiNotificationClaimedAt: 1 } }).exec();
      await this.conversations.appendMessage(order.shopId, order.customerSenderId, 'assistant', message).catch(() => undefined);
    } catch {
      // Retain the lease timestamp to avoid immediate repeated Meta attempts.
      this.logger.warn('Papi paid order notification not sent');
    }
  }

  async checkCustomer(shopId: string, senderId: string, caption?: string): Promise<string | null> {
    const pending = await this.orders.find({ shopId, customerSenderId: senderId, status: 'pending' }).select(privateFields).sort({ _id: -1 }).limit(51).exec();
    if (!pending.length) {
      const paid = await this.orders.findOne({ shopId, customerSenderId: senderId, paymentStatus: 'verified', papiOrderReference: { $exists: true } }).sort({ _id: -1 }).exec();
      if (!paid) return null;
      return 'Votre dernière commande Papi #' + String(paid._id).slice(-6).toUpperCase() + ' a bien été payée et vérifiée.';
    }
    if (!pending.some(order => order.papiOrderReference)) return null;
    const ref = caption?.match(/#([a-f0-9]{24}|[a-f0-9]{6})\b/i)?.[1]?.toLowerCase();
    const orders = ref ? pending.filter(order => String(order._id).endsWith(ref)) : pending;
    if (orders.length !== 1) return 'Plusieurs commandes sont en attente. Précisez la référence de votre commande.';
    const order = orders[0];
    if (!order.papiOrderReference) return null;
    if (!order.papiOrderApiKey || !order.papiOrderReference) return null;
    try {
      const link = await this.request(this.crypto.decrypt(order.papiOrderApiKey), 'GET', order.papiOrderReference);
      if (link) await this.reconcile(order, link);
      if (!link || (link.linkStatus === 'ACTIVE' && !order.papiOrderLink)) {
        const recovered = await this.checkout(order, order.paymentChannel, order.paymentPageId);
        if (recovered) return 'Voici le lien sécurisé de votre commande : ' + recovered;
      }
      const current = await this.load(String(order._id));
      if (current?.paymentStatus === 'verified') {
        return 'Votre paiement Papi a bien été vérifié et votre commande est confirmée.';
      }
      if (link?.linkStatus === 'PAID') return 'Ce paiement ne peut pas être confirmé automatiquement. Contactez la boutique et ne payez pas à nouveau.';
      if (['EXPIRED', 'DISABLED'].includes(link?.linkStatus ?? '')) return 'Le lien de paiement est expiré ou désactivé. Contactez la boutique et ne payez pas une seconde fois sans vérification.';
      return 'Votre commande reste en attente du règlement réel sur Papi. ' + (order.papiOrderLink ? 'Lien de paiement : ' + this.crypto.decrypt(order.papiOrderLink) : 'Contactez la boutique pour obtenir le lien de paiement.');
    } catch { return 'La vérification Papi est momentanément indisponible. Ne payez pas une seconde fois. Réessayez ou contactez la boutique.'; }
  }

  private async tick() {
    if (this.running) return;
    this.running = true;
    try {
      const pending = await this.orders.find({ status: 'pending', papiNextCheck: { $lte: new Date() }, papiOrderReference: { $exists: true } }).select(privateFields).sort({ papiNextCheck: 1 }).limit(10).exec();
      await Promise.allSettled(pending.map(async order => {
        await this.orders.updateOne({ _id: order._id, status: 'pending' }, { $set: { papiNextCheck: new Date(Date.now() + 120000) } }).exec();
        if (!order.papiOrderApiKey || !order.papiOrderReference) return;
        const link = await this.request(this.crypto.decrypt(order.papiOrderApiKey), 'GET', order.papiOrderReference);
        if (link) await this.reconcile(order, link);
        else if (Date.now() - order._id.getTimestamp().getTime() > 24 * 60 * 60 * 1000) await this.orders.updateOne({ _id: order._id, status: 'pending' }, { $unset: { papiNextCheck: 1 }, $set: { paymentReviewReason: 'Lien Papi introuvable : vérification boutique nécessaire.' } }).exec();
      }));
      const notifications = await this.orders.find({ paymentStatus: 'verified', paymentVerifiedAt: { $gte: new Date(Date.now() - 24 * 60 * 60 * 1000) }, papiOrderReference: { $exists: true }, papiNotificationSentAt: { $exists: false },
        $or: [{ papiNotificationClaimedAt: { $exists: false } }, { papiNotificationClaimedAt: { $lt: new Date(Date.now() - 300000) } }] }).limit(10).exec();
      await Promise.allSettled(notifications.map(order => this.notify(order)));
    } catch { this.logger.warn('Papi reconciliation job unavailable'); }
    finally { this.running = false; }
  }
}
