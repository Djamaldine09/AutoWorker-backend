import { MarketingService, validateDraft } from './marketing.service';

describe('Marketing draft validation', () => {
  const input = { name: 'Test', city: 'Antananarivo', objective: 'awareness', platforms: ['facebook', 'instagram'], dailyBudget: 10000, duration: 7 };
  it('calculates the total on the server and ignores activation and shop fields', () => {
    const draft = validateDraft({ ...input, status: 'ACTIVE', actualSpend: 500, shopId: 'other', totalBudget: 1 });
    expect(draft).toMatchObject({ totalBudget: 70000, mode: 'SIMULATION', status: 'DRAFT', actualSpend: 0 });
    expect(draft).not.toHaveProperty('shopId');
  });
  it.each([{ dailyBudget: -1 }, { duration: 0 }, { dailyBudget: 1.5 }, { duration: 91 }, { platforms: ['facebook', 'facebook'] }, { objective: 'invalid' }, { ageMin: 17 }, { ageMax: 66 }, { country: 'XX' }, { creativeText: 'x'.repeat(2001) }])('rejects invalid values %p', patch => {
    expect(() => validateDraft({ ...input, ...patch })).toThrow();
  });
});


describe('Dedicated merchant sandbox boundary', () => {
  function service(bindings:unknown, live='false'){
    const platform={findShop:jest.fn().mockResolvedValue({status:'active',metaPageId:'123'})};
    const config={get:jest.fn((key:string)=>({
      META_ADS_LIVE_ENABLED:live,
      META_ADS_SANDBOX_ACCOUNT_ID:'act_999',
      META_ADS_SHOP_SANDBOX_BINDINGS:JSON.stringify(bindings),
    } as Record<string,string>)[key])};
    return new MarketingService({db:{collection:()=>({findOne:jest.fn().mockResolvedValue(null)})}} as never,platform as never,config as never,{} as never,{} as never,{} as never,{} as never);
  }
  it('fails closed without a dedicated binding',async()=>expect(await service({}).sandboxAvailability('shop')).toMatchObject({enabled:false}));
  it('rejects reuse of the administrator account',async()=>expect(await service({shop:{accountId:'act_999',pageId:'123'}}).sandboxAvailability('shop')).toMatchObject({enabled:false}));
  it('rejects a duplicated account across shops',async()=>expect(await service({shop:{accountId:'act_888',pageId:'123'},other:{accountId:'act_888',pageId:'456'}}).sandboxAvailability('shop')).toMatchObject({enabled:false}));
  it('rejects a mismatched Page',async()=>expect(await service({shop:{accountId:'act_888',pageId:'456'}}).sandboxAvailability('shop')).toMatchObject({enabled:false}));
  it('reports a dedicated matching binding as configured',async()=>expect(await service({shop:{accountId:'act_888',pageId:'123'}}).sandboxAvailability('shop')).toMatchObject({enabled:true,accountId:'act_888'}));
  it('explains why a shared admin account is refused',async()=>expect(await service({shop:{accountId:'act_999',pageId:'123'}}).sandboxAvailability('shop')).toMatchObject({enabled:false,message:expect.stringContaining('Super Admin')}));
  it('blocks all shop sandbox writes without explicit live=false',async()=>expect(service({shop:{accountId:'act_888',pageId:'123'}},'true').advanceSandbox('shop','123',{})).rejects.toThrow());
});
