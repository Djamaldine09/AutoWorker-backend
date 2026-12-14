import { validateDraft } from './marketing.service';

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
