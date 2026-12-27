import { Test, TestingModule } from '@nestjs/testing';
import { annual_folder_section_status_enum } from '@prisma/client';
import { AnnualFoldersService } from '../annual-folders.service';
import { AuthorizationContextService } from '../../common/services/authorization-context.service';
import { PrismaService } from '../../prisma/prisma.service';
import { FILE_STORAGE_SERVICE } from '../../common/services/file-storage.service';
import { GlobalRole } from '../../common/authorization/roles';
import { ErrorCode } from '../../common/errors/error-codes';
import { buildResolvedProfile } from './folder-scope.testing';

describe('AnnualFoldersService — getEvaluationQueue', () => {
  let service: AnnualFoldersService;

  const mockPrismaService = {
    annual_folders: {
      findMany: jest.fn(),
      count: jest.fn(),
    },
    users_roles: {
      findFirst: jest.fn(),
    },
    users: {
      findUnique: jest.fn(),
    },
  };

  const mockFileStorageService = {
    getSignedDownloadUrl: jest.fn(),
  };

  const mockAuthorizationContext = {
    resolveUserAuthorization: jest.fn(),
    canAccessHierarchyScope: jest.fn(),
  };

  const actAs = (roleName: string | null, ids = {}) => {
    mockAuthorizationContext.resolveUserAuthorization.mockResolvedValue(
      buildResolvedProfile(roleName, ids),
    );
  };

  const submittedAt = new Date('2026-06-15T14:30:00Z');
  const mockFolder = {
    annual_folder_id: '11111111-1111-4111-8111-111111111111',
    status: 'under_evaluation',
    created_at: new Date('2026-06-01T10:00:00Z'),
    modified_at: new Date('2026-06-16T10:00:00Z'),
    _count: { evidences: 7 },
    club_enrollment: {
      club_enrollment_id: '22222222-2222-4222-8222-222222222222',
      club_section_id: 45,
      ecclesiastical_year_id: 2026,
      status: 'active',
      club_section: {
        club_section_id: 45,
        name: 'Conquistadores Betel',
        club_types: { name: 'Conquistadores' },
        clubs: {
          club_id: 12,
          name: 'Club Betel',
          local_fields: {
            local_field_id: 5,
            name: 'Asociación Central Venezolana',
            unions: {
              union_id: 2,
              name: 'Unión Venezolana Oriental',
            },
          },
        },
      },
      ecclesiastical_year: {
        year_id: 2026,
        start_date: new Date('2025-07-01T00:00:00Z'),
        end_date: new Date('2026-06-30T00:00:00Z'),
      },
    },
    folder_template: {
      folder_template_id: '33333333-3333-4333-8333-333333333333',
      name: 'Carpeta Anual Conquistadores',
      club_type: { name: 'Conquistadores' },
      ecclesiastical_year: {
        start_date: new Date('2025-07-01T00:00:00Z'),
        end_date: new Date('2026-06-30T00:00:00Z'),
      },
      sections: [
        { section_id: 'section-a', required: true },
        { section_id: 'section-b', required: true },
      ],
    },
    evaluations: [
      {
        status: annual_folder_section_status_enum.SUBMITTED,
        section_id: 'section-a',
        section: { name: 'Administración' },
      },
      {
        status: annual_folder_section_status_enum.PREAPPROVED_LF,
        section_id: 'section-b',
        section: { name: 'Evangelismo' },
      },
      {
        status: annual_folder_section_status_enum.VALIDATED,
        section_id: 'section-c',
        section: { name: 'Finanzas' },
      },
    ],
    section_submissions: [
      {
        section_id: 'section-b',
        submitted_at: submittedAt,
      },
    ],
  };

  beforeEach(async () => {
    jest.resetAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AnnualFoldersService,
        { provide: PrismaService, useValue: mockPrismaService },
        { provide: FILE_STORAGE_SERVICE, useValue: mockFileStorageService },
        {
          provide: AuthorizationContextService,
          useValue: mockAuthorizationContext,
        },
      ],
    }).compile();

    service = module.get<AnnualFoldersService>(AnnualFoldersService);
    mockPrismaService.annual_folders.findMany.mockResolvedValue([mockFolder]);
    mockPrismaService.annual_folders.count.mockResolvedValue(1);
  });

  it('returns a human-readable queue item without requiring the operator to know a UUID', async () => {
    mockPrismaService.users_roles.findFirst.mockResolvedValue({
      user_role_id: 'super-admin-role',
    });

    const result = await service.getEvaluationQueue('reviewer-1', {
      page: 0,
      limit: 500,
    });

    expect(result.page).toBe(1);
    expect(result.limit).toBe(100);
    expect(result.total).toBe(1);
    expect(result.data[0]).toMatchObject({
      annual_folder_id: mockFolder.annual_folder_id,
      display_name: 'Club Betel · Conquistadores Betel · 2025-2026',
      club_name: 'Club Betel',
      club_section_name: 'Conquistadores Betel',
      local_field_name: 'Asociación Central Venezolana',
      union_name: 'Unión Venezolana Oriental',
      template_name: 'Carpeta Anual Conquistadores',
      year_label: '2025-2026',
      total_sections: 2,
      total_evidences: 7,
      submitted_sections_count: 1,
      preapproved_sections_count: 1,
      validated_sections_count: 1,
      pending_section_names: ['Administración', 'Evangelismo'],
      latest_submitted_at: submittedAt,
    });
  });

  const queueWhere = () =>
    mockPrismaService.annual_folders.findMany.mock.calls[0][0].where;

  const territorialBranch = (clubsWhere: object) => ({
    club_enrollment: { club_section: { clubs: clubsWhere } },
  });

  it('keeps access scope, status filter, and search filter composed under AND', async () => {
    mockPrismaService.users_roles.findFirst.mockResolvedValue(null);
    actAs(GlobalRole.DIRECTOR_UNION, { union: 2, division: 1 });

    await service.getEvaluationQueue('reviewer-1', {
      search: 'Betel',
      status: 'needs_review',
    });

    const where = queueWhere();
    expect(where.AND).toHaveLength(3);
    expect(where.AND[0].OR).toEqual(
      expect.arrayContaining([
        territorialBranch({ local_fields: { union_id: 2 } }),
      ]),
    );
    expect(where.AND[1]).toEqual({
      evaluations: {
        some: {
          status: {
            in: [
              annual_folder_section_status_enum.SUBMITTED,
              annual_folder_section_status_enum.PREAPPROVED_LF,
            ],
          },
        },
      },
    });
    expect(where.AND[2].OR).toEqual(expect.any(Array));
  });

  describe('territorial scope through the hierarchy', () => {
    beforeEach(() => {
      mockPrismaService.users_roles.findFirst.mockResolvedValue(null);
    });

    it('Division actor sees every union of its division, not its own users.union_id', async () => {
      actAs(GlobalRole.DIRECTOR_DIA, { division: 7, union: 99 });

      await service.getEvaluationQueue('reviewer-1', {});

      const branches = queueWhere().AND[0].OR;
      expect(branches).toHaveLength(2);
      expect(branches).toContainEqual(
        territorialBranch({ local_fields: { unions: { division_id: 7 } } }),
      );
      expect(JSON.stringify(branches)).not.toContain('"union_id":99');
      expect(mockPrismaService.users.findUnique).not.toHaveBeenCalled();
    });

    it('Division actor anchored only by local_field_id is still cut by its division', async () => {
      actAs(GlobalRole.ASSISTANT_DIA, { division: 7, localField: 5 });

      await service.getEvaluationQueue('reviewer-1', {});

      const branches = queueWhere().AND[0].OR;
      expect(branches).toContainEqual(
        territorialBranch({ local_fields: { unions: { division_id: 7 } } }),
      );
      expect(JSON.stringify(branches)).not.toContain('"local_field_id":5');
    });

    it('Union actor keeps the union cut', async () => {
      actAs(GlobalRole.ASSISTANT_UNION, { union: 2 });

      await service.getEvaluationQueue('reviewer-1', {});

      expect(queueWhere().AND[0].OR).toContainEqual(
        territorialBranch({ local_fields: { union_id: 2 } }),
      );
    });

    it('Local field actor keeps the local field cut', async () => {
      actAs(GlobalRole.DIRECTOR_LF, { localField: 5, union: 2 });

      await service.getEvaluationQueue('reviewer-1', {});

      const branches = queueWhere().AND[0].OR;
      expect(branches).toContainEqual(territorialBranch({ local_field_id: 5 }));
      expect(JSON.stringify(branches)).not.toContain('union_id');
    });

    it('actor without a territorial role only gets the club-assignment branch', async () => {
      actAs(null);

      await service.getEvaluationQueue('reviewer-1', {});

      expect(queueWhere().AND[0].OR).toHaveLength(1);
    });

    it('Division role without a division anchor answers 403 ADMIN_USER_SCOPE_MISSING', async () => {
      actAs(GlobalRole.DIRECTOR_DIA, { localField: 5 });

      await expect(
        service.getEvaluationQueue('reviewer-1', {}),
      ).rejects.toMatchObject({ code: ErrorCode.ADMIN_USER_SCOPE_MISSING });
      expect(mockPrismaService.annual_folders.findMany).not.toHaveBeenCalled();
    });
  });

  it('escapes LIKE wildcards in every search predicate', async () => {
    mockPrismaService.users_roles.findFirst.mockResolvedValue({
      user_role_id: 'super-admin-role',
    });

    await service.getEvaluationQueue('reviewer-1', {
      search: ' 50%_off ',
      status: 'needs_review',
    });

    const where =
      mockPrismaService.annual_folders.findMany.mock.calls[0][0].where;
    const searchWhere = where.AND[where.AND.length - 1];
    const contained: unknown[] = [];
    const walk = (node: unknown): void => {
      if (Array.isArray(node)) return node.forEach(walk);
      if (node && typeof node === 'object') {
        for (const [key, value] of Object.entries(node)) {
          if (key === 'contains') contained.push(value);
          else walk(value);
        }
      }
    };
    walk(searchWhere);

    expect(contained).toHaveLength(6);
    expect(new Set(contained)).toEqual(new Set(['50\\%\\_off']));
  });

  describe('situation, counts and V1 item fields', () => {
    const S = annual_folder_section_status_enum;
    const open = { status: { not: 'closed' } };

    beforeEach(() => {
      mockPrismaService.users_roles.findFirst.mockResolvedValue({
        user_role_id: 'super-admin-role',
      });
    });

    const listWhere = () =>
      mockPrismaService.annual_folders.findMany.mock.calls[0][0].where;
    const countWheres = () =>
      mockPrismaService.annual_folders.count.mock.calls.map((c) => c[0].where);

    it('defaults to por_evaluar when neither situation nor status arrives', async () => {
      await service.getEvaluationQueue('reviewer-1', {});

      expect(listWhere()).toEqual({
        ...open,
        evaluations: { some: { status: S.SUBMITTED } },
      });
    });

    it('keeps the legacy status working when situation is absent', async () => {
      await service.getEvaluationQueue('reviewer-1', { status: 'evaluated' });

      expect(listWhere()).toEqual({
        evaluations: {
          some: { status: { in: [S.VALIDATED, S.REJECTED] } },
        },
      });
    });

    it('situation wins over the legacy status', async () => {
      await service.getEvaluationQueue('reviewer-1', {
        situation: 'cerrada',
        status: 'submitted',
      });

      expect(listWhere()).toEqual({ status: 'closed' });
    });

    it('an unknown situation is rejected with 400 and queries nothing', async () => {
      await expect(
        service.getEvaluationQueue('reviewer-1', { situation: 'nope' }),
      ).rejects.toMatchObject({
        code: ErrorCode.ANNUAL_FOLDER_QUEUE_SITUATION_INVALID,
      });
      expect(mockPrismaService.annual_folders.findMany).not.toHaveBeenCalled();
    });

    it('encodes the exclusive precedence of each situation', async () => {
      const wheres: Record<string, unknown> = {};
      for (const situation of [
        'por_evaluar',
        'en_union',
        'con_el_club',
        'lista_para_cerrar',
        'cerrada',
      ]) {
        mockPrismaService.annual_folders.findMany.mockClear();
        await service.getEvaluationQueue('reviewer-1', { situation });
        wheres[situation] = listWhere();
      }

      expect(wheres.cerrada).toEqual({ status: 'closed' });
      expect(wheres.por_evaluar).toEqual({
        ...open,
        evaluations: { some: { status: S.SUBMITTED } },
      });
      expect(wheres.en_union).toEqual({
        ...open,
        evaluations: {
          none: { status: S.SUBMITTED },
          some: { status: S.PREAPPROVED_LF },
        },
      });
      const requiredPending = {
        status: S.PENDING,
        section: { required: true },
      };
      expect(wheres.con_el_club).toEqual({
        ...open,
        AND: [
          {
            evaluations: {
              none: { status: { in: [S.SUBMITTED, S.PREAPPROVED_LF] } },
            },
          },
          {
            OR: [
              { evaluations: { some: { status: S.REJECTED } } },
              { evaluations: { some: requiredPending } },
            ],
          },
        ],
      });
      expect(wheres.lista_para_cerrar).toEqual({
        ...open,
        evaluations: {
          none: {
            OR: [
              { status: { in: [S.SUBMITTED, S.PREAPPROVED_LF, S.REJECTED] } },
              requiredPending,
            ],
          },
        },
      });
    });

    it('returns counts for the five situations in the same call, honouring every filter but the situation', async () => {
      mockPrismaService.annual_folders.count.mockImplementation(
        async ({ where }: any) => {
          const json = JSON.stringify(where);
          if (json.includes('"status":"closed"') && !json.includes('not'))
            return 9;
          if (json.includes('"lista_para_cerrar"')) return 0;
          return 3;
        },
      );

      const result = await service.getEvaluationQueue('reviewer-1', {
        situation: 'en_union',
        club_type_id: 4,
        search: 'Betel',
      });

      expect(Object.keys(result.counts)).toEqual([
        'por_evaluar',
        'en_union',
        'con_el_club',
        'lista_para_cerrar',
        'cerrada',
      ]);
      expect(result.counts.cerrada).toBe(9);
      // 1 count for `total` + 5 for the tabs; every tab keeps the filters.
      const tabWheres = countWheres().slice(1);
      expect(tabWheres).toHaveLength(5);
      for (const where of tabWheres) {
        const json = JSON.stringify(where);
        expect(json).toContain('"club_type_id":4');
        expect(json).toContain('Betel');
      }
      expect(JSON.stringify(tabWheres[0])).toContain(S.SUBMITTED);
    });

    it('lists folders with nothing sent in con_el_club with the V1 fields', async () => {
      const closing = new Date('2099-07-31T00:00:00Z');
      mockPrismaService.annual_folders.findMany.mockResolvedValue([
        {
          ...mockFolder,
          total_earned_points: 264,
          total_max_points: 500,
          requires_union_confirmation: true,
          folder_template: {
            ...mockFolder.folder_template,
            minimum_points: 300,
            closing_date: closing,
          },
          evaluations: [
            {
              status: S.PENDING,
              section_id: 'section-a',
              section: { name: 'Administración', required: true },
            },
            {
              status: S.PENDING,
              section_id: 'section-b',
              section: { name: 'Evangelismo', required: false },
            },
          ],
          section_submissions: [],
        },
      ]);

      const result = await service.getEvaluationQueue('reviewer-1', {
        situation: 'con_el_club',
      });

      expect(result.data[0]).toMatchObject({
        situation: 'con_el_club',
        closable: false,
        closing_date: closing.toISOString(),
        minimum_points: 300,
        total_earned_points: 264,
        total_max_points: 500,
        decided_sections_count: 0,
        submitted_sections_count: 0,
        requires_union_confirmation: true,
        oldest_submitted_at: null,
      });
    });

    it('a folder with the club still owing something is closable once the closing date has passed', async () => {
      mockPrismaService.annual_folders.findMany.mockResolvedValue([
        {
          ...mockFolder,
          folder_template: {
            ...mockFolder.folder_template,
            minimum_points: 0,
            closing_date: new Date('2020-01-01T00:00:00Z'),
          },
          evaluations: [
            {
              status: S.PENDING,
              section_id: 'section-a',
              section: { name: 'A', required: true },
            },
            {
              status: S.REJECTED,
              section_id: 'section-b',
              section: { name: 'B', required: true },
            },
          ],
          section_submissions: [],
        },
      ]);

      const result = await service.getEvaluationQueue('reviewer-1', {
        situation: 'con_el_club',
      });

      expect(result.data[0]).toMatchObject({
        situation: 'con_el_club',
        closable: true,
      });
    });

    it('computes situation, decided count and the oldest section waiting on field or union', async () => {
      const older = new Date('2026-06-01T10:00:00Z');
      const newer = new Date('2026-06-20T10:00:00Z');
      const oldestPreapproved = new Date('2026-05-01T10:00:00Z');
      mockPrismaService.annual_folders.findMany.mockResolvedValue([
        {
          ...mockFolder,
          folder_template: {
            ...mockFolder.folder_template,
            minimum_points: 0,
            closing_date: null,
          },
          evaluations: [
            {
              status: S.SUBMITTED,
              section_id: 'section-a',
              section: { name: 'A', required: true },
            },
            {
              status: S.SUBMITTED,
              section_id: 'section-b',
              section: { name: 'B', required: true },
            },
            {
              status: S.PREAPPROVED_LF,
              section_id: 'section-c',
              section: { name: 'C', required: true },
            },
            {
              status: S.VALIDATED,
              section_id: 'section-d',
              section: { name: 'D', required: true },
            },
            {
              status: S.REJECTED,
              section_id: 'section-e',
              section: { name: 'E', required: true },
            },
          ],
          // newest first, as the query orders them
          section_submissions: [
            { section_id: 'section-c', submitted_at: oldestPreapproved },
            // validated sections are ignored even when older
            { section_id: 'section-d', submitted_at: new Date('2026-01-01') },
            { section_id: 'section-b', submitted_at: newer },
            { section_id: 'section-a', submitted_at: older },
          ],
        },
      ]);

      const result = await service.getEvaluationQueue('reviewer-1', {});

      expect(result.data[0]).toMatchObject({
        situation: 'por_evaluar',
        closable: false,
        decided_sections_count: 3,
        submitted_sections_count: 2,
        // the PREAPPROVED_LF section (waiting on the union) is the oldest
        oldest_submitted_at: oldestPreapproved,
      });
    });

    it('counts required template sections missing or PENDING, and exposes closed_at', async () => {
      const closedAt = new Date('2026-07-10T00:00:00Z');
      mockPrismaService.annual_folders.findMany.mockResolvedValue([
        {
          ...mockFolder,
          closed_at: closedAt,
          folder_template: {
            ...mockFolder.folder_template,
            sections: [
              { section_id: 'section-a', required: true }, // PENDING
              { section_id: 'section-b', required: true }, // no row
              { section_id: 'section-c', required: true }, // SUBMITTED
              { section_id: 'section-d', required: false }, // PENDING, optional
              { section_id: 'section-e', required: true }, // REJECTED
            ],
          },
          evaluations: [
            {
              status: S.PENDING,
              section_id: 'section-a',
              section: { name: 'A', required: true },
            },
            {
              status: S.SUBMITTED,
              section_id: 'section-c',
              section: { name: 'C', required: true },
            },
            {
              status: S.PENDING,
              section_id: 'section-d',
              section: { name: 'D', required: false },
            },
            {
              status: S.REJECTED,
              section_id: 'section-e',
              section: { name: 'E', required: true },
            },
          ],
        },
        { ...mockFolder, closed_at: undefined },
      ]);

      const result = await service.getEvaluationQueue('reviewer-1', {});

      expect(result.data[0]).toMatchObject({
        missing_required_sections_count: 2,
        closed_at: closedAt,
      });
      expect(result.data[1]).toMatchObject({
        missing_required_sections_count: 0,
        closed_at: null,
      });
    });

    it('marks a closed folder cerrada and a ready one lista_para_cerrar + closable', async () => {
      const ready = {
        ...mockFolder,
        status: 'under_evaluation',
        evaluations: [
          {
            status: S.VALIDATED,
            section_id: 'section-a',
            section: { name: 'A', required: true },
          },
          {
            status: S.PENDING,
            section_id: 'section-b',
            section: { name: 'B', required: false },
          },
        ],
        section_submissions: [],
      };
      mockPrismaService.annual_folders.findMany.mockResolvedValue([
        ready,
        { ...ready, status: 'closed' },
      ]);

      const result = await service.getEvaluationQueue('reviewer-1', {
        situation: 'lista_para_cerrar',
      });

      expect(result.data[0]).toMatchObject({
        situation: 'lista_para_cerrar',
        closable: true,
      });
      expect(result.data[1]).toMatchObject({
        situation: 'cerrada',
        closable: false,
      });
    });
  });

  it('lists needs_review with the longest waiting folder first', async () => {
    actAs(GlobalRole.SUPER_ADMIN);
    const folder = (id: string, submitted: string) => ({
      ...mockFolder,
      annual_folder_id: id,
      section_submissions: [
        { section_id: 'section-a', submitted_at: new Date(submitted) },
      ],
    });
    const recent = folder('recent', '2026-12-26T10:00:00Z');
    const old = folder('old', '2026-10-28T10:00:00Z');
    const middle = folder('middle', '2026-11-06T10:00:00Z');
    mockPrismaService.annual_folders.findMany
      .mockResolvedValueOnce([recent, old, middle])
      .mockResolvedValueOnce([middle, old]);
    mockPrismaService.annual_folders.count.mockResolvedValue(3);

    const result = await service.getEvaluationQueue('reviewer-1', {
      status: 'needs_review',
      limit: 2,
    });

    expect(
      mockPrismaService.annual_folders.findMany.mock.calls[1][0].where,
    ).toEqual({ annual_folder_id: { in: ['old', 'middle'] } });
    expect(result.data.map((item) => item.annual_folder_id)).toEqual([
      'old',
      'middle',
    ]);
    expect(result.total).toBe(3);
  });
});
