import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export const USER_ROLES = [
  'super_admin',
  'shop_owner',
  'preparateur',
  'conseiller',
] as const;
export type UserRole = (typeof USER_ROLES)[number];

export const SHOP_STATUSES = ['active', 'suspended'] as const;
export type ShopStatus = (typeof SHOP_STATUSES)[number];

export const SUBSCRIPTION_STATUSES = [
  'inactive',
  'active',
  'trialing',
  'past_due',
  'unpaid',
  'canceled',
  'incomplete',
  'incomplete_expired',
  'paused',
] as const;
export type StoredSubscriptionStatus = (typeof SUBSCRIPTION_STATUSES)[number];

export type UserDocument = HydratedDocument<User>;
export type ShopDocument = HydratedDocument<Shop>;
export type InvitationDocument = HydratedDocument<Invitation>;

@Schema({ timestamps: true })
export class User {
  @Prop({ required: true, unique: true, lowercase: true, trim: true, index: true })
  email: string;

  @Prop({ required: true })
  name: string;

  @Prop({ required: true, select: false })
  passwordHash: string;

  @Prop({ type: String, select: false })
  facebookLoginId?: string;

  @Prop({ type: String, required: true, enum: [...USER_ROLES] })
  role: UserRole;

  @Prop({ type: String, default: null, index: true })
  shopId: string | null;

  @Prop({ default: true })
  active: boolean;

  createdAt: Date;
  updatedAt: Date;
}

export const UserSchema = SchemaFactory.createForClass(User);
UserSchema.index({ facebookLoginId: 1 }, { unique: true, partialFilterExpression: { facebookLoginId: { $type: 'string' } } });

@Schema({ _id: false })
export class DeliveryZone {
  @Prop({ required: true, trim: true })
  name: string;

  @Prop({ required: true, min: 0 })
  fee: number;

  @Prop({ type: String, enum: ['EUR', 'MGA'], default: 'EUR' })
  currency?: 'EUR' | 'MGA';

  @Prop({ type: String, default: null, lowercase: true, trim: true })
  countryCode?: string | null;

  @Prop({ type: String, default: null, trim: true })
  country?: string | null;

  @Prop({ type: String, default: null, trim: true })
  region?: string | null;

  @Prop({ type: String, default: null, trim: true })
  city?: string | null;

  @Prop({ type: String, default: null, trim: true })
  postalCode?: string | null;

  @Prop({ type: Boolean })
  postalRestriction?: boolean;
}

export const DeliveryZoneSchema = SchemaFactory.createForClass(DeliveryZone);

export const PAYMENT_PROVIDERS = ['mvola', 'orange_money', 'airtel_money', 'papi', 'stripe', 'paypal', 'bank_transfer', 'other'] as const;
export type PaymentProvider = (typeof PAYMENT_PROVIDERS)[number];

@Schema({ _id: false })
export class ShopPaymentMethod {
  @Prop({ type: String, required: true }) id: string;
  @Prop({ type: String, enum: [...PAYMENT_PROVIDERS], required: true }) provider: PaymentProvider;
  @Prop({ type: String, required: true }) account: string;
  @Prop({ type: String, required: true }) beneficiary: string;
  @Prop({ type: String, enum: ['EUR', 'MGA'], required: true }) currency: 'EUR' | 'MGA';
  @Prop({ type: Boolean, default: true }) enabled: boolean;
  @Prop({ type: String, default: '' }) instructions: string;
}
export const ShopPaymentMethodSchema = SchemaFactory.createForClass(ShopPaymentMethod);

@Schema({ timestamps: true })
export class Shop {
  @Prop({ required: true, trim: true })
  name: string;

  @Prop({ required: true, lowercase: true, trim: true, index: true })
  ownerEmail: string;

  @Prop({ type: String, required: true, enum: [...SHOP_STATUSES], default: 'active' })
  status: ShopStatus;

  @Prop({ type: String, default: null })
  stripeCustomerId: string | null;

  @Prop({ type: String, default: null })
  stripeSubscriptionId: string | null;

  @Prop({ type: String, default: null })
  stripePriceId: string | null;

  @Prop({ default: null, type: Date })
  subscriptionPeriodEnd: Date | null;

