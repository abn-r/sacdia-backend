import { MembershipRequestsService } from './membership-requests.service';

function setup(
  candidates: Array<{ user_id: string; club_section_id?: number | null }> = [],
) {
  const prisma = {
    club_role_assignments: {
      findMany: jest.fn().mockResolvedValue(candidates),
      count: jest.fn().mockResolvedValue(9),
      groupBy: jest.fn().mockResolvedValue([
        { club_section_id: 10, _count: { _all: 2 } },
        { club_section_id: null, _count: { _all: 5 } },
      ]),
    },
    club_sections: {
      findMany: jest.fn().mockResolvedValue([
        {
          club_section_id: 10,
          clubs: { name: 'Club Orión' },
          club_types: { name: 'Conquistadores' },
        },
        { club_section_id: 11, clubs: null, club_types: null },
      ]),
    },
  };
  const consentGate = {
    loadVerifyWorkSince: jest
      .fn()
      .mockResolvedValue(new Map([['minor-1', new Date('2026-05-01')]])),
  };
  const service = new MembershipRequestsService(
    prisma as never,
    {} as never,
    {} as never,
    {} as never,
    consentGate as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
  );
  return { service, prisma, consentGate };
}

describe('MembershipRequestsService pending counts', () => {
  it('countPendingInSections uses the base where of listPending, narrowed by the section scope', async () => {
    const { service, prisma } = setup();

    await service.listPending(10, 'viewer-1').catch(() => undefined);
    const listWhere =
      prisma.club_role_assignments.findMany.mock.calls[0][0].where;
    const sectionWhere = { club_section_id: { in: [10] } };
    const count = await service.countPendingInSections(sectionWhere);

    const { club_section_id, ...base } = listWhere;
    expect(club_section_id).toBe(10);
    expect(prisma.club_role_assignments.count).toHaveBeenCalledWith({
      where: { ...base, club_sections: { is: sectionWhere } },
    });
    expect(base.status).toBe('pending');
    expect(base.active).toBe(true);
    expect(base.users).toBeDefined();
    expect(count).toBe(9);
  });

  it('countPendingInSections(null) counts every section', async () => {
    const { service, prisma } = setup();

    await service.countPendingInSections(null);

    const where = prisma.club_role_assignments.count.mock.calls[0][0].where;
    expect(where.club_sections).toBeUndefined();
    expect(where.status).toBe('pending');
  });

  it('countVerifyWorkAcrossSections reads the same candidates and counts only those with verify work', async () => {
    const { service, prisma, consentGate } = setup([
      { user_id: 'minor-1' },
      { user_id: 'adult-1' },
      { user_id: 'minor-1' },
    ]);

    const count = await service.countVerifyWorkAcrossSections([10, 11]);

    const where = prisma.club_role_assignments.findMany.mock.calls[0][0].where;
    expect(where.club_section_id).toEqual({ in: [10, 11] });
    expect(where.status).toBe('pending');
    expect(consentGate.loadVerifyWorkSince).toHaveBeenCalledWith(prisma, [
      'minor-1',
      'adult-1',
    ]);
    // Pending REQUESTS, not distinct minors: same as listVerifyWorkAcrossSections.total.
    expect(count).toBe(2);
  });

  it('countVerifyWorkAcrossSections is 0 without sections and reads nothing', async () => {
    const { service, prisma } = setup();

    await expect(service.countVerifyWorkAcrossSections([])).resolves.toBe(0);
    expect(prisma.club_role_assignments.findMany).not.toHaveBeenCalled();
  });

  it('countPendingBySection groups the same where as countPendingInSections', async () => {
    const { service, prisma } = setup();
    const sectionWhere = { club_section_id: { in: [10] } };

    await service.countPendingInSections(sectionWhere);
    const rows = await service.countPendingBySection(sectionWhere);

    const countWhere =
      prisma.club_role_assignments.count.mock.calls[0][0].where;
    expect(prisma.club_role_assignments.groupBy).toHaveBeenCalledWith({
      by: ['club_section_id'],
      where: countWhere,
      _count: { _all: true },
    });
    // A request without a section never reaches a picker.
    expect(rows).toEqual([{ club_section_id: 10, pending: 2 }]);
  });

  it('countVerifyWorkBySection tallies the verify work per section', async () => {
    const { service } = setup([
      { user_id: 'minor-1', club_section_id: 10 },
      { user_id: 'adult-1', club_section_id: 10 },
      { user_id: 'minor-1', club_section_id: 11 },
      { user_id: 'minor-1', club_section_id: null },
    ]);

    const rows = await service.countVerifyWorkBySection([10, 11]);

    expect(rows).toEqual([
      { club_section_id: 10, pending: 1 },
      { club_section_id: 11, pending: 1 },
    ]);
  });

  it('countVerifyWorkBySection reads nothing without sections', async () => {
    const { service, prisma } = setup();

    await expect(service.countVerifyWorkBySection([])).resolves.toEqual([]);
    expect(prisma.club_role_assignments.findMany).not.toHaveBeenCalled();
  });

  it('sectionNames maps each section to its club and club type', async () => {
    const { service, prisma } = setup();

    const names = await service.sectionNames([10, 11]);

    expect(prisma.club_sections.findMany.mock.calls[0][0].where).toEqual({
      club_section_id: { in: [10, 11] },
    });
    expect(names.get(10)).toEqual({
      club_name: 'Club Orión',
      club_type_name: 'Conquistadores',
    });
    expect(names.get(11)).toEqual({ club_name: null, club_type_name: null });
    await expect(service.sectionNames([])).resolves.toEqual(new Map());
  });
});
