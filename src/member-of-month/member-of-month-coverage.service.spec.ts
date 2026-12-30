jest.mock('../reports/report-visibility-scope', () => ({
  resolveReportVisibilityScopeForActor: jest.fn(),
}));

import { resolveReportVisibilityScopeForActor } from '../reports/report-visibility-scope';
import { ErrorCode } from '../common/errors/error-codes';
import { MemberOfMonthCoverageService } from './member-of-month-coverage.service';
import { photoStorageStub } from '../common/testing/member-photo-storage.testing';

const resolveBase = resolveReportVisibilityScopeForActor as jest.Mock;

const DIVISION = { division_id: 1, name: 'Interamericana' };
const UNION = { union_id: 20, name: 'Unión Norte', divisions: DIVISION };
const FIELD = {
  local_field_id: 7,
  name: 'Campo Valle',
  unions: UNION,
};

function section(
  id: number,
  club: { id: number; name: string },
  type = 'Conquistadores',
) {
  return {
    club_section_id: id,
    club_type_id: type === 'Conquistadores' ? 2 : 1,
    created_at: new Date('2025-01-01T00:00:00Z'),
    club_types: { club_type_id: type === 'Conquistadores' ? 2 : 1, name: type },
    clubs: {
      club_id: club.id,
      name: club.name,
      local_field_id: 7,
      local_fields: {
        local_field_id: 7,
        name: 'Campo Valle',
        union_id: 20,
        unions: {
          union_id: 20,
          name: 'Unión Norte',
          division_id: 1,
          divisions: DIVISION,
        },
      },
    },
  };
}

const ORION = { id: 100, name: 'Club Orión' };
const ALBA = { id: 101, name: 'Club Alba' };

const winner = (
  sectionId: number,
  userId: string,
  points: number,
  notified: boolean,
  month = 11,
) => ({
  club_section_id: sectionId,
  year: 2026,
  month,
  user_id: userId,
  total_points: points,
  notified,
  users: { name: userId, paternal_last_name: 'Herrera', user_image: null },
});

const evaluation = (sectionId: number, winners: number, month = 11) => ({
  club_section_id: sectionId,
  year: 2026,
  month,
  evaluated_at: new Date('2026-12-01T06:05:00Z'),
  source: 'auto',
  winners_count: winners,
  top_points: winners > 0 ? 30 : null,
  evaluator: null,
});

