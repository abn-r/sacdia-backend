import {
  buildClassIndex,
  buildSectionAttendance,
  classIdsOnDate,
  countExpectedMembers,
  expectedPeopleOnDate,
  sectionAttendanceFromAssignments,
  type SectionExpectedPeople,
} from './activity-section-attendance';

const people: SectionExpectedPeople = {
  memberIds: ['dir', 'a', 'b', 'c'],
  boardIds: new Set(['dir']),
  classIdByUser: new Map([
    ['a', 10],
    ['b', 11],
  ]),
};

describe('countExpectedMembers (audience narrowing)', () => {
  it('all: every member of the section on the date', () => {
    expect(countExpectedMembers({ audience: 'all' }, people)).toBe(4);
    expect(countExpectedMembers({ audience: null }, people)).toBe(4);
  });

  it('board: only the board', () => {
    expect(countExpectedMembers({ audience: 'board' }, people)).toBe(1);
  });

  it('classes: the board plus members of a listed class', () => {
    expect(
      countExpectedMembers({ audience: 'classes', classes: [10] }, people),
    ).toBe(2);
    expect(
      countExpectedMembers({ audience: 'classes', classes: [10, 11] }, people),
    ).toBe(3);
    expect(
      countExpectedMembers({ audience: 'classes', classes: 'bad' }, people),
    ).toBe(1);
  });
});

describe('buildSectionAttendance', () => {
  const periodMembers = new Map([
    [7, new Set(['u7a', 'u7b'])],
    [8, new Set(['u8a'])],
  ]);

  it('joint: one entry per participating section, each counting its own members', () => {
    expect(
      buildSectionAttendance(
        {
          club_section_id: 7,
          activity_instances: [{ club_section_id: 7 }, { club_section_id: 8 }],
          is_joint: true,
          attendees: ['u7a', 'u8a', 'x'],
          audience: 'all',
        },
        periodMembers,
        new Map([
          [7, { ...people, memberIds: ['u7a', 'u7b'] }],
          [8, { ...people, memberIds: ['u8a'] }],
        ]),
      ),
    ).toEqual([
      { club_section_id: 7, present: 1, expected: 2 },
      { club_section_id: 8, present: 1, expected: 1 },
    ]);
  });

  it('non-joint: the owner counts every id', () => {
    expect(
      buildSectionAttendance(
        {
          club_section_id: 7,
          activity_instances: [{ club_section_id: 7 }],
          is_joint: false,
          attendees: ['u7a', 'x', 'y'],
        },
        periodMembers,
        null,
      ),
    ).toEqual([{ club_section_id: 7, present: 3, expected: null }]);
  });

  it('null roll stays null, [] is 0; a section without period members counts 0 in a joint', () => {
    expect(
      buildSectionAttendance(
        {
          club_section_id: 9,
          activity_instances: [],
          is_joint: true,
          attendees: null,
        },
        periodMembers,
        null,
      ),
    ).toEqual([{ club_section_id: 9, present: null, expected: null }]);
    expect(
      buildSectionAttendance(
        {
          club_section_id: 9,
          activity_instances: [],
          is_joint: true,
          attendees: ['u7a'],
        },
        periodMembers,
        null,
      ),
    ).toEqual([{ club_section_id: 9, present: 0, expected: null }]);
    expect(
      buildSectionAttendance(
        {
          club_section_id: 7,
          activity_instances: [],
          is_joint: false,
          attendees: [],
        },
        periodMembers,
        null,
      ),
    ).toEqual([{ club_section_id: 7, present: 0, expected: null }]);
  });
});

