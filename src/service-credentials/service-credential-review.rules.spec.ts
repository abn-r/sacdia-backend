import {
  clubTypeSlugOf,
  fileKindOf,
  neighborsOf,
  validityOf,
} from './service-credential-review.rules';
import {
  addDaysToDateOnly,
  requireDateOnly,
} from './service-credentials.constants';

const day = (value: string) => new Date(`${value}T00:00:00.000Z`);

describe('validityOf (date-only, like the role-requirement evaluator)', () => {
  const today = '2026-11-10';
  const horizon = '2027-01-09';

  it.each([
    [null, 'none'],
    ['2026-11-09', 'expired'],
    ['2026-11-10', 'expiring'],
    ['2027-01-09', 'expiring'],
    ['2027-01-10', 'valid'],
    ['2030-01-01', 'valid'],
  ])('expires %s is %s', (expires, expected) => {
    expect(validityOf(expires ? day(expires) : null, today, horizon)).toBe(
      expected,
    );
  });

  it('the horizon is today plus 60 days', () => {
    expect(addDaysToDateOnly(today, 60)).toBe(horizon);
    expect(addDaysToDateOnly('2026-12-31', 1)).toBe('2027-01-01');
  });

  it('rejects an invalid date-only value', () => {
    expect(() => requireDateOnly('2026-02-30')).toThrow();
  });
});

describe('fileKindOf', () => {
  it.each([
    ['application/pdf', 'x.bin', 'pdf'],
    ['image/jpeg', null, 'image'],
    ['image/png', null, 'image'],
    [null, 'Constancia.PDF', 'pdf'],
    [null, 'foto.jpeg', 'image'],
    ['application/octet-stream', 'foto.png', 'image'],
    [null, 'archivo.docx', null],
    [null, null, null],
  ])('%p / %p is %p', (mime, name, expected) => {
    expect(fileKindOf(mime, name)).toBe(expected);
  });
});

describe('clubTypeSlugOf', () => {
  it.each([
    ['Aventureros', 'aventureros'],
    ['Conquistadores', 'conquistadores'],
    ['Guías Mayores', 'guias-mayores'],
    ['guias mayores', 'guias-mayores'],
    ['Otro', null],
    [null, null],
  ])('%p is %p', (name, expected) => {
    expect(clubTypeSlugOf(name)).toBe(expected);
  });
});

describe('neighborsOf', () => {
  const row = (id: string, created: string, status = 'REJECTED') => ({
    credential_id: id,
    status,
    created_at: day(created),
    reviewed_at: status === 'PENDING_REVIEW' ? null : day(created),
  });

  it('previous is the most recent before, next the most recent after', () => {
    const a = row('a', '2026-01-01');
    const b = row('b', '2026-02-01');
    const c = row('c', '2026-03-01', 'APPROVED');
    const d = row('d', '2026-04-01', 'PENDING_REVIEW');
    const all = [d, c, b, a];
    expect(neighborsOf(b, all)).toEqual({
      previous: {
        status: 'REJECTED',
        submitted_at: a.created_at.toISOString(),
        reviewed_at: a.reviewed_at?.toISOString(),
      },
      next: {
        status: 'PENDING_REVIEW',
        submitted_at: d.created_at.toISOString(),
        reviewed_at: null,
      },
    });
    expect(neighborsOf(a, all).previous).toBeNull();
    expect(neighborsOf(d, all).next).toBeNull();
  });

  it('alone, both are null; ties break by id', () => {
    const only = row('a', '2026-01-01');
    expect(neighborsOf(only, [only])).toEqual({ previous: null, next: null });
    const x = row('a', '2026-01-01');
    const y = row('b', '2026-01-01');
    expect(neighborsOf(x, [x, y]).next).not.toBeNull();
    expect(neighborsOf(y, [x, y]).previous).not.toBeNull();
  });
});
