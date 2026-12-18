import { gunzipSync } from 'node:zlib';
import {
  buildArchiveKey,
  buildRunId,
  gzipNdjson,
  monthWindowUtc,
  parseBooleanFlag,
  parseRetentionMonths,
  serializeNdjson,
  subtractMonthsUtc,
} from './audit-retention.util';

describe('audit retention util', () => {
  describe('parseRetentionMonths', () => {
    it('defaults to 24 when unset', () => {
      expect(parseRetentionMonths(undefined)).toBe(24);
      expect(parseRetentionMonths('')).toBe(24);
    });

    it('accepts positive integers, numeric or string', () => {
      expect(parseRetentionMonths(36)).toBe(36);
      expect(parseRetentionMonths('12')).toBe(12);
    });

    it.each([0, -1, '0', '-5', 'abc', 1.5, NaN])(
      'treats %p as invalid (null)',
      (raw) => {
        expect(parseRetentionMonths(raw)).toBeNull();
      },
    );
  });

  it('parseBooleanFlag reads booleans and "true"', () => {
    expect(parseBooleanFlag(true)).toBe(true);
    expect(parseBooleanFlag('TRUE')).toBe(true);
    expect(parseBooleanFlag(false)).toBe(false);
    expect(parseBooleanFlag(undefined)).toBe(false);
    expect(parseBooleanFlag('yes')).toBe(false);
  });

  describe('subtractMonthsUtc (cutoff math)', () => {
    it('subtracts 24 calendar months keeping the time of day', () => {
      expect(
        subtractMonthsUtc(
          new Date('2026-12-18T09:30:15.250Z'),
          24,
        ).toISOString(),
      ).toBe('2024-12-18T09:30:15.250Z');
    });

    it('crosses year boundaries', () => {
      expect(
        subtractMonthsUtc(
          new Date('2026-02-10T00:00:00.000Z'),
          3,
        ).toISOString(),
      ).toBe('2025-11-10T00:00:00.000Z');
    });

    it('clamps the day to the length of the target month', () => {
      expect(
        subtractMonthsUtc(
          new Date('2026-03-31T12:00:00.000Z'),
          1,
        ).toISOString(),
      ).toBe('2026-02-28T12:00:00.000Z');
      expect(
        subtractMonthsUtc(
          new Date('2028-02-29T12:00:00.000Z'),
          12,
        ).toISOString(),
      ).toBe('2027-02-28T12:00:00.000Z');
      expect(
        subtractMonthsUtc(
          new Date('2028-03-31T12:00:00.000Z'),
          1,
        ).toISOString(),
      ).toBe('2028-02-29T12:00:00.000Z');
    });
  });

  describe('monthWindowUtc (month grouping)', () => {
    it('returns the UTC calendar month that holds the instant', () => {
      const w = monthWindowUtc(new Date('2024-12-31T23:59:59.999Z'));

      expect(w.start.toISOString()).toBe('2024-12-01T00:00:00.000Z');
      expect(w.end.toISOString()).toBe('2025-01-01T00:00:00.000Z');
      expect([w.year, w.month]).toEqual(['2024', '12']);
    });

    it('groups by UTC, not by local time', () => {
      // 00:30 UTC on 1 Feb is still Jan 31 in Mexico City: it belongs to February.
      const w = monthWindowUtc(new Date('2025-02-01T00:30:00.000Z'));

      expect([w.year, w.month]).toEqual(['2025', '02']);
    });
  });

  describe('archive key', () => {
    it('builds YYYY/MM/<run>-part-<n>.ndjson.gz relative to the prefix', () => {
      const runId = buildRunId(new Date('2026-12-18T09:30:00.123Z'));

      expect(runId).toBe('20261218T093000Z');
      expect(buildArchiveKey({ year: '2024', month: '03' }, runId, 2)).toBe(
        '2024/03/20261218T093000Z-part-2.ndjson.gz',
      );
    });
  });

  describe('NDJSON serialization', () => {
    const rows = [
      {
        audit_log_id: 9007199254740993n,
        created_at: new Date('2024-01-02T03:04:05.000Z'),
        event_key: null,
        changes: { a: 1 },
      },
      {
        audit_log_id: 2n,
        created_at: new Date('2024-01-03T00:00:00.000Z'),
        event_key: null,
        changes: null,
      },
    ];

    it('writes one JSON per line with bigint as string and ISO dates', () => {
      const text = serializeNdjson(rows);
      const lines = text.trimEnd().split('\n');

      expect(text.endsWith('\n')).toBe(true);
      expect(lines).toHaveLength(2);
      expect(JSON.parse(lines[0])).toEqual({
        audit_log_id: '9007199254740993',
        created_at: '2024-01-02T03:04:05.000Z',
        event_key: null,
        changes: { a: 1 },
      });
      expect(JSON.parse(lines[1]).audit_log_id).toBe('2');
    });

    it('gzips to something that round-trips', () => {
      const out = gunzipSync(gzipNdjson(rows)).toString('utf-8');

      expect(out).toBe(serializeNdjson(rows));
    });
  });
});
