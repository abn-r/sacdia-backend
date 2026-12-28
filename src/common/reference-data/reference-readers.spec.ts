import { coordinatorScopeIncludesSection } from '../authorization/coordinator-section-scope';
import { EcclesiasticalYearService } from '../services/ecclesiastical-year.service';
import { InstitutionalHierarchyService } from '../services/institutional-hierarchy.service';
import { forgetReferenceData } from './reference-memory';
import { applicationClientStub } from './reference-memory.testing';

describe('reference data readers', () => {
  afterEach(() => jest.useRealTimers());

  it('hierarchy: queries once and stamps as_of on every call', async () => {
    jest.useFakeTimers({ now: new Date('2026-05-01T10:00:00.000Z') });
    const $queryRaw = jest
      .fn()
      .mockResolvedValue([{ division_id: 1, as_of: new Date(0) }]);
    const prisma = applicationClientStub({ $queryRaw });
    const service = new InstitutionalHierarchyService(prisma);

    const first = await service.resolveCurrent({ clubId: 6 });
    jest.advanceTimersByTime(1_000);
    const second = await service.resolveCurrent({ clubId: 6, unionId: 2 });

    expect($queryRaw).toHaveBeenCalledTimes(1);
    expect(first.as_of).toEqual(new Date('2026-05-01T10:00:00.000Z'));
    expect(second.as_of).toEqual(new Date('2026-05-01T10:00:01.000Z'));

    await service.resolveCurrent({ unionId: 6 });
    forgetReferenceData(prisma, 'clubs');
    await service.resolveCurrent({ unionId: 6 });
    await service.resolveCurrent({ clubId: 6 });
    expect($queryRaw).toHaveBeenCalledTimes(3);
  });

  it('hierarchy: a missing row is not remembered', async () => {
    const $queryRaw = jest.fn().mockResolvedValue([]);
    const service = new InstitutionalHierarchyService(
      applicationClientStub({ $queryRaw }),
    );

    await expect(service.resolveCurrent({ clubId: 6 })).rejects.toThrow();
    await expect(service.resolveCurrent({ clubId: 6 })).rejects.toThrow();

    expect($queryRaw).toHaveBeenCalledTimes(2);
  });

  it('coordinator scope: a remembered inactive section stays outside', async () => {
    const findUnique = jest.fn().mockResolvedValue({
      club_section_id: 22,
      active: false,
      club_type_id: 2,
      clubs: { active: true, local_field_id: 50, districlub_type_id: 7 },
    });
    const findFirst = jest.fn().mockResolvedValue({ assignment_id: 'a' });
    const prisma = applicationClientStub({
      club_sections: { findUnique },
      coordinator_assignments: { findFirst },
    });

    await expect(
      coordinatorScopeIncludesSection(prisma, 'user', 22),
    ).resolves.toBe(false);
    await expect(
      coordinatorScopeIncludesSection(prisma, 'user', 22),
    ).resolves.toBe(false);

    expect(findUnique).toHaveBeenCalledTimes(1);
    expect(findFirst).not.toHaveBeenCalled();
  });

  it('closing month: remembered until the year cache is invalidated', async () => {
    const findFirst = jest.fn().mockResolvedValue({ year_id: 1 });
    const years = new EcclesiasticalYearService(
      applicationClientStub({ ecclesiastical_years: { findFirst } }),
      {} as never,
      {} as never,
    );

    await years.findYearClosingInMonth(2026, 12);
    await years.findYearClosingInMonth(2026, 12);
    expect(findFirst).toHaveBeenCalledTimes(1);

    await years.findYearClosingInMonth(2026, 11);
    years.invalidateCurrentYearCache();
    await years.findYearClosingInMonth(2026, 12);
    expect(findFirst).toHaveBeenCalledTimes(3);
  });
});
