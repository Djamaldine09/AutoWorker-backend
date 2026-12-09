import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { createHash } from 'node:crypto';
import { Schema } from 'mongoose';
import type { Model } from 'mongoose';

export const META_DM_RECEIPT = 'MetaDirectMessageReceipt';

interface MetaDirectMessageReceipt {
  _id: string;
  state: 'processing' | 'processed' | 'failed';
  createdAt: Date;
  finishedAt?: Date;
}

export const MetaDirectMessageReceiptSchema = new Schema<MetaDirectMessageReceipt>({
  _id: { type: String, required: true },
  state: { type: String, enum: ['processing', 'processed', 'failed'], required: true },
  createdAt: { type: Date, required: true, default: Date.now },
  finishedAt: { type: Date },
}, { versionKey: false });

// Keep receipts longer than ordinary webhook delivery retries.
MetaDirectMessageReceiptSchema.index({ createdAt: 1 }, { expireAfterSeconds: 30 * 24 * 60 * 60 });

@Injectable()
export class MetaDirectMessageDedupService {
  constructor(
    @InjectModel(META_DM_RECEIPT)
    private readonly receipts: Model<MetaDirectMessageReceipt>,
  ) {}

  async claim(platform: 'facebook' | 'instagram', pageId: string, mid: string): Promise<string | null> {
    const id = createHash('sha256').update(JSON.stringify([platform, pageId, mid])).digest('hex');
    try {
      // MongoDB's unique _id is atomic, including across concurrent instances.
      await this.receipts.create({ _id: id, state: 'processing', createdAt: new Date() });
      return id;
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === 11000) return null;
      throw error;
    }
  }

  async finish(id: string, state: 'processed' | 'failed'): Promise<void> {
    await this.receipts.updateOne({ _id: id }, { $set: { state, finishedAt: new Date() } }).exec();
  }
}