describe('class index', () => {
  const index = buildClassIndex(
    [
      {
        year_id: 1,
        start_date: new Date('2025-01-01T00:00:00Z'),
        end_date: new Date('2025-12-31T00:00:00Z'),
      },
      {
        year_id: 2,
        start_date: new Date('2026-01-01T00:00:00Z'),
        end_date: new Date('2026-12-31T00:00:00Z'),
      },
    ],
    [
      { club_section_id: 7, club_type_id: 1 },
      { club_section_id: 8, club_type_id: 2 },
    ],
    [
      { user_id: 'a', class_id: 2, ecclesiastical_year_id: 2, club_type_id: 1 },
      { user_id: 'a', class_id: 1, ecclesiastical_year_id: 2, club_type_id: 1 },
      { user_id: 'a', class_id: 5, ecclesiastical_year_id: 1, club_type_id: 1 },
      { user_id: 'a', class_id: 9, ecclesiastical_year_id: 2, club_type_id: 2 },
    ],
  );

  it('uses the newest enrollment of the year containing the date, in the section club type', () => {
    const may2026 = new Date('2026-05-10T00:00:00Z');
    expect(classIdsOnDate(index, 7, may2026).get('a')).toBe(2);
    expect(classIdsOnDate(index, 8, may2026).get('a')).toBe(9);
    expect(
      classIdsOnDate(index, 7, new Date('2025-05-10T00:00:00Z')).get('a'),
    ).toBe(5);
  });

  it('is empty outside every year or for an unknown section', () => {
    expect(
      classIdsOnDate(index, 7, new Date('2027-05-10T00:00:00Z')).size,
    ).toBe(0);
    expect(
      classIdsOnDate(index, 99, new Date('2026-05-10T00:00:00Z')).size,
    ).toBe(0);
  });
});

describe('expectedPeopleOnDate', () => {
  const row = (
    user: string,
    section: number,
    start: string,
    end: string | null,
    role: string | null,
  ) => ({
    user_id: user,
    club_section_id: section,
    start_date: new Date(`${start}T00:00:00Z`),
    end_date: end ? new Date(`${end}T00:00:00Z`) : null,
    role_name: role,
  });
  const rows = [
    row('a', 7, '2026-01-01', null, 'member'),
    row('b', 7, '2026-01-01', '2026-05-09', 'director'),
    row('b', 7, '2026-05-10', null, 'member'),
    row('c', 7, '2026-05-10', '2026-05-10', 'secretary'),
    row('d', 7, '2026-05-11', null, 'member'),
    row('e', 8, '2026-01-01', null, 'director'),
  ];

  it('counts members covering the day (start and end inclusive) and the board that day', () => {
    const people = expectedPeopleOnDate(
      rows,
      7,
      new Date('2026-05-10T00:00:00Z'),
      null,
    );
    expect([...people.memberIds].sort()).toEqual(['a', 'b', 'c']);
    // b was director until the day before; c is secretary that very day.
    expect([...people.boardIds]).toEqual(['c']);
    expect(people.classIdByUser.size).toBe(0);
  });

  it('feeds sectionAttendanceFromAssignments: present over the period, expected on the date', () => {
    expect(
      sectionAttendanceFromAssignments(
        {
          club_section_id: 7,
          activity_instances: [{ club_section_id: 8 }],
          activity_date: new Date('2026-05-10T00:00:00Z'),
          is_joint: true,
          attendees: ['d', 'e', 'x'],
          audience: 'board',
        },
        rows,
        {
          startDate: new Date('2026-04-01T00:00:00Z'),
          endExclusiveDate: new Date('2026-07-01T00:00:00Z'),
        },
        null,
      ),
    ).toEqual([
      { club_section_id: 7, present: 1, expected: 1 },
      { club_section_id: 8, present: 1, expected: 1 },
    ]);
  });

  it('expected is null only without activity_date', () => {
    expect(
      sectionAttendanceFromAssignments(
        {
          club_section_id: 7,
          activity_instances: [],
          activity_date: null,
          is_joint: false,
          attendees: [],
        },
        rows,
        {
          startDate: new Date('2026-04-01T00:00:00Z'),
          endExclusiveDate: new Date('2026-07-01T00:00:00Z'),
        },
        null,
      ),
    ).toEqual([{ club_section_id: 7, present: 0, expected: null }]);
  });
});
