import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import { SocialComment } from './comments.schema';

@Injectable()
export class CommentsService {
  constructor(@InjectModel(SocialComment.name) private readonly model: Model<SocialComment>) {}

  async upsertIncoming(input: {
    shopId: string; platform: 'facebook' | 'instagram'; commentId: string;
    postId?: string | null; commenterId?: string | null; commenterName?: string; message: string;
  }) {
    return this.model.findOneAndUpdate(
      { shopId: input.shopId, commentId: input.commentId },
      { $setOnInsert: { ...input, status: 'pending', receivedAt: new Date() } },
      { new: true, upsert: true, setDefaultsOnInsert: true },
    ).exec();
  }

  async markResponded(shopId: string, commentId: string, aiReply: string) {
    return this.model.findOneAndUpdate(
      { shopId, commentId }, { $set: { status: 'responded', aiReply, error: null } }, { new: true },
    ).exec();
  }

  async markFailed(shopId: string, commentId: string, error: string) {
    return this.model.findOneAndUpdate(
      { shopId, commentId }, { $set: { status: 'failed', error: error.slice(0, 1000) } }, { new: true },
    ).exec();
  }

  findPendingByShop(shopId: string, limit = 100) {
    return this.model.find({ shopId, status: 'pending' }).sort({ receivedAt: 1 }).limit(limit).lean().exec();
  }

  findByShop(shopId: string) {
    return this.model.find({ shopId }).sort({ receivedAt: -1 }).limit(300).lean().exec();
  }
}