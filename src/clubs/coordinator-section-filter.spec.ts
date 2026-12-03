import { coordinatorSectionFilter } from './coordinator-section-filter';

describe('coordinatorSectionFilter', () => {
  it('returns undefined (whole club) without the coordinator grant', () => {
    expect(coordinatorSectionFilter(undefined)).toBeUndefined();
    expect(coordinatorSectionFilter({})).toBeUndefined();
    expect(
      coordinatorSectionFilter({ coordinatorSectionIds: [1] }),
    ).toBeUndefined();
  });

  it('returns the covered sections under the coordinator grant', () => {
    expect(
      coordinatorSectionFilter({
        coordinatorSectionGrant: true,
        coordinatorSectionIds: [2, 3],
      }),
    ).toEqual([2, 3]);
  });

  it('fails closed to no sections when the grant carries no list', () => {
    expect(coordinatorSectionFilter({ coordinatorSectionGrant: true })).toEqual(
      [],
    );
  });
});
