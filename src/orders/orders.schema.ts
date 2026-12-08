import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type OrderDocument = HydratedDocument<Order>;
export const ORDER_STATUSES = ['pending', 'confirmed', 'delivered', 'cancelled'] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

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
}

export const OrderSchema = SchemaFactory.createForClass(Order);