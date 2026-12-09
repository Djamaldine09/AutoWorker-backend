import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type OrderDocument = HydratedDocument<Order>;
export const ORDER_STATUSES = ['pending', 'confirmed', 'delivered', 'cancelled'] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];
export const PAYMENT_STATUSES = ['awaiting', 'review', 'rejected', 'verified'] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

@Schema({ _id: false })
export class OrderItem {
  @Prop({ required: true })
  productId: string;

  @Prop({ required: true })
  productName: string;

  @Prop({ required: true, min: 1 })
  quantity: number;

  @Prop({ required: true, min: 0 })
  unitPrice: number;
}

@Schema({ timestamps: true })
export class Order {
  @Prop({ required: true, index: true })
  shopId: string;

  @Prop({ required: true, index: true })
  customerSenderId: string;

  @Prop({ required: true })
  customerName: string;

  @Prop({ required: true })
  deliveryAddress: string;

  @Prop({ type: [OrderItem], required: true })
  items: OrderItem[];

  @Prop({ min: 0 })
  subtotal?: number;

  @Prop({ min: 0 })
  deliveryFee?: number;

  @Prop({ type: String })
  deliveryZoneName?: string;

  @Prop({ required: true, min: 0 })
  totalAmount: number;

  @Prop({ type: String, enum: ['EUR', 'MGA'], default: 'EUR', required: true })
  currency: 'EUR' | 'MGA';

  @Prop({ type: String, enum: [...ORDER_STATUSES], default: 'pending' })
  status: OrderStatus;

  @Prop({ type: String, enum: [...PAYMENT_STATUSES] })
  paymentStatus?: PaymentStatus;

  @Prop({ type: String }) paymentReference?: string;
  @Prop({ type: String }) paymentProvider?: string;
  @Prop({ type: Number, min: 0 }) paymentProofAmount?: number;
  @Prop({ type: String, enum: ['EUR', 'MGA'] }) paymentProofCurrency?: 'EUR' | 'MGA';
  @Prop({ type: String }) paymentReviewReason?: string;
  @Prop({ type: Date }) paymentProofReceivedAt?: Date;
  @Prop({ type: Date }) paymentVerifiedAt?: Date;
  @Prop({ type: String, enum: ['provider', 'merchant'] }) paymentVerifiedBy?: 'provider' | 'merchant';
  @Prop({ type: String, select: false }) paymentProofImage?: string;
  @Prop({ type: String, select: false }) paymentProofMime?: string;
  @Prop({ type: String }) paymentProofHash?: string;
  @Prop({ type: String, select: false }) paymentProofMessageId?: string;
  @Prop({ type: String, select: false }) paymentProcessingId?: string;
  @Prop({ type: Date, select: false }) paymentProcessingAt?: Date;
  @Prop({ type: String, select: false }) paymentVerifiedKey?: string;
  @Prop({ type: String, select: false }) paymentReferenceKey?: string;
  @Prop({ type: String }) papiOrderReference?: string;
  @Prop({ type: String, select: false }) papiOrderApiKey?: string;
  @Prop({ type: String, select: false }) papiOrderSecret?: string;
  @Prop({ type: String, select: false }) papiOrderToken?: string;
  @Prop({ type: String, select: false }) papiOrderLink?: string;
  @Prop({ type: String, enum: ['facebook', 'instagram'] }) paymentChannel?: 'facebook' | 'instagram';
  @Prop({ type: String }) paymentPageId?: string;
  @Prop({ type: Date }) papiNextCheck?: Date;
  @Prop({ type: Date }) papiNotificationSentAt?: Date;
  @Prop({ type: Date }) papiNotificationClaimedAt?: Date;
  @Prop({ type: String }) papiLinkStatus?: string;
}

export const OrderSchema = SchemaFactory.createForClass(Order);
OrderSchema.index({ paymentVerifiedKey: 1 }, { unique: true, partialFilterExpression: { paymentVerifiedKey: { $type: 'string' } } });
OrderSchema.index({ paymentReferenceKey: 1 }, { unique: true, partialFilterExpression: { paymentReferenceKey: { $type: 'string' } } });
OrderSchema.index({ shopId: 1, customerSenderId: 1, status: 1 });
OrderSchema.index({ papiOrderReference: 1 }, { unique: true, sparse: true });
OrderSchema.index({ papiNextCheck: 1 });