import { businessToday } from './business-today';

describe('businessToday', () => {
  it('stays on the Mexican calendar day after 18:00, when UTC is already tomorrow', () => {
    expect(businessToday(new Date('2026-12-27T01:45:00Z'))).toEqual(
      new Date('2026-12-26T00:00:00Z'),
    );
  });

  it('reads the day in the given zone', () => {
    expect(
      businessToday(new Date('2026-12-26T06:30:00Z'), 'America/Tijuana'),
    ).toEqual(new Date('2026-12-25T00:00:00Z'));
  });
});
