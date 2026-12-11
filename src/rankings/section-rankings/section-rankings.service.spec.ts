import { SectionRankingsService } from './section-rankings.service';
import { MEMBER_AGG_WHERE } from './services/section-aggregation.service';

/** Minimal profile: the scope helpers read only these fields. */
const profileWith = (
  permissions: string[],
  global: { union?: { id: number }; division?: { id: number } } = {},
) =>
  ({
    profile: { user_id: 'u-1' },
    authorization: {
      grants: { global_roles: [], club_assignments: [] },
      active_assignment: { assignment_id: null },
      effective: { permissions, scope: { global } },
    },
  }) as any;

describe('SectionRankingsService territory tiers', () => {
  const prisma = {
    sectionRanking: {
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
      aggregate: jest
        .fn()
        .mockResolvedValue({ _avg: { composite_score_pct: null } }),
    },
    club_sections: { findUnique: jest.fn() },
    enrollmentRanking: {
      findMany: jest.fn().mockResolvedValue([]),
      groupBy: jest.fn().mockResolvedValue([]),
    },
  };
  const service = new SectionRankingsService(prisma as any);

  beforeEach(() => jest.clearAllMocks());

  const listWhere = async (profile: any, clubId?: number) => {
    await service.list({ profile, yearId: 1, clubId, page: 1, limit: 20 });
    return prisma.sectionRanking.findMany.mock.calls[0][0].where;
  };

  it('read_union lists the clubs whose local field is in the caller union', async () => {
    const where = await listWhere(
      profileWith(['section_rankings:read_union'], { union: { id: 3 } }),
    );
    expect(where).toEqual({
      ecclesiastical_year_id: 1,
      club: { local_fields: { union_id: 3 } },
    });
  });

  it('read_division lists the clubs whose union is in the caller division', async () => {
    const where = await listWhere(
      profileWith(['section_rankings:read_division'], { division: { id: 1 } }),
      10,
    );
    expect(where).toEqual({
      ecclesiastical_year_id: 1,
      club: { local_fields: { unions: { division_id: 1 } } },
      club_id: 10,
    });
  });

  it('read_union without a union in scope matches nothing', async () => {
    const where = await listWhere(profileWith(['section_rankings:read_union']));
    expect(where).toEqual({ ecclesiastical_year_id: -1 });
  });

  it('read_global still has no territory filter', async () => {
    const where = await listWhere(
      profileWith(
        ['section_rankings:read_global', 'section_rankings:read_union'],
        { union: { id: 3 } },
      ),
    );
    expect(where).toEqual({ ecclesiastical_year_id: 1 });
  });

  const sectionInUnion = (unionId: number, divisionId: number) => ({
    club_section_id: 7,
    clubs: {
      club_id: 10,
      local_field_id: 4,
      local_fields: { union_id: unionId, unions: { division_id: divisionId } },
    },
  });

  it('opens the members of a section in the caller union', async () => {
    prisma.club_sections.findUnique.mockResolvedValue(sectionInUnion(3, 1));
    await expect(
      service.getMembers(
        7,
        1,
        profileWith(['section_rankings:read_union'], { union: { id: 3 } }),
      ),
    ).resolves.toEqual([]);
  });

  it('denies the members of a section in another union', async () => {
    prisma.club_sections.findUnique.mockResolvedValue(sectionInUnion(5, 1));
    await expect(
      service.getMembers(
        7,
        1,
        profileWith(['section_rankings:read_union'], { union: { id: 3 } }),
      ),
    ).rejects.toMatchObject({
      response: { code: 'MEMBER_RANKING_SCOPE_DENIED' },
    });
  });

  it('denies the members of a section in another division', async () => {
    prisma.club_sections.findUnique.mockResolvedValue(sectionInUnion(3, 2));
    await expect(
      service.getMembers(
        7,
        1,
        profileWith(['section_rankings:read_division'], {
          division: { id: 1 },
        }),
      ),
    ).rejects.toMatchObject({
      response: { code: 'MEMBER_RANKING_SCOPE_DENIED' },
    });
  });
});