  @Prop({ type: Date, default: null })
  papiPeriodEnd: Date | null;

  @Prop({ type: String, default: null, index: true })
  papiPendingReference: string | null;

  @Prop({ type: Number, default: null })
  papiPendingAmount: number | null;

  @Prop({ type: String, default: null })
  papiPendingToken: string | null;

  @Prop({ type: String, default: null })
  papiLastPaymentReference: string | null;


  @Prop({
    type: String,
    enum: [...SUBSCRIPTION_STATUSES],
    default: 'inactive',
  })
  subscriptionStatus: StoredSubscriptionStatus;

  @Prop({ type: String })
  metaFacebookUserId?: string;

  @Prop({ unique: true, sparse: true, index: true })
  metaPageId?: string;

  @Prop()
  metaPageName?: string;

  @Prop({ type: String, default: null })
  metaInstagramUserId: string | null;

  @Prop({ type: String, select: false })
  encryptedInstagramAccessToken?: string;

  @Prop({ type: String, select: false })
  instagramOAuthStateHash?: string;

  @Prop({ type: Date, select: false })
  instagramOAuthExpiresAt?: Date;

  @Prop({ type: String, select: false })
  instagramOAuthUserId?: string;

  @Prop({ type: String, select: false })
  encryptedInstagramOAuthCode?: string;

  @Prop({ type: String, default: null })
  metaInstagramUsername: string | null;

  @Prop({ select: false })
  encryptedMetaAccessToken?: string;

  @Prop({ type: Date, default: null })
  metaConnectedAt: Date | null;

  @Prop({ type: [DeliveryZoneSchema], default: [] })
  deliveryZones: DeliveryZone[];

  @Prop({ type: String, default: 'AutoWorker', trim: true, maxlength: 60 })
  assistantName: string;

  @Prop({ type: String, enum: ['professional', 'friendly', 'formal', 'concise'], default: 'professional' })
  assistantTone: 'professional' | 'friendly' | 'formal' | 'concise';

  @Prop({ type: String, enum: ['auto', 'fr', 'mg', 'en'], default: 'fr' })
  assistantLanguage: 'auto' | 'fr' | 'mg' | 'en';

  @Prop({ type: String, default: '', maxlength: 3000 })
  assistantRules: string;

  @Prop({ default: '' })
  paymentInstructions: string;

  @Prop({ type: [ShopPaymentMethodSchema], default: [] })
  paymentMethods: ShopPaymentMethod[];

  @Prop({ type: Boolean, default: false }) merchantPapiEnabled?: boolean;
  @Prop({ type: String, select: false }) encryptedMerchantPapiKey?: string;
  @Prop({ type: String, select: false }) encryptedMerchantPapiSecret?: string;

  @Prop({ type: Date, default: null })
  lastWebhookAt: Date | null;

  @Prop({ type: String, default: null })
  lastWebhookStatus: string | null;

  createdAt: Date;
  updatedAt: Date;
}

export const ShopSchema = SchemaFactory.createForClass(Shop);
ShopSchema.index({ metaInstagramUserId: 1 }, { name: 'unique_instagram_account', unique: true, partialFilterExpression: { metaInstagramUserId: { $type: 'string' } } });
ShopSchema.index({ instagramOAuthStateHash: 1 }, { sparse: true });
ShopSchema.index({ metaFacebookUserId: 1 }, { unique: true, partialFilterExpression: { metaFacebookUserId: { $type: 'string' } } });

@Schema({ timestamps: true })
export class Invitation {
  @Prop({ required: true, unique: true, index: true })
  tokenHash: string;

  @Prop({ required: true, lowercase: true, trim: true, index: true })
  email: string;

  @Prop({
    type: String,
    required: true,
    enum: ['shop_owner', 'preparateur', 'conseiller'],
  })
  role: Exclude<UserRole, 'super_admin'>;

  @Prop({ type: String, default: null, index: true })
  shopId: string | null;

  @Prop({ required: true, type: Date })
  expiresAt: Date;

  @Prop({ default: null, type: Date })
  acceptedAt: Date | null;

  @Prop({ required: true })
  invitedBy: string;

  createdAt: Date;
  updatedAt: Date;
}

export const InvitationSchema = SchemaFactory.createForClass(Invitation);
InvitationSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
