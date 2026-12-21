import { Schema } from 'mongoose';
export interface PayoutSettings { shopId: string; phoneNumber: string; provider: string; }
export const PayoutSettingsSchema = new Schema<PayoutSettings>({
  shopId: {type:String, required:true, unique:true},
  phoneNumber: {type:String, required:true}, provider:{type:String,required:true},
}, {timestamps:true});
export interface PayoutSimulation {
  shopId:string; reference:string; provider:string; phoneNumber:string;
  amount:number; fee:number; totalDebit:number; scenario:string;
  status:string; errorCode:string|null; createdAt:Date;
}
export const PayoutSimulationSchema = new Schema<PayoutSimulation>({
  shopId:{type:String,required:true,index:true}, reference:{type:String,required:true},
  provider:{type:String,required:true},phoneNumber:{type:String,required:true},
  amount:{type:Number,required:true},fee:{type:Number,required:true},totalDebit:{type:Number,required:true},
  scenario:{type:String,required:true},status:{type:String,required:true},errorCode:{type:String,default:null},
}, {timestamps:true});
PayoutSimulationSchema.index({shopId:1, reference:1},{unique:true});
PayoutSimulationSchema.index({shopId:1, createdAt:-1});
