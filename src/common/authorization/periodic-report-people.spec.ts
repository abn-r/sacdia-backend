import {
  assignmentOverlaps,
  findPeriodAssignments,
  findPeriodMemberIds,
} from './periodic-report-people';

const range = {
  startDate: new Date('2026-04-01T00:00:00Z'),
  endExclusiveDate: new Date('2026-07-01T00:00:00Z'),
};

describe('periodic report people', () => {
  it('findPeriodAssignments reads the overlap of the period with roles and dates', async () => {
    const prisma = {
      club_role_assignments: {
        findMany: jest.fn().mockResolvedValue([
          {
            user_id: 'a',
            club_section_id: 7,
            start_date: new Date('2026-01-01T00:00:00Z'),
            end_date: null,
            roles: { role_name: 'director' },
          },
        ]),
      },
    };

    const rows = await findPeriodAssignments(prisma as never, [7], range);

    expect(rows).toEqual([
      {
        user_id: 'a',
        club_section_id: 7,
        start_date: new Date('2026-01-01T00:00:00Z'),
        end_date: null,
        role_name: 'director',
      },
    ]);
    const where = prisma.club_role_assignments.findMany.mock.calls[0][0].where;
    expect(where.club_section_id).toEqual({ in: [7] });
    expect(where.start_date).toEqual({ lt: range.endExclusiveDate });
    expect(where.AND).toEqual([
      { OR: [{ status: { in: ['active', 'ended'] } }, { status: null }] },
      { OR: [{ end_date: null }, { end_date: { gte: range.startDate } }] },
    ]);
  });

  it('findPeriodMemberIds returns distinct users and skips the query without sections', async () => {
    const prisma = {
      club_role_assignments: {
        findMany: jest
          .fn()
          .mockResolvedValue([
            { user_id: 'a' },
            { user_id: 'b' },
            { user_id: 'a' },
          ]),
      },
    };

    expect(await findPeriodMemberIds(prisma as never, [7], range)).toEqual([
      'a',
      'b',
    ]);
    expect(await findPeriodMemberIds(prisma as never, [], range)).toEqual([]);
    expect(prisma.club_role_assignments.findMany).toHaveBeenCalledTimes(1);
  });

  it('assignmentOverlaps mirrors the date part of the overlap where', () => {
    const day = (iso: string) => new Date(`${iso}T00:00:00Z`);
    const may10 = {
      startDate: day('2026-05-10'),
      endExclusiveDate: day('2026-05-11'),
    };
    expect(
      assignmentOverlaps(
        { start_date: day('2026-05-10'), end_date: null },
        may10,
      ),
    ).toBe(true);
    expect(
      assignmentOverlaps(
        { start_date: day('2026-05-11'), end_date: null },
        may10,
      ),
    ).toBe(false);
    expect(
      assignmentOverlaps(
        { start_date: day('2026-01-01'), end_date: day('2026-05-10') },
        may10,
      ),
    ).toBe(true);
    expect(
      assignmentOverlaps(
        { start_date: day('2026-01-01'), end_date: day('2026-05-09') },
        may10,
      ),
    ).toBe(false);
  });
});
