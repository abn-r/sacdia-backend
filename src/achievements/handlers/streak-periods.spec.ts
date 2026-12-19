import {
  computeStreakFromDates,
  getISOWeekKey,
  previousPeriodKey,
  toPeriodKey,
} from './streak-periods';

const d = (iso: string) => new Date(iso);

describe('streak-periods', () => {
  describe('toPeriodKey', () => {
    it('builds day, month and ISO week keys', () => {
      expect(toPeriodKey(d('2026-03-05T10:00:00Z'), 'day')).toBe('2026-03-05');
      expect(toPeriodKey(d('2026-03-05T10:00:00Z'), 'month')).toBe('2026-03');
      expect(toPeriodKey(d('2026-01-05T00:00:00Z'), 'week')).toBe('2026-W02');
    });

    it('assigns Dec 29 2025 (Monday) to ISO week 2026-W01', () => {
      expect(getISOWeekKey(d('2025-12-29T00:00:00Z'))).toBe('2026-W01');
    });
  });

  describe('previousPeriodKey', () => {
    it('steps back one day across a month boundary', () => {
      expect(previousPeriodKey('2026-03-01', 'day')).toBe('2026-02-28');
    });

    it('steps back one month across a year boundary', () => {
      expect(previousPeriodKey('2026-01', 'month')).toBe('2025-12');
    });

    it('steps back one week, and from W01 to the last week of the prior year', () => {
      expect(previousPeriodKey('2026-W05', 'week')).toBe('2026-W04');
      expect(previousPeriodKey('2026-W01', 'week')).toBe('2025-W52');
    });
  });

  describe('computeStreakFromDates', () => {
    it('returns 0 for no dates', () => {
      expect(computeStreakFromDates([], 'week')).toBe(0);
    });

    it('counts distinct consecutive weeks and ignores duplicates in a week', () => {
      expect(
        computeStreakFromDates(
          [
            d('2026-01-14T10:00:00Z'),
            d('2026-01-13T10:00:00Z'),
            d('2026-01-06T10:00:00Z'),
            d('2025-12-30T10:00:00Z'),
          ],
          'week',
        ),
      ).toBe(3);
    });

    it('stops at the first gap', () => {
      expect(
        computeStreakFromDates(
          [d('2026-01-14T10:00:00Z'), d('2025-12-30T10:00:00Z')],
          'week',
        ),
      ).toBe(1);
    });

    it('forgives gaps within the grace period', () => {
      expect(
        computeStreakFromDates(
          [d('2026-03-03T00:00:00Z'), d('2026-01-03T00:00:00Z')],
          'month',
          1,
        ),
        // Mar, forgiven Feb, Jan, plus the trailing forgiven Dec (legacy rule).
      ).toBe(4);
    });
  });
});
