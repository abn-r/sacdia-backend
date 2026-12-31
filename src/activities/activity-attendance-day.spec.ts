import { isBeforeActivityDay } from './activity-attendance-day';

describe('isBeforeActivityDay', () => {
  const saturday = new Date('2027-01-16T00:00:00.000Z');

  it('opens at midnight of the local field, not of UTC', () => {
    // 16 Jan 00:00 in Mexico City is 06:00 UTC.
    const midnight = new Date('2027-01-16T06:00:00.000Z');
    const zone = 'America/Mexico_City';

    expect(
      isBeforeActivityDay(saturday, zone, new Date(midnight.getTime() - 1)),
    ).toBe(true);
    expect(isBeforeActivityDay(saturday, zone, midnight)).toBe(false);
    expect(isBeforeActivityDay(saturday, 'America/Tijuana', midnight)).toBe(
      true,
    );
  });

  it('stays open after the day and for an activity without a date', () => {
    const later = new Date('2027-03-01T12:00:00.000Z');
    expect(isBeforeActivityDay(saturday, null, later)).toBe(false);
    expect(isBeforeActivityDay(null, null, later)).toBe(false);
  });
});
