import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type MetaPublicationDocument = HydratedDocument<MetaPublication>;

@Schema({ timestamps: true })
export class MetaPublication {
  @Prop({ required: true, index: true })
  shopId: string;

  @Prop({ type: String, required: true, enum: ['facebook', 'instagram'], index: true })
  platform: 'facebook' | 'instagram';

  @Prop({ required: true })
  sourcePostId: string;

  @Prop({ default: '' })
  caption: string;

  @Prop({ type: String, default: null })
  mediaUrl: string | null;

  @Prop({ type: String, default: null })
  permalink: string | null;

  @Prop({ type: Date, default: null })
  publishedAt: Date | null;

  @Prop({ default: false })
  isProductCandidate: boolean;

  @Prop({ type: String, default: null })
  extractedName: string | null;

  @Prop({ type: Number, default: null, min: 0 })
  extractedPrice: number | null;

  @Prop({ type: String, enum: ['EUR', 'MGA', 'OTHER'], default: null })
  extractedCurrency: 'EUR' | 'MGA' | 'OTHER' | null;

  @Prop({ type: String, default: null })
  extractedDescription: string | null;

  @Prop({ type: Number, default: 0, min: 0, max: 1 })
  extractionConfidence: number;

  @Prop({ type: String, enum: ['pending_review', 'ignored', 'imported'], default: 'ignored', index: true })
  status: 'pending_review' | 'ignored' | 'imported';

  createdAt: Date;
  updatedAt: Date;
}

export const MetaPublicationSchema = SchemaFactory.createForClass(MetaPublication);
MetaPublicationSchema.index(
  { shopId: 1, platform: 1, sourcePostId: 1 },
  { unique: true },
);
