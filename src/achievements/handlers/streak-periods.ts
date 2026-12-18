export type StreakUnit = 'day' | 'week' | 'month';

export const STREAK_UNITS: readonly StreakUnit[] = ['day', 'week', 'month'];

/**
 * Returns "YYYY-WNN" for the ISO week (Monday-based) of the given date.
 * Uses UTC getters to avoid local-timezone shifts on UTC-midnight inputs.
 */
export function getISOWeekKey(date: Date): string {
  const d = new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()),
  );
  const day = d.getUTCDay() === 0 ? 7 : d.getUTCDay();
  d.setUTCDate(d.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const weekNum = Math.ceil(
    ((d.getTime() - yearStart.getTime()) / 86400000 + 1) / 7,
  );
  return `${d.getUTCFullYear()}-W${String(weekNum).padStart(2, '0')}`;
}

/**
 * Convert a date to a sortable period key string:
 * day   -> "YYYY-MM-DD"
 * week  -> "YYYY-WNN" (ISO week)
 * month -> "YYYY-MM"
 */
export function toPeriodKey(date: Date, unit: StreakUnit): string {
  const d = new Date(date);
  switch (unit) {
    case 'day':
      return d.toISOString().slice(0, 10);
    case 'month':
      return d.toISOString().slice(0, 7);
    case 'week':
      return getISOWeekKey(d);
  }
}

/** Return the period key immediately before the given one. */
export function previousPeriodKey(key: string, unit: StreakUnit): string {
  switch (unit) {
    case 'day': {
      const d = new Date(key + 'T00:00:00Z');
      d.setUTCDate(d.getUTCDate() - 1);
      return d.toISOString().slice(0, 10);
    }
    case 'month': {
      const [year, month] = key.split('-').map(Number);
      const d = new Date(Date.UTC(year, month - 2, 1));
      return d.toISOString().slice(0, 7);
    }
    case 'week': {
      const [yearStr, weekPart] = key.split('-W');
      const year = parseInt(yearStr, 10);
      const week = parseInt(weekPart, 10);

      if (week > 1) {
        return `${year}-W${String(week - 1).padStart(2, '0')}`;
      }
      // Week 1 of year -> last week of previous year
      const dec28 = new Date(Date.UTC(year - 1, 11, 28));
      return getISOWeekKey(dec28);
    }
  }
}

/**
 * Current consecutive streak (in `unit` windows) for the given event dates.
 * Works backwards from the most recent period, forgiving up to `gracePeriod`
 * consecutive missed windows (grace resets on every hit).
 */
export function computeStreakFromDates(
  dates: Date[],
  unit: StreakUnit,
  gracePeriod = 0,
): number {
  if (dates.length === 0) return 0;

  const periodSet = new Set<string>();
  for (const date of dates) {
    periodSet.add(toPeriodKey(date, unit));
  }

  const periods = Array.from(periodSet).sort().reverse();
  if (periods.length === 0) return 0;

  let streak = 1;
  let missesLeft = gracePeriod;
  let currentPeriod = periods[0];

  for (let i = 1; i < 1000; i++) {
    const previous = previousPeriodKey(currentPeriod, unit);

    if (periodSet.has(previous)) {
      streak++;
      currentPeriod = previous;
      missesLeft = gracePeriod;
    } else if (missesLeft > 0) {
      missesLeft--;
      streak++; // grace gap counts as a forgiven period toward the streak
      currentPeriod = previous;
    } else {
      break;
    }
  }

  return streak;
}
