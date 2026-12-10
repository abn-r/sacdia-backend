import type { Prisma } from '@prisma/client';

/** Accounting period of a movement. */
export type FinancePeriod = { year: number; month: number };

/** A closed period that forced a history row (`closed_periods` element). */
export type ClosedPeriodEntry = FinancePeriod & { closed_at: string | null };

export type FinanceHistoryAction = 'create' | 'update' | 'delete';

/** Fields of a movement that the history tracks. */
export type FinanceTrackedValues = {
  amount: number;
  description: string | null;
  finance_category_id: number;
  finance_date: Date;
  year: number;
  month: number;
};

export type FinanceChangeValue = string | number | boolean | null;
export type FinanceChanges = Record<
  string,
  { from: FinanceChangeValue; to: FinanceChangeValue }
>;

const TRACKED_FIELDS = [
  'amount',
  'description',
  'finance_category_id',
  'finance_date',
  'year',
  'month',
] as const satisfies ReadonlyArray<keyof FinanceTrackedValues>;

/**
 * (year, month) of a date. `finances.finance_date` is a `@db.Date` column, so
 * Prisma hands it over at 00:00 UTC and `new Date('YYYY-MM-DD')` is also UTC:
 * the UTC getters are the only ones that never shift a month-end date.
 */
export function periodOf(date: Date): FinancePeriod {
  return { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1 };
}

export function samePeriod(a: FinancePeriod, b: FinancePeriod): boolean {
  return a.year === b.year && a.month === b.month;
}

/** Orders periods ascending and drops duplicates. */
export function uniqueSortedPeriods(
  periods: ReadonlyArray<FinancePeriod>,
): FinancePeriod[] {
  const byKey = new Map<string, FinancePeriod>();
  for (const p of periods) {
    byKey.set(`${p.year}-${p.month}`, { year: p.year, month: p.month });
  }
  return [...byKey.values()].sort(
    (a, b) => a.year - b.year || a.month - b.month,
  );
}

/** `YYYY-MM-DD` of a date-only value. */
export function dateOnly(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function serialize(
  field: keyof FinanceTrackedValues,
  values: FinanceTrackedValues,
): FinanceChangeValue {
  if (field === 'finance_date') return dateOnly(values.finance_date);
  if (field === 'description') return values.description ?? null;
  return values[field];
}

/** `{field: {from, to}}` of the tracked fields whose value really changed. */
export function diffFields(
  before: FinanceTrackedValues,
  after: FinanceTrackedValues,
): FinanceChanges {
  const changes: FinanceChanges = {};
  for (const field of TRACKED_FIELDS) {
    const from = serialize(field, before);
    const to = serialize(field, after);
    if (from !== to) changes[field] = { from, to };
  }
  return changes;
}

/** Create: the initial value of every tracked field, with `from: null`. */
export function createChanges(values: FinanceTrackedValues): FinanceChanges {
  const changes: FinanceChanges = {};
  for (const field of TRACKED_FIELDS) {
    changes[field] = { from: null, to: serialize(field, values) };
  }
  return changes;
}

export const DELETE_CHANGES: FinanceChanges = {
  active: { from: true, to: false },
};

export function toClosedPeriodEntry(
  period: FinancePeriod,
  closedAt: Date | null,
): ClosedPeriodEntry {
  return {
    year: period.year,
    month: period.month,
    closed_at: closedAt ? closedAt.toISOString() : null,
  };
}

/** Row for `finance_post_closing_changes` (insert-only table). */
export function buildHistoryRow(args: {
  financeId: number;
  clubId: number;
  clubSectionId: number | null;
  action: FinanceHistoryAction;
  from: FinancePeriod;
  to: FinancePeriod;
  closedPeriods: ClosedPeriodEntry[];
  note: string;
  changes: FinanceChanges;
  actorUserId: string;
}): Prisma.finance_post_closing_changesUncheckedCreateInput {
  return {
    finance_id: args.financeId,
    club_id: args.clubId,
    club_section_id: args.clubSectionId,
    action: args.action,
    from_year: args.from.year,
    from_month: args.from.month,
    to_year: args.to.year,
    to_month: args.to.month,
    closed_periods: args.closedPeriods as unknown as Prisma.InputJsonValue,
    note: args.note,
    changes: args.changes as unknown as Prisma.InputJsonValue,
    actor_user_id: args.actorUserId,
  };
}
