import { resolveMemberClubs } from './member-active-club';

const assignment = (id: string, user: string, section: number) => ({
  assignment_id: id,
  user_id: user,
  club_section_id: section,
  club_sections: {
    club_type_id: 2,
    club_types: { club_type_id: 2, name: 'Conquistadores' },
    clubs: { club_id: section * 10, name: `Club ${section}` },
  },
});

describe('resolveMemberClubs', () => {
  const prisma = {
    users_pr: { findMany: jest.fn() },
    club_role_assignments: { findMany: jest.fn() },
  };

  beforeEach(() => {
    jest.resetAllMocks();
    prisma.users_pr.findMany.mockResolvedValue([]);
  });

  it('does not query without users', async () => {
    expect((await resolveMemberClubs(prisma as never, [])).size).toBe(0);
    expect(prisma.club_role_assignments.findMany).not.toHaveBeenCalled();
  });

  it('queries once for all users, active assignments only, newest first', async () => {
    prisma.club_role_assignments.findMany.mockResolvedValue([]);
    await resolveMemberClubs(prisma as never, ['u-1', 'u-2', 'u-1']);
    expect(prisma.club_role_assignments.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.club_role_assignments.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          user_id: { in: ['u-1', 'u-2'] },
          active: true,
          status: 'active',
          club_section_id: { not: null },
        },
        orderBy: { start_date: 'desc' },
      }),
    );
  });

  it('takes the latest assignment when there is no explicit one', async () => {
    prisma.club_role_assignments.findMany.mockResolvedValue([
      assignment('a-new', 'u-1', 5),
      assignment('a-old', 'u-1', 3),
    ]);
    const clubs = await resolveMemberClubs(prisma as never, ['u-1']);
    expect(clubs.get('u-1')).toEqual({
      club_id: 50,
      club_name: 'Club 5',
      club_section_id: 5,
      club_type: { club_type_id: 2, name: 'Conquistadores' },
    });
  });

  it('prefers users_pr.active_club_assignment_id when still active', async () => {
    prisma.users_pr.findMany.mockResolvedValue([
      { user_id: 'u-1', active_club_assignment_id: 'a-old' },
    ]);
    prisma.club_role_assignments.findMany.mockResolvedValue([
      assignment('a-new', 'u-1', 5),
      assignment('a-old', 'u-1', 3),
    ]);
    const clubs = await resolveMemberClubs(prisma as never, ['u-1']);
    expect(clubs.get('u-1')?.club_section_id).toBe(3);
  });

  it('falls back to the latest when the explicit assignment is no longer active', async () => {
    prisma.users_pr.findMany.mockResolvedValue([
      { user_id: 'u-1', active_club_assignment_id: 'gone' },
    ]);
    prisma.club_role_assignments.findMany.mockResolvedValue([
      assignment('a-new', 'u-1', 5),
    ]);
    const clubs = await resolveMemberClubs(prisma as never, ['u-1']);
    expect(clubs.get('u-1')?.club_section_id).toBe(5);
  });

  it('leaves users without assignment out of the map', async () => {
    prisma.club_role_assignments.findMany.mockResolvedValue([
      assignment('a-1', 'u-1', 5),
    ]);
    const clubs = await resolveMemberClubs(prisma as never, ['u-1', 'u-2']);
    expect(clubs.has('u-2')).toBe(false);
  });
});
