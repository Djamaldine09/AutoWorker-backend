import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export const COMMENT_STATUSES = ['pending', 'responded', 'failed'] as const;
export type CommentStatus = (typeof COMMENT_STATUSES)[number];
export type CommentDocument = HydratedDocument<SocialComment>;

@Schema({ timestamps: true })
export class SocialComment {
  @Prop({ required: true, index: true }) shopId: string;
  @Prop({ required: true, enum: ['facebook', 'instagram'], index: true }) platform: 'facebook' | 'instagram';
  @Prop({ required: true }) commentId: string;
  @Prop({ type: String, default: null }) postId: string | null;
  @Prop({ type: String, default: null }) commenterId: string | null;
  @Prop({ default: 'Client' }) commenterName: string;
  @Prop({ required: true }) message: string;
  @Prop({ type: String, enum: [...COMMENT_STATUSES], default: 'pending', index: true }) status: CommentStatus;
  @Prop({ type: String, default: null }) aiReply: string | null;
  @Prop({ type: String, default: null }) error: string | null;
  @Prop({ default: Date.now }) receivedAt: Date;
}
export const SocialCommentSchema = SchemaFactory.createForClass(SocialComment);
SocialCommentSchema.index({ shopId: 1, commentId: 1 }, { unique: true });