import {
  BadRequestException,
  BadGatewayException,
  UnauthorizedException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import type { RawBodyRequest } from '@nestjs/common';
import type { Request } from 'express';
import Stripe from 'stripe';
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import type { Model } from 'mongoose';
import { Shop, ShopDocument } from '../identity/identity.schema';
import type { StoredSubscriptionStatus } from '../identity/identity.schema';
import { PlatformService } from '../identity/platform.service';

interface PapiLink {
  amount: number;
  currency: string;
  paymentReference?: string;
  merchantPaymentReference?: string;
  notificationToken: string;
  paymentLink: string;
  linkStatus?: string;
  paymentStatus?: string | null;
  papiPaymentReference?: string | null;
  isTestMode?: boolean;
}

const PAPI_ENDPOINT = 'https://app.papi.mg/engine/api/payment-links';
const PAPI_PERIOD_MS = 30 * 24 * 60 * 60 * 1000;

const stripeStatusMap: Record<Stripe.Subscription.Status, StoredSubscriptionStatus> = {
  active: 'active',
  canceled: 'canceled',
  incomplete: 'incomplete',
  incomplete_expired: 'incomplete_expired',
  past_due: 'past_due',
  paused: 'paused',
  trialing: 'trialing',
  unpaid: 'unpaid',
};

@Injectable()
export class BillingService {
  private stripeClient?: Stripe;

  constructor(
    private readonly configService: ConfigService,
    private readonly platformService: PlatformService,
    @InjectModel(Shop.name)
    private readonly shopModel: Model<ShopDocument>,
  ) {}

  async listPlans() {
    if (!this.configService.get<string>('STRIPE_SECRET_KEY') || !this.configService.get<string>('STRIPE_PRICE_IDS')?.split(',').some((id) => id.trim())) return [];
    const stripe = this.getStripe();
    const priceIds = this.getConfiguredPriceIds();

    return Promise.all(
      priceIds.map(async (priceId) => {
        const price = await stripe.prices.retrieve(priceId, {
          expand: ['product'],
        });
        if (!price.active || price.type !== 'recurring') return null;

        const product =
          typeof price.product === 'string'
            ? await stripe.products.retrieve(price.product)
            : price.product;
        if ('deleted' in product && product.deleted) return null;

        return {
          id: price.id,
          name: product.name,
          description: product.description,
          unitAmount: price.unit_amount,
          currency: price.currency,
          interval: price.recurring?.interval,
          intervalCount: price.recurring?.interval_count,
        };
      }),
    ).then((plans) => plans.filter((plan) => plan !== null));
  }

  async createCheckout(shopId: string, priceId: string): Promise<{ url: string }> {
    if (!this.getConfiguredPriceIds().includes(priceId)) {
      throw new BadRequestException('Offre Stripe inconnue.');
    }

    const stripe = this.getStripe();
    const shop = await this.platformService.findShop(shopId);
    if (shop.papiPendingReference || (shop.papiPeriodEnd && shop.papiPeriodEnd.getTime() > Date.now())) {
      throw new BadRequestException('Un abonnement ou paiement Papi est en cours.');
    }
    if (shop.stripeSubscriptionId && ['active', 'trialing', 'past_due', 'incomplete'].includes(shop.subscriptionStatus)) {
      throw new BadRequestException('Gérez votre abonnement Stripe existant depuis le portail de facturation.');
    }
    let customerId = shop.stripeCustomerId;
    if (!customerId) {
      const customer = await stripe.customers.create({
        email: shop.ownerEmail,
        name: shop.name,
        metadata: { shopId },
      });
      customerId = customer.id;
      await this.platformService.setStripeCustomer(shopId, customerId);
    }

    const frontendUrl = this.getFrontendUrl();
    const session = await stripe.checkout.sessions.create({
      mode: 'subscription',
      customer: customerId,
      line_items: [{ price: priceId, quantity: 1 }],
      success_url: `${frontendUrl}/?billing=success`,
      cancel_url: `${frontendUrl}/?billing=cancelled`,
      client_reference_id: shopId,
      metadata: { shopId, priceId },
      subscription_data: { metadata: { shopId } },
      allow_promotion_codes: true,
    });

    if (!session.url) {
      throw new ServiceUnavailableException('Stripe n’a pas retourné de lien de paiement.');
    }
    return { url: session.url };
  }

  async createPortal(shopId: string): Promise<{ url: string }> {
    const stripe = this.getStripe();
    const shop = await this.platformService.findShop(shopId);
    if (!shop.stripeCustomerId) {
      throw new BadRequestException('Aucun compte de facturation Stripe n’est associé.');
    }

    const session = await stripe.billingPortal.sessions.create({
      customer: shop.stripeCustomerId,
      return_url: `${this.getFrontendUrl()}/`,
    });
    return { url: session.url };
  }

  private papiAmount(): number | null {
    const amount = Number(this.configService.get<string>('PAPI_MONTHLY_AMOUNT'));
    return Number.isSafeInteger(amount) && amount >= 300 ? amount : null;
  }

  private papiConfigured(): boolean {
    return Boolean(
      this.configService.get<string>('PAPI_API_KEY')?.trim() &&
      this.configService.get<string>('PAPI_WEBHOOK_SECRET')?.trim() &&
      this.configService.get<string>('PAPI_NOTIFICATION_URL')?.startsWith('https://') &&
      this.configService.get<string>('FRONTEND_URL')?.startsWith('https://') &&
      this.papiAmount() !== null
    );
  }

  private async papiRequest(method: 'GET' | 'POST', reference?: string, body?: object): Promise<PapiLink | null> {
    const key = this.configService.get<string>('PAPI_API_KEY')?.trim();
    if (!key) throw new ServiceUnavailableException('PAPI_API_KEY n’est pas configurée.');
    let response: Response;
    try {
      response = await fetch(reference ? PAPI_ENDPOINT + '/' + encodeURIComponent(reference) : PAPI_ENDPOINT, {
        method,
        headers: { Token: key, 'Content-Type': 'application/json' },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(15000),
      });
    } catch {
      throw new BadGatewayException('Le service Papi est momentanément indisponible.');
    }
    if (method === 'GET' && response.status === 404) return null;
    if (!response.ok) throw new BadGatewayException('Papi a refusé la requête de paiement.');
    const payload = await response.json() as { data?: PapiLink };
    if (!payload.data) throw new BadGatewayException('Réponse Papi invalide.');
    return payload.data;
  }

  private async clearPapiPending(shopId: string, reference: string) {
    await this.shopModel.updateOne(
      { _id: shopId, papiPendingReference: reference },
      { $set: { papiPendingReference: null, papiPendingAmount: null, papiPendingToken: null } },
    ).exec();
  }

  private async reconcilePapi(shopId: string, reference: string, link: PapiLink) {
    const shop = await this.platformService.findShop(shopId);
    if (shop.papiPendingReference !== reference) return;
    if (link.merchantPaymentReference !== reference || link.currency !== 'MGA' ||
        link.amount !== shop.papiPendingAmount || !link.notificationToken ||
        (shop.papiPendingToken && link.notificationToken !== shop.papiPendingToken)) {
      throw new BadGatewayException('Les informations du paiement Papi ne correspondent pas.');
    }
    if (link.linkStatus === 'PAID' && link.paymentStatus === 'SUCCESS' && link.papiPaymentReference) {
      // A test payment must never grant a production subscription.
      if (link.isTestMode === true) {
        await this.clearPapiPending(shopId, reference);
        return;
      }
      const now = new Date();
      // One conditional atomic update: concurrent callbacks cannot extend twice.
      await this.shopModel.updateOne(
        { _id: shopId, papiPendingReference: reference, papiLastPaymentReference: { $ne: reference } },
        [{ $set: {
          papiPeriodEnd: { $add: [{ $max: [{ $ifNull: ['$papiPeriodEnd', now] }, now] }, PAPI_PERIOD_MS] },
          papiLastPaymentReference: reference,
          papiPendingReference: null,
          papiPendingAmount: null,
          papiPendingToken: null,
        } }],
        { updatePipeline: true },
      ).exec();
    } else if (['EXPIRED', 'DISABLED'].includes(link.linkStatus ?? '') && link.paymentStatus !== 'PENDING') {
      await this.clearPapiPending(shopId, reference);
    }
  }

  private async refreshPapi(shopId: string) {
    const shop = await this.platformService.findShop(shopId);
    if (!shop.papiPendingReference || !this.configService.get<string>('PAPI_API_KEY')) return;
    const link = await this.papiRequest('GET', shop.papiPendingReference);
    if (link) await this.reconcilePapi(shopId, shop.papiPendingReference, link);
  }

  async createPapiCheckout(shopId: string): Promise<{ url: string }> {
    const amount = this.papiAmount();
    if (!this.papiConfigured() || amount === null) {
      throw new ServiceUnavailableException('Le paiement Papi n’est pas encore configuré.');
    }
    await this.refreshPapi(shopId);
    let shop = await this.platformService.findShop(shopId);
    if (shop.stripeSubscriptionId && ['active', 'trialing', 'past_due', 'incomplete'].includes(shop.subscriptionStatus)) {
      throw new BadRequestException('Gérez d’abord votre abonnement Stripe pour éviter une double facturation.');
    }
    if (!shop.papiPendingReference) {
      const reference = 'autoworker-' + randomUUID();
      await this.shopModel.updateOne(
        { _id: shopId, papiPendingReference: null },
        { $set: { papiPendingReference: reference, papiPendingAmount: amount, papiPendingToken: null } },
      ).exec();
      shop = await this.platformService.findShop(shopId);
    }
    const reference = shop.papiPendingReference;
    const pendingAmount = shop.papiPendingAmount;
    if (!reference || pendingAmount === null) throw new ServiceUnavailableException('Impossible de réserver le paiement.');
    const existing = await this.papiRequest('GET', reference);
    if (existing) {
      await this.reconcilePapi(shopId, reference, existing);
      if (existing.linkStatus !== 'ACTIVE' || existing.paymentStatus === 'PENDING') {
        throw new BadRequestException('Un paiement est déjà en cours ou a été traité. Actualisez votre abonnement.');
      }
    }
    const link = existing ?? await this.papiRequest('POST', undefined, {
      amount: pendingAmount,
      currency: 'MGA',
      displayCurrency: 'MGA',
      reference,
      clientName: shop.name,
      description: 'AutoWorker - abonnement de 30 jours',
      payerEmail: shop.ownerEmail,
      successUrl: this.getFrontendUrl() + '/?billing=papi-success',
      failureUrl: this.getFrontendUrl() + '/?billing=papi-failure',
      notificationUrl: this.configService.get<string>('PAPI_NOTIFICATION_URL'),
      validDuration: 1,
    });
    if (!link || link.amount !== pendingAmount || link.currency !== 'MGA' ||
        (link.paymentReference ?? link.merchantPaymentReference) !== reference ||
        !link.notificationToken || !link.paymentLink?.startsWith('https://payment-form.papi.mg/')) {
      throw new BadGatewayException('Lien de paiement Papi invalide.');
    }
    const updated = await this.shopModel.updateOne(
      { _id: shopId, papiPendingReference: reference },
      { $set: { papiPendingToken: link.notificationToken } },
    ).exec();
    if (!updated.matchedCount) throw new BadRequestException('Ce paiement a déjà été traité.');
    return { url: link.paymentLink };
  }

  async handlePapiWebhook(request: RawBodyRequest<Request>, signature?: string) {
    const secret = this.configService.get<string>('PAPI_WEBHOOK_SECRET')?.trim();
    if (!secret || !request.rawBody) throw new ServiceUnavailableException('Webhook Papi non configuré.');
    const match = /^t=(\d+),v1=([a-f0-9]{64})$/.exec(signature ?? '');
    if (!match || Math.abs(Date.now() / 1000 - Number(match[1])) > 300) {
      throw new UnauthorizedException('Signature Papi invalide.');
    }
    const expected = createHmac('sha256', secret).update(match[1] + '.').update(request.rawBody).digest();
    if (!timingSafeEqual(expected, Buffer.from(match[2], 'hex'))) {
      throw new UnauthorizedException('Signature Papi invalide.');
    }
    const body = request.body as { merchantPaymentReference?: string; notificationToken?: string };
    const reference = body?.merchantPaymentReference;
    if (typeof reference !== 'string' || !reference.startsWith('autoworker-')) return { received: true };
    const shop = await this.shopModel.findOne({ papiPendingReference: reference }).exec();
    if (!shop) return { received: true };
    if (!shop.papiPendingToken || body.notificationToken !== shop.papiPendingToken) {
      throw new UnauthorizedException('Jeton de notification Papi invalide.');
    }
    const link = await this.papiRequest('GET', reference);
    if (!link) throw new BadGatewayException('Paiement Papi introuvable.');
    await this.reconcilePapi(String(shop._id), reference, link);
    return { received: true };
  }

  async getSubscription(shopId: string) {
    // Recover missed callbacks without trusting the payment return URL.
    await this.refreshPapi(shopId).catch(() => undefined);
    const shop = await this.platformService.findShop(shopId);
    const papiActive = Boolean(shop.papiPeriodEnd && shop.papiPeriodEnd.getTime() > Date.now());
    const stripeActive = ['active', 'trialing'].includes(shop.subscriptionStatus);
    return {
      status: papiActive ? 'active' : shop.subscriptionStatus,
      priceId: shop.stripePriceId,
      periodEnd: papiActive && !stripeActive ? shop.papiPeriodEnd : shop.subscriptionPeriodEnd,
      papiConfigured: this.papiConfigured(),
      papiAmount: this.papiAmount(),
      papiPending: Boolean(shop.papiPendingReference),
      papiPeriodEnd: shop.papiPeriodEnd ?? null,
      stripeActive: Boolean(shop.stripeSubscriptionId && ['active', 'trialing', 'past_due', 'incomplete'].includes(shop.subscriptionStatus)),
      billingConfigured: Boolean(
        this.configService.get<string>('STRIPE_SECRET_KEY') &&
          this.configService.get<string>('STRIPE_PRICE_IDS')?.split(',').some((id) => id.trim()) &&
          this.configService.get<string>('STRIPE_WEBHOOK_SECRET'),
      ),
      customerConfigured: Boolean(shop.stripeCustomerId),
    };
  }

  async handleWebhook(request: RawBodyRequest<Request>, signature: string | undefined) {
    const webhookSecret = this.configService.get<string>('STRIPE_WEBHOOK_SECRET');
    if (!webhookSecret || !signature || !request.rawBody) {
      throw new ServiceUnavailableException(
        'STRIPE_WEBHOOK_SECRET et le corps brut de la requête sont requis.',
      );
    }

    let event: Stripe.Event;
    try {
      event = this.getStripe().webhooks.constructEvent(
        request.rawBody,
        signature,
        webhookSecret,
      );
    } catch {
      throw new BadRequestException('Signature de webhook Stripe invalide.');
    }

    if (
      event.type === 'customer.subscription.created' ||
      event.type === 'customer.subscription.updated' ||
      event.type === 'customer.subscription.deleted'
    ) {
      await this.saveSubscription(event.data.object as Stripe.Subscription);
    } else if (event.type === 'checkout.session.completed') {
      const session = event.data.object as Stripe.Checkout.Session;
      const subscriptionId =
        typeof session.subscription === 'string'
          ? session.subscription
          : session.subscription?.id;
      if (subscriptionId) {
        const subscription = await this.getStripe().subscriptions.retrieve(
          subscriptionId,
        );
        await this.saveSubscription(subscription);
      }
    }

    return { received: true, type: event.type };
  }

  private async saveSubscription(subscription: Stripe.Subscription): Promise<void> {
    const shopId = subscription.metadata.shopId;
    if (!shopId) {
      throw new BadRequestException('L’abonnement Stripe ne contient pas de shopId.');
    }

    const customerId =
      typeof subscription.customer === 'string'
        ? subscription.customer
        : subscription.customer.id;
    const firstItem = subscription.items.data[0];
    const periodEnd = firstItem?.current_period_end
      ? new Date(firstItem.current_period_end * 1000)
      : null;

    await this.platformService.storeStripeSubscription({
      shopId,
      customerId,
      subscriptionId: subscription.id,
      priceId: firstItem?.price.id ?? null,
      status: stripeStatusMap[subscription.status],
      periodEnd,
    });
  }

  private getConfiguredPriceIds(): string[] {
    const ids = this.configService
      .get<string>('STRIPE_PRICE_IDS')
      ?.split(',')
      .map((id) => id.trim())
      .filter(Boolean);
    if (!ids?.length) {
      throw new ServiceUnavailableException(
        'Configurez STRIPE_PRICE_IDS avec une liste d’identifiants Price séparés par des virgules.',
      );
    }
    return [...new Set(ids)];
  }

  private getStripe(): Stripe {
    if (this.stripeClient) return this.stripeClient;
    const secretKey = this.configService.get<string>('STRIPE_SECRET_KEY');
    if (!secretKey) {
      throw new ServiceUnavailableException('STRIPE_SECRET_KEY n’est pas configurée.');
    }
    this.stripeClient = new Stripe(secretKey);
    return this.stripeClient;
  }

  private getFrontendUrl(): string {
    return (
      this.configService.get<string>('FRONTEND_URL') || 'http://localhost:5173'
    ).replace(/\/+$/, '');
  }
}
