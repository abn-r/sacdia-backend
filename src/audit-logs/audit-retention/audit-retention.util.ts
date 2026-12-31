import { gzipSync } from 'node:zlib';

/** Default retention window: months of normal events kept in the database. */
export const DEFAULT_AUDIT_RETENTION_MONTHS = 24;

/**
 * Months to keep, from the raw env value. `null` means "invalid": a missing
 * value falls back to the default, anything that is not a positive integer
 * disables the job (the caller logs a warning).
 */
export function parseRetentionMonths(raw: unknown): number | null {
  if (raw === undefined || raw === null || raw === '') {
    return DEFAULT_AUDIT_RETENTION_MONTHS;
  }
  const value = typeof raw === 'number' ? raw : Number(String(raw).trim());
  return Number.isInteger(value) && value > 0 ? value : null;
}

export function parseBooleanFlag(raw: unknown): boolean {
  if (typeof raw === 'boolean') return raw;
  return (
    String(raw ?? '')
      .trim()
      .toLowerCase() === 'true'
  );
}

/**
 * `now` minus `months` calendar months in UTC, same time of day. The day is
 * clamped to the length of the target month (31 Mar - 1 month = 28/29 Feb).
 */
export function subtractMonthsUtc(now: Date, months: number): Date {
  const target = new Date(
    Date.UTC(
      now.getUTCFullYear(),
      now.getUTCMonth() - months,
      1,
      now.getUTCHours(),
      now.getUTCMinutes(),
      now.getUTCSeconds(),
      now.getUTCMilliseconds(),
    ),
  );
  const daysInTarget = new Date(
    Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0),
  ).getUTCDate();
  target.setUTCDate(Math.min(now.getUTCDate(), daysInTarget));
  return target;
}

export interface MonthWindow {
  /** Inclusive start: first instant of the UTC calendar month. */
  start: Date;
  /** Exclusive end: first instant of the next UTC month. */
  end: Date;
  /** Archive path segments, zero padded: 2026 / 03. */
  year: string;
  month: string;
}

/** The UTC calendar month that contains `instant`. */
export function monthWindowUtc(instant: Date): MonthWindow {
  const year = instant.getUTCFullYear();
  const month = instant.getUTCMonth();
  return {
    start: new Date(Date.UTC(year, month, 1)),
    end: new Date(Date.UTC(year, month + 1, 1)),
    year: String(year).padStart(4, '0'),
    month: String(month + 1).padStart(2, '0'),
  };
}

/** `20261218T093000Z`: sorts by time and is safe inside an object key. */
export function buildRunId(now: Date): string {
  return now
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}Z$/, 'Z');
}

/** Key relative to the bucket prefix (`audit-logs/archive`). */
export function buildArchiveKey(
  window: Pick<MonthWindow, 'year' | 'month'>,
  runId: string,
  part: number,
): string {
  return `${window.year}/${window.month}/${runId}-part-${part}.ndjson.gz`;
}

/**
 * One JSON object per line, every column. BigInt (`audit_log_id`) is written
 * as a string (JSON has no bigint); dates become ISO 8601 through toJSON.
 */
export function serializeNdjson(rows: readonly object[]): string {
  return (
    rows
      .map((row) =>
        JSON.stringify(row, (_key, value: unknown) =>
          typeof value === 'bigint' ? value.toString() : value,
        ),
      )
      .join('\n') + '\n'
  );
}

export function gzipNdjson(rows: readonly object[]): Buffer {
  return gzipSync(Buffer.from(serializeNdjson(rows), 'utf-8'));
}
