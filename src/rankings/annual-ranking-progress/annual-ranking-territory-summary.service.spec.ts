import { AnnualRankingTerritorySummaryService } from './annual-ranking-territory-summary.service';
import { RankingTierCalculatorService } from './services/ranking-tier-calculator.service';
import { ErrorCode } from '../../common/errors/error-codes';
import {
  actorProfile,
  TERRITORIAL_PERMISSIONS,
} from '../../common/testing/actor-scope.fixture';

const YEAR = { year_id: 7 };

const divisionActor = (id = 1) =>
  actorProfile({
    userId: 'd',
    globalRoles: [
      { roleName: 'assistant-dia', permissions: TERRITORIAL_PERMISSIONS },
    ],
    territory: { division: { id } },
  });
const unionActor = (id = 3) =>
  actorProfile({
    userId: 'u',
    globalRoles: [
      { roleName: 'director-union', permissions: TERRITORIAL_PERMISSIONS },
    ],
    territory: { union: { id }, division: { id: 1 } },
  });

const section = (clubId: number, lf: number) => ({
  clubs: { club_id: clubId, local_field_id: lf },
});

const tier = (slug: string, band: number, order: number) => ({
  name: slug,
  slug,
  band_percentage: band,
  sort_order: order,
});
// maxPoints 1000 -> diamante from 950, oro from 850, plata 700, bronce 500.
const TIERS = [
  tier('diamante', 5, 1),
  tier('oro', 10, 2),
  tier('plata', 15, 3),
  tier('bronce', 20, 4),
];

const snapshot = (
  clubId: number,
  lf: number,
  points: number,
  calculatedAt = '2026-11-26T02:00:00.000Z',
  maxPoints = 1000,
) => ({
  club_id: clubId,
  local_field_id: lf,
  current_points: points,
  max_points: maxPoints,
  calculated_at: new Date(calculatedAt),
});

/** The keys the route returned before V2: they must not change. */
const legacyKeys = (row: {
  id: number;
  name: string;
  clubs_count: number;
  configured: boolean;
  gold_or_better_count: number | null;
  progress_calculated_at: string | null;
}) => ({
  id: row.id,
  name: row.name,
  clubs_count: row.clubs_count,
  configured: row.configured,
  gold_or_better_count: row.gold_or_better_count,
  progress_calculated_at: row.progress_calculated_at,
});

const NO_PROGRESS = {
  gold_or_better_count: null,
  progress_calculated_at: null,
};

