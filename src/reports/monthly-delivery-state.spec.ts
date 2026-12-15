import {
  isYearClosed,
  monthlyCutAt,
  parseMonthlyCutDay,
  resolveMonthlyState,
} from './monthly-delivery-state';

const CUT = new Date('2026-12-05T23:00:00.000Z');
const BEFORE = new Date('2026-12-03T12:00:00.000Z');
const AFTER = new Date('2026-12-14T18:00:00.000Z');

const state = (
  report: { status: string; has_club_data: boolean } | null,
  now: Date,
  enrollmentStatus: string | null = 'active',
  yearClosed = false,
) =>
  resolveMonthlyState({
    report,
    enrollmentStatus,
    yearClosed,
    cutAt: CUT,
    now,
  });

describe('monthly delivery state', () => {
  it('parses the cut day with the default and bounds of the auto-generation', () => {
    expect(parseMonthlyCutDay(null)).toBe(5);
    expect(parseMonthlyCutDay('10')).toBe(10);
    expect(parseMonthlyCutDay('29')).toBe(5);
    expect(parseMonthlyCutDay('x')).toBe(5);
  });

  it('a regular month is cut on day N of the next month at 23:00 UTC', () => {
    expect(monthlyCutAt(2026, 11, 5)).toEqual(CUT);
    expect(monthlyCutAt(2026, 12, 5)).toEqual(
      new Date('2027-01-05T23:00:00.000Z'),
    );
  });

  it('the closing month is cut at the start of E + 1 in Mexico City', () => {
    expect(
      monthlyCutAt(2026, 9, 5, {
        end_date: new Date('2026-09-30T00:00:00.000Z'),
      }),
    ).toEqual(new Date('2026-10-01T06:00:00.000Z'));
  });

  it('a submitted report is delivered, or empty without club data, at any time', () => {
    expect(
      state({ status: 'submitted', has_club_data: true }, BEFORE).state,
    ).toBe('delivered');
    expect(state({ status: 'submitted', has_club_data: false }, AFTER)).toEqual(
      {
        state: 'empty',
        capture_kind: null,
        days_late: 0,
        late_reason: null,
      },
    );
  });

  it.each([
    [null, 'not_opened'],
    [{ status: 'draft', has_club_data: false }, 'empty'],
    [{ status: 'draft', has_club_data: true }, 'with_data'],
    [{ status: 'generated', has_club_data: true }, 'generated'],
  ])('before the cut a report %j is in capture (%s)', (report, kind) => {
    expect(state(report, BEFORE)).toEqual(
      expect.objectContaining({ state: 'capture', capture_kind: kind }),
    );
  });

  it('after the cut anything not submitted is late, in whole days', () => {
    expect(state(null, AFTER)).toEqual({
      state: 'late',
      capture_kind: null,
      days_late: 8,
      late_reason: null,
    });
  });

  it('a late month says why when the enrollment is pending or the year closed', () => {
    expect(state(null, AFTER, 'pending').late_reason).toBe(
      'enrollment_pending',
    );
    expect(state(null, AFTER, 'active', true).late_reason).toBe('year_closed');
  });

  it('a month closed undelivered (enrollment never validated) is final, never late', () => {
    const closed = { status: 'closed_undelivered', has_club_data: false };
    expect(state(closed, AFTER, 'closed', true)).toEqual({
      state: 'closed_undelivered',
      capture_kind: null,
      days_late: 0,
      late_reason: null,
    });
    expect(state(closed, BEFORE).state).toBe('closed_undelivered');
  });

  it('a year is closed once inactive and past E + 1', () => {
    const year = {
      end_date: new Date('2026-12-31T00:00:00.000Z'),
      active: false,
    };
    expect(isYearClosed(year, new Date('2026-12-31T23:00:00.000Z'))).toBe(
      false,
    );
    expect(isYearClosed(year, new Date('2027-01-01T06:00:00.000Z'))).toBe(true);
    expect(
      isYearClosed({ ...year, active: true }, new Date('2027-02-01T00:00:00Z')),
    ).toBe(false);
  });
});
