import { BadGatewayException, BadRequestException, ConflictException, Injectable, NotFoundException, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { Model, Schema } from 'mongoose';
import axios from 'axios';
import { normalizePhone, testPhone, validAmount, validProvider, validScenario } from './payout.rules';
import type { Provider, Scenario } from './payout.rules';

export interface SandboxPayout {
  reference:string; provider:Provider; scenario:Scenario; phoneNumber:string;
  amount:number; fee:number; totalDebit:number; status:'UNKNOWN'|'PENDING'|'SUCCESS'|'FAILED';
  papiReference?:string; tokenHash?:string; errorCode?:string|null; createdAt:Date;
}
export const SandboxPayoutSchema = new Schema<SandboxPayout>({
  reference:{type:String,required:true,unique:true},provider:{type:String,required:true},
  scenario:{type:String,required:true},phoneNumber:{type:String,required:true},
  amount:{type:Number,required:true},fee:{type:Number,required:true},totalDebit:{type:Number,required:true},
  status:{type:String,required:true},papiReference:String,tokenHash:String,errorCode:String,
},{timestamps:true});
function validate<T>(fn:()=>T):T {try{return fn();}catch(e){throw new BadRequestException(e instanceof Error?e.message:'Données invalides.');}}
const hash=(v:string)=>createHash('sha256').update(v).digest('hex');
function equalHex(a:string,b:string){return /^[a-f0-9]{64}$/.test(a)&&/^[a-f0-9]{64}$/.test(b)&&timingSafeEqual(Buffer.from(a,'hex'),Buffer.from(b,'hex'));}
export function verifyPayoutSignature(raw:Buffer|undefined,header:string|undefined,secret:string,now=Math.floor(Date.now()/1000)){
  if(!raw||!header||!secret)return false;
  const parts=header.split(',').map(p=>p.trim());
  const times=parts.filter(p=>p.startsWith('t='));
  if(times.length!==1||!/^t=\d{1,12}$/.test(times[0]))return false;
  const t=times[0].slice(2);
  if(Math.abs(now-Number(t))>300)return false;
  const expected=createHmac('sha256',secret).update(t+'.').update(raw).digest('hex');
  return parts.filter(p=>p.startsWith('v1=')).some(p=>equalHex(p.slice(3),expected));
}
function publicRow(row:SandboxPayout){
  return {reference:row.reference,provider:row.provider,scenario:row.scenario,phoneNumber:row.phoneNumber,
    amount:row.amount,fee:row.fee,totalDebit:row.totalDebit,status:row.status,papiReference:row.papiReference??null,
    errorCode:row.errorCode??null,createdAt:row.createdAt,mode:'PAPI_SANDBOX'};
}
function codeOf(e:unknown){if(!axios.isAxiosError(e))return null;const code=e.response?.data?.error?.code;return typeof code==='string'&&/^[A-Z0-9_-]{1,80}$/.test(code)?code:null;}

@Injectable()
export class PapiSandboxService {
  constructor(@InjectModel('SandboxPayout') private readonly rows:Model<SandboxPayout>,private readonly config:ConfigService){}
  private token(){
    const token=this.config.get<string>('PAPI_PAYOUT_SANDBOX_API_KEY');
    if(this.config.get<string>('PAPI_PAYOUT_READ_ENABLED')!=='true'||!token)throw new ServiceUnavailableException('Clé Papi Sandbox ou lecture non configurée.');
    return token;
  }
  private secret(){return this.config.get<string>('PAPI_PAYOUT_SANDBOX_SIGNING_SECRET')??'';}
  private writeEnabled(){return this.config.get<string>('PAPI_PAYOUT_SANDBOX_WRITE_ENABLED')==='true'&&this.config.get<string>('PAPI_PAYOUT_READ_ENABLED')==='true'&&!!this.config.get<string>('PAPI_PAYOUT_SANDBOX_API_KEY')&&/^pwhsec_[a-f0-9]{64}$/.test(this.secret());}
  status(){return {mode:'PAPI_SANDBOX',liveEnabled:false,writeEnabled:this.writeEnabled(),readEnabled:this.config.get<string>('PAPI_PAYOUT_READ_ENABLED')==='true'&&!!this.config.get<string>('PAPI_PAYOUT_SANDBOX_API_KEY'),signingConfigured:/^pwhsec_[a-f0-9]{64}$/.test(this.secret())};}
  private async call(method:'GET'|'POST',path:string,body?:object):Promise<Record<string,unknown>>{
    const token=this.token();
    try{
      const response=await axios.request({method,url:'https://app.papi.mg/engine/api'+path,data:body,headers:{Token:token,'Accept-Language':'fr'},timeout:10000,maxRedirects:0});
      const data=response.data?.data;
      if(!data||typeof data!=='object'||Array.isArray(data))throw new Error('Invalid response');
      return data as Record<string,unknown>;
    }catch(e){
      const code=codeOf(e);
      if(code==='PAPI-9000')throw new ServiceUnavailableException('Clé de production refusée : utilisez exclusivement une application Sandbox.');
      if(code==='PAPI-9008')throw new NotFoundException('Reversement introuvable chez Papi (PAPI-9008).');
      throw new BadGatewayException('Papi : '+(code??'réponse indisponible. Réutilisez la même référence.'));
    }
  }
  async quote(rawProvider:unknown,rawAmount:unknown){
    const provider=validate(()=>validProvider(rawProvider));
    const amount=validate(()=>validAmount(typeof rawAmount==='string'&&/^\d+$/.test(rawAmount)?Number(rawAmount):rawAmount));
    const fee=await this.call('GET','/v1/'+provider+'/payouts/fees?amount='+amount);
    const balance=await this.call('GET','/v1/'+provider+'/balance');
    if(fee.provider!==provider||fee.currency!=='MGA'||fee.amount!==amount||fee.fee!==50||fee.totalDebit!==amount+50||balance.provider!==provider||balance.currency!=='MGA'||typeof balance.available!=='number'||!Number.isSafeInteger(balance.available)||balance.available<0)throw new ServiceUnavailableException('Réponse incompatible avec les règles Sandbox.');
    return {provider,amount,fee:50,totalDebit:amount+50,available:balance.available,payoutEnabled:balance.payoutEnabled===true,mode:'PAPI_SANDBOX'};
  }
  private ref(raw:unknown){if(typeof raw!=='string'||!/^AW-SBX-[a-f0-9-]{36}$/.test(raw))throw new BadRequestException('Référence Sandbox invalide.');return raw;}
  private async find(reference:string){
    const row=await this.rows.findOne({reference}).lean().exec();
    if(!row)throw new NotFoundException('Reversement local introuvable.');
    return row;
  }
  async list(){return (await this.rows.find().sort({createdAt:-1}).limit(100).lean().exec()).map(publicRow);}
  private async apply(row:SandboxPayout,data:Record<string,unknown>){
    const status=data.payoutStatus;
    const phone=validate(()=>normalizePhone(data.phoneNumber));
    const token=data.notificationToken;
    const papiReference=data.papiPayoutReference;
    if(data.reference!==row.reference||data.provider!==row.provider||data.amount!==row.amount||data.currency!=='MGA'||phone!==row.phoneNumber||data.fee!==row.fee||data.totalDebit!==row.totalDebit||typeof token!=='string'||!token||typeof papiReference!=='string'||!papiReference||!['PENDING','SUCCESS','FAILED'].includes(String(status)))throw new BadGatewayException('Réponse Papi incohérente.');
    const tokenHash=hash(token);
    if((row.tokenHash&&!equalHex(row.tokenHash,tokenHash))||(row.papiReference&&row.papiReference!==papiReference))throw new ConflictException('Identité du reversement incohérente.');
    const err=data.error as {code?:unknown}|null|undefined;
    const errorCode=typeof err?.code==='string'&&/^[A-Z0-9_-]{1,80}$/.test(err.code)?err.code:null;
    await this.rows.updateOne({reference:row.reference,status:{$in:['UNKNOWN','PENDING']},$and:[{$or:[{tokenHash:{$exists:false}},{tokenHash}]},{$or:[{papiReference:{$exists:false}},{papiReference}]}]},{$set:{status,papiReference,tokenHash,errorCode}}).exec();
    return publicRow(await this.find(row.reference));
  }
  async create(body:Record<string,unknown>){
    if(!this.writeEnabled())throw new ServiceUnavailableException('Écriture Sandbox désactivée ou secret de signature manquant.');
    const reference=this.ref(body?.reference);
    const provider=validate(()=>validProvider(body?.provider));
    const amount=validate(()=>validAmount(body?.amount));
    const scenario=validate(()=>validScenario(body?.scenario));
    // Never accept a caller-supplied destination or any live payout path.
    const phoneNumber=testPhone(provider,scenario);
    await this.rows.init();
    try{await this.rows.updateOne({reference},{$setOnInsert:{reference,provider,scenario,phoneNumber,amount,fee:50,totalDebit:amount+50,status:'UNKNOWN'}},{upsert:true}).exec();}
    catch(e){if((e as {code?:number})?.code!==11000)throw e;}
    const row=await this.find(reference);
    if(row.provider!==provider||row.scenario!==scenario||row.amount!==amount)throw new ConflictException('Référence déjà utilisée avec d’autres paramètres.');
    if(row.status==='SUCCESS'||row.status==='FAILED')return publicRow(row);
    if(row.status==='PENDING')return this.refresh(reference);
    // Reconcile a lost response before attempting any POST.
    try{return await this.refresh(reference);}catch(e){if(!(e instanceof NotFoundException))throw e;}
    const quote=await this.quote(provider,amount);
    if(!quote.payoutEnabled||quote.available<quote.totalDebit)throw new BadRequestException('Portefeuille Sandbox indisponible ou solde insuffisant.');
    const data=await this.call('POST','/v1/'+provider+'/payouts',{amount,reference,description:'AutoWorker - test Sandbox uniquement',phoneNumber,currency:'MGA',notificationUrl:'https://autoworker-backend.onrender.com/papi/payout/sandbox/webhook'});
    return this.apply(row,data);
  }
  async refresh(rawReference:unknown){
    const reference=this.ref(rawReference);const row=await this.find(reference);
    if(row.status==='SUCCESS'||row.status==='FAILED')return publicRow(row);
    const data=await this.call('GET','/v1/'+row.provider+'/payouts/'+reference);
    return this.apply(row,data);
  }
  async webhook(raw:Buffer|undefined,signature:string|undefined,body:Record<string,unknown>){
    if(!verifyPayoutSignature(raw,signature,this.secret()))throw new UnauthorizedException('Signature Papi invalide.');
    if(body?.event!=='PAYOUT'||!['SUCCESS','FAILED'].includes(String(body.payoutStatus)))throw new BadRequestException('Notification invalide.');
    const row=await this.find(this.ref(body.merchantPayoutReference));
    if(body.provider!==row.provider||body.amount!==row.amount||body.fee!==row.fee||body.currency!=='MGA'||typeof body.notificationToken!=='string'||typeof body.payoutReference!=='string')throw new BadRequestException('Notification incohérente.');
    // A callback can arrive before the creation response: read the authoritative record first.
    const data=await this.call('GET','/v1/'+row.provider+'/payouts/'+row.reference);
    if(data.notificationToken!==body.notificationToken||data.papiPayoutReference!==body.payoutReference||data.payoutStatus!==body.payoutStatus||(row.tokenHash&&!equalHex(row.tokenHash,hash(body.notificationToken))))throw new UnauthorizedException('Notification non confirmée par Papi.');
    await this.apply(row,data);
    return {received:true};
  }
}
