import { normalizePhone, providerOf, validAmount, testPhone, simulationResult, validProvider } from './payout.rules';
describe('Payout simulation rules',()=>{
  it('normalizes and detects operators',()=>{
    expect(normalizePhone('+261 34 12 300 01')).toBe('0341230001');
    expect(providerOf('0351230001')).toBe('mvola');
    expect(providerOf('0371230001')).toBe('orange-money');
    expect(providerOf('0361230001')).toBe('airtel-money');
    expect(()=>providerOf('0201230001')).toThrow();
  });
  it('rejects invalid amounts and operators',()=>{
    for(const value of [499,1000001,500.5,'500',NaN])expect(()=>validAmount(value)).toThrow();
    expect(validAmount(500)).toBe(500);expect(validAmount(1000000)).toBe(1000000);
    expect(()=>validProvider('card')).toThrow();
  });
  it('matches sandbox fixtures',()=>{
    expect(testPhone('orange-money','NOT_FOUND')).toBe('0321230002');
    expect(simulationResult('LIMIT')).toEqual({status:'FAILED',errorCode:'PAPI-9041'});
    expect(simulationResult('SUCCESS')).toEqual({status:'SUCCESS',errorCode:null});
  });
});
