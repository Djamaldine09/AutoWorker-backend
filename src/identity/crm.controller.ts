import { BadRequestException, Body, Controller, Get, NotFoundException, Param, Patch, Query, UseGuards } from '@nestjs/common';
import { InjectModel, Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import type { Model, HydratedDocument, PipelineStage } from 'mongoose';
import { Order } from '../orders/orders.schema';
import type { OrderDocument } from '../orders/orders.schema';
import { Conversation } from '../conversations/conversations.schema';
import type { ConversationDocument } from '../conversations/conversations.schema';
import { CurrentUser, Roles } from './auth.decorators';
import type { AuthenticatedUser } from './auth.decorators';
import { JwtAuthGuard, RolesGuard } from './auth.guard';

@Schema({ timestamps: true })
export class CrmProfile {
  @Prop({ required: true }) shopId: string;
  @Prop({ required: true }) senderId: string;
  @Prop({ type: String, default: '' }) note: string;
  @Prop({ type: [String], default: [] }) tags: string[];
}
export const CrmProfileSchema = SchemaFactory.createForClass(CrmProfile);
CrmProfileSchema.index({ shopId: 1, senderId: 1 }, { unique: true });

type ProfileDocument = HydratedDocument<CrmProfile>;
const segments = ['prospect', 'new', 'loyal'] as const;

@Controller('shop/clients')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('shop_owner')
export class CrmController {
  constructor(
    @InjectModel(Order.name) private readonly orders: Model<OrderDocument>,
    @InjectModel(Conversation.name) private readonly conversations: Model<ConversationDocument>,
    @InjectModel(CrmProfile.name) private readonly profiles: Model<ProfileDocument>,
  ) {}

  private shop(user: AuthenticatedUser): string {
    if (!user.shopId) throw new BadRequestException('Boutique introuvable.');
    return user.shopId;
  }

  @Get()
  async list(@CurrentUser() user: AuthenticatedUser, @Query('q') q?: string, @Query('segment') segment?: string, @Query('page') rawPage?: string) {
    const shopId = this.shop(user);
    const page = Number(rawPage ?? 1);
    if (!Number.isSafeInteger(page) || page < 1 || page > 10000 ||
        (q !== undefined && (typeof q !== 'string' || q.length > 120)) ||
        (segment && !segments.some(item => item === segment))) {
      throw new BadRequestException('Filtres CRM invalides.');
    }
    const paid = { $and: [{ $eq: ['$paymentStatus', 'verified'] }, { $ne: ['$status', 'cancelled'] }] };
    const filters: PipelineStage.Match[] = [
      ...(segment ? [{ $match: { segment } }] : []),
      ...(q?.trim() ? [{ $match: { $or: [{ name: { $regex: q.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\    const pipeline: PipelineStage[] = ['), $options: 'i' } }, { _id: { $regex: q.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\    const pipeline: PipelineStage[] = ['), $options: 'i' } }] } }] : []),
    ];
    const pipeline: PipelineStage[] = [
      { $match: { shopId, customerSenderId: { $type: 'string', $ne: '' } } },
      { $sort: { createdAt: -1 } },
      { $group: {
        _id: '$customerSenderId',
        name: { $first: '$customerName' },
        orderCount: { $sum: 1 },
        paidCount: { $sum: { $cond: [paid, 1, 0] } },
        eur: { $sum: { $cond: [{ $and: [paid, { $eq: [{ $ifNull: ['$currency', 'EUR'] }, 'EUR'] }] }, '$totalAmount', 0] } },
        mga: { $sum: { $cond: [{ $and: [paid, { $eq: ['$currency', 'MGA'] }] }, '$totalAmount', 0] } },
        lastActivity: { $max: '$createdAt' },
      } },
      { $unionWith: { coll: this.conversations.collection.name, pipeline: [
        { $match: { shopId, senderId: { $type: 'string', $ne: '' } } },
        { $project: { _id: '$senderId', name: { $literal: '' }, orderCount: { $literal: 0 }, paidCount: { $literal: 0 }, eur: { $literal: 0 }, mga: { $literal: 0 }, lastActivity: '$updatedAt' } },
      ] } },
      { $group: { _id: '$_id', name: { $max: '$name' }, orderCount: { $sum: '$orderCount' }, paidCount: { $sum: '$paidCount' }, eur: { $sum: '$eur' }, mga: { $sum: '$mga' }, lastActivity: { $max: '$lastActivity' } } },
      { $set: { segment: { $switch: { branches: [{ case: { $gte: ['$paidCount', 2] }, then: 'loyal' }, { case: { $eq: ['$paidCount', 1] }, then: 'new' }], default: 'prospect' } } } },
      { $facet: {
        stats: [{ $group: { _id: '$segment', count: { $sum: 1 } } }],
        items: [...filters, { $sort: { lastActivity: -1, _id: 1 } }, { $skip: (page - 1) * 20 }, { $limit: 20 }],
        total: [...filters, { $count: 'count' }],
      } },
    ];
    const [result] = await this.orders.aggregate(pipeline).allowDiskUse(true).exec();
    const items = result?.items ?? [];
    const metadata = await this.profiles.find({ shopId, senderId: { $in: items.map((item: { _id: string }) => item._id) } }).select('senderId tags').lean().exec();
    return { page, total: result?.total?.[0]?.count ?? 0, stats: result?.stats ?? [], items: items.map((item: { _id: string }) => ({ ...item, tags: metadata.find(profile => profile.senderId === item._id)?.tags ?? [] })) };
  }

  @Get(':senderId')
  async detail(@CurrentUser() user: AuthenticatedUser, @Param('senderId') senderId: string) {
    const shopId = this.shop(user);
    if (!senderId || senderId.length > 300) throw new BadRequestException('Contact invalide.');
    const [orders, conversation, profile, orderCount] = await Promise.all([
      this.orders.find({ shopId, customerSenderId: senderId }).select('customerName status paymentStatus totalAmount currency items createdAt').sort({ createdAt: -1 }).limit(30).lean().exec(),
      this.conversations.findOne({ shopId, senderId }).select('status messages updatedAt').lean().exec(),
      this.profiles.findOne({ shopId, senderId }).select('note tags').lean().exec(),
      this.orders.countDocuments({ shopId, customerSenderId: senderId }).exec(),
    ]);
    if (!orders.length && !conversation) throw new NotFoundException('Contact introuvable.');
    return { orders, orderCount, conversation, note: profile?.note ?? '', tags: profile?.tags ?? [] };
  }

  @Patch(':senderId')
  async update(@CurrentUser() user: AuthenticatedUser, @Param('senderId') senderId: string, @Body() body: { note?: unknown; tags?: unknown }) {
    const shopId = this.shop(user);
    if (!senderId || senderId.length > 300 || typeof body?.note !== 'string' || body.note.length > 4000 || !Array.isArray(body.tags) || body.tags.length > 10 || !body.tags.every(tag => typeof tag === 'string' && tag.trim().length > 0 && tag.trim().length <= 40)) {
      throw new BadRequestException('Note ou étiquettes invalides.');
    }
    const [order, conversation] = await Promise.all([this.orders.exists({ shopId, customerSenderId: senderId }), this.conversations.exists({ shopId, senderId })]);
    if (!order && !conversation) throw new NotFoundException('Contact introuvable.');
    const tags = [...new Set((body.tags as string[]).map(tag => tag.trim()))];
    const note = body.note.trim();
    await this.profiles.updateOne({ shopId, senderId }, { $set: { note, tags } }, { upsert: true, runValidators: true }).exec();
    return { note, tags };
  }
}
