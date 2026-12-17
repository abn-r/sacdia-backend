import {
  activeAssignmentWhere,
  hasClubFilter,
  memberAssignmentWhere,
  normalizeReviewSearch,
  resolveMemberClubs,
  resolveSearchMatches,
} from './review-queue-filters';

describe('review-queue-filters', () => {
  it('normalizes the search text: trimmed, bounded, blank is undefined', () => {
    expect(normalizeReviewSearch('  nudos ')).toBe('nudos');
    expect(normalizeReviewSearch('   ')).toBeUndefined();
    expect(normalizeReviewSearch(undefined)).toBeUndefined();
    expect(normalizeReviewSearch('x'.repeat(150))).toHaveLength(100);
  });

  it('detects club filters (q alone is not one)', () => {
    expect(hasClubFilter({ q: 'a' })).toBe(false);
    expect(hasClubFilter({ club_id: 1 })).toBe(true);
    expect(hasClubFilter(undefined)).toBe(false);
  });

  it('builds one assignment predicate for scope and club filters', () => {
    expect(activeAssignmentWhere([1, 2])).toEqual({
      active: true,
      status: 'active',
      club_section_id: { in: [1, 2] },
    });
    expect(
      activeAssignmentWhere(undefined, { club_type_id: 2, local_field_id: 4 }),
    ).toEqual({
      active: true,
      status: 'active',
      club_sections: { club_type_id: 2, clubs: { local_field_id: 4 } },
    });
  });

  it('adds no user clause without scope and without club filters', () => {
    expect(memberAssignmentWhere(undefined, { q: 'x' })).toEqual({});
    expect(memberAssignmentWhere([3])).toEqual({
      users: {
        club_role_assignments: {
          some: {
            active: true,
            status: 'active',
            club_section_id: { in: [3] },
          },
        },
      },
    });
  });

  describe('resolveSearchMatches', () => {
    const makePrisma = () => ({
      $queryRaw: jest.fn(async (query: { sql: string }) =>
        query.sql.includes('FROM users u')
          ? [{ id: 'user-1' }]
          : [{ id: 3 }, { id: '8' }],
      ),
    });

    it('does nothing without a search', async () => {
      const prisma = makePrisma();
      await expect(
        resolveSearchMatches(prisma as never, undefined, ['honor']),
      ).resolves.toBeUndefined();
      await expect(
        resolveSearchMatches(prisma as never, '   ', ['class']),
      ).resolves.toBeUndefined();
      expect(prisma.$queryRaw).not.toHaveBeenCalled();
    });

    it('matches every word in the member name columns, folded on both sides', async () => {
      const prisma = makePrisma();
      await resolveSearchMatches(prisma as never, 'lucia  Gómez', ['honor']);

      const member = prisma.$queryRaw.mock.calls.find(([q]) =>
        q.sql.includes('FROM users u'),
      )![0] as unknown as { sql: string; values: unknown[] };
      for (const column of [
        'u.name',
        'u.paternal_last_name',
        'u.maternal_last_name',
      ]) {
        expect(member.sql).toContain(`translate(coalesce(${column}, '')`);
      }
      expect(member.sql).toContain(' AND ');
      expect(member.values).toEqual(
        expect.arrayContaining(['%lucia%', '%Gomez%']),
      );
    });

    it('escapes LIKE wildcards in the term', async () => {
      const prisma = makePrisma();
      await resolveSearchMatches(prisma as never, '50%_', ['honor']);

      const values = prisma.$queryRaw.mock.calls.flatMap(
        ([q]) => (q as unknown as { values: unknown[] }).values,
      );
      expect(values).toContain('%50\\%\\_%');
    });

    it('reads only the tables of the requested kinds', async () => {
      const honor = makePrisma();
      const honorMatches = await resolveSearchMatches(honor as never, 'x', [
        'honor',
      ]);
      expect(honor.$queryRaw).toHaveBeenCalledTimes(2);
      expect(honorMatches).toEqual({
        honor: { userIds: ['user-1'], honorIds: [3, 8] },
      });

      const klass = makePrisma();
      const classMatches = await resolveSearchMatches(klass as never, 'x', [
        'class',
      ]);
      expect(klass.$queryRaw).toHaveBeenCalledTimes(3);
      expect(classMatches).toEqual({
        class: { userIds: ['user-1'], classIds: [3, 8], moduleIds: [3, 8] },
      });
    });
  });

  describe('resolveMemberClubs', () => {
    const assignment = (userId: string, clubId: number, typeId: number) => ({
      user_id: userId,
      club_section_id: clubId * 10 + typeId,
      club_sections: {
        club_type_id: typeId,
        club_types: { name: `Tipo ${typeId}` },
        clubs: {
          club_id: clubId,
          name: `Club ${clubId}`,
          local_field_id: 1,
          local_fields: { name: 'Campo' },
        },
      },
    });

    it('does one query and keeps the latest assignment per member', async () => {
      const prisma = {
        club_role_assignments: {
          // Ordered by start_date desc: the first row of a user wins.
          findMany: jest
            .fn()
            .mockResolvedValue([
              assignment('u1', 9, 2),
              assignment('u1', 3, 1),
              assignment('u2', 3, 1),
            ]),
        },
      };

      const result = await resolveMemberClubs(prisma as never, [
        'u1',
        'u2',
        'u1',
      ]);

      expect(prisma.club_role_assignments.findMany).toHaveBeenCalledTimes(1);
      expect(
        prisma.club_role_assignments.findMany.mock.calls[0][0].where,
      ).toEqual({
        user_id: { in: ['u1', 'u2'] },
        club_section_id: { not: null },
        active: true,
        status: 'active',
      });
      expect(result.get('u1')).toMatchObject({
        club_id: 9,
        club_type: { id: 2, name: 'Tipo 2' },
        local_field: { id: 1, name: 'Campo' },
      });
      expect(result.get('u2')?.club_id).toBe(3);
    });

    it('does not read anything for no users or an empty scope', async () => {
      const prisma = { club_role_assignments: { findMany: jest.fn() } };
      expect((await resolveMemberClubs(prisma as never, [])).size).toBe(0);
      expect((await resolveMemberClubs(prisma as never, ['u'], [])).size).toBe(
        0,
      );
      expect(prisma.club_role_assignments.findMany).not.toHaveBeenCalled();
    });
  });
});
