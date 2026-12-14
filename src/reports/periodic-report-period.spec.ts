import {
  buildReportPeriod,
  ecclesiasticalQuarterOf,
  ecclesiasticalQuarterPeriod,
  ecclesiasticalQuarters,
  ecclesiasticalYearPeriod,
  isPastGrace,
  quarterLabel,
  reportsToday,
  startOfDayInTimeZone,
} from './periodic-report-period';

const utc = (iso: string) => new Date(`${iso}T00:00:00Z`);

const calendarYear = {
  start_date: utc('2026-01-01'),
  end_date: utc('2026-12-31'),
};
const octSepYear = {
  start_date: utc('2025-10-01'),
  end_date: utc('2026-09-30'),
};

describe('periodic report periods', () => {
  it('builds a half-open quarter: the day after the last day is the exclusive end', () => {
    const q2 = ecclesiasticalQuarterPeriod(calendarYear, 2);

    expect(q2.startDate).toEqual(utc('2026-04-01'));
    expect(q2.endDate).toEqual(utc('2026-06-30'));
    expect(q2.endExclusiveDate).toEqual(utc('2026-07-01'));
    expect(q2.months).toEqual([
      { year: 2026, month: 4 },
      { year: 2026, month: 5 },
      { year: 2026, month: 6 },
    ]);
  });

  it('puts the Mexico City midnights on the timestamp bounds (UTC-6, no DST)', () => {
    const q2 = ecclesiasticalQuarterPeriod(calendarYear, 2);
    expect(q2.startInstant).toEqual(new Date('2026-04-01T06:00:00Z'));
    // A timestamp at 23:30 local on June 30 (05:30Z on July 1) is inside.
    expect(q2.endExclusiveInstant).toEqual(new Date('2026-07-01T06:00:00Z'));
    expect(new Date('2026-07-01T05:30:00Z') < q2.endExclusiveInstant).toBe(
      true,
    );
  });

  it('computes the start of a civil day in a zone with DST', () => {
    // New York is UTC-4 in July and UTC-5 in January.
    expect(startOfDayInTimeZone(2026, 7, 1, 'America/New_York')).toEqual(
      new Date('2026-07-01T04:00:00Z'),
    );
    expect(startOfDayInTimeZone(2026, 1, 1, 'America/New_York')).toEqual(
      new Date('2026-01-01T05:00:00Z'),
    );
  });

  it('covers exactly the months of a non-calendar ecclesiastical year', () => {
    const year = ecclesiasticalYearPeriod({
      start_date: utc('2025-10-01'),
      end_date: utc('2026-09-30'),
    });

    expect(year.months).toHaveLength(12);
    expect(year.months[0]).toEqual({ year: 2025, month: 10 });
    expect(year.months[11]).toEqual({ year: 2026, month: 9 });
    expect(year.endExclusiveDate).toEqual(utc('2026-10-01'));
  });

  it('handles a single-month period', () => {
    expect(
      buildReportPeriod(utc('2026-02-01'), utc('2026-02-28')).months,
    ).toEqual([{ year: 2026, month: 2 }]);
  });

  it('reportsToday uses the Mexico City civil day, not the UTC day', () => {
    // 03:00Z on Jan 2 is still Jan 1 evening in Mexico City.
    expect(reportsToday(new Date('2026-01-02T03:00:00Z'))).toEqual(
      utc('2026-01-01'),
    );
  });

  it('isPastGrace: the period must have ended MORE than graceDays ago', () => {
    const end = utc('2026-06-30');
    expect(isPastGrace(end, utc('2026-07-15'), 15)).toBe(false);
    expect(isPastGrace(end, utc('2026-07-16'), 15)).toBe(true);
    expect(isPastGrace(end, utc('2026-07-01'), 0)).toBe(true);
  });

  it('counts the quarters of an Oct-Sep year from its start_date', () => {
    const q1 = ecclesiasticalQuarterPeriod(octSepYear, 1);
    expect(q1.startDate).toEqual(utc('2025-10-01'));
    expect(q1.endDate).toEqual(utc('2025-12-31'));

    const q2 = ecclesiasticalQuarterPeriod(octSepYear, 2);
    expect(q2.months).toEqual([
      { year: 2026, month: 1 },
      { year: 2026, month: 2 },
      { year: 2026, month: 3 },
    ]);

    const q4 = ecclesiasticalQuarterPeriod(octSepYear, 4);
    expect(q4.startDate).toEqual(utc('2026-07-01'));
    expect(q4.endDate).toEqual(octSepYear.end_date);
  });

  it('the four quarters of a Jan-Dec year are the calendar quarters', () => {
    const quarters = ecclesiasticalQuarters(calendarYear);
    expect(quarters.map((q) => q.period.startDate)).toEqual([
      utc('2026-01-01'),
      utc('2026-04-01'),
      utc('2026-07-01'),
      utc('2026-10-01'),
    ]);
    expect(quarters[3].period.endDate).toEqual(utc('2026-12-31'));
  });

  it('ecclesiasticalQuarterOf reads the quarter inside the year, null outside', () => {
    expect(ecclesiasticalQuarterOf(utc('2025-10-01'), octSepYear)).toBe(1);
    expect(ecclesiasticalQuarterOf(utc('2026-01-15'), octSepYear)).toBe(2);
    expect(ecclesiasticalQuarterOf(utc('2026-09-30'), octSepYear)).toBe(4);
    expect(ecclesiasticalQuarterOf(utc('2026-10-01'), octSepYear)).toBeNull();
    expect(ecclesiasticalQuarterOf(utc('2026-04-01'), calendarYear)).toBe(2);
  });

  it('labels a quarter with its year and months', () => {
    expect(quarterLabel(calendarYear, 1)).toBe('T1 2026 · ene – mar');
    expect(quarterLabel(octSepYear, 1)).toBe('T1 2025–2026 · oct – dic');
    expect(quarterLabel(octSepYear, 4, 'en')).toBe('Q4 2025–2026 · Jul – Sep');
  });
});
