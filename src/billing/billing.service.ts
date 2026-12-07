import {
  BadRequestException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import type { RawBodyRequest } from '@nestjs/common';
import type { Request } from 'express';
import Stripe from 'stripe';
import type { Model } from 'mongoose';
import { Shop, ShopDocument } from '../identity/identity.schema';
import type { StoredSubscriptionStatus } from '../identity/identity.schema';
import { PlatformService } from '../identity/platform.service';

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

  async getSubscription(shopId: string) {
    const shop = await this.platformService.findShop(shopId);
    return {
      status: shop.subscriptionStatus,
      priceId: shop.stripePriceId,
      periodEnd: shop.subscriptionPeriodEnd,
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
