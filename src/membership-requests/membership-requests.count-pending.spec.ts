import { MembershipRequestsService } from './membership-requests.service';
import { photoStorageStub } from '../common/testing/member-photo-storage.testing';

function setup(
  candidates: Array<{ user_id: string; club_section_id?: number | null }> = [],
) {
  const prisma = {
    club_role_assignments: {
      findMany: jest.fn().mockResolvedValue(candidates),
      aggregate: jest.fn().mockResolvedValue({
        _count: { _all: 9 },
        _min: { created_at: new Date('2026-03-01') },
      }),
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
    photoStorageStub() as never,
  );
  return { service, prisma, consentGate };
}

describe('MembershipRequestsService pending counts', () => {
  afterEach(() => jest.useRealTimers());

  it('countPendingInSections uses the base where of listPending, narrowed by the section scope', async () => {
    const { service, prisma } = setup();

    await service.listPending(10, 'viewer-1').catch(() => undefined);
    const listWhere =
      prisma.club_role_assignments.findMany.mock.calls[0][0].where;
    const sectionWhere = { club_section_id: { in: [10] } };
    const count = await service.countPendingInSections(sectionWhere);

    const { club_section_id, ...base } = listWhere;
    expect(club_section_id).toBe(10);
    expect(prisma.club_role_assignments.aggregate).toHaveBeenCalledWith({
      where: { ...base, club_sections: { is: sectionWhere } },
      _count: { _all: true },
      _min: { created_at: true },
    });
    expect(base.status).toBe('pending');
    expect(base.active).toBe(true);
    expect(base.users).toBeDefined();
    expect(count).toBe(9);
  });

  it('countPending counts the rows of listPending: one per person, requests first', async () => {
    // The where carries "now": freeze it so both reads can be compared.
    jest.useFakeTimers({ now: new Date('2026-11-17T18:00:00.000Z') });
    const { service, prisma } = setup();
    const row = (assignment_id: string, user_id: string) => ({
      assignment_id,
      user_id,
      club_section_id: 10,
    });
    const requests = [row('p-1', 'minor-1'), row('p-2', 'adult-1')];
    const consentRows = [
      row('a-1', 'minor-1'), // already has a pending request
      row('a-2', 'minor-2'),
      row('a-3', 'minor-2'), // second role of the same person
    ];
    prisma.club_role_assignments.findMany.mockImplementation(
      ({ where }: { where: Record<string, any> }) =>
        Promise.resolve(
          where.assignment_id
            ? consentRows.filter((item) =>
                where.assignment_id.in.includes(item.assignment_id),
              )
            : where.AND
              ? consentRows
              : requests,
        ),
    );
    const present = jest
      .spyOn(service as any, 'presentPending')
      .mockImplementation((rows) => Promise.resolve(rows));

    const listed = await service.listPending(10, 'viewer-1');
    present.mockClear();
    const [listWhere, consentWhere] =
      prisma.club_role_assignments.findMany.mock.calls.map(
        ([args]) => args.where,
      );
    prisma.club_role_assignments.findMany.mockClear();

    await expect(service.countPending(10)).resolves.toBe(listed.length);
    expect(listed).toHaveLength(3);
    expect(
      prisma.club_role_assignments.findMany.mock.calls.map(
        ([args]) => args.where,
      ),
    ).toEqual([listWhere, consentWhere]);
    expect(present).not.toHaveBeenCalled();
  });

  it('countPendingInSections(null) counts every section', async () => {
    const { service, prisma } = setup();

    await service.countPendingInSections(null);

    const where = prisma.club_role_assignments.aggregate.mock.calls[0][0].where;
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
      prisma.club_role_assignments.aggregate.mock.calls[0][0].where;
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

  it('count and oldest of the approve scope come from ONE aggregate over the shared where', async () => {
    const { service, prisma } = setup();
    const sectionWhere = { club_section_id: { in: [10] } };

    const stats = await service.pendingInSectionsStats(sectionWhere);
    const count = await service.countPendingInSections(sectionWhere);
    const oldest = await service.oldestPendingInSections(sectionWhere);

    const calls = prisma.club_role_assignments.aggregate.mock.calls;
    // Three public reads, one aggregate each; none is a separate count().
    expect(calls).toHaveLength(3);
    for (const [args] of calls) {
      expect(args).toEqual({
        where: calls[0][0].where,
        _count: { _all: true },
        _min: { created_at: true },
      });
    }
    expect(stats).toEqual({ count: 9, oldest: new Date('2026-03-01') });
    expect(count).toBe(9);
    expect(oldest).toEqual(new Date('2026-03-01'));
  });

  it('oldestVerifyWorkAcrossSections takes the earliest upload among the counted requests', async () => {
    const { service, prisma, consentGate } = setup([
      { user_id: 'minor-1' },
      { user_id: 'minor-2' },
      { user_id: 'adult-1' },
    ]);
    consentGate.loadVerifyWorkSince.mockResolvedValue(
      new Map([
        ['minor-1', new Date('2026-05-01')],
        ['minor-2', new Date('2026-04-01')],
        ['not-a-candidate', new Date('2026-01-01')],
      ]),
    );

    const oldest = await service.oldestVerifyWorkAcrossSections([10, 11]);

    const where = prisma.club_role_assignments.findMany.mock.calls[0][0].where;
    expect(where.club_section_id).toEqual({ in: [10, 11] });
    expect(oldest).toEqual(new Date('2026-04-01'));
  });

  it('oldestVerifyWorkAcrossSections is null without sections and reads nothing', async () => {
    const { service, prisma } = setup();

    await expect(
      service.oldestVerifyWorkAcrossSections([]),
    ).resolves.toBeNull();
    expect(prisma.club_role_assignments.findMany).not.toHaveBeenCalled();
  });

  it('verifyWorkAcrossSections gives count and oldest from one candidates read and one lookup', async () => {
    const { service, prisma, consentGate } = setup([
      { user_id: 'minor-1' },
      { user_id: 'adult-1' },
    ]);

    const result = await service.verifyWorkAcrossSections([10]);

    expect(result).toEqual({ count: 1, oldest: new Date('2026-05-01') });
    // pending requests + active members with only the consent to verify
    expect(prisma.club_role_assignments.findMany).toHaveBeenCalledTimes(2);
    expect(consentGate.loadVerifyWorkSince).toHaveBeenCalledTimes(1);
  });
});
