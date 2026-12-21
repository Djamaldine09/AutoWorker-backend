import { BadRequestException, ConflictException, Injectable, ServiceUnavailableException, BadGatewayException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import axios from 'axios';
import { normalizePhone, providerOf, validAmount, validProvider, validScenario, testPhone, simulationResult } from './payout.rules';
import type { PayoutSettings, PayoutSimulation } from './payout.schema';
function validate<T>(fn:()=>T):T {try{return fn();}catch(e){throw new BadRequestException(e instanceof Error?e.message:'Données invalides.');}}
@Injectable()
export class PayoutService {
  constructor(
    @InjectModel('PayoutSettings') private readonly settings:Model<PayoutSettings>,
    @InjectModel('PayoutSimulation') private readonly simulations:Model<PayoutSimulation>,
    private readonly config:ConfigService,
  ){}
  async getSettings(shopId:string){
    const row=await this.settings.findOne({shopId}).lean().exec();
    return {phoneNumber:row?.phoneNumber??'',provider:row?.provider??null,mode:'LOCAL_SIMULATION',liveEnabled:false};
  }
  async saveSettings(shopId:string,value:unknown){
    const phoneNumber=validate(()=>normalizePhone(value));
    const provider=validate(()=>providerOf(phoneNumber));
    await this.settings.updateOne({shopId},{$set:{phoneNumber,provider}},{upsert:true}).exec();
    return this.getSettings(shopId);
  }
  async list(shopId:string){
    return this.simulations.find({shopId}).sort({createdAt:-1}).limit(100).select('-shopId -__v').lean().exec();
  }
  async simulate(shopId:string,body:Record<string,unknown>){
    const provider=validate(()=>validProvider(body?.provider));
    const amount=validate(()=>validAmount(body?.amount));
    const scenario=validate(()=>validScenario(body?.scenario));
    const reference=body?.reference;
    if(typeof reference!=='string'||!/^SIM-[a-zA-Z0-9_-]{8,80}$/.test(reference))throw new BadRequestException('Référence de simulation invalide.');
    const phoneNumber=testPhone(provider,scenario);
    const entry={shopId,reference,provider,amount,scenario,phoneNumber,fee:50,totalDebit:amount+50,status:'PENDING',errorCode:null};
    await this.simulations.init();
    try{await this.simulations.updateOne({shopId,reference},{$setOnInsert:entry},{upsert:true}).exec();}
    catch(e){if((e as {code?:number})?.code!==11000)throw e;}
    const row=await this.simulations.findOne({shopId,reference}).lean().exec();
    if(!row||row.amount!==amount||row.provider!==provider||row.scenario!==scenario)throw new ConflictException('Référence déjà utilisée avec des paramètres différents.');
    return {reference:row.reference,status:row.status,amount:row.amount,fee:row.fee,totalDebit:row.totalDebit,mode:'LOCAL_SIMULATION'};
  }
  async refresh(shopId:string){
    const cutoff=new Date(Date.now()-5000);
    for(const scenario of ['SUCCESS','NOT_FOUND','LIMIT','REFUSED'] as const){
      await this.simulations.updateMany({shopId,status:'PENDING',scenario,createdAt:{$lte:cutoff}},{$set:simulationResult(scenario)}).exec();
    }
    return this.list(shopId);
  }
  private async papiRead(path:string){
    const token=this.config.get<string>('PAPI_PAYOUT_SANDBOX_API_KEY');
    if(this.config.get<string>('PAPI_PAYOUT_READ_ENABLED')!=='true'||!token)throw new ServiceUnavailableException('Lecture Papi Sandbox non configurée.');
    try{
      const {data}=await axios.get('https://app.papi.mg/engine/api'+path,{headers:{Token:token,'Accept-Language':'fr'},timeout:10000,maxRedirects:0});
      if(!data||typeof data.data!=='object'||data.data===null)throw new Error('Réponse invalide');
      return data.data;
    }catch{
      throw new BadGatewayException('Lecture Papi impossible.');
    }
  }
  balances(){return this.papiRead('/v1/balances');}
  fees(rawProvider:unknown,rawAmount:unknown){
    const provider=validate(()=>validProvider(rawProvider));
    const amount=validate(()=>validAmount(typeof rawAmount==='string'&&/^\d+$/.test(rawAmount)?Number(rawAmount):rawAmount));
    return this.papiRead('/v1/'+provider+'/payouts/fees?amount='+amount);
  }
}