describe('MemberOfMonthCoverageService', () => {
  const prisma = {
    club_sections: {
      findMany: jest.fn(),
      findFirst: jest.fn(),
      count: jest.fn(),
    },
    member_of_month: { findMany: jest.fn() },
    member_of_month_evaluations: { findMany: jest.fn() },
    ecclesiastical_years: { findMany: jest.fn() },
    club_enrollments: { findMany: jest.fn() },
    monthly_reports: { findMany: jest.fn() },
    divisions: { findUnique: jest.fn() },
    unions: { findUnique: jest.fn() },
    local_fields: { findUnique: jest.fn() },
    clubs: { findUnique: jest.fn() },
  };
  const authorizationContext = {
    resolveUserAuthorization: jest.fn().mockResolvedValue({}),
  };
  const coordination = { getEffectiveCoordinatorSectionIds: jest.fn() };
  const years = { findYearClosingInMonth: jest.fn() };

  const service = new MemberOfMonthCoverageService(
    prisma as any,
    authorizationContext as any,
    coordination as any,
    years as any,
    photoStorageStub() as never,
  );

  const NOW = new Date('2027-01-05T18:00:00Z');
  const YEARS = [
    {
      year_id: 1,
      start_date: new Date('2026-01-01T00:00:00Z'),
      end_date: new Date('2026-12-31T00:00:00Z'),
    },
    {
      year_id: 2,
      start_date: new Date('2027-01-01T00:00:00Z'),
      end_date: new Date('2027-12-31T00:00:00Z'),
    },
  ];
  /** Sections enrolled (active) in every year; the rest operate in none. */
  let enrolled: number[] | 'all';

  beforeEach(() => {
    jest.clearAllMocks();
    years.findYearClosingInMonth.mockResolvedValue(null);
    prisma.member_of_month.findMany.mockResolvedValue([]);
    prisma.member_of_month_evaluations.findMany.mockResolvedValue([]);
    prisma.ecclesiastical_years.findMany.mockResolvedValue(YEARS);
    prisma.monthly_reports.findMany.mockResolvedValue([]);
    enrolled = 'all';
    prisma.club_enrollments.findMany.mockImplementation(
      ({
        where,
      }: {
        where: {
          club_section_id: { in: number[] };
          ecclesiastical_year_id: { in: number[] };
        };
      }) =>
        Promise.resolve(
          where.club_section_id.in
            .filter((id) => enrolled === 'all' || enrolled.includes(id))
            .flatMap((id) =>
              where.ecclesiastical_year_id.in.map((yearId) => ({
                club_section_id: id,
                ecclesiastical_year_id: yearId,
              })),
            ),
        ),
    );
    prisma.local_fields.findUnique.mockResolvedValue(FIELD);
    prisma.unions.findUnique.mockResolvedValue(UNION);
    prisma.divisions.findUnique.mockResolvedValue(DIVISION);
  });

  describe('coverage', () => {
    beforeEach(() => {
      resolveBase.mockResolvedValue({ access: 'local_field', localFieldId: 7 });
    });

    it('counts winner, tie, none and not_evaluated; totals equal the sum of the children', async () => {
      prisma.club_sections.findMany.mockResolvedValue([
        section(1, ORION),
        section(2, ORION, 'Aventureros'),
        section(3, ALBA),
        section(4, ALBA, 'Aventureros'),
      ]);
      prisma.member_of_month.findMany.mockResolvedValue([
        winner(1, 'u1', 30, true, 12),
        winner(2, 'u2', 20, false, 12),
        winner(2, 'u3', 20, true, 12),
      ]);
      prisma.member_of_month_evaluations.findMany.mockResolvedValue([
        evaluation(1, 1, 12),
        evaluation(2, 2, 12),
        evaluation(3, 0, 12),
      ]);

      const result = await service.getCoverage(
        'lf-director',
        { year: 2026, month: 12 },
        NOW,
      );

      expect(result.totals).toEqual({
        sections: 4,
        evaluated: 3,
        winner: 1,
        tie: 1,
        none: 1,
        unnotified: 1,
        pending: 0,
        not_evaluated: 1,
      });
      expect(result.scope).toMatchObject({
        level: 'local_field',
        id: 7,
        name: 'Campo Valle',
        club_count: 2,
        section_count: 4,
      });
      expect(result.children.map((c) => c.name)).toEqual([
        'Club Alba',
        'Club Orión',
      ]);
      expect(result.children.every((c) => c.level === 'club')).toBe(true);

      const summed = result.children.reduce<Record<string, number>>(
        (acc, child) => {
          for (const [k, v] of Object.entries(child.counts)) {
            acc[k] = (acc[k] ?? 0) + v;
          }
          return acc;
        },
        {},
      );
      expect(summed).toEqual(result.totals);
      expect(result.period).toMatchObject({
        year: 2026,
        month: 12,
        evaluated: true,
        at_year_close: false,
        evaluated_at: new Date('2026-12-01T06:05:00Z'),
      });
    });

    it('a month whose evaluation date has not arrived is pending', async () => {
      prisma.club_sections.findMany.mockResolvedValue([section(1, ORION)]);

      const result = await service.getCoverage(
        'lf-director',
        { year: 2027, month: 1 },
        NOW,
      );

      expect(result.period.evaluated).toBe(false);
      // 00:05 of Feb 1 in Mexico City (UTC-6).
      expect(result.period.evaluates_at).toEqual(
        new Date('2027-02-01T06:05:00Z'),
      );
      expect(result.totals.pending).toBe(1);
      expect(result.totals.not_evaluated).toBe(0);
    });

    it('a due month without an evaluation is not_evaluated, never inferred as none', async () => {
      prisma.club_sections.findMany.mockResolvedValue([section(1, ORION)]);

      const result = await service.getCoverage(
        'lf-director',
        { year: 2026, month: 10 },
        NOW,
      );

      expect(result.totals).toMatchObject({
        sections: 1,
        evaluated: 0,
        none: 0,
        not_evaluated: 1,
      });
      expect(result.period.evaluated_at).toBeNull();
    });

    it('winners without an evaluation row (before the table) count as evaluated', async () => {
      prisma.club_sections.findMany.mockResolvedValue([section(1, ORION)]);
      prisma.member_of_month.findMany.mockResolvedValue([
        winner(1, 'u1', 30, true, 10),
      ]);

      const result = await service.getCoverage(
        'lf-director',
        { year: 2026, month: 10 },
        NOW,
      );

      expect(result.totals).toMatchObject({ evaluated: 1, winner: 1 });
    });

    it('counts only the sections that owe the month, like the monthly delivery', async () => {
      prisma.club_sections.findMany.mockResolvedValue([
        section(1, ORION),
        section(2, ORION, 'Aventureros'),
        section(3, ALBA),
        section(4, ALBA, 'Aventureros'),
      ]);
      enrolled = [1];
      // Section 2 is not enrolled but delivered the month's report; section 3
      // is not enrolled but has a winner; section 4 does not operate.
      prisma.monthly_reports.findMany.mockResolvedValue([
        { year: 2026, month: 11, club_enrollment: { club_section_id: 2 } },
      ]);
      prisma.member_of_month.findMany.mockResolvedValue([
        winner(3, 'u3', 12, true, 11),
      ]);
      prisma.member_of_month_evaluations.findMany.mockResolvedValue([
        evaluation(3, 1, 11),
        evaluation(4, 0, 11),
      ]);

      const result = await service.getCoverage(
        'lf-director',
        { year: 2026, month: 11 },
        NOW,
      );

      expect(result.scope).toMatchObject({ club_count: 2, section_count: 3 });
      expect(result.totals).toMatchObject({
        sections: 3,
        winner: 1,
        none: 0,
        not_evaluated: 2,
      });
      expect(
        prisma.club_enrollments.findMany.mock.calls[0][0].where.status,
      ).toEqual({ in: ['active', 'closed'] });
    });

    it('the closing month is evaluated at 00:00 of E + 1 and marked at_year_close', async () => {
      years.findYearClosingInMonth.mockResolvedValue({
        year_id: 1,
        end_date: new Date('2026-12-31T00:00:00Z'),
      });
      prisma.club_sections.findMany.mockResolvedValue([section(1, ORION)]);

      const before = await service.getCoverage(
        'lf-director',
        { year: 2026, month: 12 },
        new Date('2027-01-01T05:59:00Z'),
      );

      expect(before.period).toMatchObject({
        at_year_close: true,
        evaluated: false,
        evaluates_at: new Date('2027-01-01T06:00:00Z'),
      });
      expect(before.totals.pending).toBe(1);
    });

    it('limits the sections query to the scope and the club type', async () => {
      prisma.club_sections.findMany.mockResolvedValue([]);

      await service.getCoverage(
        'lf-director',
        { year: 2026, month: 11, club_type_id: 2 },
        NOW,
      );

      const where = prisma.club_sections.findMany.mock.calls[0][0].where;
      expect(where.AND[0]).toEqual({ clubs: { local_field_id: 7 } });
      expect(where.AND[1]).toMatchObject({ club_type_id: 2 });
      expect(where.AND[1]).not.toHaveProperty('active');
    });
  });

  describe('scope', () => {
    it('a union director drills down to a field of their union', async () => {
      resolveBase.mockResolvedValue({ access: 'union', unionId: 20 });
      prisma.club_sections.findMany.mockResolvedValue([]);

      const result = await service.getCoverage(
        'union-director',
        { year: 2026, month: 11, scope: 'local_field:7' },
        NOW,
      );

      expect(result.scope.path).toEqual([
        { level: 'union', id: 20, name: 'Unión Norte' },
        { level: 'local_field', id: 7, name: 'Campo Valle' },
      ]);
    });

    it('rejects a field of another union with REPORTS_SCOPE_FORBIDDEN', async () => {
      resolveBase.mockResolvedValue({ access: 'union', unionId: 21 });

      await expect(
        service.getCoverage(
          'union-director',
          { year: 2026, month: 11, scope: 'local_field:7' },
          NOW,
        ),
      ).rejects.toMatchObject({ code: ErrorCode.REPORTS_SCOPE_FORBIDDEN });
    });

    it('rejects a territory above the actor root', async () => {
      resolveBase.mockResolvedValue({ access: 'local_field', localFieldId: 7 });

      await expect(
        service.getCoverage(
          'lf-director',
          { year: 2026, month: 11, scope: 'union:20' },
          NOW,
        ),
      ).rejects.toMatchObject({ code: ErrorCode.REPORTS_SCOPE_FORBIDDEN });
    });

    it('a super-admin sees the whole system grouped by division', async () => {
      resolveBase.mockResolvedValue({ access: 'all' });
      prisma.club_sections.findMany.mockResolvedValue([section(1, ORION)]);

      const result = await service.getCoverage(
        'super-admin',
        { year: 2026, month: 11 },
        NOW,
      );

      expect(result.scope.level).toBe('all');
      expect(result.children).toEqual([
        expect.objectContaining({
          level: 'division',
          id: 1,
          name: 'Interamericana',
        }),
      ]);
    });

    it('a coordinator sees only their sections, grouped by club', async () => {
      resolveBase.mockResolvedValue({
        access: 'club_sections',
        clubSectionIds: [1, 2],
      });
      prisma.club_sections.findMany.mockResolvedValue([section(1, ORION)]);

      const result = await service.getCoverage(
        'coordinator',
        { year: 2026, month: 11 },
        NOW,
      );

      expect(result.scope.level).toBe('coordinator');
      expect(
        prisma.club_sections.findMany.mock.calls[0][0].where.AND[0],
      ).toEqual({ club_section_id: { in: [1, 2] } });
      expect(result.children[0]).toMatchObject({ level: 'club', id: 100 });
    });

    it('a coordinator cannot widen to a territory', async () => {
      resolveBase.mockResolvedValue({
        access: 'club_sections',
        clubSectionIds: [1, 2],
      });

      await expect(
        service.getCoverage(
          'coordinator',
          { year: 2026, month: 11, scope: 'local_field:7' },
          NOW,
        ),
      ).rejects.toMatchObject({ code: ErrorCode.REPORTS_SCOPE_FORBIDDEN });
    });
  });

  describe('sections list', () => {
    beforeEach(() => {
      resolveBase.mockResolvedValue({ access: 'local_field', localFieldId: 7 });
      prisma.club_sections.findMany.mockResolvedValue([
        section(1, ORION),
        section(2, ORION, 'Aventureros'),
        section(3, ALBA),
        section(4, ALBA, 'Aventureros'),
      ]);
      prisma.member_of_month.findMany.mockResolvedValue([
        winner(1, 'u1', 30, true, 12),
        winner(2, 'u2', 20, false, 12),
      ]);
      prisma.member_of_month_evaluations.findMany.mockResolvedValue([
        evaluation(1, 1, 12),
        evaluation(2, 1, 12),
        evaluation(3, 0, 12),
      ]);
    });

    it('attention: not evaluated first, then no points, then not notified', async () => {
      const result = await service.listSections(
        'lf-director',
        { year: 2026, month: 12, view: 'attention' },
        NOW,
      );

      expect(result.total).toBe(3);
      expect(
        result.items.map((r) => [r.club_section_id, r.kind, r.notified]),
      ).toEqual([
        [4, 'not_evaluated', null],
        [3, 'none', null],
        [2, 'winner', false],
      ]);
    });

    it('rows carry the winners with their own notified flag and the club type slug', async () => {
      const result = await service.listSections(
        'lf-director',
        { year: 2026, month: 12 },
        NOW,
      );

      const row = result.items.find((r) => r.club_section_id === 2)!;
      expect(row.club_type).toEqual({
        club_type_id: 1,
        slug: 'aventureros',
        name: 'Aventureros',
      });
      expect(row.winners).toEqual([
        {
          user_id: 'u2',
          name: 'u2 Herrera',
          image: null,
          points: 20,
          notified: false,
        },
      ]);
      expect(row.evaluation).toMatchObject({ source: 'auto' });
    });
  });

  describe('section history', () => {
    it('signs the winner photos, in the history and in the section rows', async () => {
      resolveBase.mockResolvedValue({ access: 'all' });
      prisma.club_sections.findFirst.mockResolvedValue(section(1, ORION));
      prisma.club_sections.findMany.mockResolvedValue([section(1, ORION)]);
      prisma.club_sections.count.mockResolvedValue(1);
      const row = winner(1, 'u1', 30, true, 12);
      prisma.member_of_month.findMany.mockResolvedValue([
        { ...row, users: { ...row.users, user_image: 'u1.jpg' } },
      ]);
      prisma.member_of_month_evaluations.findMany.mockResolvedValue([]);

      const history = await service.getSectionHistory('super-admin', 1, 3, NOW);
      const list = await service.listSections(
        'super-admin',
        { year: 2026, month: 12 },
        NOW,
      );

      expect(
        history.items.flatMap((item) => item.winners.map((w) => w.image)),
      ).toContain('signed:u1.jpg');
      expect(list.items[0].winners[0].image).toBe('signed:u1.jpg');
    });

    it('rejects a section outside the actor scope', async () => {
      resolveBase.mockResolvedValue({ access: 'local_field', localFieldId: 7 });
      prisma.club_sections.findFirst.mockResolvedValue(section(9, ORION));
      prisma.club_sections.count.mockResolvedValue(0);

      await expect(
        service.getSectionHistory('lf-director', 9, 12, NOW),
      ).rejects.toMatchObject({ code: ErrorCode.REPORTS_SCOPE_FORBIDDEN });
    });

    it('answers 404 for a section that does not exist', async () => {
      resolveBase.mockResolvedValue({ access: 'all' });
      prisma.club_sections.findFirst.mockResolvedValue(null);

      await expect(
        service.getSectionHistory('super-admin', 9, 12, NOW),
      ).rejects.toMatchObject({ code: ErrorCode.MOM_SECTION_NOT_FOUND });
    });

    it('lists month by month, latest first, from the current month', async () => {
      resolveBase.mockResolvedValue({ access: 'all' });
      prisma.club_sections.findFirst.mockResolvedValue(section(1, ORION));
      prisma.club_sections.count.mockResolvedValue(1);
      prisma.member_of_month.findMany.mockResolvedValue([
        winner(1, 'u1', 30, true, 12),
      ]);
      prisma.member_of_month_evaluations.findMany.mockResolvedValue([
        evaluation(1, 1, 12),
      ]);

      const { items } = await service.getSectionHistory(
        'super-admin',
        1,
        3,
        NOW,
      );

      expect(items.map((i) => [i.year, i.month, i.kind])).toEqual([
        [2027, 1, 'pending'],
        [2026, 12, 'winner'],
        [2026, 11, 'not_evaluated'],
      ]);
      expect(items[1].notified).toBe(true);
    });

    it('leaves out the months the section did not operate', async () => {
      resolveBase.mockResolvedValue({ access: 'all' });
      prisma.club_sections.findFirst.mockResolvedValue(section(1, ORION));
      prisma.club_sections.count.mockResolvedValue(1);
      enrolled = [];
      prisma.member_of_month.findMany.mockResolvedValue([
        winner(1, 'u1', 30, true, 12),
      ]);

      const { items } = await service.getSectionHistory(
        'super-admin',
        1,
        3,
        NOW,
      );

      expect(items.map((i) => [i.year, i.month, i.kind])).toEqual([
        [2026, 12, 'winner'],
      ]);
    });
  });
});
