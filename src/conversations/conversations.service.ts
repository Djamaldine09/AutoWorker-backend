import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Content } from '@google/genai';
import type { Model } from 'mongoose';
import { Conversation } from './conversations.schema';
import type { ConversationDocument, ConversationStatus } from './conversations.schema';

@Injectable()
export class ConversationService {
  constructor(
    @InjectModel(Conversation.name)
    private readonly conversationModel: Model<ConversationDocument>,
  ) {}

  async findByShop(shopId: string): Promise<ConversationDocument[]> {
    return this.conversationModel
      .find({ shopId })
      .sort({ updatedAt: -1 })
      .limit(100)
      .exec();
  }

  async getOrCreate(shopId: string, senderId: string): Promise<ConversationDocument> {
    return this.conversationModel
      .findOneAndUpdate(
        { shopId, senderId },
        { $setOnInsert: { shopId, senderId, status: 'ai_handling', messages: [] } },
        { new: true, upsert: true },
      )
      .exec();
  }

  async refreshCustomerProfile(
    shopId: string,
    senderId: string,
    platform: 'facebook' | 'instagram',
    fetchProfile: () => Promise<{ name: string | null; picture: string | null }>,
  ): Promise<void> {
    const existing = await this.conversationModel.findOne({ shopId, senderId }).select('platform profileFetchedAt').lean().exec();
    if (existing?.platform && existing.platform !== platform) return;
    if (existing?.profileFetchedAt && Date.now() - new Date(existing.profileFetchedAt).getTime() < 86400000) return;
    const profile = await fetchProfile();
    await this.conversationModel.updateOne(
      { shopId, senderId, $or: [{ platform }, { platform: { $exists: false } }, { platform: null }] },
      { $set: { platform, customerName: profile.name, profilePictureUrl: profile.picture, profileFetchedAt: new Date() }, $setOnInsert: { status: 'ai_handling', messages: [] } },
      { upsert: !existing, timestamps: false },
    ).exec();
  }

  async getStatus(shopId: string, senderId: string): Promise<ConversationStatus> {
    const conversation = await this.conversationModel
      .findOne({ shopId, senderId })
      .select({ status: 1 })
      .lean()
      .exec();
    return conversation?.status ?? 'ai_handling';
  }

  async updateStatus(
    shopId: string,
    conversationId: string,
    status: ConversationStatus,
  ): Promise<ConversationDocument> {
    if (!shopId.trim()) {
      throw new BadRequestException('La boutique est requise.');
    }

    const updated = await this.conversationModel
      .findOneAndUpdate(
        { _id: conversationId, shopId },
        { $set: { status } },
        { new: true, runValidators: true },
      )
      .exec();

    if (!updated) {
      throw new NotFoundException('Conversation introuvable');
    }

    return updated;
  }

  async appendMessage(
    shopId: string,
    senderId: string,
    role: 'user' | 'assistant',
    content: string,
  ): Promise<void> {
    await this.conversationModel
      .updateOne(
        { shopId, senderId },
        {
          $setOnInsert: { status: 'ai_handling' },
          $push: {
            messages: {
              $each: [{ role, content, timestamp: new Date() }],
              $slice: -30, // Conserve les 30 derniers messages pour maîtriser la taille du contexte
            },
          },
        },
        { upsert: true },
      )
      .exec();
  }

  async getRecentHistoryAsGeminiContents(
    shopId: string,
    senderId: string,
    limit = 12,
  ): Promise<Content[]> {
    const conv = await this.conversationModel
      .findOne({ shopId, senderId })
      .lean()
      .exec();

    if (!conv?.messages?.length) {
      return [];
    }

    const recent = conv.messages.slice(-limit);
    return recent.map((msg) => ({
      role: msg.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: msg.content }],
    }));
  }
}