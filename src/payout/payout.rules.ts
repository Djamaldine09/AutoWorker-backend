export const PROVIDERS = ['mvola', 'orange-money', 'airtel-money'] as const;
export type Provider = (typeof PROVIDERS)[number];
export type Scenario = 'SUCCESS' | 'NOT_FOUND' | 'LIMIT' | 'REFUSED';
export function normalizePhone(value: unknown): string {
  if (typeof value !== 'string') throw new Error('Numéro Mobile Money invalide.');
  const phone = value.trim().replace(/[\s-]/g, '').replace(/^\+261/, '0');
  if (!/^03\d{8}$/.test(phone)) throw new Error('Numéro Mobile Money invalide.');
  return phone;
}
export function providerOf(value: unknown): Provider {
  const phone = normalizePhone(value);
  if (/^03[458]/.test(phone)) return 'mvola';
  if (/^03[27]/.test(phone)) return 'orange-money';
  if (/^03[36]/.test(phone)) return 'airtel-money';
  throw new Error('Opérateur non pris en charge.');
}
export function validProvider(value: unknown): Provider {
  if (!PROVIDERS.includes(value as Provider)) throw new Error('Opérateur invalide.');
  return value as Provider;
}
export function validAmount(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 500 || value > 1000000) throw new Error('Montant entier entre 500 et 1 000 000 Ar requis.');
  return value;
}
export function validScenario(value: unknown): Scenario {
  if (value !== 'SUCCESS' && value !== 'NOT_FOUND' && value !== 'LIMIT' && value !== 'REFUSED') throw new Error('Scénario invalide.');
  return value;
}
export function testPhone(provider: Provider, scenario: Scenario): string {
  return {mvola:'034','orange-money':'032','airtel-money':'033'}[provider] + '123000' + {SUCCESS:'1',NOT_FOUND:'2',LIMIT:'3',REFUSED:'4'}[scenario];
}
export function simulationResult(scenario: Scenario) {
  return scenario === 'SUCCESS' ? {status:'SUCCESS', errorCode:null} : {status:'FAILED',errorCode:{NOT_FOUND:'PAPI-9040',LIMIT:'PAPI-9041',REFUSED:'PAPI-9042'}[scenario]};
}
