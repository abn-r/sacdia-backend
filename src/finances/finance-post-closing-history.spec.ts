import {
  createChanges,
  diffFields,
  periodOf,
  uniqueSortedPeriods,
} from './finance-post-closing-history';

const base = {
  amount: 100,
  description: null,
  finance_category_id: 1,
  finance_date: new Date('2026-01-31T00:00:00.000Z'),
  year: 2026,
  month: 1,
};

describe('finance post-closing history helpers', () => {
  it('periodOf reads a month-end date in UTC without shifting it', () => {
    expect(periodOf(new Date('2026-01-31T00:00:00.000Z'))).toEqual({
      year: 2026,
      month: 1,
    });
    expect(periodOf(new Date('2026-12-31'))).toEqual({ year: 2026, month: 12 });
  });

  it('diffFields returns only the fields that changed', () => {
    expect(
      diffFields(base, {
        ...base,
        amount: 150,
        finance_date: new Date('2026-02-01T00:00:00.000Z'),
        month: 2,
      }),
    ).toEqual({
      amount: { from: 100, to: 150 },
      finance_date: { from: '2026-01-31', to: '2026-02-01' },
      month: { from: 1, to: 2 },
    });
    expect(diffFields(base, { ...base })).toEqual({});
  });

  it('createChanges sets every field with from: null', () => {
    const changes = createChanges(base);
    expect(Object.keys(changes)).toHaveLength(6);
    expect(changes.description).toEqual({ from: null, to: null });
    expect(changes.finance_date).toEqual({ from: null, to: '2026-01-31' });
  });

  it('uniqueSortedPeriods orders ascending and dedupes', () => {
    expect(
      uniqueSortedPeriods([
        { year: 2026, month: 3 },
        { year: 2025, month: 12 },
        { year: 2026, month: 3 },
      ]),
    ).toEqual([
      { year: 2025, month: 12 },
      { year: 2026, month: 3 },
    ]);
  });
});
