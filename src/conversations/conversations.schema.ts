import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type ConversationDocument = HydratedDocument<Conversation>;
export const CONVERSATION_STATUSES = [
  'ai_handling',
  'human_needed',
  'closed',
] as const;
export type ConversationStatus = (typeof CONVERSATION_STATUSES)[number];

export interface StoredMessage {
  role: 'user' | 'assistant';
  content: string;
  timestamp: Date;
}

@Schema({ timestamps: true })
export class Conversation {
  @Prop({ required: true, index: true })
  shopId: string;

  @Prop({ required: true, index: true })
  senderId: string;

  @Prop({ type: String, default: null })
  customerName?: string | null;

  @Prop({ type: String, default: null })
  profilePictureUrl?: string | null;

  @Prop({ type: String, enum: ['facebook', 'instagram'] })
  platform?: 'facebook' | 'instagram';

  @Prop({ type: Date })
  profileFetchedAt?: Date;


  @Prop({ type: String, enum: [...CONVERSATION_STATUSES], default: 'ai_handling' })
  status: ConversationStatus;

  @Prop({
    type: [
      {
        role: { type: String, enum: ['user', 'assistant'], required: true },
        content: { type: String, required: true },
        timestamp: { type: Date, default: Date.now },
      },
    ],
    default: [],
  })
  messages: StoredMessage[];
}

export const ConversationSchema = SchemaFactory.createForClass(Conversation);
ConversationSchema.index({ shopId: 1, senderId: 1 }, { unique: true });