describe('SectionRankingsService V2 list', () => {
  const row = (
    sectionId: number,
    score: number | null,
    rank: number | null = null,
  ) => ({
    club_section_id: sectionId,
    club_id: 10,
    composite_score_pct: score,
    rank_position: rank,
    active_enrollment_count: 12,
    composite_calculated_at: new Date('2026-12-01T03:00:00.000Z'),
    club_section: { club_type_id: 2, club_types: { name: 'Conquistadores' } },
    club: {
      name: 'Orión',
      local_field_id: 4,
      local_fields: { name: 'Centro' },
    },
  });

  let prisma: any;
  let service: SectionRankingsService;

  beforeEach(() => {
    prisma = {
      sectionRanking: {
        findMany: jest.fn().mockResolvedValue([row(7, 72.5, 1), row(8, null)]),
        count: jest.fn().mockResolvedValue(2),
        aggregate: jest
          .fn()
          .mockResolvedValue({ _avg: { composite_score_pct: 72.5 } }),
      },
      enrollmentRanking: {
        groupBy: jest.fn().mockResolvedValue([
          {
            club_section_id: 7,
            _avg: {
              class_score_pct: 80,
              investiture_score_pct: 60,
              camporee_score_pct: null,
            },
          },
        ]),
      },
    };
    service = new SectionRankingsService(prisma);
  });

  const lfProfile = profileWith(['section_rankings:read_lf']);
  lfProfile.authorization.effective.scope.global = { local_field: { id: 4 } };
  const unionProfile = profileWith(['section_rankings:read_union'], {
    union: { id: 3 },
  });
  const list = (extra: Record<string, unknown> = {}, profile = lfProfile) =>
    service.list({ profile, yearId: 1, page: 1, limit: 20, ...extra });
  const findManyArgs = () => prisma.sectionRanking.findMany.mock.calls[0][0];

  it('without new parameters keeps the where, the order and the existing keys', async () => {
    const result = await list();

    expect(findManyArgs().where).toEqual({
      ecclesiastical_year_id: 1,
      club: { local_field_id: { in: [4] } },
    });
    expect(findManyArgs().orderBy).toEqual([
      { rank_position: { sort: 'asc', nulls: 'last' } },
    ]);
    expect(Object.keys(result.data[0]).slice(0, 7)).toEqual([
      'club_section_id',
      'section_name',
      'composite_score_pct',
      'rank_position',
      'active_enrollment_count',
      'awarded_category',
      'composite_calculated_at',
    ]);
    expect(result).toMatchObject({ total: 2, page: 1, limit: 20 });
  });

  it('adds club, field and type columns', async () => {
    const result = await list();

    expect(result.data[0]).toMatchObject({
      club_section_id: 7,
      section_name: 'Conquistadores',
      club_id: 10,
      club_name: 'Orión',
      club_type_id: 2,
      local_field_id: 4,
      local_field_name: 'Centro',
    });
  });

  it('a local_field_id outside the read_lf scope is ANDed with it (empty)', async () => {
    await list({ localFieldId: 99 });

    expect(findManyArgs().where).toEqual({
      AND: [
        { ecclesiastical_year_id: 1, club: { local_field_id: { in: [4] } } },
        { club: { local_field_id: 99 } },
      ],
    });
  });

  it('a union narrows to one of its fields without losing its scope', async () => {
    await list({ localFieldId: 31, unionId: 3 }, unionProfile);

    expect(findManyArgs().where).toEqual({
      AND: [
        { ecclesiastical_year_id: 1, club: { local_fields: { union_id: 3 } } },
        { club: { local_field_id: 31 } },
        { club: { local_fields: { union_id: 3 } } },
      ],
    });
  });

  it('club_type_id filters by the section type', async () => {
    await list({ clubTypeId: 2 });

    expect(findManyArgs().where.AND).toContainEqual({
      club_section: { club_type_id: 2 },
    });
  });

  it('sort=progress_asc orders by score with nulls last', async () => {
    await list({ sort: 'progress_asc' });

    expect(findManyArgs().orderBy).toEqual([
      { composite_score_pct: { sort: 'asc', nulls: 'last' } },
      { club_section_id: 'asc' },
    ]);
  });

  it('composition averages the operational scored members of the page sections', async () => {
    const result = await list();

    expect(prisma.enrollmentRanking.groupBy).toHaveBeenCalledTimes(1);
    expect(prisma.enrollmentRanking.groupBy).toHaveBeenCalledWith({
      by: ['club_section_id'],
      where: {
        club_section_id: { in: [7, 8] },
        ecclesiastical_year_id: 1,
        ...MEMBER_AGG_WHERE,
      },
      _avg: {
        class_score_pct: true,
        investiture_score_pct: true,
        camporee_score_pct: true,
      },
    });
    expect(MEMBER_AGG_WHERE).toEqual({
      composite_score_pct: { not: null },
      enrollment: { record_kind: 'OPERATIONAL' },
    });
    expect(result.data[0].composition).toEqual({
      class_pct: 80,
      investiture_pct: 60,
      camporee_pct: null,
    });
    expect(result.data[1].composition).toBeNull();
  });

  it('summary counts the filtered sections by band and adds up to total', async () => {
    prisma.sectionRanking.count.mockImplementation(({ where }: any) => {
      if (!where.AND) return Promise.resolve(10);
      const score = where.AND[1].composite_score_pct;
      if (score === null) return Promise.resolve(1);
      if (score.gte === 70) return Promise.resolve(4);
      if (score.gte === 50) return Promise.resolve(3);
      return Promise.resolve(2);
    });

    const result = await list();

    expect(result.summary).toEqual({
      avg_pct: 72.5,
      at_least_70: 4,
      from_50_to_69: 3,
      below_50: 2,
      without_score: 1,
    });
    const { summary } = result;
    expect(
      summary.at_least_70 +
        summary.from_50_to_69 +
        summary.below_50 +
        summary.without_score,
    ).toBe(result.total);
    expect(prisma.sectionRanking.aggregate).toHaveBeenCalledWith({
      where: findManyArgs().where,
      _avg: { composite_score_pct: true },
    });
  });

  it('no composition query for an empty page', async () => {
    prisma.sectionRanking.findMany.mockResolvedValue([]);
    await list();
    expect(prisma.enrollmentRanking.groupBy).not.toHaveBeenCalled();
  });
});
