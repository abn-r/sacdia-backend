import {
  attendeeIdsOf,
  countSectionAttendance,
  findSectionPeriodActivities,
  participatingSectionIds,
  sectionPeriodActivitiesWhere,
  sectionTakesPart,
  toPeriodicActivityItems,
} from './periodic-report-activities';

const members = new Set(['u1', 'u2']);

describe('countSectionAttendance', () => {
  it('is null when the roll was never taken (attendees is not an array)', () => {
    for (const attendees of [null, undefined, { a: 1 }, 'u1']) {
      expect(
        countSectionAttendance({
          attendees,
          isJoint: false,
          sectionMemberIds: members,
        }),
      ).toBeNull();
      expect(
        countSectionAttendance({
          attendees,
          isJoint: true,
          sectionMemberIds: members,
        }),
      ).toBeNull();
    }
  });

  it('is 0 when the roll was taken and nobody came ([])', () => {
    expect(
      countSectionAttendance({
        attendees: [],
        isJoint: false,
        sectionMemberIds: members,
      }),
    ).toBe(0);
    expect(
      countSectionAttendance({
        attendees: [],
        isJoint: true,
        sectionMemberIds: members,
      }),
    ).toBe(0);
  });

  it('non-joint: counts every non-empty id, members or not', () => {
    expect(
      countSectionAttendance({
        attendees: ['u1', 'x1', '', 7, 'x2'],
        isJoint: false,
        sectionMemberIds: members,
      }),
    ).toBe(3);
  });

  it('joint: counts only the section members', () => {
    expect(
      countSectionAttendance({
        attendees: ['u1', 'x1', 'u2', 'x2'],
        isJoint: true,
        sectionMemberIds: members,
      }),
    ).toBe(2);
  });
});

describe('attendeeIdsOf', () => {
  it('keeps non-empty strings only', () => {
    expect(attendeeIdsOf(['a', '', null, 3, 'b'])).toEqual(['a', 'b']);
    expect(attendeeIdsOf(null)).toBeNull();
  });
});

describe('section participation', () => {
  const joint = {
    club_section_id: 7,
    activity_instances: [
      { club_section_id: 7, active: true },
      { club_section_id: 8 },
      { club_section_id: 9, active: false },
      { club_section_id: null },
    ],
  };

  it('lists the owner first, then active instances, once each', () => {
    expect(participatingSectionIds(joint)).toEqual([7, 8]);
  });

  it('a section without an active instance does not take part', () => {
    expect(sectionTakesPart(joint, 7)).toBe(true);
    expect(sectionTakesPart(joint, 8)).toBe(true);
    expect(sectionTakesPart(joint, 9)).toBe(false);
    expect(sectionTakesPart(joint, 10)).toBe(false);
  });

  it('builds the report where: active, period by activity_date, owner or active instance', () => {
    expect(
      sectionPeriodActivitiesWhere(7, {
        startDate: new Date('2026-04-01T00:00:00Z'),
        endExclusiveDate: new Date('2026-07-01T00:00:00Z'),
      }),
    ).toEqual({
      active: true,
      activity_date: {
        gte: new Date('2026-04-01T00:00:00Z'),
        lt: new Date('2026-07-01T00:00:00Z'),
      },
      OR: [
        { club_section_id: 7 },
        { activity_instances: { some: { club_section_id: 7, active: true } } },
      ],
    });
  });
});

describe('findSectionPeriodActivities', () => {
  it('orders by date, name and id', async () => {
    const prisma = {
      activities: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const range = {
      startDate: new Date('2026-04-01T00:00:00Z'),
      endExclusiveDate: new Date('2026-07-01T00:00:00Z'),
    };

    await findSectionPeriodActivities(prisma as never, 7, range);

    const args = prisma.activities.findMany.mock.calls[0][0];
    expect(args.where).toEqual(sectionPeriodActivitiesWhere(7, range));
    expect(args.orderBy).toEqual([
      { activity_date: 'asc' },
      { name: 'asc' },
      { activity_id: 'asc' },
    ]);
  });
});

describe('toPeriodicActivityItems', () => {
  it('maps rows to report items and drops rows without a date', () => {
    expect(
      toPeriodicActivityItems(
        [
          {
            activity_id: 1,
            activity_date: new Date('2026-05-10T00:00:00Z'),
            name: 'Gran evento',
            is_joint: true,
            attendees: ['u1', 'x1'],
            club_section_id: 7,
          },
          {
            activity_id: 2,
            activity_date: null,
            name: 'Sin fecha',
            is_joint: false,
            attendees: [],
            club_section_id: 7,
          },
        ],
        members,
      ),
    ).toEqual([
      {
        activity_id: 1,
        date: '2026-05-10',
        name: 'Gran evento',
        club_wide: true,
        attendees: 1,
      },
    ]);
  });
});
