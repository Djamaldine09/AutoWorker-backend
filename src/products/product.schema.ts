import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type ProductDocument = HydratedDocument<Product>;

@Schema({ timestamps: true })
export class Product {
  @Prop({ required: true })
  shopId: string;

  @Prop({ required: true, trim: true })
  name: string;

  @Prop({ required: true, min: 0 })
  price: number;

  @Prop({ type: String, enum: ['EUR', 'MGA'], default: 'EUR', required: true })
  currency: 'EUR' | 'MGA';

  @Prop({ required: true, default: 0, min: 0 })
  stockQuantity: number;

  @Prop({ default: true })
  isAvailable: boolean;

  @Prop({ type: [String], default: [] })
  linkedPostIds: string[];
}

export const ProductSchema = SchemaFactory.createForClass(Product);