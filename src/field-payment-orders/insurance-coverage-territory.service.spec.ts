import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { ErrorCode } from '../common/errors/error-codes';
import { InsuranceCoveragePeopleQueryDto } from './dto/insurance-coverage.dto';
import { InsuranceCoverageTerritoryService } from './insurance-coverage-territory.service';
import type { OrderActor } from './order-actor';

const YEAR = {
  year_id: 5,
  start_date: new Date('2026-01-01T00:00:00.000Z'),
  end_date: new Date('2026-12-31T00:00:00.000Z'),
};

const actor = (overrides: Partial<OrderActor>): OrderActor => ({
  userId: 'actor-1',
  sectionIds: [],
  globalAccess: false,
  canReview: false,
  territory: { level: 'open' },
  ...overrides,
});

const person = (
  userId: string,
  status: string,
  extra: Record<string, unknown> = {},
) => ({
  user_id: userId,
  name: userId,
  picture: null,
  role_label: 'Miembro',
  is_staff: false,
  status,
  coverage: null,
  active_order: null,
  ...extra,
});

const section = (id: number, typeId: number, typeName: string) => ({
  club_section_id: id,
  club_type_id: typeId,
  club_types: { name: typeName },
});

describe('InsuranceCoverageTerritoryService', () => {
  let prisma: any;
  let coverage: any;
  let service: InsuranceCoverageTerritoryService;

  const configViewer = {
    can_configure: true,
    config_local_field_id: 7,
    can_choose_config_field: false,
  };

  beforeEach(() => {
    prisma = {
      local_fields: {
        findMany: jest.fn().mockResolvedValue([
          { local_field_id: 7, name: 'Campo Siete' },
          { local_field_id: 8, name: 'Campo Ocho' },
        ]),
        findUnique: jest.fn(),
        findFirst: jest.fn().mockResolvedValue({ local_field_id: 7 }),
      },
      clubs: {
        findMany: jest.fn().mockResolvedValue([
          {
            club_id: 1,
            name: 'Club Uno',
            local_field_id: 7,
            churches: { name: 'Iglesia Central' },
            club_sections: [
              section(11, 1, 'Aventureros'),
              section(12, 2, 'Conquistadores'),
            ],
          },
          {
            club_id: 2,
            name: 'Club Dos',
            local_field_id: 8,
            churches: null,
            club_sections: [section(21, 2, 'Conquistadores')],
          },
        ]),
        findUnique: jest.fn(),
      },
      insurance_cycle_configs: {
        findMany: jest.fn().mockResolvedValue([
          {
            insurance_cycle_config_id: 100,
            local_field_id: 7,
            club_type_id: 2,
            unit_cost: 150,
            purchase_deadline: new Date('2026-06-30T00:00:00.000Z'),
          },
          {
            insurance_cycle_config_id: 101,
            local_field_id: 7,
            club_type_id: 1,
            unit_cost: 90,
            purchase_deadline: new Date('2026-03-31T00:00:00.000Z'),
          },
          // second product for the same (field, type): the first by id wins
          {
            insurance_cycle_config_id: 102,
            local_field_id: 7,
            club_type_id: 2,
            unit_cost: 999,
            purchase_deadline: new Date('2026-06-30T00:00:00.000Z'),
          },
        ]),
      },
      field_payment_order_configs: {
        findMany: jest.fn().mockResolvedValue([{ local_field_id: 7 }]),
      },
      insurance_purchases: {
        findMany: jest
          .fn()
          .mockResolvedValue([{ cycle_config: { local_field_id: 8 } }]),
      },
      insurance_assignments: { findMany: jest.fn() },
      insurance_reassignment_requests: { findMany: jest.fn() },
      users: { findMany: jest.fn() },
      club_sections: { findMany: jest.fn() },
      $queryRaw: jest.fn(),
    };
    coverage = {
      getCurrentYear: jest.fn().mockResolvedValue(YEAR),
      classifySections: jest.fn().mockResolvedValue(
        new Map([
          [11, [person('a', 'covered'), person('b', 'uninsured')]],
          [12, [person('c', 'in_review'), person('d', 'proof_rejected')]],
          [21, [person('e', 'in_order'), person('f', 'covered')]],
        ]),
      ),
      getFreeCoveragesForSections: jest.fn().mockResolvedValue([
        { club_section_id: 12, insurance_assignment_id: 1 },
        { club_section_id: 12, insurance_assignment_id: 2 },
        { club_section_id: 21, insurance_assignment_id: 3 },
      ]),
      getSectionsPeople: jest.fn(),
      classifyPeople: jest.fn(),
      signPictures: jest.fn(async (people: { picture: string | null }[]) =>
        people.map((entry) => ({
          ...entry,
          picture: entry.picture && `signed:${entry.picture}`,
        })),
      ),
    };
    service = new InsuranceCoverageTerritoryService(prisma, coverage);
  });

  describe('GET /insurance/coverage (B1)', () => {
    it('national actor: everything, counts incl. free, prices, deadline, lock and instructions', async () => {
      const result = await service.getCoverage(
        actor({ globalAccess: true, canReview: true }),
        configViewer,
      );

      expect(prisma.local_fields.findMany.mock.calls[0][0].where).toEqual({
        active: true,
      });
      expect(result.viewer).toEqual({
        scope: { level: 'all', id: null },
        can_configure: true,
        config_local_field_id: 7,
        can_choose_config_field: false,
      });
      expect(result.year).toEqual({
        ecclesiastical_year_id: 5,
        label: '2026',
        start_date: '2026-01-01',
        end_date: '2026-12-31',
      });
      expect(result.totals).toEqual({
        total: 6,
        covered: 2,
        uninsured: 1,
        in_order: 1,
        in_review: 1,
        proof_rejected: 1,
        free: 3,
      });

      const club1 = result.clubs.find((c) => c.club_id === 1);
      expect(club1).toMatchObject({
        name: 'Club Uno',
        church_name: 'Iglesia Central',
        local_field_id: 7,
        counts: {
          total: 4,
          covered: 1,
          uninsured: 1,
          in_review: 1,
          proof_rejected: 1,
          free: 2,
        },
      });
      expect(club1?.sections).toEqual([
        {
          club_section_id: 11,
          club_type_id: 1,
          club_type_name: 'Aventureros',
          has_price: true,
        },
        {
          club_section_id: 12,
          club_type_id: 2,
          club_type_name: 'Conquistadores',
          has_price: true,
        },
      ]);
      // Field 8 has no cycle: no price on its section
      expect(
        result.clubs.find((c) => c.club_id === 2)?.sections[0].has_price,
      ).toBe(false);

      const field7 = result.local_fields.find((f) => f.local_field_id === 7);
      expect(field7).toMatchObject({
        name: 'Campo Siete',
        clubs_count: 1,
        purchase_deadline: '2026-03-31',
        deadline_locked: false,
        has_payment_instructions: true,
      });
      expect(field7?.prices).toEqual([
        {
          club_type_id: 1,
          club_type_name: 'Aventureros',
          clubs_count: 1,
          insurance_cycle_config_id: 101,
          unit_cost: '90.00',
        },
        {
          club_type_id: 2,
          club_type_name: 'Conquistadores',
          clubs_count: 1,
          insurance_cycle_config_id: 100,
          unit_cost: '150.00',
        },
      ]);
      const field8 = result.local_fields.find((f) => f.local_field_id === 8);
      expect(field8).toMatchObject({
        deadline_locked: true,
        has_payment_instructions: false,
        purchase_deadline: null,
      });
      expect(field8?.prices[0]).toMatchObject({
        insurance_cycle_config_id: null,
        unit_cost: null,
      });
    });

    it('runs a fixed number of classifier queries whatever the number of clubs', async () => {
      await service.getCoverage(actor({ globalAccess: true }), configViewer);
      expect(coverage.classifySections).toHaveBeenCalledTimes(1);
      expect(coverage.classifySections.mock.calls[0][1]).toEqual([11, 12, 21]);
      expect(coverage.classifySections.mock.calls[0][3]).toMatchObject({
        detailed: false,
      });
      expect(coverage.getFreeCoveragesForSections).toHaveBeenCalledTimes(1);
      expect(prisma.clubs.findMany).toHaveBeenCalledTimes(1);
      expect(prisma.insurance_cycle_configs.findMany).toHaveBeenCalledTimes(1);
    });

    it('union director: local fields of the union, viewer scope union', async () => {
      const result = await service.getCoverage(
        actor({ territory: { level: 'union', unionId: 4 } }),
        { ...configViewer, can_configure: false, config_local_field_id: null },
      );
      expect(prisma.local_fields.findMany.mock.calls[0][0].where).toEqual({
        union_id: 4,
        active: true,
      });
      expect(result.viewer.scope).toEqual({ level: 'union', id: 4 });
      expect(result.viewer.can_configure).toBe(false);
    });

    it('division director: local fields of the division', async () => {
      const result = await service.getCoverage(
        actor({ territory: { level: 'division', divisionId: 2 } }),
        configViewer,
      );
      expect(prisma.local_fields.findMany.mock.calls[0][0].where).toEqual({
        unions: { division_id: 2 },
        active: true,
      });
      expect(result.viewer.scope).toEqual({ level: 'division', id: 2 });
    });

    it('local field reviewer (canReview with a field) is limited to that field', async () => {
      const result = await service.getCoverage(
        actor({
          canReview: true,
          localFieldId: 7,
          territory: { level: 'union', unionId: 4 },
        }),
        configViewer,
      );
      expect(prisma.local_fields.findMany.mock.calls[0][0].where).toEqual({
        local_field_id: 7,
        active: true,
      });
      expect(result.viewer.scope).toEqual({ level: 'local_field', id: 7 });
    });

    it('open tier (pastor, coordinators, club roles) -> 403 INSURANCE_COVERAGE_SCOPE_FORBIDDEN, no queries', async () => {
      await expect(
        service.getCoverage(
          actor({ territory: { level: 'open' } }),
          configViewer,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.INSURANCE_COVERAGE_SCOPE_FORBIDDEN,
      });
      expect(prisma.local_fields.findMany).not.toHaveBeenCalled();
      expect(coverage.classifySections).not.toHaveBeenCalled();
    });

    it('unconfigured tier -> 403 ADMIN_USER_SCOPE_MISSING', async () => {
      await expect(
        service.getCoverage(
          actor({ territory: { level: 'unconfigured' } }),
          configViewer,
        ),
      ).rejects.toMatchObject({ code: ErrorCode.ADMIN_USER_SCOPE_MISSING });
    });

    it('local_field_id narrows inside the territory and is refused outside it', async () => {
      await service.getCoverage(
        actor({ territory: { level: 'union', unionId: 4 } }),
        configViewer,
        7,
      );
      expect(prisma.local_fields.findMany.mock.calls[0][0].where).toEqual({
        union_id: 4,
        active: true,
        local_field_id: 7,
      });

      prisma.local_fields.findMany.mockResolvedValue([]);
      await expect(
        service.getCoverage(
          actor({ territory: { level: 'union', unionId: 4 } }),
          configViewer,
          99,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.INSURANCE_COVERAGE_SCOPE_FORBIDDEN,
      });
    });

    it('lists only active Local Fields; a requested inactive one is outside the territory', async () => {
      await service.getCoverage(actor({ globalAccess: true }), configViewer);
      expect(prisma.local_fields.findMany.mock.calls[0][0].where).toMatchObject(
        {
          active: true,
        },
      );
      prisma.local_fields.findMany.mockResolvedValue([]);
      await expect(
        service.getCoverage(actor({ globalAccess: true }), configViewer, 55),
      ).rejects.toMatchObject({
        code: ErrorCode.INSURANCE_COVERAGE_SCOPE_FORBIDDEN,
      });
      expect(prisma.local_fields.findMany.mock.calls[1][0].where).toMatchObject(
        {
          active: true,
          local_field_id: 55,
        },
      );
    });

    it('without a current year: zero counts, fields and clubs still listed', async () => {
      coverage.getCurrentYear.mockResolvedValue(null);
      const result = await service.getCoverage(
        actor({ globalAccess: true }),
        configViewer,
      );
      expect(result.year).toBeNull();
      expect(result.totals).toEqual({
        total: 0,
        covered: 0,
        uninsured: 0,
        in_order: 0,
        in_review: 0,
        proof_rejected: 0,
        free: 0,
      });
      expect(result.local_fields).toHaveLength(2);
      expect(result.local_fields[0].prices).toEqual([]);
      expect(result.clubs).toHaveLength(2);
      expect(coverage.classifySections).not.toHaveBeenCalled();
    });
  });

  describe('GET /clubs/:clubId/insurance/overview (B2)', () => {
    const unionActor = actor({ territory: { level: 'union', unionId: 4 } });
    const club = {
      club_id: 1,
      name: 'Club Uno',
      local_field_id: 7,
      churches: { name: 'Iglesia Central' },
      local_fields: { local_field_id: 7, name: 'Campo Siete' },
      club_sections: [
        section(11, 1, 'Aventureros'),
        section(12, 2, 'Conquistadores'),
      ],
    };

    beforeEach(() => {
      prisma.clubs.findUnique.mockResolvedValue(club);
      coverage.getFreeCoveragesForSections.mockResolvedValue([
        {
          club_section_id: 12,
          insurance_assignment_id: 9,
          holder: { user_id: 'h1', name: 'Hugo Salió' },
          valid_until: '2026-12-31',
          order_id: 'o1',
          order_folio: 'ORD1',
          left_at: '2026-10-01T00:00:00.000Z',
        },
      ]);
      prisma.insurance_assignments.findMany.mockResolvedValue([
        {
          insurance_assignment_id: 40,
          coverage_slot: { current_section_id: 12 },
        },
        {
          insurance_assignment_id: 41,
          coverage_slot: { current_section_id: 11 },
        },
      ]);
      prisma.insurance_reassignment_requests.findMany.mockResolvedValue([
        {
          insurance_reassignment_request_id: 5,
          insurance_assignment_id: 40,
          from_user_id: 'u-from',
          to_user_id: 'u-to',
          reason: 'Se mudó',
          reviewed_by_id: 'u-dir',
          reviewed_at: new Date('2026-09-01T10:00:00.000Z'),
          created_at: new Date('2026-09-01T10:00:00.000Z'),
        },
      ]);
      prisma.users.findMany.mockResolvedValue([
        {
          user_id: 'u-from',
          name: 'Ana',
          paternal_last_name: 'Origen',
          maternal_last_name: null,
        },
        {
          user_id: 'u-to',
          name: 'Beto',
          paternal_last_name: 'Destino',
          maternal_last_name: null,
        },
        {
          user_id: 'u-dir',
          name: 'Dora',
          paternal_last_name: 'Directora',
          maternal_last_name: null,
        },
      ]);
      prisma.insurance_cycle_configs.findMany.mockResolvedValue([
        {
          insurance_cycle_config_id: 100,
          local_field_id: 7,
          club_type_id: 2,
          unit_cost: 150,
          purchase_deadline: new Date('2026-06-30T00:00:00.000Z'),
        },
      ]);
    });

    it('returns club, year, counts, sections with cycle and people, free coverages and reassignments', async () => {
      const result = await service.getClubOverview(unionActor, 1);

      expect(result.club).toEqual({
        club_id: 1,
        name: 'Club Uno',
        church_name: 'Iglesia Central',
        local_field: { local_field_id: 7, name: 'Campo Siete' },
      });
      expect(result.year?.ecclesiastical_year_id).toBe(5);
      expect(result.counts).toEqual({
        total: 4,
        covered: 1,
        uninsured: 1,
        in_order: 0,
        in_review: 1,
        proof_rejected: 1,
        free: 1,
      });
      expect(coverage.classifySections.mock.calls[0][3]).toMatchObject({
        detailed: true,
      });

      const [aventureros, conquistadores] = result.sections;
      expect(aventureros).toMatchObject({
        club_section_id: 11,
        club_type_name: 'Aventureros',
        cycle: null,
        counts: { total: 2, free: 0 },
      });
      expect(aventureros.people.map((p) => p.user_id)).toEqual(['a', 'b']);
      expect(conquistadores).toMatchObject({
        club_section_id: 12,
        cycle: {
          insurance_cycle_config_id: 100,
          unit_cost: '150.00',
          purchase_deadline: '2026-06-30',
          currency: 'MXN',
        },
        counts: { total: 2, in_review: 1, proof_rejected: 1, free: 1 },
      });

      expect(result.free_coverages).toEqual([
        {
          insurance_assignment_id: 9,
          club_section_id: 12,
          club_type_name: 'Conquistadores',
          holder: { user_id: 'h1', name: 'Hugo Salió' },
          valid_until: '2026-12-31',
          order_id: 'o1',
          order_folio: 'ORD1',
          left_at: '2026-10-01T00:00:00.000Z',
        },
      ]);
      expect(result.reassignments).toEqual([
        {
          insurance_reassignment_request_id: 5,
          club_section_id: 12,
          club_type_name: 'Conquistadores',
          from_user_name: 'Ana Origen',
          to_user_name: 'Beto Destino',
          reason: 'Se mudó',
          performed_by_name: 'Dora Directora',
          performed_at: '2026-09-01T10:00:00.000Z',
        },
      ]);
    });

    it('joins reassignments through assignment -> slot section, only APPROVED, current-year coverage', async () => {
      await service.getClubOverview(unionActor, 1);
      expect(
        prisma.insurance_assignments.findMany.mock.calls[0][0].where,
      ).toEqual({
        coverage_slot: {
          current_section_id: { in: [11, 12] },
          purchase: { cycle_config: { ecclesiastical_year_id: 5 } },
        },
      });
      const where =
        prisma.insurance_reassignment_requests.findMany.mock.calls[0][0].where;
      expect(where).toEqual({
        status: 'APPROVED',
        insurance_assignment_id: { in: [40, 41] },
      });
    });

    it('returns signed photos, never the stored value', async () => {
      coverage.classifySections.mockResolvedValue(
        new Map([
          [11, [person('a', 'covered', { picture: 'a.jpg' })]],
          [12, [person('b', 'uninsured')]],
        ]),
      );

      const result = await service.getClubOverview(unionActor, 1);

      expect(
        result.sections.flatMap((section) =>
          section.people.map((entry) => entry.picture),
        ),
      ).toEqual(['signed:a.jpg', null]);
    });

    it('club-role actor of the club (tier open) -> 403 before any query', async () => {
      await expect(
        service.getClubOverview(
          actor({ territory: { level: 'open' }, sectionIds: [11] }),
          1,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.INSURANCE_COVERAGE_SCOPE_FORBIDDEN,
      });
      expect(prisma.clubs.findUnique).not.toHaveBeenCalled();
    });

    it('unconfigured tier -> 403 ADMIN_USER_SCOPE_MISSING', async () => {
      await expect(
        service.getClubOverview(
          actor({ territory: { level: 'unconfigured' } }),
          1,
        ),
      ).rejects.toMatchObject({ code: ErrorCode.ADMIN_USER_SCOPE_MISSING });
    });

    it('union actor with the club in territory -> 200, checked against union + active field', async () => {
      const result = await service.getClubOverview(unionActor, 1);
      expect(result.club.club_id).toBe(1);
      expect(prisma.local_fields.findFirst.mock.calls[0][0].where).toEqual({
        AND: [{ union_id: 4 }, { local_field_id: 7, active: true }],
      });
    });

    it('field reviewer with a club of another field -> 403', async () => {
      prisma.local_fields.findFirst.mockResolvedValue(null);
      await expect(
        service.getClubOverview(
          actor({
            canReview: true,
            localFieldId: 9,
            territory: { level: 'open' },
          }),
          1,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.INSURANCE_COVERAGE_SCOPE_FORBIDDEN,
      });
      expect(
        prisma.local_fields.findFirst.mock.calls[0][0].where.AND[0],
      ).toEqual({
        local_field_id: 9,
      });
    });

    it('404 for an unknown club', async () => {
      prisma.clubs.findUnique.mockResolvedValue(null);
      await expect(
        service.getClubOverview(unionActor, 999),
      ).rejects.toMatchObject({
        code: ErrorCode.CLUB_NOT_FOUND,
      });
    });

    it('without a current year: sections listed empty, no reassignments', async () => {
      coverage.getCurrentYear.mockResolvedValue(null);
      const result = await service.getClubOverview(unionActor, 1);
      expect(result.year).toBeNull();
      expect(result.sections).toHaveLength(2);
      expect(result.sections[0].people).toEqual([]);
      expect(result.free_coverages).toEqual([]);
      expect(result.reassignments).toEqual([]);
    });
  });

  describe('GET /insurance/coverage/people (B3)', () => {
    beforeEach(() => {
      prisma.$queryRaw.mockResolvedValue([
        { user_id: 'u1', club_section_id: 11 },
      ]);
      prisma.club_sections.findMany.mockResolvedValue([
        {
          club_section_id: 11,
          club_types: { name: 'Aventureros' },
          clubs: { club_id: 1, name: 'Club Uno' },
        },
      ]);
      coverage.getSectionsPeople.mockResolvedValue(new Map());
      coverage.classifyPeople.mockResolvedValue(
        new Map([
          [
            11,
            [
              person('u1', 'in_review', {
                name: 'María Pérez',
                role_label: 'Amigo',
              }),
            ],
          ],
        ]),
      );
    });

    it('returns the person with the section status, club and section', async () => {
      const hits = await service.searchPeople(
        actor({ territory: { level: 'union', unionId: 4 } }),
        'perez',
      );
      expect(hits).toEqual([
        {
          user_id: 'u1',
          name: 'María Pérez',
          picture: null,
          role_label: 'Amigo',
          is_staff: false,
          status: 'in_review',
          club: { club_id: 1, name: 'Club Uno' },
          section: { club_section_id: 11, club_type_name: 'Aventureros' },
        },
      ]);
    });

    it('answers the photo as a signed URL', async () => {
      coverage.classifyPeople.mockResolvedValue(
        new Map([[11, [person('u1', 'covered', { picture: 'u1.jpg' })]]]),
      );

      const [hit] = await service.searchPeople(
        actor({ territory: { level: 'union', unionId: 4 } }),
        'perez',
      );

      expect(hit.picture).toBe('signed:u1.jpg');
    });

    it('caps at 20 and applies the territory in SQL', async () => {
      await service.searchPeople(
        actor({ territory: { level: 'union', unionId: 4 } }),
        'perez',
      );
      const sql = prisma.$queryRaw.mock.calls[0][0];
      expect(sql.sql).toContain('LIMIT ?');
      expect(sql.values).toContain(20);
      expect(sql.values).toContain(4); // union id
      expect(sql.sql).toContain('lf.union_id');
      expect(sql.sql).toContain('lf.active = TRUE');
      expect(coverage.getSectionsPeople).toHaveBeenCalledWith(
        prisma,
        [11],
        expect.objectContaining({ year_id: 5 }),
        { userIds: ['u1'] },
      );
    });

    it('open tier -> 403, unconfigured -> 403, nothing searched', async () => {
      await expect(
        service.searchPeople(actor({ territory: { level: 'open' } }), 'perez'),
      ).rejects.toMatchObject({
        code: ErrorCode.INSURANCE_COVERAGE_SCOPE_FORBIDDEN,
      });
      await expect(
        service.searchPeople(
          actor({ territory: { level: 'unconfigured' } }),
          'perez',
        ),
      ).rejects.toMatchObject({ code: ErrorCode.ADMIN_USER_SCOPE_MISSING });
      expect(prisma.$queryRaw).not.toHaveBeenCalled();
    });

    it('national actor searches everywhere (TRUE territory); local_field_id outside territory -> 403', async () => {
      await service.searchPeople(actor({ globalAccess: true }), 'perez');
      expect(prisma.$queryRaw.mock.calls[0][0].sql).not.toContain(
        'lf.union_id =',
      );

      prisma.local_fields.findMany.mockResolvedValue([]);
      await expect(
        service.searchPeople(
          actor({ territory: { level: 'union', unionId: 4 } }),
          'perez',
          99,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.INSURANCE_COVERAGE_SCOPE_FORBIDDEN,
      });
    });

    it('returns an empty list without a current year', async () => {
      coverage.getCurrentYear.mockResolvedValue(null);
      expect(
        await service.searchPeople(actor({ globalAccess: true }), 'perez'),
      ).toEqual([]);
      expect(prisma.$queryRaw).not.toHaveBeenCalled();
    });
  });

  describe('InsuranceCoveragePeopleQueryDto (B3 validation)', () => {
    const check = async (search: unknown) =>
      validate(plainToInstance(InsuranceCoveragePeopleQueryDto, { search }));

    it('requires 2 to 100 characters after trimming', async () => {
      expect(await check(undefined)).not.toHaveLength(0);
      expect(await check('a')).not.toHaveLength(0);
      expect(await check('  a ')).not.toHaveLength(0);
      expect(await check('ab')).toHaveLength(0);
      expect(await check('x'.repeat(100))).toHaveLength(0);
      expect(await check('x'.repeat(101))).not.toHaveLength(0);
    });
  });
});
