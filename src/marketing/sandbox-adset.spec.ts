import { validateSandboxAdSet } from './sandbox.service';
describe('Sandbox Ad Set validation', () => {
 const valid = {accountId:'act_123',campaignId:'456',name:'Test',dailyMga:10000,duration:7,mgaPerEur:5000,country:'MG',ageMin:18,ageMax:65,platforms:['facebook','instagram']};
 it('computes budget in cents and ignores status supplied by client',()=>{const d=validateSandboxAdSet({...valid,status:'ACTIVE'});expect(d.totalMga).toBe(70000);expect(d.totalEurCents).toBe(1400);expect(d).not.toHaveProperty('status');});
 it.each([{ageMin:17},{ageMax:66},{duration:0},{mgaPerEur:0},{dailyMga:-1},{campaignId:'../me'},{platforms:['other']},{country:'XX'}])('rejects invalid input %p',patch=>expect(()=>validateSandboxAdSet({...valid,...patch})).toThrow());
});