describe('AnnualRankingTerritorySummaryService', () => {
  let prisma: any;
  let service: AnnualRankingTerritorySummaryService;

  beforeEach(() => {
    prisma = {
      ecclesiastical_years: {
        findFirst: jest.fn().mockResolvedValue(YEAR),
        findUnique: jest.fn().mockResolvedValue(YEAR),
      },
      divisions: {
        findUnique: jest.fn().mockResolvedValue({ name: 'Interamericana' }),
        findMany: jest.fn().mockResolvedValue([]),
      },
      unions: {
        findMany: jest.fn().mockResolvedValue([
          { union_id: 3, name: 'Golfo' },
          { union_id: 4, name: 'Norte' },
        ]),
        findUnique: jest.fn().mockResolvedValue({ division_id: 1 }),
      },
      club_annual_rankings: { findMany: jest.fn().mockResolvedValue([]) },
      clubs: { findMany: jest.fn().mockResolvedValue([]) },
      local_fields: {
        findUnique: jest.fn(),
        findMany: jest.fn().mockResolvedValue([
          { local_field_id: 31, name: 'LF A', union_id: 3 },
          { local_field_id: 32, name: 'LF B', union_id: 3 },
          { local_field_id: 41, name: 'LF C', union_id: 4 },
        ]),
      },
      annual_ranking_configs: {
        findMany: jest
          .fn()
          .mockResolvedValue([{ union_id: null, local_field_id: 31 }]),
      },
      club_sections: {
        findMany: jest.fn().mockResolvedValue([
          // club 1 has two active sections: counted once
          section(1, 31),
          section(1, 31),
          section(2, 32),
          section(3, 41),
        ]),
      },
      annual_ranking_progress_snapshots: {
        findFirst: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([]),
      },
      ranking_tiers: {
        findMany: jest.fn().mockResolvedValue(TIERS),
      },
    };
    service = new AnnualRankingTerritorySummaryService(
      prisma,
      new RankingTierCalculatorService(),
    );
  });

  it('division: one row per union, distinct clubs counted once', async () => {
    const { data: rows } = await service.getSummary(
      { divisionId: 1 },
      divisionActor(),
    );

    expect(rows.map(legacyKeys)).toEqual([
      {
        id: 3,
        name: 'Golfo',
        clubs_count: 2,
        configured: true,
        ...NO_PROGRESS,
      },
      {
        id: 4,
        name: 'Norte',
        clubs_count: 1,
        configured: false,
        ...NO_PROGRESS,
      },
    ]);
    expect(prisma.ecclesiastical_years.findFirst).toHaveBeenCalled();
    expect(prisma.club_sections.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.annual_ranking_configs.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.local_fields.findMany).toHaveBeenCalledTimes(1);
  });

  it('union: one row per local field', async () => {
    prisma.local_fields.findMany.mockResolvedValue([
      { local_field_id: 31, name: 'LF A', union_id: 3 },
      { local_field_id: 32, name: 'LF B', union_id: 3 },
    ]);

    const { data: rows } = await service.getSummary(
      { unionId: 3, yearId: 7 },
      unionActor(3),
    );

    expect(prisma.ecclesiastical_years.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { year_id: 7 } }),
    );
    expect(rows.map(legacyKeys)).toEqual([
      {
        id: 31,
        name: 'LF A',
        clubs_count: 1,
        configured: true,
        ...NO_PROGRESS,
      },
      {
        id: 32,
        name: 'LF B',
        clubs_count: 1,
        configured: false,
        ...NO_PROGRESS,
      },
    ]);
  });

  it('configured is false when no config exists', async () => {
    prisma.annual_ranking_configs.findMany.mockResolvedValue([]);

    const { data: rows } = await service.getSummary(
      { divisionId: 1 },
      divisionActor(),
    );

    expect(rows.every((r) => !r.configured)).toBe(true);
    expect(rows[0].clubs_count).toBe(2);
  });

  it('a union-level config marks its local fields as configured', async () => {
    prisma.annual_ranking_configs.findMany.mockResolvedValue([
      { union_id: 4, local_field_id: null },
    ]);

    const { data: rows } = await service.getSummary(
      { divisionId: 1 },
      divisionActor(),
    );

    expect(rows.find((r) => r.id === 4)?.configured).toBe(true);
    expect(rows.find((r) => r.id === 3)?.configured).toBe(false);
  });

  describe('gold_or_better_count', () => {
    beforeEach(() => {
      prisma.annual_ranking_progress_snapshots.findFirst.mockResolvedValue({
        club_enrollment_id: 'any',
      });
      prisma.annual_ranking_progress_snapshots.findMany.mockResolvedValue([
        // club 1: one gold section (900) and one low section -> counted once
        snapshot(1, 31, 900, '2026-11-26T02:10:00.000Z'),
        snapshot(1, 31, 100, '2026-11-26T02:10:00.000Z'),
        snapshot(1, 31, 960, '2026-11-26T02:10:00.000Z'),
        // club 2: exactly on the oro lower bound
        snapshot(2, 32, 850, '2026-11-26T02:00:00.000Z'),
        // club 3: one point under oro
        snapshot(3, 41, 849, '2026-11-26T02:05:00.000Z'),
      ]);
    });

    it('counts distinct clubs with any section at oro or better', async () => {
      const { data: rows } = await service.getSummary(
        { divisionId: 1 },
        divisionActor(),
      );

      expect(rows).toEqual([
        expect.objectContaining({
          id: 3,
          gold_or_better_count: 2,
          progress_calculated_at: '2026-11-26T02:00:00.000Z',
        }),
        expect.objectContaining({
          id: 4,
          gold_or_better_count: 0,
          progress_calculated_at: '2026-11-26T02:05:00.000Z',
        }),
      ]);
      expect(
        prisma.annual_ranking_progress_snapshots.findMany,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            ecclesiastical_year_id: 7,
            local_field_id: { in: [31, 32, 41] },
          },
        }),
      );
    });

    it('is null for every row when the year has no snapshot rows', async () => {
      prisma.annual_ranking_progress_snapshots.findFirst.mockResolvedValue(
        null,
      );
      prisma.annual_ranking_progress_snapshots.findMany.mockResolvedValue([]);

      const { data: rows } = await service.getSummary(
        { divisionId: 1 },
        divisionActor(),
      );

      expect(rows.map((r) => r.gold_or_better_count)).toEqual([null, null]);
      expect(rows.map((r) => r.progress_calculated_at)).toEqual([null, null]);
      expect(
        prisma.annual_ranking_progress_snapshots.findFirst,
      ).toHaveBeenCalledWith(
        expect.objectContaining({ where: { ecclesiastical_year_id: 7 } }),
      );
    });

    it('is 0 (not null) for a child without rows when the year has snapshots', async () => {
      prisma.annual_ranking_progress_snapshots.findMany.mockResolvedValue([
        snapshot(1, 31, 900),
      ]);

      const { data: rows } = await service.getSummary(
        { divisionId: 1 },
        divisionActor(),
      );

      expect(rows.find((r) => r.id === 4)).toEqual(
        expect.objectContaining({
          gold_or_better_count: 0,
          progress_calculated_at: null,
        }),
      );
    });

    it('uses the live tier bands', async () => {
      // oro band widened to 30%: oro now starts at 650 of 1000.
      prisma.ranking_tiers.findMany.mockResolvedValue([
        tier('diamante', 5, 1),
        tier('oro', 30, 2),
        tier('plata', 15, 3),
      ]);

      const { data: rows } = await service.getSummary(
        { divisionId: 1 },
        divisionActor(),
      );

      expect(rows.find((r) => r.id === 4)?.gold_or_better_count).toBe(1);
      expect(prisma.ranking_tiers.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { active: true } }),
      );
    });

    it('derives bands per snapshot max_points and ignores max_points <= 0', async () => {
      prisma.annual_ranking_progress_snapshots.findMany.mockResolvedValue([
        // 450 of 500 -> oro from 425: gold
        snapshot(1, 31, 450, '2026-11-26T02:00:00.000Z', 500),
        snapshot(3, 41, 999, '2026-11-26T02:00:00.000Z', 0),
      ]);

      const { data: rows } = await service.getSummary(
        { divisionId: 1 },
        divisionActor(),
      );

      expect(rows.map((r) => r.gold_or_better_count)).toEqual([1, 0]);
    });

    it('is null when the oro tier is not active', async () => {
      prisma.ranking_tiers.findMany.mockResolvedValue([
        tier('diamante', 5, 1),
        tier('plata', 15, 3),
      ]);

      const { data: rows } = await service.getSummary(
        { divisionId: 1 },
        divisionActor(),
      );

      expect(rows.map((r) => r.gold_or_better_count)).toEqual([null, null]);
      expect(rows[0].progress_calculated_at).toBe('2026-11-26T02:00:00.000Z');
    });
  });

  it('400 when both division and union are given', async () => {
    await expect(
      service.getSummary({ divisionId: 1, unionId: 3 }, divisionActor()),
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        code: ErrorCode.ANNUAL_RANKING_SCOPE_INVALID,
      }),
    });
  });

  it('without union_id a division actor gets its own unions', async () => {
    const { data: rows } = await service.getSummary({}, divisionActor());

    expect(rows.map((r) => r.id)).toEqual([3, 4]);
    expect(prisma.unions.findMany).toHaveBeenCalled();
  });

  it('without union_id a union actor gets its own local fields', async () => {
    prisma.local_fields.findMany.mockResolvedValue([
      { local_field_id: 31, name: 'LF A', union_id: 3 },
    ]);

    const { data: rows } = await service.getSummary({}, unionActor(3));

    expect(rows.map((r) => r.id)).toEqual([31]);
    expect(prisma.unions.findMany).not.toHaveBeenCalled();
  });

  it('403 for a union actor reading another union or any division', async () => {
    await expect(
      service.getSummary({ unionId: 4 }, unionActor(3)),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      service.getSummary({ divisionId: 1 }, unionActor(3)),
    ).rejects.toMatchObject({ status: 403 });
    expect(prisma.club_sections.findMany).not.toHaveBeenCalled();
  });

  it('403 for a division actor reading another division or a union outside it', async () => {
    await expect(
      service.getSummary({ divisionId: 2 }, divisionActor(1)),
    ).rejects.toMatchObject({ status: 403 });

    prisma.unions.findUnique.mockResolvedValue({ division_id: 2 });
    await expect(
      service.getSummary({ unionId: 9 }, divisionActor(1)),
    ).rejects.toMatchObject({ status: 403 });
  });

  it('division actor may read a union inside its division', async () => {
    prisma.local_fields.findMany.mockResolvedValue([]);
    await expect(
      service.getSummary({ unionId: 3 }, divisionActor(1)),
    ).resolves.toMatchObject({ data: [] });
  });
  describe('V2 metrics', () => {
    // maxPoints 1000: diamante 950, oro 850, plata 700, bronce 500.
    const evaluatedRow = (enrollmentId: string, lf: number) => ({
      club_enrollment_id: enrollmentId,
      hierarchy_context: { local_field_id: lf },
      club_enrollment: { club_section: { clubs: { local_field_id: lf } } },
    });
    const enrollmentSnapshot = (
      enrollmentId: string,
      sectionId: number,
      clubId: number,
      lf: number,
      points: number,
      maxPoints = 1000,
    ) => ({
      ...snapshot(clubId, lf, points, '2026-11-26T02:00:00.000Z', maxPoints),
      club_enrollment_id: enrollmentId,
      club_section_id: sectionId,
    });

    beforeEach(() => {
      prisma.annual_ranking_progress_snapshots.findFirst.mockResolvedValue({
        club_enrollment_id: 'any',
      });
      prisma.club_annual_rankings.findMany.mockResolvedValue([
        evaluatedRow('e1', 31),
        evaluatedRow('e2', 31),
        evaluatedRow('e3', 32),
        evaluatedRow('e4', 41),
      ]);
      prisma.annual_ranking_progress_snapshots.findMany.mockResolvedValue([
        enrollmentSnapshot('e1', 101, 1, 31, 900), // oro, 50 to diamante
        enrollmentSnapshot('e3', 103, 2, 32, 690), // below plata -> bronce
        enrollmentSnapshot('e4', 104, 3, 41, 100), // none, 400 to bronce
        // not evaluated: ignored by by_tier and close_to_next
        enrollmentSnapshot('x9', 109, 3, 41, 940),
      ]);
      prisma.clubs.findMany.mockResolvedValue([
        { club_id: 1, name: 'Orión' },
        { club_id: 2, name: 'Halcones' },
        { club_id: 3, name: 'Águilas' },
      ]);
    });

    it('adds the V2 keys to each row without a new parameter', async () => {
      const { data } = await service.getSummary(
        { divisionId: 1 },
        divisionActor(),
      );

      expect(data[0]).toEqual({
        id: 3,
        name: 'Golfo',
        clubs_count: 2,
        configured: true,
        gold_or_better_count: 1,
        progress_calculated_at: '2026-11-26T02:00:00.000Z',
        fields_count: 2,
        configured_fields_count: 1,
        sections_count: 2,
        evaluated_count: 3,
        without_evaluated_folder_count: 0,
        by_tier: { diamante: 0, oro: 1, plata: 0, bronce: 1, none: 0 },
        level: 'union',
      });
    });

    it('by_tier plus the evaluated without snapshot add up to evaluated_count', async () => {
      const { data, parent } = await service.getSummary(
        { divisionId: 1 },
        divisionActor(),
      );

      for (const block of [...data, parent]) {
        const counted = Object.values(block.by_tier ?? {}).reduce(
          (sum, n) => sum + n,
          0,
        );
        expect(counted).toBeLessThanOrEqual(block.evaluated_count);
      }
      // e2 is evaluated without a snapshot: «sin calcular».
      expect(parent.evaluated_count).toBe(4);
      expect(parent.by_tier).toEqual({
        diamante: 0,
        oro: 1,
        plata: 0,
        bronce: 1,
        none: 1,
      });
    });

    it('by_tier is null when the year has no snapshot', async () => {
      prisma.annual_ranking_progress_snapshots.findFirst.mockResolvedValue(
        null,
      );
      prisma.annual_ranking_progress_snapshots.findMany.mockResolvedValue([]);

      const { data, parent } = await service.getSummary(
        { divisionId: 1 },
        divisionActor(),
      );

      expect(data.map((r) => r.by_tier)).toEqual([null, null]);
      expect(parent.by_tier).toBeNull();
      expect(parent.evaluated_count).toBe(4);
    });

    it('club_type_id limits configs, sections, evaluated and snapshots to that type', async () => {
      prisma.club_sections.findMany.mockResolvedValue([
        section(1, 31),
        section(1, 31),
        section(2, 32),
      ]);

      const { parent } = await service.getSummary(
        { divisionId: 1, clubTypeId: 2 },
        divisionActor(),
      );

      expect(
        prisma.club_sections.findMany.mock.calls[0][0].where,
      ).toMatchObject({ club_type_id: 2 });
      expect(
        prisma.club_annual_rankings.findMany.mock.calls[0][0].where,
      ).toMatchObject({ club_type_id: 2 });
      expect(
        prisma.annual_ranking_progress_snapshots.findMany.mock.calls[0][0]
          .where,
      ).toMatchObject({ club_type_id: 2 });
      expect(
        prisma.annual_ranking_configs.findMany.mock.calls[0][0].where,
      ).toMatchObject({ club_type_id: 2 });
      // With a type, sections_count counts sections, not clubs.
      expect(parent.sections_count).toBe(3);
      expect(parent.without_evaluated_folder_count).toBe(0);
    });

    it('without club_type_id no query carries a type filter', async () => {
      await service.getSummary({ divisionId: 1 }, divisionActor());

      for (const mock of [
        prisma.club_sections.findMany,
        prisma.club_annual_rankings.findMany,
        prisma.annual_ranking_progress_snapshots.findMany,
        prisma.annual_ranking_configs.findMany,
      ]) {
        expect(mock.mock.calls[0][0].where).not.toHaveProperty('club_type_id');
      }
    });

    it('parent totals the division and lists close_to_next, fewest points first', async () => {
      const { parent } = await service.getSummary(
        { divisionId: 1 },
        divisionActor(),
      );

      expect(parent).toMatchObject({
        level: 'division',
        id: 1,
        name: 'Interamericana',
        fields_count: 3,
        configured_fields_count: 1,
        sections_count: 3,
        evaluated_count: 4,
        without_evaluated_folder_count: 0,
        progress_calculated_at: '2026-11-26T02:00:00.000Z',
      });
      expect(parent.close_to_next).toEqual(
        [
          {
            club_id: 1,
            club_name: 'Orión',
            club_section_id: 101,
            local_field_id: 31,
            local_field_name: 'LF A',
            next_tier_slug: 'diamante',
            points_to_reach: 50,
          },
          {
            club_id: 2,
            club_name: 'Halcones',
            club_section_id: 103,
            local_field_id: 32,
            local_field_name: 'LF B',
            next_tier_slug: 'plata',
            points_to_reach: 10,
          },
          {
            club_id: 3,
            club_name: 'Águilas',
            club_section_id: 104,
            local_field_id: 41,
            local_field_name: 'LF C',
            next_tier_slug: 'bronce',
            points_to_reach: 400,
          },
        ].sort((a, b) => a.points_to_reach - b.points_to_reach),
      );
    });

    it('close_to_next keeps at most 5', async () => {
      const ids = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
      prisma.club_annual_rankings.findMany.mockResolvedValue(
        ids.map((id) => evaluatedRow(id, 31)),
      );
      prisma.annual_ranking_progress_snapshots.findMany.mockResolvedValue(
        ids.map((id, i) => enrollmentSnapshot(id, 200 + i, 1, 31, 840 - i)),
      );

      const { parent } = await service.getSummary(
        { divisionId: 1 },
        divisionActor(),
      );

      expect(parent.close_to_next.map((c) => c.points_to_reach)).toEqual([
        10, 11, 12, 13, 14,
      ]);
      expect(prisma.clubs.findMany).toHaveBeenCalledTimes(1);
    });
  });

  describe('local_field_id', () => {
    const localFieldActor = (id: number) =>
      actorProfile({
        userId: 'lf',
        globalRoles: [
          { roleName: 'director-lf', permissions: TERRITORIAL_PERMISSIONS },
        ],
        territory: { local_field: { id } },
      });

    beforeEach(() => {
      prisma.local_fields.findUnique.mockResolvedValue({
        local_field_id: 31,
        name: 'LF A',
        union_id: 3,
        unions: { division_id: 1 },
      });
    });

    it('a local field actor reads its own field: no rows, only parent', async () => {
      const result = await service.getSummary(
        { localFieldId: 31 },
        localFieldActor(31),
      );

      expect(result.data).toEqual([]);
      expect(result.parent).toMatchObject({
        level: 'local_field',
        id: 31,
        name: 'LF A',
        fields_count: 1,
        configured_fields_count: 1,
        sections_count: 1,
      });
      expect(prisma.club_sections.findMany.mock.calls[0][0].where).toEqual(
        expect.objectContaining({
          clubs: { active: true, local_field_id: { in: [31] } },
        }),
      );
    });

    it('a local field actor cannot read another field', async () => {
      await expect(
        service.getSummary({ localFieldId: 31 }, localFieldActor(32)),
      ).rejects.toMatchObject({ code: ErrorCode.GUARD_PERMISSION_DENIED });
      expect(prisma.club_sections.findMany).not.toHaveBeenCalled();
    });

    it('a union actor reads a field of its union, not of another one', async () => {
      await expect(
        service.getSummary({ localFieldId: 31 }, unionActor(3)),
      ).resolves.toMatchObject({ parent: { id: 31 } });
      await expect(
        service.getSummary({ localFieldId: 31 }, unionActor(4)),
      ).rejects.toMatchObject({ status: 403 });
    });

    it('a division actor reads a field of its division', async () => {
      await expect(
        service.getSummary({ localFieldId: 31 }, divisionActor(1)),
      ).resolves.toMatchObject({ parent: { id: 31 } });
      await expect(
        service.getSummary({ localFieldId: 31 }, divisionActor(2)),
      ).rejects.toMatchObject({ status: 403 });
    });

    it('400 when combined with union_id', async () => {
      await expect(
        service.getSummary({ localFieldId: 31, unionId: 3 }, unionActor(3)),
      ).rejects.toMatchObject({ code: ErrorCode.ANNUAL_RANKING_SCOPE_INVALID });
    });
  });

  describe('scope=all', () => {
    const globalActor = (roleName: string, territory = {}) =>
      actorProfile({
        userId: roleName,
        globalRoles: [{ roleName, permissions: TERRITORIAL_PERMISSIONS }],
        territory,
      });

    beforeEach(() => {
      prisma.divisions.findMany.mockResolvedValue([
        { division_id: 1, name: 'Interamericana' },
      ]);
      prisma.unions.findMany.mockResolvedValue([
        { union_id: 3, name: 'Golfo', division_id: 1 },
        { union_id: 4, name: 'Norte', division_id: 1 },
      ]);
    });

    it('super-admin gets divisions with their unions as children', async () => {
      const { data, parent } = await service.getSummary(
        { scope: 'all' },
        globalActor('super-admin'),
      );

      expect(data).toHaveLength(1);
      expect(data[0]).toMatchObject({
        id: 1,
        name: 'Interamericana',
        level: 'division',
        clubs_count: 3,
        fields_count: 3,
        configured: true,
      });
      expect(
        data[0].children?.map((c) => [c.id, c.level, c.clubs_count]),
      ).toEqual([
        [3, 'union', 2],
        [4, 'union', 1],
      ]);
      expect(data[0].children?.[0]).not.toHaveProperty('children');
      expect(parent).toMatchObject({ level: 'all', id: null, fields_count: 3 });
    });

    it.each([
      ['admin', { union: { id: 3 } }],
      ['assistant-dia', { division: { id: 1 } }],
      ['director-union', { union: { id: 3 } }],
    ])('403 for %s', async (roleName, territory) => {
      await expect(
        service.getSummary({ scope: 'all' }, globalActor(roleName, territory)),
      ).rejects.toMatchObject({ code: ErrorCode.GUARD_PERMISSION_DENIED });
      expect(prisma.divisions.findMany).not.toHaveBeenCalled();
    });

    it('400 when combined with a territory id', async () => {
      await expect(
        service.getSummary(
          { scope: 'all', unionId: 3 },
          globalActor('super-admin'),
        ),
      ).rejects.toMatchObject({ code: ErrorCode.ANNUAL_RANKING_SCOPE_INVALID });
    });
  });
});
