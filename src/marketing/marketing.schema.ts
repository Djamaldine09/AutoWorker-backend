import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';

@Schema({ timestamps: true })
export class MarketingDraft {
  @Prop({ required: true, index: true }) shopId: string;
  @Prop({ required: true, maxlength: 120 }) name: string;
  @Prop({ required: true, enum: ['awareness', 'messages', 'traffic', 'engagement', 'sales'] }) objective: string;
  @Prop({ required: true, maxlength: 120 }) city: string;
  @Prop({ type: [String], required: true, enum: ['facebook', 'instagram'] }) platforms: string[];
  @Prop({ required: true, min: 1, max: 100000000 }) dailyBudget: number;
  @Prop({ required: true, min: 1, max: 90 }) duration: number;
  @Prop({ required: true, min: 1 }) totalBudget: number;
  @Prop({ required: true, enum: ['MGA'], default: 'MGA' }) currency: string;
  @Prop({ required: true, enum: ['SIMULATION'], default: 'SIMULATION' }) mode: string;
  @Prop({ required: true, enum: ['DRAFT','PAUSED','ARCHIVED'], default: 'DRAFT' }) status: string;
  @Prop({ required: true, enum: [0], default: 0 }) actualSpend: number;
  @Prop({type:String,default:'MG'}) country?:string;
  @Prop({type:Number,default:18}) ageMin?:number;
  @Prop({type:Number,default:65}) ageMax?:number;
  @Prop({type:String,default:'',maxlength:2000}) creativeText?:string;
  @Prop({ type: String }) adAccountId?: string;
  @Prop({ type: String }) adAccountCurrency?: string;
  @Prop({ type: String }) productId?: string;
  @Prop({ type: String }) publicationId?: string;
  @Prop({ type: Number }) mgaPerEur?: number;
  @Prop({ type: Number }) totalEurCents?: number;
  @Prop({type:String,enum:['NONE','PENDING','CAMPAIGN','ADSET','CREATIVE','AD'],default:'NONE'}) sandboxStage?:string;
  @Prop({type:String}) sandboxPendingStep?:string;
  @Prop({type:String}) sandboxCampaignId?:string;
  @Prop({type:String}) sandboxAdSetId?:string;
  @Prop({type:String}) sandboxCreativeId?:string;
  @Prop({type:String}) sandboxAdId?:string;
  createdAt: Date;
  updatedAt: Date;
}
export const MarketingDraftSchema = SchemaFactory.createForClass(MarketingDraft);
MarketingDraftSchema.index({ shopId: 1, createdAt: -1 });

// Manual bookkeeping only; never an attribution signal or a modification of the order.
@Schema({timestamps:true})
export class MarketingOrderLink {
  @Prop({required:true,index:true}) shopId:string;
  @Prop({required:true,index:true}) draftId:string;
  @Prop({required:true}) orderId:string;
}
export const MarketingOrderLinkSchema=SchemaFactory.createForClass(MarketingOrderLink);
MarketingOrderLinkSchema.index({shopId:1,orderId:1},{unique:true});
MarketingOrderLinkSchema.index({shopId:1,draftId:1});
