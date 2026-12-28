import {
  gateAdultUser,
  gateDependentUser,
  gateTeenUser,
} from '../membership-requests/activation-gate.testing';
import { Test, TestingModule } from '@nestjs/testing';
import { ClubsService } from './clubs.service';
import { ClubsController } from './clubs.controller';
import { PrismaService } from '../prisma/prisma.service';
import { FILE_STORAGE_SERVICE } from '../common/services/file-storage.service';
import { AuthorizationContextService } from '../common/services/authorization-context.service';
import { NotificationsService } from '../notifications/notifications.service';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { ErrorCode } from '../common/errors/error-codes';
import { EcclesiasticalYearService } from '../common/services/ecclesiastical-year.service';
import {
  AppConflictException,
  AppForbiddenException,
  AppNotFoundException,
} from '../common/errors/app.exception';
import { ClubRoleEligibilityService } from '../club-role-eligibility/club-role-eligibility.service';
import { CriticalAuditWriterService } from '../audit-logs/critical-audit-writer.service';
import { SectionRoleMutationPolicy } from '../common/authorization/section-role-mutation.policy';
import { TemporalContextFactory } from '../common/clock/temporal-context.factory';
import { RoleRequirementService } from '../role-requirements/role-requirement.service';
import { ReviewerScopeService } from '../common/authorization/reviewer-scope.service';
import { DEFAULT_AGE_TIMEZONE, ageToday } from '../common/age/age.util';
import { CoordinatorScopeCache } from '../common/services/coordinator-scope-cache.service';

const ACTOR_USER_ID = '99999999-9999-4999-8999-999999999999';
const mockScopeCache = { invalidateAll: jest.fn() };

/** Full club_role_assignments row shape the audit snapshot needs. */
const auditRow = <T extends Record<string, unknown>>(overrides: T) => ({
  roles: { role_name: 'secretary' },
  users: { name: 'Ana', paternal_last_name: 'Pérez' },
  status: 'active',
  active: true,
  start_date: new Date('2026-01-01'),
  end_date: null,
  expires_at: null,
  ecclesiastical_year_id: 2026,
  club_section_id: 7,
  ...overrides,
});

describe('ClubsService', () => {
  let service: ClubsService;

  const mockPrismaService = {
    $queryRaw: jest.fn(),
    dependent_profiles: { findMany: jest.fn().mockResolvedValue([]) },
    users_pr: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
    clubs: {
      findMany: jest.fn(),
      findUnique: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      count: jest.fn(),
    },
    club_types: {
      findFirst: jest.fn(),
      findUnique: jest.fn(),
      findMany: jest.fn(),
    },
    club_sections: {
      findFirst: jest.fn(),
      findMany: jest.fn(),
      findUnique: jest.fn(),
      create: jest.fn(),
      createMany: jest.fn(),
      update: jest.fn(),
    },
    club_role_assignments: {
      findMany: jest.fn(),
      findUnique: jest.fn(),
      count: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
    },
    roles: {
      findFirst: jest.fn(),
      findUnique: jest.fn(),
      findMany: jest.fn(),
    },
    role_slot_limits: {
      findUnique: jest.fn(),
    },
    activities: {
      findMany: jest.fn(),
    },
    role_assignment_requests: {
      count: jest.fn(),
    },
    unit_members: {
      count: jest.fn(),
      findMany: jest.fn(),
    },
    weekly_records: {
      findMany: jest.fn(),
    },
    ecclesiastical_years: {
      findFirst: jest.fn(),
    },
    local_fields: {
      findUnique: jest.fn(),
      findMany: jest.fn(),
    },
    districts: {
      findUnique: jest.fn(),
    },
    churches: {
      findUnique: jest.fn(),
    },
    enrollments: {
      count: jest.fn(),
      findMany: jest.fn(),
    },
    // Consent gate (family-profiles): the gate reads the users row; an unset
    // mock reads as "no such user" and is not gated (adult by default).
    users: {
      findUnique: jest.fn(),
    },
    guardianships: {
      findFirst: jest.fn(),
    },
    $executeRaw: jest.fn(),
    $transaction: jest.fn(),
  };

  const mockFileStorageService = {
    getSignedDownloadUrl: jest.fn(
      async (_bucket: unknown, value: string) => value,
    ),
  };

  const mockAuditLogsService = {
    recordEvent: jest.fn().mockResolvedValue(undefined),
    listByClub: jest.fn(),
  };

  const mockAuthorizationContextService = {
    invalidateUserAuthorizationCache: jest.fn(),
    hasAnyGlobalRole: jest.fn(),
    canManageClub: jest.fn(),
    resolveUserAuthorization: jest.fn(),
  };

  const mockEcclesiasticalYearService = {
    getCurrentYear: jest.fn(),
  };

  const mockRoleRequirements = { assertMet: jest.fn() };

  const mockRoleEligibility = {
    assertAssignment: jest.fn(),
    evaluateMany: jest.fn(),
    evaluateUsersMatching: jest.fn(),
    listAssignableRoles: jest.fn(),
  };

  const mockCriticalAudit = { write: jest.fn() };
  const mockSectionRoleMutation = { assertCanMutate: jest.fn() };
  const mockTemporalContexts = {
    forLocalField: jest.fn(),
  };

  beforeEach(async () => {
    mockCriticalAudit.write
      .mockReset()
      .mockResolvedValue({ auditLogId: 1n, replayed: false });
    mockSectionRoleMutation.assertCanMutate
      .mockReset()
      .mockResolvedValue(undefined);
    mockTemporalContexts.forLocalField.mockReset().mockReturnValue({
      now: new Date('2026-01-01T12:00:00Z'),
      businessDate: '2026-01-01',
      businessTimeZone: 'America/Mexico_City',
      localFieldId: 1,
    });
    mockRoleEligibility.assertAssignment.mockReset().mockResolvedValue({
      allowed: true,
    });
    mockRoleEligibility.evaluateMany.mockReset().mockResolvedValue(new Map());
    mockRoleRequirements.assertMet.mockReset().mockResolvedValue(undefined);
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ClubsService,
        { provide: PrismaService, useValue: mockPrismaService },
        { provide: FILE_STORAGE_SERVICE, useValue: mockFileStorageService },
        {
          provide: AuthorizationContextService,
          useValue: mockAuthorizationContextService,
        },
        {
          provide: NotificationsService,
          useValue: {
            sendSilentToSection: jest.fn().mockResolvedValue(undefined),
          },
        },
        {
          provide: AuditLogsService,
          useValue: mockAuditLogsService,
        },
        {
          provide: EcclesiasticalYearService,
          useValue: mockEcclesiasticalYearService,
        },
        {
          provide: ClubRoleEligibilityService,
          useValue: mockRoleEligibility,
        },
        { provide: CriticalAuditWriterService, useValue: mockCriticalAudit },
        {
          provide: SectionRoleMutationPolicy,
          useValue: mockSectionRoleMutation,
        },
        { provide: TemporalContextFactory, useValue: mockTemporalContexts },
        { provide: RoleRequirementService, useValue: mockRoleRequirements },
        { provide: ReviewerScopeService, useValue: {} },
        { provide: CoordinatorScopeCache, useValue: mockScopeCache },
      ],
    }).compile();

    service = module.get<ClubsService>(ClubsService);
    mockPrismaService.$transaction.mockImplementation(
      (callback: (tx: typeof mockPrismaService) => unknown) =>
        callback(mockPrismaService),
    );
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('findAll', () => {
    it('should return paginated clubs', async () => {
      const mockClubs = [{ club_id: 1, name: 'Club Central', active: true }];

      mockPrismaService.clubs.findMany.mockResolvedValue(mockClubs);
      mockPrismaService.clubs.count.mockResolvedValue(1);

      const result = await service.findAll();

      expect(result.data).toEqual(mockClubs);
      expect(result.meta.total).toBe(1);
    });

    it('should filter by local field', async () => {
      mockPrismaService.clubs.findMany.mockResolvedValue([]);
      mockPrismaService.clubs.count.mockResolvedValue(0);

      await service.findAll({ localFieldId: 5 });

      expect(mockPrismaService.clubs.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            local_field_id: 5,
          }),
        }),
      );
    });

    it('searches club, church, district and local field names ignoring accents and case', async () => {
      mockPrismaService.clubs.findMany.mockResolvedValue([]);
      mockPrismaService.clubs.count.mockResolvedValue(0);
      mockPrismaService.$queryRaw.mockResolvedValueOnce([
        { club_id: 7 },
        { club_id: 9 },
      ]);

      await service.findAll({ search: '  Orión  Norte ', active: true });

      const sql = mockPrismaService.$queryRaw.mock.calls.at(-1)[0];
      expect(sql.values).toEqual(
        expect.arrayContaining(['%Orion%', '%Norte%']),
      );
      for (const column of ['c.name', 'ch.name', 'd.name', 'lf.name']) {
        expect(sql.sql).toContain(column);
      }
      const expectedWhere = { active: true, club_id: { in: [7, 9] } };
      expect(mockPrismaService.clubs.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: expectedWhere }),
      );
      expect(mockPrismaService.clubs.count).toHaveBeenCalledWith({
        where: expectedWhere,
      });
    });

    it('escapes LIKE wildcards in the search text', async () => {
      mockPrismaService.clubs.findMany.mockResolvedValue([]);
      mockPrismaService.clubs.count.mockResolvedValue(0);
      mockPrismaService.$queryRaw.mockResolvedValueOnce([]);

      await service.findAll({ search: '50%_a' });

      expect(mockPrismaService.$queryRaw.mock.calls.at(-1)[0].values).toContain(
        '%50\\%\\_a%',
      );
      expect(mockPrismaService.clubs.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { club_id: { in: [] } } }),
      );
    });

    it('ignores a blank search', async () => {
      mockPrismaService.clubs.findMany.mockResolvedValue([]);
      mockPrismaService.clubs.count.mockResolvedValue(0);

      await service.findAll({ search: '   ' });

      expect(mockPrismaService.clubs.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: {} }),
      );
    });

    it('intersects GET /clubs with director-union scope even if home local_field is set', async () => {
      mockPrismaService.clubs.findMany.mockResolvedValue([]);
      mockPrismaService.clubs.count.mockResolvedValue(0);
      mockAuthorizationContextService.resolveUserAuthorization.mockResolvedValue(
        {
          authorization: {
            grants: {
              global_roles: [
                { role_name: 'director-union', permissions: [], scope: {} },
              ],
            },
            effective: {
              scope: {
                global: {
                  union: { id: 2 },
                  local_field: { id: 9 },
                },
              },
            },
          },
        },
      );

      await service.findAll(
        {},
        undefined,
        'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
      );

      expect(mockPrismaService.clubs.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            AND: [{ local_fields: { union_id: 2 } }, {}],
          },
        }),
      );
    });

    it('403s when a territorial actor filters by a local field outside scope', async () => {
      mockAuthorizationContextService.resolveUserAuthorization.mockResolvedValue(
        {
          authorization: {
            grants: {
              global_roles: [
                { role_name: 'director-lf', permissions: [], scope: {} },
              ],
            },
            effective: {
              scope: {
                global: {
                  local_field: { id: 9 },
                },
              },
            },
          },
        },
      );

      await expect(
        service.findAll(
          { localFieldId: 4 },
          undefined,
          'aaaaaaaa-bbbb-4ccc-8ddd-111111111111',
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.GUARD_PERMISSION_DENIED,
      });
      expect(mockPrismaService.clubs.findMany).not.toHaveBeenCalled();
    });

    it('skips territorial resolve for non-uuid stub JWTs', async () => {
      mockPrismaService.clubs.findMany.mockResolvedValue([]);
      mockPrismaService.clubs.count.mockResolvedValue(0);

      await service.findAll({}, undefined, 'clubs-e2e-user');

      expect(
        mockAuthorizationContextService.resolveUserAuthorization,
      ).not.toHaveBeenCalled();
    });
  });

  describe('findOne', () => {
    it('should return club by id with its sections loaded in parallel', async () => {
      const mockClub = { club_id: 1, name: 'Club Central' };
      const sections = [
        {
          club_section_id: 3,
          main_club_id: 1,
          club_types: { club_type_id: 2, name: 'Conquistadores' },
        },
      ];
      mockPrismaService.clubs.findUnique.mockResolvedValue(mockClub);
      mockPrismaService.club_sections.findMany.mockResolvedValue(sections);

      const result = await service.findOne(1);

      expect(result).toEqual({
        ...mockClub,
        club_sections: sections,
        sections_scope: 'all',
      });
      expect(mockPrismaService.club_sections.findMany).toHaveBeenCalledWith({
        where: { main_club_id: 1 },
        include: {
          club_types: { select: { club_type_id: true, name: true } },
        },
      });
    });

    it('narrows club_sections to the given sections (coordinator grant)', async () => {
      mockPrismaService.clubs.findUnique.mockResolvedValue({ club_id: 1 });
      mockPrismaService.club_sections.findMany.mockResolvedValue([]);

      const result = await service.findOne(1, [3, 4]);

      expect(result.sections_scope).toBe('covered');
      expect(mockPrismaService.club_sections.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { main_club_id: 1, club_section_id: { in: [3, 4] } },
        }),
      );
    });

    it('should throw NotFoundException when club not found', async () => {
      mockPrismaService.clubs.findUnique.mockResolvedValue(null);

      await expect(service.findOne(999)).rejects.toMatchObject({
        code: ErrorCode.CLUB_NOT_FOUND,
      });
    });
  });

  describe('create', () => {
    const catalogAvCqGm = [
      { club_type_id: 1, name: 'Aventureros' },
      { club_type_id: 2, name: 'Conquistadores' },
      { club_type_id: 99, name: 'Guías Mayores' },
    ];

    beforeEach(() => {
      // District 1 belongs to local field 1 and church 1 to district 1.
      mockPrismaService.districts.findUnique.mockResolvedValue({
        local_field_id: 1,
      });
      mockPrismaService.churches.findUnique.mockResolvedValue({
        districlub_type_id: 1,
      });
    });

    it('rejects a district from another local field with CLUB_LOCATION_MISMATCH', async () => {
      mockPrismaService.club_types.findMany.mockResolvedValue(catalogAvCqGm);
      mockPrismaService.districts.findUnique.mockResolvedValue({
        local_field_id: 5,
      });

      await expect(
        service.create({
          name: 'Club Cruzado',
          local_field_id: 1,
          districlub_type_id: 1,
          church_id: 1,
        } as any),
      ).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'CLUB_LOCATION_MISMATCH' }),
      });
      expect(mockPrismaService.clubs.create).not.toHaveBeenCalled();
    });

    it('rejects a church from another district with CLUB_LOCATION_MISMATCH', async () => {
      mockPrismaService.club_types.findMany.mockResolvedValue(catalogAvCqGm);
      mockPrismaService.churches.findUnique.mockResolvedValue({
        districlub_type_id: 7,
      });

      await expect(
        service.create({
          name: 'Club Cruzado',
          local_field_id: 1,
          districlub_type_id: 1,
          church_id: 1,
        } as any),
      ).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'CLUB_LOCATION_MISMATCH' }),
      });
    });

    function mockCreateTransaction(club = { club_id: 1, name: 'Nuevo Club' }) {
      mockPrismaService.clubs.create.mockResolvedValue(club);
      mockPrismaService.club_sections.createMany.mockResolvedValue({
        count: catalogAvCqGm.length,
      });
      mockPrismaService.$transaction.mockImplementation(async (fn: any) =>
        fn(mockPrismaService),
      );
      return club;
    }

    it('creates catalog sections and forces Guías Mayores active even when omitted', async () => {
      const createDto = {
        name: 'Nuevo Club',
        local_field_id: 1,
        districlub_type_id: 1,
        church_id: 1,
        enabled_club_type_ids: [1, 2],
      };

      const mockCreatedClub = mockCreateTransaction();
      mockPrismaService.club_types.findMany.mockResolvedValue(catalogAvCqGm);

      const result = await service.create(createDto);

      expect(result).toEqual(mockCreatedClub);
      expect(mockPrismaService.club_sections.createMany).toHaveBeenCalledWith({
        data: [
          expect.objectContaining({
            main_club_id: 1,
            club_type_id: 1,
            active: true,
          }),
          expect.objectContaining({
            main_club_id: 1,
            club_type_id: 2,
            active: true,
          }),
          expect.objectContaining({
            main_club_id: 1,
            club_type_id: 99,
            active: true,
          }),
        ],
      });
    });

    it('creates successfully with only Guías Mayores enabled', async () => {
      mockCreateTransaction();
      mockPrismaService.club_types.findMany.mockResolvedValue(catalogAvCqGm);

      await service.create({
        name: 'Nuevo Club',
        local_field_id: 1,
        districlub_type_id: 1,
        church_id: 1,
        enabled_club_type_ids: [99],
      });

      expect(mockPrismaService.club_sections.createMany).toHaveBeenCalledWith({
        data: [
          expect.objectContaining({ club_type_id: 1, active: false }),
          expect.objectContaining({ club_type_id: 2, active: false }),
          expect.objectContaining({ club_type_id: 99, active: true }),
        ],
      });
    });

    it('injects Guías Mayores when enabled_club_type_ids is empty', async () => {
      mockCreateTransaction();
      mockPrismaService.club_types.findMany.mockResolvedValue(catalogAvCqGm);

      await service.create({
        name: 'Nuevo Club',
        local_field_id: 1,
        districlub_type_id: 1,
        church_id: 1,
        enabled_club_type_ids: [],
      });

      expect(mockPrismaService.club_sections.createMany).toHaveBeenCalledWith({
        data: [
          expect.objectContaining({ club_type_id: 1, active: false }),
          expect.objectContaining({ club_type_id: 2, active: false }),
          expect.objectContaining({ club_type_id: 99, active: true }),
        ],
      });
    });

    it('does not invent a Guías Mayores id when the catalog has no matching type', async () => {
      const catalogWithoutGm = [
        { club_type_id: 1, name: 'Aventureros' },
        { club_type_id: 2, name: 'Conquistadores' },
        { club_type_id: 3, name: 'Pathfinders' },
      ];
      mockPrismaService.club_types.findMany.mockResolvedValue(catalogWithoutGm);
      mockPrismaService.clubs.create.mockResolvedValue({
        club_id: 1,
        name: 'Nuevo Club',
      });
      mockPrismaService.club_sections.createMany.mockResolvedValue({
        count: 3,
      });
      mockPrismaService.$transaction.mockImplementation(async (fn: any) =>
        fn(mockPrismaService),
      );

      await service.create({
        name: 'Nuevo Club',
        local_field_id: 1,
        districlub_type_id: 1,
        church_id: 1,
        enabled_club_type_ids: [1, 2],
      });

      expect(mockPrismaService.club_sections.createMany).toHaveBeenCalledWith({
        data: [
          expect.objectContaining({ club_type_id: 1, active: true }),
          expect.objectContaining({ club_type_id: 2, active: true }),
          expect.objectContaining({ club_type_id: 3, active: false }),
        ],
      });
    });

    it('rejects empty enabled types when the catalog has no Guías Mayores row', async () => {
      mockPrismaService.club_types.findMany.mockResolvedValue([
        { club_type_id: 1, name: 'Aventureros' },
        { club_type_id: 2, name: 'Conquistadores' },
      ]);

      await expect(
        service.create({
          name: 'Nuevo Club',
          local_field_id: 1,
          districlub_type_id: 1,
          church_id: 1,
          enabled_club_type_ids: [],
        }),
      ).rejects.toMatchObject({
        code: ErrorCode.CLUB_SECTION_TYPES_REQUIRED,
      });
      expect(mockPrismaService.club_sections.createMany).not.toHaveBeenCalled();
    });

    it('rejects create when local_field_id is outside the actor territory', async () => {
      await expect(
        service.create(
          {
            name: 'Nuevo Club',
            local_field_id: 4,
            districlub_type_id: 1,
            church_id: 1,
            enabled_club_type_ids: [1],
          },
          {
            grants: {
              global_roles: [
                { role_name: 'director-lf', permissions: [], scope: {} },
              ],
              club_assignments: [],
              direct_permissions: [],
            },
            active_assignment: { assignment_id: null },
            effective: {
              permissions: [],
              scope: {
                global: { local_field: { id: 9 } },
                club: null,
              },
            },
          },
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.GUARD_PERMISSION_DENIED,
      });
      expect(mockPrismaService.club_types.findMany).not.toHaveBeenCalled();
    });
  });

  describe('update', () => {
    it('should update an existing club', async () => {
      const mockClub = { club_id: 1, name: 'Club Original' };
      const updateDto = { name: 'Club Actualizado' };
      const mockUpdatedClub = { club_id: 1, name: 'Club Actualizado' };

      mockPrismaService.clubs.findUnique.mockResolvedValue(mockClub);
      mockPrismaService.clubs.update.mockResolvedValue(mockUpdatedClub);

      const result = await service.update(1, updateDto);

      expect(result.name).toBe('Club Actualizado');
    });
  });

  describe('remove', () => {
    it('should deactivate a club', async () => {
      const mockClub = { club_id: 1, name: 'Club', active: true };
      const mockDeactivated = { ...mockClub, active: false };

      mockPrismaService.clubs.findUnique.mockResolvedValue(mockClub);
      mockPrismaService.clubs.update.mockResolvedValue(mockDeactivated);

      const result = await service.remove(1);

      expect(result.active).toBe(false);
    });
  });

  describe('getSections', () => {
    it('should return sections with club_type name', async () => {
      mockPrismaService.clubs.findUnique.mockResolvedValue({
        club_id: 10,
        name: 'Club Norte',
      });
      mockPrismaService.club_sections.findMany.mockResolvedValue([
        {
          club_section_id: 1,
          club_type_id: 1,
          active: true,
          club_types: { name: 'Aventureros' },
        },
        {
          club_section_id: 2,
          club_type_id: 2,
          active: true,
          club_types: { name: 'Conquistadores' },
        },
      ]);

      const result = await service.getSections(10);

      expect(mockPrismaService.club_sections.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { main_club_id: 10, active: true },
        }),
      );

      expect(result).toEqual([
        expect.objectContaining({
          club_section_id: 1,
          club_types: { name: 'Aventureros' },
        }),
        expect.objectContaining({
          club_section_id: 2,
          club_types: { name: 'Conquistadores' },
        }),
      ]);
    });
  });

  describe('createSection', () => {
    it('creates a section without a custom name', async () => {
      mockPrismaService.clubs.findUnique.mockResolvedValue({
        club_id: 10,
        name: 'Club Norte',
      });
      mockPrismaService.club_types.findUnique.mockResolvedValue({
        club_type_id: 1,
        name: 'Aventureros',
        active: true,
      });
      mockPrismaService.club_sections.findFirst.mockResolvedValue(null);
      mockPrismaService.club_sections.create.mockResolvedValue({
        club_section_id: 7,
        main_club_id: 10,
        club_type_id: 1,
        club_types: { name: 'Aventureros' },
      });

      await service.createSection(10, {
        club_type_id: 1,
        souls_target: 0,
        fee: 0,
        meeting_day: [{ day: 'Sunday' }],
        meeting_time: [{ time: '09:00' }],
      });

      expect(mockPrismaService.club_sections.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            main_club_id: 10,
            club_type_id: 1,
            souls_target: 0,
            fee: 0,
          }),
        }),
      );
      expect(
        mockPrismaService.club_sections.create.mock.calls[0][0].data.name,
      ).toBeUndefined();
    });

    it('rejects creating a duplicate type for the same club', async () => {
      mockPrismaService.clubs.findUnique.mockResolvedValue({
        club_id: 10,
        name: 'Club Norte',
      });
      mockPrismaService.club_types.findUnique.mockResolvedValue({
        club_type_id: 1,
        name: 'Aventureros',
        active: true,
      });
      mockPrismaService.club_sections.findFirst.mockResolvedValue({
        club_section_id: 7,
      });

      await expect(
        service.createSection(10, { club_type_id: 1 }),
      ).rejects.toMatchObject({
        code: ErrorCode.CLUB_SECTION_TYPE_EXISTS,
      });
    });
  });

  describe('updateSection', () => {
    it('rejects deactivating Guías Mayores with CLUB_SECTION_MASTER_GUIDES_REQUIRED', async () => {
      mockPrismaService.club_sections.findUnique.mockResolvedValue({
        club_section_id: 30,
        club_type_id: 99,
        active: true,
        club_types: { name: 'Guías Mayores' },
      });

      await expect(
        service.updateSection(30, { active: false }),
      ).rejects.toMatchObject({
        code: ErrorCode.CLUB_SECTION_MASTER_GUIDES_REQUIRED,
      });
      expect(mockPrismaService.club_sections.update).not.toHaveBeenCalled();
    });

    it('allows reactivating a legacy inactive Guías Mayores section', async () => {
      mockPrismaService.club_sections.findUnique.mockResolvedValue({
        club_section_id: 30,
        club_type_id: 99,
        active: false,
        club_types: { name: 'Master Guides' },
      });
      mockPrismaService.club_sections.update.mockResolvedValue({
        club_section_id: 30,
        active: true,
        club_types: { name: 'Master Guides' },
      });

      await expect(
        service.updateSection(30, { active: true }),
      ).resolves.toMatchObject({ active: true });
      expect(mockPrismaService.club_sections.update).toHaveBeenCalled();
    });

    it('allows deactivating Pathfinders', async () => {
      mockPrismaService.club_sections.findUnique.mockResolvedValue({
        club_section_id: 20,
        club_type_id: 2,
        active: true,
        club_types: { name: 'Pathfinders' },
      });
      mockPrismaService.club_sections.update.mockResolvedValue({
        club_section_id: 20,
        active: false,
        club_types: { name: 'Pathfinders' },
      });

      await expect(
        service.updateSection(20, { active: false }),
      ).resolves.toMatchObject({ active: false });
      expect(mockPrismaService.club_sections.update).toHaveBeenCalled();
    });

    describe('audit events', () => {
      const section = (over: Record<string, unknown> = {}) => ({
        club_section_id: 30,
        main_club_id: 10,
        club_type_id: 2,
        active: true,
        fee: 5,
        souls_target: 3,
        club_types: { name: 'Conquistadores' },
        ...over,
      });
      const events = () =>
        mockAuditLogsService.recordEvent.mock.calls.map(
          ([e]: [Record<string, unknown>]) => e,
        );

      beforeEach(() => {
        mockPrismaService.club_sections.update.mockResolvedValue(section());
      });

      it('does not block fee or meeting updates on Guías Mayores', async () => {
        mockPrismaService.club_sections.findUnique.mockResolvedValue(
          section({ club_types: { name: 'Guías Mayores' } }),
        );

        await expect(
          service.updateSection(30, { fee: 15, souls_target: 8 }),
        ).resolves.toBeDefined();
        expect(mockPrismaService.club_sections.update).toHaveBeenCalled();
      });

      it('records one SECTION_UPDATED per changed field', async () => {
        mockPrismaService.club_sections.findUnique.mockResolvedValue(section());

        await service.updateSection(
          30,
          { fee: 10, souls_target: 3 },
          'actor-1',
        );

        expect(events()).toEqual([
          expect.objectContaining({
            entity_type: 'club_section',
            entity_id: '30',
            action: 'SECTION_UPDATED',
            club_id: 10,
            actor_user_id: 'actor-1',
            changes: {
              club_section_id: 30,
              field: 'fee',
              from: 5,
              to: 10,
            },
          }),
        ]);
      });

      it('records SECTION_DISABLED and SECTION_ENABLED on a flip', async () => {
        mockPrismaService.club_sections.findUnique.mockResolvedValueOnce(
          section({ active: true }),
        );
        await service.updateSection(30, { active: false });
        mockPrismaService.club_sections.findUnique.mockResolvedValueOnce(
          section({ active: false }),
        );
        await service.updateSection(30, { active: true });

        expect(events().map((e) => e.action)).toEqual([
          'SECTION_DISABLED',
          'SECTION_ENABLED',
        ]);
      });

      it('records nothing when no value changed', async () => {
        mockPrismaService.club_sections.findUnique.mockResolvedValue(section());

        await service.updateSection(30, {
          fee: 5,
          souls_target: 3,
          active: true,
        });

        expect(mockAuditLogsService.recordEvent).not.toHaveBeenCalled();
      });
    });
  });

  describe('assertSectionBelongsToClub', () => {
    it('resolves when the section belongs to the club', async () => {
      mockPrismaService.club_sections.findUnique.mockResolvedValue({
        main_club_id: 10,
        club_type_id: 2,
      });

      await expect(service.assertSectionBelongsToClub(10, 7)).resolves.toEqual({
        club_type_id: 2,
      });
      expect(mockPrismaService.club_sections.findUnique).toHaveBeenCalledWith({
        where: { club_section_id: 7 },
        select: expect.objectContaining({
          main_club_id: true,
          club_type_id: true,
        }),
      });
    });

    it('does not filter by active: an inactive section of the club resolves', async () => {
      mockPrismaService.club_sections.findUnique.mockResolvedValue({
        main_club_id: 10,
        active: false,
      });

      await expect(service.assertSectionBelongsToClub(10, 7)).resolves.toEqual({
        club_type_id: null,
      });
    });

    it('answers CLUB_SECTION_NOT_FOUND for a section of another club', async () => {
      mockPrismaService.club_sections.findUnique.mockResolvedValue({
        main_club_id: 99,
      });

      await expect(
        service.assertSectionBelongsToClub(10, 7),
      ).rejects.toMatchObject({ code: ErrorCode.CLUB_SECTION_NOT_FOUND });
    });

    it('answers the same CLUB_SECTION_NOT_FOUND for a missing section', async () => {
      mockPrismaService.club_sections.findUnique.mockResolvedValue(null);

      await expect(
        service.assertSectionBelongsToClub(10, 7),
      ).rejects.toMatchObject({ code: ErrorCode.CLUB_SECTION_NOT_FOUND });
    });
  });

  describe('section/club binding on the /clubs/:clubId/sections/:sectionId routes', () => {
    const actor = '00000000-0000-0000-0000-0000000000a1';
    let controller: ClubsController;

    const assignDto = {
      user_id: 'user-1',
      role_id: 'role-1',
      ecclesiastical_year_id: 2026,
    };
    const initialDirectorDto = {
      user_id: 'user-1',
      ecclesiastical_year_id: 2026,
    };
    const successionDto = {
      current_assignment_id: 'a-1',
      successor_user_id: 'user-2',
      ecclesiastical_year_id: 2026,
    };

    const routes: Array<{
      name: string;
      serviceMethod:
        | 'getMembers'
        | 'assignRole'
        | 'assignInitialSectionDirector'
        | 'succeedSectionDirector';
      call: (clubId: number, sectionId: number) => Promise<unknown>;
    }> = [
      {
        name: 'GET members',
        serviceMethod: 'getMembers',
        call: (c, s) => controller.getMembers(c, s),
      },
      {
        name: 'POST roles',
        serviceMethod: 'assignRole',
        call: (c, s) => controller.assignRole(c, s, { sub: actor }, assignDto),
      },
      {
        name: 'POST director-assignment',
        serviceMethod: 'assignInitialSectionDirector',
        call: (c, s) =>
          controller.assignInitialDirector(
            c,
            s,
            { sub: actor },
            initialDirectorDto,
          ),
      },
      {
        name: 'POST director-succession',
        serviceMethod: 'succeedSectionDirector',
        call: (c, s) =>
          controller.succeedDirector(c, s, { sub: actor }, successionDto),
      },
    ];

    beforeEach(() => {
      controller = new ClubsController(service, {} as never);
    });

    it.each(routes)(
      '$name: a section of ANOTHER club is 404 and nothing is read or written',
      async ({ call }) => {
        // Section 7 belongs to club 99; the path says club 10.
        mockPrismaService.club_sections.findUnique.mockResolvedValue({
          main_club_id: 99,
        });

        await expect(call(10, 7)).rejects.toMatchObject({
          code: ErrorCode.CLUB_SECTION_NOT_FOUND,
        });

        // The ownership lookup is the only data access that happened.
        expect(
          mockPrismaService.club_sections.findUnique,
        ).toHaveBeenCalledTimes(1);
        expect(mockPrismaService.$transaction).not.toHaveBeenCalled();
        expect(mockPrismaService.roles.findFirst).not.toHaveBeenCalled();
        expect(mockPrismaService.roles.findUnique).not.toHaveBeenCalled();
        expect(mockPrismaService.roles.findMany).not.toHaveBeenCalled();
        for (const fn of Object.values(
          mockPrismaService.club_role_assignments,
        )) {
          expect(fn).not.toHaveBeenCalled();
        }
        expect(
          mockEcclesiasticalYearService.getCurrentYear,
        ).not.toHaveBeenCalled();
        expect(
          mockAuthorizationContextService.hasAnyGlobalRole,
        ).not.toHaveBeenCalled();
        expect(mockRoleEligibility.assertAssignment).not.toHaveBeenCalled();
        expect(mockRoleEligibility.evaluateMany).not.toHaveBeenCalled();
      },
    );

    it.each(routes)(
      '$name: a non-existent section is the same 404 and nothing is read or written',
      async ({ call }) => {
        mockPrismaService.club_sections.findUnique.mockResolvedValue(null);

        await expect(call(10, 9999)).rejects.toMatchObject({
          code: ErrorCode.CLUB_SECTION_NOT_FOUND,
        });

        expect(mockPrismaService.$transaction).not.toHaveBeenCalled();
        expect(mockPrismaService.roles.findFirst).not.toHaveBeenCalled();
        expect(
          mockPrismaService.club_role_assignments.findMany,
        ).not.toHaveBeenCalled();
        expect(
          mockPrismaService.club_role_assignments.create,
        ).not.toHaveBeenCalled();
        expect(
          mockAuthorizationContextService.hasAnyGlobalRole,
        ).not.toHaveBeenCalled();
      },
    );

    it.each(routes)(
      '$name: a section of the path club still reaches the service unchanged',
      async ({ call, serviceMethod }) => {
        mockPrismaService.club_sections.findUnique.mockResolvedValue({
          main_club_id: 10,
        });
        const delegate = jest
          .spyOn(service, serviceMethod)
          .mockResolvedValue('delegated');

        await expect(call(10, 7)).resolves.toBe('delegated');

        expect(delegate).toHaveBeenCalledTimes(1);
        // The section id handed to the service is the one in the path.
        const args = delegate.mock.calls[0] as unknown[];
        if (serviceMethod === 'assignRole') {
          expect(args[0]).toMatchObject({ club_section_id: 7 });
        } else {
          expect(args[0]).toBe(7);
        }
      },
    );
  });

  describe('getAssignableRoles', () => {
    it('delegates to the eligibility service when the section belongs to the club', async () => {
      mockPrismaService.club_sections.findUnique.mockResolvedValue({
        main_club_id: 10,
      });
      const payload = {
        guide_major_eligible: false,
        section_kind: 'CQ',
        roles: [],
      };
      mockRoleEligibility.listAssignableRoles.mockResolvedValue(payload);
      mockPrismaService.club_role_assignments.count.mockResolvedValue(1);

      await expect(
        service.getAssignableRoles(10, 7, 'u1', 'actor-1'),
      ).resolves.toBe(payload);
      expect(mockRoleEligibility.listAssignableRoles).toHaveBeenCalledWith({
        userId: 'u1',
        clubSectionId: 7,
      });
    });

    it('throws not found when the section belongs to another club', async () => {
      mockPrismaService.club_sections.findUnique.mockResolvedValue({
        main_club_id: 99,
      });
      await expect(
        service.getAssignableRoles(10, 7, 'u1', 'actor-1'),
      ).rejects.toThrow(AppNotFoundException);
      expect(mockRoleEligibility.listAssignableRoles).not.toHaveBeenCalled();
    });
  });

  describe('getAssignableRoles membership guard', () => {
    it('answers for an outsider when the actor can name the first director', async () => {
      mockPrismaService.club_sections.findUnique.mockResolvedValue({
        main_club_id: 10,
      });
      mockPrismaService.club_role_assignments.count.mockResolvedValue(0);
      mockAuthorizationContextService.hasAnyGlobalRole.mockResolvedValueOnce(
        true,
      );
      mockAuthorizationContextService.canManageClub.mockResolvedValueOnce(true);
      const payload = { guide_major_eligible: false, roles: [] };
      mockRoleEligibility.listAssignableRoles.mockResolvedValue(payload);

      await expect(
        service.getAssignableRoles(10, 7, 'u1', 'field-director'),
      ).resolves.toBe(payload);
      expect(
        mockAuthorizationContextService.canManageClub,
      ).toHaveBeenCalledWith('field-director', 10);
    });

    it('stays not found for an outsider when the club is out of the actor territory', async () => {
      mockPrismaService.club_sections.findUnique.mockResolvedValue({
        main_club_id: 10,
      });
      mockPrismaService.club_role_assignments.count.mockResolvedValue(0);
      mockAuthorizationContextService.hasAnyGlobalRole.mockResolvedValueOnce(
        true,
      );
      mockAuthorizationContextService.canManageClub.mockResolvedValueOnce(
        false,
      );
      mockRoleEligibility.listAssignableRoles.mockClear();

      await expect(
        service.getAssignableRoles(10, 7, 'u1', 'other-field'),
      ).rejects.toThrow(AppNotFoundException);
      expect(mockRoleEligibility.listAssignableRoles).not.toHaveBeenCalled();
    });

    it('throws not found when the user has no assignment in the section', async () => {
      mockPrismaService.club_sections.findUnique.mockResolvedValue({
        main_club_id: 10,
      });
      mockPrismaService.club_role_assignments.count.mockResolvedValue(0);
      await expect(
        service.getAssignableRoles(10, 7, 'u1', 'actor-1'),
      ).rejects.toThrow(AppNotFoundException);
      expect(
        mockPrismaService.club_role_assignments.count,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            user_id: 'u1',
            club_section_id: 7,
          }),
        }),
      );
      expect(mockRoleEligibility.listAssignableRoles).not.toHaveBeenCalled();
    });
  });

  describe('getMembers', () => {
    it('lists every service role of a person on each of their rows', async () => {
      const row = (assignment_id: string, role_name: string) => ({
        assignment_id,
        user_id: 'user-1',
        active: true,
        roles: { role_name },
        users: { user_id: 'user-1', birthday: null, user_image: null },
      });
      mockEcclesiasticalYearService.getCurrentYear.mockResolvedValue({
        year_id: 2026,
      });
      mockRoleEligibility.evaluateUsersMatching.mockResolvedValue(new Map());
      mockPrismaService.club_role_assignments.findMany.mockResolvedValue([
        row('a-1', 'member'),
        row('a-2', 'secretary'),
        row('a-3', 'instructor'),
      ]);

      const result = await service.getMembers(7, { club_type_id: null });

      expect(result).toHaveLength(3);
      for (const item of result) {
        expect(item.club_roles).toEqual([
          { assignment_id: 'a-2', role_name: 'secretary' },
          { assignment_id: 'a-3', role_name: 'instructor' },
        ]);
      }
    });

    it('asks for the gender, so a client can word the role title', async () => {
      mockPrismaService.club_sections.findUnique.mockResolvedValue({
        club_type_id: 2,
      });
      mockPrismaService.club_role_assignments.findMany.mockResolvedValue([]);

      await service.getMembers(7, { club_type_id: null });

      const select =
        mockPrismaService.club_role_assignments.findMany.mock.calls[0][0]
          .include.users.select;
      expect(select.gender).toBe(true);
    });

    it('returns no current members when there is no current ecclesiastical year', async () => {
      mockPrismaService.club_sections.findUnique.mockResolvedValue({
        club_type_id: 2,
      });
      mockEcclesiasticalYearService.getCurrentYear.mockRejectedValue(
        new AppNotFoundException(ErrorCode.CLASS_ACTIVE_YEAR_NOT_FOUND),
      );

      await expect(service.getMembers(7)).resolves.toEqual([]);
      expect(
        mockPrismaService.club_role_assignments.findMany,
      ).not.toHaveBeenCalled();
    });

    it('includes the active yearly class for the requested section type', async () => {
      mockPrismaService.club_sections.findUnique.mockResolvedValue({
        club_type_id: 2,
      });
      mockEcclesiasticalYearService.getCurrentYear.mockResolvedValue({
        year_id: 2026,
        start_date: new Date('2026-01-01'),
        end_date: new Date('2026-12-31'),
        active: true,
      });
      mockPrismaService.club_role_assignments.findMany.mockResolvedValue([
        {
          assignment_id: 'assignment-1',
          user_id: 'user-1',
          club_section_id: 7,
          active: true,
          start_date: new Date('2026-01-01'),
          users: {
            user_id: 'user-1',
            name: 'Cley Rey',
            paternal_last_name: 'Ramírez',
            maternal_last_name: null,
            user_image: null,
          },
          roles: {
            role_id: 'role-member',
            role_name: 'member',
            role_category: 'CLUB',
          },
        },
      ]);
      mockRoleEligibility.evaluateUsersMatching.mockResolvedValue(
        new Map([
          ['user-1', { eligible: true, basis: 'APPROVED', enrollmentId: 99 }],
        ]),
      );
      mockPrismaService.enrollments.findMany.mockImplementation(
        (args: { where: { enrollment_id?: unknown } }) =>
          Promise.resolve(
            args.where.enrollment_id
              ? [
                  {
                    user_id: 'user-1',
                    enrollment_id: 99,
                    class_id: 12,
                    investiture_status: 'APPROVED',
                    active: false,
                    classes: { class_id: 12, name: 'Guía Mayor' },
                  },
                ]
              : [
                  // Newest first: only the first row per user is current.
                  {
                    user_id: 'user-1',
                    enrollment_id: 55,
                    class_id: 6,
                    ecclesiastical_year_id: 2026,
                    investiture_status: 'IN_PROGRESS',
                    classes: { class_id: 6, name: 'Guía', club_type_id: 2 },
                  },
                  {
                    user_id: 'user-1',
                    enrollment_id: 40,
                    class_id: 5,
                    ecclesiastical_year_id: 2026,
                    investiture_status: 'IN_PROGRESS',
                    classes: { class_id: 5, name: 'Viajero', club_type_id: 2 },
                  },
                ],
          ),
      );

      const result = await service.getMembers(7);

      const sectionMembershipWhere = {
        club_section_id: 7,
        active: true,
        status: 'active',
        ecclesiastical_year_id: 2026,
        users: expect.any(Object),
      };
      expect(
        mockPrismaService.club_role_assignments.findMany,
      ).toHaveBeenCalledWith(
        expect.objectContaining({ where: sectionMembershipWhere }),
      );
      expect(mockPrismaService.enrollments.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            users: {
              club_role_assignments: { some: sectionMembershipWhere },
            },
            ecclesiastical_year_id: 2026,
            active: true,
            record_kind: 'OPERATIONAL',
            classes: { club_type_id: 2 },
          },
          orderBy: { enrollment_date: 'desc' },
        }),
      );
      expect(mockRoleEligibility.evaluateUsersMatching).toHaveBeenCalledWith({
        club_role_assignments: { some: sectionMembershipWhere },
      });
      expect(result[0]).toMatchObject({
        current_class: {
          class_id: 6,
          name: 'Guía',
          enrollment_id: 55,
          ecclesiastical_year_id: 2026,
        },
        current_class_name: 'Guía',
        current_class_id: 6,
        enrollment_id: 55,
        guide_major_eligible: true,
        guide_major_basis: 'APPROVED',
        class_counselor_eligible: true,
        guide_major_class: {
          class_id: 12,
          name: 'Guía Mayor',
          enrollment_id: 99,
          investiture_status: 'APPROVED',
          active: false,
        },
        users: {
          guide_major_class: { name: 'Guía Mayor' },
          guide_major_eligible: true,
          guide_major_basis: 'APPROVED',
          class_counselor_eligible: true,
          current_class: {
            name: 'Guía',
          },
        },
      });
      expect(result[0].users).not.toHaveProperty('enrollments');
      expect(mockRoleEligibility.evaluateUsersMatching).toHaveBeenCalledTimes(
        1,
      );
    });

    it('hides frozen and purged dependents but keeps users with no dependent profile', async () => {
      mockPrismaService.club_sections.findUnique.mockResolvedValue({
        club_type_id: 2,
      });
      mockEcclesiasticalYearService.getCurrentYear.mockResolvedValue({
        year_id: 2026,
        start_date: new Date('2026-01-01'),
        end_date: new Date('2026-12-31'),
        active: true,
      });
      mockPrismaService.club_role_assignments.findMany.mockResolvedValue([]);
      mockPrismaService.enrollments.findMany.mockResolvedValue([]);
      mockRoleEligibility.evaluateUsersMatching.mockResolvedValue(new Map());

      await service.getMembers(7);

      // Adults and teens have no dependent profile (`is: null`) and stay; a
      // dependent stays only while neither frozen_at nor purged_at is set.
      const visibleUsers = {
        OR: [
          { dependent_profile: { is: null } },
          { dependent_profile: { is: { frozen_at: null, purged_at: null } } },
        ],
      };
      expect(
        mockPrismaService.club_role_assignments.findMany,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ users: visibleUsers }),
        }),
      );
      expect(mockRoleEligibility.evaluateUsersMatching).toHaveBeenCalledWith({
        club_role_assignments: {
          some: expect.objectContaining({ users: visibleUsers }),
        },
      });
    });

    it('majority release (Phase 4): a pending released adult carries a read-only badge, others none', async () => {
      mockPrismaService.club_sections.findUnique.mockResolvedValue({
        club_type_id: 2,
      });
      mockEcclesiasticalYearService.getCurrentYear.mockResolvedValue({
        year_id: 2026,
        start_date: new Date('2026-01-01'),
        end_date: new Date('2026-12-31'),
        active: true,
      });
      const deadline = new Date('2026-12-01T00:00:00.000Z');
      const member = (userId: string) => ({
        assignment_id: `a-${userId}`,
        user_id: userId,
        club_section_id: 7,
        active: true,
        start_date: new Date('2026-01-01'),
        users: {
          user_id: userId,
          name: 'N',
          paternal_last_name: 'P',
          maternal_last_name: null,
          user_image: null,
        },
        roles: { role_id: 'r', role_name: 'member', role_category: 'CLUB' },
      });
      mockPrismaService.club_role_assignments.findMany.mockResolvedValue([
        member('pending'),
        member('done'),
        member('adult'),
      ]);
      mockPrismaService.dependent_profiles.findMany.mockResolvedValue([
        { user_id: 'pending', release_deadline_at: deadline },
      ]);
      mockPrismaService.enrollments.findMany.mockResolvedValue([]);
      mockRoleEligibility.evaluateUsersMatching.mockResolvedValue(new Map());

      const result = await service.getMembers(7);

      const byUser = (id: string) => result.find((m) => m.user_id === id)!;
      expect(byUser('pending')).toMatchObject({
        release_status: 'pending',
        release_deadline_at: deadline,
      });
      expect(byUser('done')).toMatchObject({
        release_status: null,
        release_deadline_at: null,
      });
      expect(byUser('adult').release_status).toBeNull();
      // Only still-pending, unfrozen, unpurged releases are read.
      expect(
        mockPrismaService.dependent_profiles.findMany.mock.calls[0][0].where,
      ).toMatchObject({
        released_at: { not: null },
        release_completed_at: null,
        frozen_at: null,
        purged_at: null,
      });
    });

    it('reuses the section type already read by the ownership check', async () => {
      mockEcclesiasticalYearService.getCurrentYear.mockResolvedValue({
        year_id: 2026,
        start_date: new Date('2026-01-01'),
        end_date: new Date('2026-12-31'),
        active: true,
      });
      mockPrismaService.club_role_assignments.findMany.mockResolvedValue([]);
      mockPrismaService.enrollments.findMany.mockResolvedValue([]);
      mockRoleEligibility.evaluateUsersMatching.mockResolvedValue(new Map());

      await service.getMembers(7, { club_type_id: 2 });

      expect(mockPrismaService.club_sections.findUnique).not.toHaveBeenCalled();
      expect(mockPrismaService.enrollments.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ classes: { club_type_id: 2 } }),
        }),
      );
    });

    it('marks members without Guía Mayor eligibility as not eligible', async () => {
      mockPrismaService.club_sections.findUnique.mockResolvedValue({
        club_type_id: 2,
      });
      mockEcclesiasticalYearService.getCurrentYear.mockResolvedValue({
        year_id: 2026,
        start_date: new Date('2026-01-01'),
        end_date: new Date('2026-12-31'),
        active: true,
      });
      mockPrismaService.club_role_assignments.findMany.mockResolvedValue([
        {
          assignment_id: 'assignment-2',
          user_id: 'user-2',
          club_section_id: 7,
          active: true,
          start_date: new Date('2026-01-01'),
          users: { user_id: 'user-2', name: 'Ana' },
          roles: { role_id: 'r', role_name: 'member', role_category: 'CLUB' },
        },
      ]);
      mockPrismaService.enrollments.findMany.mockResolvedValue([]);
      mockRoleEligibility.evaluateUsersMatching.mockResolvedValue(new Map());

      const result = await service.getMembers(7);

      expect(result[0]).toMatchObject({
        guide_major_eligible: false,
        guide_major_basis: null,
        class_counselor_eligible: false,
        guide_major_class: null,
        current_class: null,
      });
    });

    it('returns the age in years and never the birth date', async () => {
      mockPrismaService.club_sections.findUnique.mockResolvedValue({
        club_type_id: 2,
      });
      mockEcclesiasticalYearService.getCurrentYear.mockResolvedValue({
        year_id: 2026,
        start_date: new Date('2026-01-01'),
        end_date: new Date('2026-12-31'),
        active: true,
      });
      const birthday = new Date('2011-03-10');
      const row = (userId: string, born: Date | null) => ({
        assignment_id: `assignment-${userId}`,
        user_id: userId,
        club_section_id: 7,
        active: true,
        start_date: new Date('2026-01-01'),
        users: { user_id: userId, name: 'Ana', birthday: born },
        roles: { role_id: 'r', role_name: 'member', role_category: 'CLUB' },
      });
      mockPrismaService.club_role_assignments.findMany.mockResolvedValue([
        row('user-1', birthday),
        row('user-2', null),
      ]);
      mockPrismaService.enrollments.findMany.mockResolvedValue([]);
      mockRoleEligibility.evaluateUsersMatching.mockResolvedValue(new Map());

      const result = await service.getMembers(7);

      const expected = ageToday(birthday, DEFAULT_AGE_TIMEZONE);
      expect(result[0].age).toBe(expected);
      expect(result[0].users).toMatchObject({ age: expected });
      expect(result[0].users).not.toHaveProperty('birthday');
      expect(result[1].age).toBeNull();
      expect(result[1].users).not.toHaveProperty('birthday');
    });
  });

  // ========================================
  // getClubLeadership
  // ========================================

  describe('getClubLeadership', () => {
    const makeAssignment = (
      roleName: string,
      sectionName: string | null = 'Conquistadores',
    ) => ({
      assignment_id: `assign-${roleName}`,
      user_id: 'user-uuid',
      start_date: new Date('2026-01-01'),
      users: {
        user_id: 'user-uuid',
        name: 'Juan',
        paternal_last_name: 'Perez',
        maternal_last_name: 'Lopez',
        user_image: null,
        email: 'juan@test.com',
      },
      roles: { role_name: roleName, role_category: 'CLUB' },
      club_sections: sectionName ? { club_types: { name: sectionName } } : null,
    });

    beforeEach(() => {
      // All pre-existing tests expect a resolved year so findMany is reached.
      mockEcclesiasticalYearService.getCurrentYear.mockResolvedValue({
        year_id: 2026,
        start_date: new Date('2026-01-01'),
        end_date: new Date('2026-12-31'),
        active: true,
      });
    });

    it('happy path — groups director, deputies, secretaries and others', async () => {
      mockPrismaService.club_role_assignments.findMany.mockResolvedValue([
        makeAssignment('director'),
        makeAssignment('deputy-director'),
        makeAssignment('secretary'),
        makeAssignment('treasurer'),
      ]);

      const result = await service.getClubLeadership(1);

      expect(result.status).toBe('ok');
      expect(result.data.director?.role_name).toBe('director');
      expect(result.data.deputies).toHaveLength(1);
      expect(result.data.secretaries).toHaveLength(1);
      expect(result.data.others).toHaveLength(1);
      expect(result.data.others[0].role_name).toBe('treasurer');
    });

    it('club with no sections — returns null director and empty arrays', async () => {
      mockPrismaService.club_role_assignments.findMany.mockResolvedValue([]);

      const result = await service.getClubLeadership(99);

      expect(result.data.director).toBeNull();
      expect(result.data.deputies).toHaveLength(0);
      expect(result.data.secretaries).toHaveLength(0);
      expect(result.data.others).toHaveLength(0);
    });

    it('resolves profile image URL for members with user_image', async () => {
      mockPrismaService.club_role_assignments.findMany.mockResolvedValue([
        {
          ...makeAssignment('director'),
          users: {
            ...makeAssignment('director').users,
            user_image: 'path/to/img.jpg',
          },
        },
      ]);
      mockFileStorageService.getSignedDownloadUrl.mockResolvedValue(
        'https://cdn.example.com/signed',
      );

      const result = await service.getClubLeadership(1);

      expect(result.data.director?.user_image).toBe(
        'https://cdn.example.com/signed',
      );
    });
  });

  // ========================================
  // getClubOverview
  // ========================================

  describe('getClubOverview', () => {
    const mockSections = [
      { club_section_id: 1, active: true, souls_target: 20 },
      { club_section_id: 2, active: false, souls_target: 15 },
    ];

    beforeEach(() => {
      mockPrismaService.club_sections.findMany.mockResolvedValue(mockSections);
      mockPrismaService.activities.findMany.mockResolvedValue([]);
      mockPrismaService.role_assignment_requests.count.mockResolvedValue(0);
      mockPrismaService.unit_members.count.mockResolvedValue(0);
      mockPrismaService.unit_members.findMany.mockResolvedValue([]);
      mockPrismaService.weekly_records.findMany.mockResolvedValue([]);
      // Default: no active ecclesiastical year → investidos_year stays 0
      mockEcclesiasticalYearService.getCurrentYear.mockRejectedValue(
        new AppNotFoundException(ErrorCode.CLASS_ACTIVE_YEAR_NOT_FOUND),
      );
      mockPrismaService.enrollments.count.mockResolvedValue(0);
    });

    it('happy path — returns all overview fields with correct structure', async () => {
      mockPrismaService.unit_members.count.mockResolvedValue(10);
      mockPrismaService.role_assignment_requests.count.mockResolvedValue(3);
      mockPrismaService.activities.findMany.mockResolvedValue([
        {
          activity_id: 1,
          name: 'Campamento',
          activity_date: new Date('2026-06-15'),
          activity_types: { code: 'CAMP' },
          club_sections: { club_types: { name: 'Conquistadores' } },
        },
      ]);

      const result = await service.getClubOverview(1);

      expect(result.status).toBe('ok');
      expect(result.data).toHaveProperty('attendance');
      expect(result.data).toHaveProperty('attendance_average');
      expect(result.data).toHaveProperty('score');
      expect(result.data.score).toHaveProperty('value');
      expect(result.data.score).toHaveProperty('grade');
      expect(result.data.score).toHaveProperty('breakdown');
      expect(result.data.upcoming_events).toHaveLength(1);
      expect(result.data.upcoming_events[0].activity_id).toBe(1);
      expect(result.data.funnel.pending_requests).toBe(3);
      expect(result.data.funnel.active_members).toBe(10);
      expect(result.data.funnel.investidos_year).toBe(0);
    });

    it('club with no sections — returns null attendance, score based on 0 values, empty events', async () => {
      mockPrismaService.club_sections.findMany.mockResolvedValue([]);

      const result = await service.getClubOverview(99);

      expect(result.data.attendance).toBeNull();
      expect(result.data.attendance_average).toBeNull();
      expect(result.data.upcoming_events).toHaveLength(0);
      expect(result.data.funnel.pending_requests).toBe(0);
      expect(result.data.funnel.active_members).toBe(0);
      expect(result.data.score.value).toBe(0);
    });

    it('club with no activities — upcoming_events is empty array', async () => {
      mockPrismaService.activities.findMany.mockResolvedValue([]);

      const result = await service.getClubOverview(1);

      expect(result.data.upcoming_events).toEqual([]);
    });

    it('computes score correctly with attendance data', async () => {
      mockPrismaService.unit_members.findMany.mockResolvedValue([
        { user_id: 'user-1' },
      ]);
      mockPrismaService.weekly_records.findMany.mockResolvedValue([
        { year: 2026, week: 10, attendance: 80 },
        { year: 2026, week: 11, attendance: 60 },
      ]);
      // 2 active sections out of 2 for this sub-test
      mockPrismaService.club_sections.findMany.mockResolvedValue([
        { club_section_id: 1, active: true, souls_target: 10 },
        { club_section_id: 2, active: true, souls_target: 10 },
      ]);
      mockPrismaService.unit_members.count.mockResolvedValue(5);

      const result = await service.getClubOverview(1);

      // attendance_avg = (80+60)/2 = 70, sections = 100%, capacity = 5/20 = 25%
      // score = 70*0.5 + 100*0.3 + 25*0.2 = 35 + 30 + 5 = 70
      expect(result.data.attendance_average).toBe(70);
      expect(result.data.score.value).toBe(70);
      expect(result.data.score.grade).toBe('B');
    });

    it('score without attendance uses adjusted weights (0.6 sections + 0.4 capacity)', async () => {
      // No members → no weekly records
      mockPrismaService.unit_members.findMany.mockResolvedValue([]);
      mockPrismaService.unit_members.count.mockResolvedValue(10);
      // sections: 1 active / 2 total = 50%
      // capacity: 10 / (20+15) = ~28.57%
      const result = await service.getClubOverview(1);

      expect(result.data.attendance).toBeNull();
      expect(result.data.score.breakdown).toHaveLength(2);
      // score = 50*0.6 + 28.57*0.4 ≈ 30 + 11.43 ≈ 41.4
      expect(result.data.score.value).toBeGreaterThan(40);
      expect(result.data.score.value).toBeLessThan(50);
    });
  });

  describe('updateRoleAssignment', () => {
    it('rejects an inverted effective date range before Prisma writes', async () => {
      mockPrismaService.club_role_assignments.findUnique.mockResolvedValue(
        auditRow({
          assignment_id: 'assignment-1',
          user_id: 'user-1',
          role_id: 'role-1',
          club_section_id: 1,
          active: true,
          status: 'active',
          start_date: new Date('2027-01-01T12:00:00.000Z'),
          end_date: new Date('2027-01-31T12:00:00.000Z'),
        }),
      );

      await expect(
        service.updateRoleAssignment(
          'assignment-1',
          {
            start_date: new Date('2027-02-01T00:00:00.000Z'),
          },
          ACTOR_USER_ID,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.CLUB_ROLE_DATE_RANGE_INVALID,
      });

      expect(
        mockPrismaService.club_role_assignments.update,
      ).not.toHaveBeenCalled();
    });

    it('updates to secretary-treasurer while ignoring inverted legacy secretary dates', async () => {
      mockEcclesiasticalYearService.getCurrentYear.mockResolvedValue({
        year_id: 2026,
      });
      const date = (value: string) => new Date(value);
      mockPrismaService.club_role_assignments.findUnique.mockResolvedValue(
        auditRow({
          assignment_id: 'assignment-1',
          user_id: 'user-1',
          role_id: 'role-1',
          club_section_id: 1,
          active: true,
          status: 'active',
          start_date: new Date('2027-01-01'),
          end_date: null,
        }),
      );
      mockPrismaService.role_slot_limits.findUnique.mockResolvedValue({
        max_per_section: 2,
      });
      mockPrismaService.club_role_assignments.findMany
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([
          { start_date: date('2027-03-01'), end_date: date('2027-01-01') },
        ]);
      mockPrismaService.roles.findFirst.mockResolvedValue({
        role_id: 'role-2',
      });
      mockPrismaService.roles.findUnique.mockResolvedValue({
        role_name: 'secretary-treasurer',
      });
      mockPrismaService.roles.findMany.mockResolvedValue([
        { role_id: 'role-secretary' },
      ]);
      mockPrismaService.club_role_assignments.update.mockResolvedValue(
        auditRow({
          assignment_id: 'assignment-1',
          user_id: 'user-1',
          role_id: 'role-2',
          status: 'active',
        }),
      );

      const result = await service.updateRoleAssignment(
        'assignment-1',
        {
          role_id: 'role-2',
          status: 'active',
        },
        ACTOR_USER_ID,
      );

      expect(result).toEqual(
        expect.objectContaining({
          assignment_id: 'assignment-1',
          user_id: 'user-1',
        }),
      );
      expect(
        mockPrismaService.club_role_assignments.update,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { assignment_id: 'assignment-1' },
          data: expect.objectContaining({
            role_id: 'role-2',
            status: 'active',
          }),
        }),
      );
    });

    it('rejects updating an assignment into a second active director in the same section even when role_slot_limits is not seeded', async () => {
      mockPrismaService.club_role_assignments.findUnique.mockResolvedValue(
        auditRow({
          assignment_id: 'assignment-1',
          user_id: 'user-1',
          role_id: 'role-member',
          club_section_id: 7,
          active: true,
          status: 'active',
          start_date: new Date('2027-01-01'),
          end_date: null,
          ecclesiastical_year_id: 2026,
        }),
      );
      mockEcclesiasticalYearService.getCurrentYear.mockResolvedValue({
        year_id: 2026,
        start_date: new Date('2026-01-01'),
        end_date: new Date('2026-12-31'),
        active: true,
      });
      mockPrismaService.role_slot_limits.findUnique.mockResolvedValue(null);
      mockPrismaService.roles.findFirst.mockResolvedValue({
        role_id: 'role-director',
      });
      mockPrismaService.roles.findUnique.mockResolvedValue({
        role_name: 'director',
      });
      mockPrismaService.club_role_assignments.findMany.mockResolvedValue([
        { start_date: new Date('2027-01-01'), end_date: null },
      ]);

      await expect(
        service.updateRoleAssignment(
          'assignment-1',
          {
            role_id: 'role-director',
          },
          ACTOR_USER_ID,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.CLUB_ROLE_SLOT_LIMIT_REACHED,
      });

      expect(
        mockPrismaService.club_role_assignments.update,
      ).not.toHaveBeenCalled();
      expect(
        mockPrismaService.club_role_assignments.findMany,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            club_section_id: 7,
            role_id: 'role-director',
            active: true,
            assignment_id: { not: 'assignment-1' },
          }),
        }),
      );
    });
  });

  describe('club role assignment authorization versions', () => {
    it('bumps the durable version in the assignment transaction before cleanup', async () => {
      mockPrismaService.role_slot_limits.findUnique.mockResolvedValue({
        max_per_section: 3,
      });
      mockPrismaService.club_role_assignments.count.mockResolvedValue(0);
      mockPrismaService.roles.findFirst.mockResolvedValue({
        role_id: 'role-1',
      });
      mockPrismaService.roles.findUnique.mockResolvedValue({
        role_name: 'member',
      });
      mockPrismaService.roles.findMany.mockResolvedValue([]);
      mockPrismaService.club_role_assignments.create.mockResolvedValue(
        auditRow({
          assignment_id: 'assignment-1',
          users: { name: 'Ada', paternal_last_name: 'Lovelace' },
          roles: { role_name: 'member' },
        }),
      );

      await service.assignRole(
        {
          user_id: 'user-1',
          role_id: 'role-1',
          club_section_id: 7,
          ecclesiastical_year_id: 2026,
        },
        ACTOR_USER_ID,
      );

      expect(
        mockAuthorizationContextService.invalidateUserAuthorizationCache,
      ).toHaveBeenCalledWith('user-1');
    });

    it('rejects assignRole when role_id is not an active CLUB role', async () => {
      mockPrismaService.roles.findFirst.mockResolvedValue(null);

      await expect(
        service.assignRole(
          {
            user_id: 'user-1',
            role_id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
            club_section_id: 7,
            ecclesiastical_year_id: 2026,
          },
          ACTOR_USER_ID,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.CLUB_ROLE_NOT_FOUND,
      });
      expect(mockPrismaService.roles.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            role_id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
            role_category: 'CLUB',
            active: true,
          }),
        }),
      );
      expect(
        mockPrismaService.club_role_assignments.create,
      ).not.toHaveBeenCalled();
    });

    it('rejects updateRoleAssignment when role_id is not an active CLUB role', async () => {
      mockPrismaService.club_role_assignments.findUnique.mockResolvedValue(
        auditRow({
          assignment_id: 'assignment-1',
          user_id: 'user-1',
          role_id: 'role-member',
          club_section_id: 7,
          active: true,
          status: 'active',
          start_date: new Date('2027-01-01'),
          end_date: null,
        }),
      );
      mockPrismaService.roles.findFirst.mockResolvedValue(null);

      await expect(
        service.updateRoleAssignment(
          'assignment-1',
          {
            role_id: 'aaaaaaaa-bbbb-4ccc-8ddd-111111111111',
          },
          ACTOR_USER_ID,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.CLUB_ROLE_NOT_FOUND,
      });
      expect(
        mockPrismaService.club_role_assignments.update,
      ).not.toHaveBeenCalled();
    });

    it('bumps the durable version when a role assignment is removed', async () => {
      mockPrismaService.club_role_assignments.update.mockResolvedValue(
        auditRow({
          assignment_id: 'assignment-1',
          user_id: 'user-1',
          club_section_id: 7,
        }),
      );

      await service.removeRoleAssignment('assignment-1', ACTOR_USER_ID);

      expect(
        mockAuthorizationContextService.invalidateUserAuthorizationCache,
      ).toHaveBeenCalledWith('user-1');
    });
  });

  describe('assignInitialSectionDirector', () => {
    const actorUserId = '00000000-0000-0000-0000-000000000001';
    const directorUserId = '00000000-0000-0000-0000-000000000002';
    const assignmentId = '00000000-0000-0000-0000-000000000003';
    const directorRoleId = '00000000-0000-0000-0000-000000000004';

    beforeEach(() => {
      mockEcclesiasticalYearService.getCurrentYear.mockResolvedValue({
        year_id: 2026,
        start_date: new Date('2026-01-01'),
        end_date: new Date('2026-12-31'),
        active: true,
      });
    });

    function mockInitialAssignmentTransaction(existingDirectorCount = 0) {
      const tx = {
        // Adult successor: the consent gate is a no-op.
        users: { findUnique: jest.fn().mockResolvedValue(gateAdultUser()) },
        users_pr: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
        club_role_assignments: {
          count: jest.fn().mockResolvedValue(existingDirectorCount),
          create: jest.fn().mockResolvedValue(
            auditRow({
              assignment_id: assignmentId,
              user_id: directorUserId,
              roles: { role_name: 'director' },
            }),
          ),
        },
      };

      mockPrismaService.$transaction = jest.fn((callback) => callback(tx));
      return tx;
    }

    it('creates the initial director when the section has no active director', async () => {
      mockAuthorizationContextService.hasAnyGlobalRole.mockResolvedValue(true);
      mockAuthorizationContextService.canManageClub.mockResolvedValue(true);
      mockPrismaService.club_sections.findUnique.mockResolvedValue({
        main_club_id: 99,
      });
      mockPrismaService.roles.findFirst.mockResolvedValue({
        role_id: directorRoleId,
      });
      const tx = mockInitialAssignmentTransaction(0);

      const result = await service.assignInitialSectionDirector(
        7,
        actorUserId,
        {
          user_id: directorUserId,
          ecclesiastical_year_id: 2026,
          start_date: new Date('2026-01-15T00:00:00.000Z'),
        },
      );

      expect(result).toEqual({ assignment_id: assignmentId });
      expect(tx.club_role_assignments.count).toHaveBeenCalledWith({
        where: {
          club_section_id: 7,
          role_id: directorRoleId,
          active: true,
          status: 'active',
          ecclesiastical_year_id: 2026,
        },
      });
      expect(tx.club_role_assignments.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            user_id: directorUserId,
            role_id: directorRoleId,
            club_section_id: 7,
            ecclesiastical_year_id: 2026,
            active: true,
            status: 'active',
          }),
        }),
      );
      expect(
        mockAuthorizationContextService.invalidateUserAuthorizationCache,
      ).toHaveBeenCalledWith(directorUserId);
      expect(
        mockAuthorizationContextService.hasAnyGlobalRole,
      ).toHaveBeenCalledWith(actorUserId, [
        'super-admin',
        'admin',
        'director-lf',
        'assistant-lf',
      ]);
    });

    it('writes the critical audit event in the same transaction', async () => {
      mockAuthorizationContextService.hasAnyGlobalRole.mockResolvedValue(true);
      mockAuthorizationContextService.canManageClub.mockResolvedValue(true);
      mockPrismaService.club_sections.findUnique.mockResolvedValue({
        main_club_id: 99,
      });
      mockPrismaService.roles.findFirst.mockResolvedValue({
        role_id: directorRoleId,
      });
      const tx = mockInitialAssignmentTransaction(0);

      await service.assignInitialSectionDirector(7, actorUserId, {
        user_id: directorUserId,
        ecclesiastical_year_id: 2026,
      });

      expect(mockCriticalAudit.write).toHaveBeenCalledWith(
        tx,
        expect.objectContaining({
          action: 'CLUB_ROLE_ASSIGNED',
          entityType: 'club_role_assignment',
          entityId: assignmentId,
          actor: expect.objectContaining({ kind: 'user', userId: actorUserId }),
          target: expect.objectContaining({ userId: directorUserId }),
          after: expect.objectContaining({ role_name: 'director' }),
        }),
      );
    });

    it('closes the club step only for who has photo and personal data', async () => {
      mockAuthorizationContextService.hasAnyGlobalRole.mockResolvedValue(true);
      mockAuthorizationContextService.canManageClub.mockResolvedValue(true);
      mockPrismaService.club_sections.findUnique.mockResolvedValue({
        main_club_id: 99,
      });
      mockPrismaService.roles.findFirst.mockResolvedValue({
        role_id: directorRoleId,
      });
      const tx = mockInitialAssignmentTransaction(0);

      await service.assignInitialSectionDirector(7, actorUserId, {
        user_id: directorUserId,
        ecclesiastical_year_id: 2026,
      });

      expect(tx.users_pr.updateMany).toHaveBeenCalledWith({
        where: {
          user_id: directorUserId,
          complete: false,
          profile_picture_complete: true,
          personal_info_complete: true,
        },
        data: {
          club_selection_complete: true,
          complete: true,
          date_completed: expect.any(Date),
        },
      });
    });

    it('rejects initial assignment when the section already has an active director', async () => {
      mockAuthorizationContextService.hasAnyGlobalRole.mockResolvedValue(true);
      mockAuthorizationContextService.canManageClub.mockResolvedValue(true);
      mockPrismaService.club_sections.findUnique.mockResolvedValue({
        main_club_id: 99,
      });
      mockPrismaService.roles.findFirst.mockResolvedValue({
        role_id: directorRoleId,
      });
      const tx = mockInitialAssignmentTransaction(1);

      await expect(
        service.assignInitialSectionDirector(7, actorUserId, {
          user_id: directorUserId,
          ecclesiastical_year_id: 2026,
        }),
      ).rejects.toMatchObject({
        code: ErrorCode.CLUB_ROLE_SLOT_LIMIT_REACHED,
      });

      expect(tx.club_role_assignments.create).not.toHaveBeenCalled();
    });

    it('rejects initial assignment when the requested year is not the current year', async () => {
      mockAuthorizationContextService.hasAnyGlobalRole.mockResolvedValue(true);
      mockAuthorizationContextService.canManageClub.mockResolvedValue(true);
      mockPrismaService.club_sections.findUnique.mockResolvedValue({
        main_club_id: 99,
      });
      mockPrismaService.roles.findFirst.mockResolvedValue({
        role_id: directorRoleId,
      });
      const tx = mockInitialAssignmentTransaction(0);

      await expect(
        service.assignInitialSectionDirector(7, actorUserId, {
          user_id: directorUserId,
          ecclesiastical_year_id: 2027,
        }),
      ).rejects.toMatchObject({
        code: ErrorCode.CLUB_DIRECTOR_DESIGNATION_YEAR_INVALID,
      });

      expect(tx.club_role_assignments.create).not.toHaveBeenCalled();
    });
  });

  describe('succeedSectionDirector', () => {
    const actorUserId = '00000000-0000-0000-0000-000000000001';
    const oldDirectorUserId = '00000000-0000-0000-0000-000000000002';
    const successorUserId = '00000000-0000-0000-0000-000000000003';
    const currentAssignmentId = '00000000-0000-0000-0000-000000000004';
    const newAssignmentId = '00000000-0000-0000-0000-000000000005';
    const directorRoleId = '00000000-0000-0000-0000-000000000006';

    beforeEach(() => {
      mockEcclesiasticalYearService.getCurrentYear.mockResolvedValue({
        year_id: 2026,
        start_date: new Date('2026-01-01'),
        end_date: new Date('2026-12-31'),
        active: true,
      });
    });

    function mockSuccessionTransaction(overrideCurrentYearId = 2026) {
      const tx = {
        // Adult successor: the consent gate is a no-op.
        users: { findUnique: jest.fn().mockResolvedValue(gateAdultUser()) },
        club_role_assignments: {
          findUnique: jest.fn().mockResolvedValue({
            assignment_id: currentAssignmentId,
            user_id: oldDirectorUserId,
            club_section_id: 7,
            role_id: directorRoleId,
            active: true,
            status: 'active',
            ecclesiastical_year_id: overrideCurrentYearId,
            start_date: new Date('2026-01-01T00:00:00.000Z'),
            end_date: null,
            expires_at: null,
            roles: { role_name: 'director' },
          }),
          count: jest.fn().mockResolvedValue(0),
          update: jest.fn().mockResolvedValue({
            assignment_id: currentAssignmentId,
            user_id: oldDirectorUserId,
            club_section_id: 7,
          }),
          create: jest.fn().mockResolvedValue({
            assignment_id: newAssignmentId,
            user_id: successorUserId,
            club_section_id: 7,
            active: true,
            status: 'active',
            start_date: new Date('2026-10-01T00:00:00.000Z'),
            end_date: null,
            expires_at: null,
            ecclesiastical_year_id: 2026,
            roles: { role_name: 'director' },
          }),
        },
      };

      mockPrismaService.$transaction = jest.fn((callback) => callback(tx));
      return tx;
    }

    it('closes the current director and creates the successor in one transaction', async () => {
      mockAuthorizationContextService.hasAnyGlobalRole.mockResolvedValue(true);
      mockAuthorizationContextService.canManageClub.mockResolvedValue(true);
      mockPrismaService.club_sections.findUnique.mockResolvedValue({
        main_club_id: 99,
      });
      mockPrismaService.roles.findFirst.mockResolvedValue({
        role_id: directorRoleId,
      });
      const tx = mockSuccessionTransaction();

      const result = await service.succeedSectionDirector(7, actorUserId, {
        current_assignment_id: currentAssignmentId,
        successor_user_id: successorUserId,
        ecclesiastical_year_id: 2026,
        start_date: new Date('2026-10-01T00:00:00.000Z'),
      });

      expect(result).toEqual({
        ended_assignment_id: currentAssignmentId,
        new_assignment_id: newAssignmentId,
      });
      expect(tx.club_role_assignments.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { assignment_id: currentAssignmentId },
          data: expect.objectContaining({
            active: false,
            status: 'ended',
            end_date: new Date('2026-10-01T00:00:00.000Z'),
          }),
        }),
      );
      expect(tx.club_role_assignments.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            user_id: successorUserId,
            role_id: directorRoleId,
            club_section_id: 7,
            ecclesiastical_year_id: 2026,
            active: true,
            status: 'active',
          }),
        }),
      );
      expect(
        mockAuthorizationContextService.invalidateUserAuthorizationCache,
      ).toHaveBeenCalledWith(oldDirectorUserId);
      expect(
        mockAuthorizationContextService.invalidateUserAuthorizationCache,
      ).toHaveBeenCalledWith(successorUserId);
      expect(mockSectionRoleMutation.assertCanMutate).toHaveBeenCalledWith({
        actorUserId,
        clubSectionId: 7,
        targetRoleName: 'director',
        targetUserId: successorUserId,
        mutation: 'update',
      });
      expect(mockCriticalAudit.write).toHaveBeenCalledWith(
        tx,
        expect.objectContaining({
          action: 'DIRECTOR_SUCCEEDED',
          entityType: 'club_role_assignment',
          entityId: newAssignmentId,
          actor: expect.objectContaining({ kind: 'user', userId: actorUserId }),
          target: expect.objectContaining({ userId: successorUserId }),
          before: expect.objectContaining({
            role_name: 'director',
            active: true,
            status: 'active',
          }),
          after: expect.objectContaining({
            role_name: 'director',
            active: true,
            start_date: '2026-10-01T00:00:00.000Z',
          }),
        }),
      );
    });

    it('propagates an audit writer failure so the succession rolls back', async () => {
      mockPrismaService.club_sections.findUnique.mockResolvedValue({
        main_club_id: 99,
      });
      mockPrismaService.roles.findFirst.mockResolvedValue({
        role_id: directorRoleId,
      });
      mockSuccessionTransaction();
      mockCriticalAudit.write.mockRejectedValue(new Error('audit unavailable'));

      await expect(
        service.succeedSectionDirector(7, actorUserId, {
          current_assignment_id: currentAssignmentId,
          successor_user_id: successorUserId,
          ecclesiastical_year_id: 2026,
        }),
      ).rejects.toThrow('audit unavailable');
      expect(
        mockAuthorizationContextService.invalidateUserAuthorizationCache,
      ).not.toHaveBeenCalled();
    });

    it('rejects a union-level actor (CLUB_ROLE_MUTATION_FORBIDDEN) before mutating data', async () => {
      mockPrismaService.club_sections.findUnique.mockResolvedValue({
        main_club_id: 99,
      });
      mockSectionRoleMutation.assertCanMutate.mockRejectedValue(
        new AppForbiddenException(ErrorCode.CLUB_ROLE_MUTATION_FORBIDDEN),
      );

      await expect(
        service.succeedSectionDirector(7, actorUserId, {
          current_assignment_id: currentAssignmentId,
          successor_user_id: successorUserId,
          ecclesiastical_year_id: 2026,
        }),
      ).rejects.toMatchObject({
        code: ErrorCode.CLUB_ROLE_MUTATION_FORBIDDEN,
      });

      expect(mockPrismaService.$transaction).not.toHaveBeenCalled();
    });

    it('rejects succession when dto.ecclesiastical_year_id differs from current assignment year', async () => {
      mockAuthorizationContextService.hasAnyGlobalRole.mockResolvedValue(true);
      mockAuthorizationContextService.canManageClub.mockResolvedValue(true);
      mockPrismaService.club_sections.findUnique.mockResolvedValue({
        main_club_id: 99,
      });
      mockPrismaService.roles.findFirst.mockResolvedValue({
        role_id: directorRoleId,
      });
      // current assignment is in year 2026; dto requests year 2027
      mockSuccessionTransaction(2026);

      await expect(
        service.succeedSectionDirector(7, actorUserId, {
          current_assignment_id: currentAssignmentId,
          successor_user_id: successorUserId,
          ecclesiastical_year_id: 2027,
        }),
      ).rejects.toMatchObject({
        code: ErrorCode.CLUB_DIRECTOR_DESIGNATION_YEAR_INVALID,
      });
    });

    it('rejects succession when the assignment year is not the current ecclesiastical year', async () => {
      mockAuthorizationContextService.hasAnyGlobalRole.mockResolvedValue(true);
      mockAuthorizationContextService.canManageClub.mockResolvedValue(true);
      mockPrismaService.club_sections.findUnique.mockResolvedValue({
        main_club_id: 99,
      });
      mockPrismaService.roles.findFirst.mockResolvedValue({
        role_id: directorRoleId,
      });
      mockEcclesiasticalYearService.getCurrentYear.mockResolvedValue({
        year_id: 2027,
        start_date: new Date('2027-01-01'),
        end_date: new Date('2027-12-31'),
        active: true,
      });
      const tx = mockSuccessionTransaction(2026);

      await expect(
        service.succeedSectionDirector(7, actorUserId, {
          current_assignment_id: currentAssignmentId,
          successor_user_id: successorUserId,
          ecclesiastical_year_id: 2026,
        }),
      ).rejects.toMatchObject({
        code: ErrorCode.CLUB_DIRECTOR_DESIGNATION_YEAR_INVALID,
      });

      expect(tx.club_role_assignments.update).not.toHaveBeenCalled();
    });
  });

  describe('director year-slot invariants', () => {
    const actorUserId = '00000000-0000-0000-0000-000000000001';
    const directorUserId = '00000000-0000-0000-0000-000000000002';
    const directorRoleId = '00000000-0000-0000-0000-000000000006';

    beforeEach(() => {
      jest.clearAllMocks();
      mockAuthorizationContextService.hasAnyGlobalRole.mockResolvedValue(true);
      mockAuthorizationContextService.canManageClub.mockResolvedValue(true);
      mockPrismaService.club_sections.findUnique.mockResolvedValue({
        main_club_id: 99,
      });
      mockPrismaService.roles.findFirst.mockResolvedValue({
        role_id: directorRoleId,
      });
      // director role has max_per_section = 1
      mockPrismaService.roles.findUnique.mockResolvedValue({
        role_name: 'director',
      });
      mockPrismaService.role_slot_limits.findUnique.mockResolvedValue({
        max_per_section: 1,
      });
      mockPrismaService.ecclesiastical_years.findFirst.mockResolvedValue({
        year_id: 2026,
        start_date: new Date('2026-01-01'),
      });
      mockEcclesiasticalYearService.getCurrentYear.mockResolvedValue({
        year_id: 2026,
        start_date: new Date('2026-01-01'),
        end_date: new Date('2026-12-31'),
        active: true,
      });
    });

    it('allows two active directors in the same section when they are in different ecclesiastical years', async () => {
      // Existing director is in year 2025; new assignment is for year 2026
      // The slot check filtered to year 2026 should return 0 conflicts
      mockPrismaService.club_role_assignments.findMany.mockResolvedValue([]);
      mockPrismaService.club_role_assignments.create.mockResolvedValue(
        auditRow({
          assignment_id: 'new-id',
          user_id: directorUserId,
          club_section_id: 7,
          roles: { role_name: 'director' },
          users: { name: 'Test', paternal_last_name: 'User' },
        }),
      );

      // Should NOT throw CLUB_ROLE_SLOT_LIMIT_REACHED
      // findMany returns [] meaning no active director for year 2026
      await expect(
        service.assignRole(
          {
            club_section_id: 7,
            role: 'director',
            user_id: directorUserId,
            ecclesiastical_year_id: 2026,
            start_date: new Date('2026-01-15'),
          },
          ACTOR_USER_ID,
        ),
      ).resolves.toBeDefined();

      // The where clause MUST filter by year so prior-year directors are excluded
      expect(
        mockPrismaService.club_role_assignments.findMany,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            ecclesiastical_year_id: 2026,
            status: 'active',
          }),
        }),
      );
    });

    it('rejects a second active director in the same section and same ecclesiastical year', async () => {
      // Slot check: findMany returns one active director for the same year 2026
      mockPrismaService.club_role_assignments.findMany.mockResolvedValue([
        {
          start_date: new Date('2026-01-01'),
          end_date: null,
        },
      ]);

      await expect(
        service.assignRole(
          {
            club_section_id: 7,
            role: 'director',
            user_id: directorUserId,
            ecclesiastical_year_id: 2026,
            start_date: new Date('2026-06-01'),
          },
          ACTOR_USER_ID,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.CLUB_ROLE_SLOT_LIMIT_REACHED,
      });

      // The where clause MUST scope to the same year so cross-year directors are not blocked
      expect(
        mockPrismaService.club_role_assignments.findMany,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            ecclesiastical_year_id: 2026,
          }),
        }),
      );
    });

    it('does not count a designated director as an operational active slot', async () => {
      // validateRoleSlot early-returns when status !== 'active';
      // This test verifies that assignRole with status=active is accepted even
      // when there is an existing designated row for the same section/year.
      // The designated row is NOT counted because the slot query filters status='active'.
      mockPrismaService.club_role_assignments.findMany.mockResolvedValue([]);
      mockPrismaService.club_role_assignments.create.mockResolvedValue(
        auditRow({
          assignment_id: 'new-active-id',
          user_id: directorUserId,
          club_section_id: 7,
          roles: { role_name: 'director' },
          users: { name: 'Test', paternal_last_name: 'User' },
        }),
      );

      // validateRoleSlot filters status='active', so the existing designated row
      // is excluded from the slot count (findMany returns []).
      await expect(
        service.assignRole(
          {
            club_section_id: 7,
            role: 'director',
            user_id: directorUserId,
            ecclesiastical_year_id: 2026,
            start_date: new Date('2026-06-01'),
            status: 'active',
          },
          ACTOR_USER_ID,
        ),
      ).resolves.toBeDefined();

      // The where clause MUST include status:'active' so designated rows are not counted
      // AND ecclesiastical_year_id so cross-year rows are also excluded.
      expect(
        mockPrismaService.club_role_assignments.findMany,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            status: 'active',
            ecclesiastical_year_id: 2026,
          }),
        }),
      );
    });

    it('assignInitialSectionDirector scopes slot count to the dto year and status=active', async () => {
      const assignmentId = '00000000-0000-0000-0000-000000000099';
      mockPrismaService.club_role_assignments.count.mockResolvedValue(0);
      mockPrismaService.club_role_assignments.create.mockResolvedValue(
        auditRow({
          assignment_id: assignmentId,
          user_id: directorUserId,
          club_section_id: 7,
        }),
      );

      await service.assignInitialSectionDirector(7, actorUserId, {
        user_id: directorUserId,
        ecclesiastical_year_id: 2026,
      });

      expect(
        mockPrismaService.club_role_assignments.count,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            club_section_id: 7,
            role_id: directorRoleId,
            active: true,
            status: 'active',
            ecclesiastical_year_id: 2026,
          }),
        }),
      );
    });

    it('rejects PATCH that moves a director assignment to a non-current year', async () => {
      mockPrismaService.club_role_assignments.findUnique.mockResolvedValue(
        auditRow({
          assignment_id: 'assignment-y',
          user_id: directorUserId,
          role_id: directorRoleId,
          club_section_id: 7,
          active: true,
          status: 'active',
          start_date: new Date('2026-01-01'),
          end_date: null,
          ecclesiastical_year_id: 2026,
        }),
      );
      mockPrismaService.roles.findUnique.mockResolvedValue({
        role_name: 'director',
      });

      await expect(
        service.updateRoleAssignment(
          'assignment-y',
          {
            ecclesiastical_year_id: 2027,
          },
          ACTOR_USER_ID,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.CLUB_DIRECTOR_DESIGNATION_YEAR_INVALID,
      });

      expect(
        mockPrismaService.club_role_assignments.update,
      ).not.toHaveBeenCalled();
    });

    it('rejects updateRoleAssignment that writes status designated', async () => {
      mockPrismaService.club_role_assignments.findUnique.mockResolvedValue(
        auditRow({
          assignment_id: 'assignment-y',
          user_id: directorUserId,
          role_id: directorRoleId,
          club_section_id: 7,
          active: true,
          status: 'active',
          start_date: new Date('2026-01-01'),
          end_date: null,
          ecclesiastical_year_id: 2026,
        }),
      );
      mockPrismaService.roles.findUnique.mockResolvedValue({
        role_name: 'director',
      });

      await expect(
        service.updateRoleAssignment(
          'assignment-y',
          {
            status: 'designated',
          },
          ACTOR_USER_ID,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.CLUB_DIRECTOR_DESIGNATION_YEAR_INVALID,
      });

      expect(
        mockPrismaService.club_role_assignments.update,
      ).not.toHaveBeenCalled();
    });

    it('rejects activating an unreconciled designated CRA', async () => {
      mockPrismaService.club_role_assignments.findUnique.mockResolvedValue(
        auditRow({
          assignment_id: 'assignment-designated',
          user_id: directorUserId,
          role_id: directorRoleId,
          club_section_id: 7,
          active: true,
          status: 'designated',
          start_date: new Date('2027-01-01'),
          end_date: null,
          ecclesiastical_year_id: 2027,
        }),
      );

      await expect(
        service.updateRoleAssignment(
          'assignment-designated',
          {
            status: 'active',
          },
          ACTOR_USER_ID,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.CLUB_DIRECTOR_DESIGNATED_UNRECONCILED,
      });

      expect(
        mockPrismaService.club_role_assignments.update,
      ).not.toHaveBeenCalled();
    });

    it('rejects assignRole of director for a non-current year', async () => {
      mockPrismaService.roles.findUnique.mockResolvedValue({
        role_name: 'director',
      });

      await expect(
        service.assignRole(
          {
            club_section_id: 7,
            role: 'director',
            user_id: directorUserId,
            ecclesiastical_year_id: 2027,
            start_date: new Date('2027-01-15'),
          },
          ACTOR_USER_ID,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.CLUB_DIRECTOR_DESIGNATION_YEAR_INVALID,
      });

      expect(
        mockPrismaService.club_role_assignments.create,
      ).not.toHaveBeenCalled();
    });
  });

  // ========================================
  // Audit hook tests
  // ========================================

  describe('audit hooks', () => {
    it('create — calls recordEvent with CREATED action', async () => {
      const newClub = { club_id: 5, name: 'Club Nuevo' };
      mockPrismaService.club_types.findMany.mockResolvedValue([
        { club_type_id: 1 },
      ]);
      mockPrismaService.districts.findUnique.mockResolvedValue({
        local_field_id: 1,
      });
      mockPrismaService.churches.findUnique.mockResolvedValue({
        districlub_type_id: 1,
      });
      mockPrismaService.clubs.create.mockResolvedValue(newClub);
      mockPrismaService.club_sections.createMany.mockResolvedValue({
        count: 1,
      });
      mockPrismaService.$transaction.mockImplementation(async (fn: any) =>
        fn(mockPrismaService),
      );

      await service.create({
        name: 'Club Nuevo',
        local_field_id: 1,
        districlub_type_id: 1,
        church_id: 1,
        enabled_club_type_ids: [1],
      });

      // fire-and-forget: give the microtask queue a tick
      await Promise.resolve();

      expect(mockAuditLogsService.recordEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          entity_type: 'club',
          entity_id: '5',
          action: 'CREATED',
          summary: 'Club creado: Club Nuevo',
        }),
      );
    });

    it('remove — calls recordEvent with DELETED action', async () => {
      const existingClub = {
        club_id: 3,
        name: 'Club a eliminar',
        active: true,
      };
      mockPrismaService.clubs.findUnique.mockResolvedValue(existingClub);
      mockPrismaService.clubs.update.mockResolvedValue({
        ...existingClub,
        active: false,
      });

      await service.remove(3);
      await Promise.resolve();

      expect(mockAuditLogsService.recordEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          entity_type: 'club',
          entity_id: '3',
          action: 'DELETED',
          summary: 'Club desactivado',
        }),
      );
    });

    it('update — calls recordEvent with UPDATED action and changes diff', async () => {
      const existingClub = {
        club_id: 2,
        name: 'Club Original',
        active: true,
        description: null,
        local_field_id: 1,
        districlub_type_id: 1,
        church_id: 1,
        address: null,
        coordinates: {},
      };
      mockPrismaService.clubs.findUnique.mockResolvedValue(existingClub);
      mockPrismaService.clubs.update.mockResolvedValue({
        ...existingClub,
        name: 'Club Renombrado',
      });

      await service.update(2, { name: 'Club Renombrado' });
      await Promise.resolve();

      expect(mockAuditLogsService.recordEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          entity_type: 'club',
          action: 'UPDATED',
          changes: expect.objectContaining({
            name: { from: 'Club Original', to: 'Club Renombrado' },
          }),
        }),
      );
    });

    it('update — skips recordEvent when no fields changed', async () => {
      const existingClub = {
        club_id: 2,
        name: 'Same Name',
        active: true,
      };
      mockPrismaService.clubs.findUnique.mockResolvedValue(existingClub);
      mockPrismaService.clubs.update.mockResolvedValue(existingClub);

      await service.update(2, { name: 'Same Name' });
      await Promise.resolve();

      expect(mockAuditLogsService.recordEvent).not.toHaveBeenCalled();
    });

    it('reactivate — sets active and records the change', async () => {
      const existingClub = { club_id: 4, name: 'Club Orión', active: false };
      mockPrismaService.clubs.findUnique.mockResolvedValue(existingClub);
      mockPrismaService.clubs.update.mockResolvedValue({
        ...existingClub,
        active: true,
      });

      await service.reactivate(4);
      await Promise.resolve();

      expect(mockPrismaService.clubs.update).toHaveBeenCalledWith({
        where: { club_id: 4 },
        data: expect.objectContaining({ active: true }),
      });
      expect(mockAuditLogsService.recordEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          entity_type: 'club',
          entity_id: '4',
          action: 'UPDATED',
          summary: 'Club reactivado',
          changes: { active: { from: false, to: true } },
        }),
      );
    });

    it('reactivate — an active club records nothing', async () => {
      const existingClub = { club_id: 4, name: 'Club Orión', active: true };
      mockPrismaService.clubs.findUnique.mockResolvedValue(existingClub);
      mockPrismaService.clubs.update.mockResolvedValue(existingClub);

      await service.reactivate(4);
      await Promise.resolve();

      expect(mockAuditLogsService.recordEvent).not.toHaveBeenCalled();
    });
  });

  // ========================================
  // investidos_year real count
  // ========================================

  describe('getClubOverview — investidos_year', () => {
    it('returns real count when active year and members exist', async () => {
      const sections = [{ club_section_id: 1, active: true, souls_target: 20 }];
      mockPrismaService.club_sections.findMany.mockResolvedValue(sections);
      mockPrismaService.activities.findMany.mockResolvedValue([]);
      mockPrismaService.role_assignment_requests.count.mockResolvedValue(0);
      mockPrismaService.unit_members.count.mockResolvedValue(5);
      mockPrismaService.unit_members.findMany.mockResolvedValue([
        { user_id: 'u1' },
        { user_id: 'u2' },
      ]);
      mockPrismaService.weekly_records.findMany.mockResolvedValue([]);
      mockEcclesiasticalYearService.getCurrentYear.mockResolvedValue({
        year_id: 10,
        start_date: new Date('2026-01-01'),
        end_date: new Date('2026-12-31'),
        active: true,
      });
      mockPrismaService.enrollments.count.mockResolvedValue(3);

      const result = await service.getClubOverview(1);

      expect(result.data.funnel.investidos_year).toBe(3);
      expect(mockPrismaService.enrollments.count).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            ecclesiastical_year_id: 10,
            investiture_status: { in: ['APPROVED', 'INVESTIDO'] },
            record_kind: 'OPERATIONAL',
            active: true,
          }),
        }),
      );
    });

    it('returns 0 when no active ecclesiastical year', async () => {
      mockEcclesiasticalYearService.getCurrentYear.mockRejectedValue(
        new AppNotFoundException(ErrorCode.CLASS_ACTIVE_YEAR_NOT_FOUND),
      );

      const result = await service.getClubOverview(1);

      expect(result.data.funnel.investidos_year).toBe(0);
    });
  });

  // ========================================
  // getClubHistory
  // ========================================

  describe('getClubHistory', () => {
    it('delegates to AuditLogsService.listByClub with parsed cursor', async () => {
      mockPrismaService.clubs.findUnique.mockResolvedValue({
        club_id: 1,
        name: 'Club',
      });
      const mockResult = { items: [], next_cursor: null };
      mockAuditLogsService.listByClub.mockResolvedValue(mockResult);

      const result = await service.getClubHistory(1, {
        limit: 10,
        cursor: '50',
      });

      expect(mockAuditLogsService.listByClub).toHaveBeenCalledWith(1, {
        limit: 10,
        cursor: 50n,
      });
      expect(result).toEqual(mockResult);
    });

    it('throws NotFoundException when club does not exist', async () => {
      mockPrismaService.clubs.findUnique.mockResolvedValue(null);

      await expect(service.getClubHistory(999, {})).rejects.toMatchObject({
        code: ErrorCode.CLUB_NOT_FOUND,
      });
    });
  });

  // -----------------------------------------------------------------------
  // getClubLeadership
  // -----------------------------------------------------------------------
  describe('getClubLeadership', () => {
    const YEAR_ID = 2025;
    const CLUB_ID = 10;

    const activeDirectorRow = {
      assignment_id: 1,
      user_id: 'u1',
      active: true,
      status: 'active',
      ecclesiastical_year_id: YEAR_ID,
      start_date: new Date('2025-01-01'),
      users: {
        user_id: 'u1',
        name: 'John',
        paternal_last_name: 'Doe',
        maternal_last_name: null,
        user_image: null,
        email: 'john@example.com',
      },
      roles: { role_name: 'director', role_category: 'CLUB' },
      club_sections: { club_types: { name: 'Conquistadores' } },
    };

    const designatedDirectorRow = {
      ...activeDirectorRow,
      assignment_id: 2,
      user_id: 'u2',
      status: 'designated',
      users: { ...activeDirectorRow.users, user_id: 'u2', name: 'Jane' },
    };

    beforeEach(() => {
      mockEcclesiasticalYearService.getCurrentYear.mockResolvedValue({
        year_id: YEAR_ID,
        start_date: new Date('2025-01-01'),
        end_date: new Date('2025-12-31'),
        active: true,
      });
    });

    it('narrows the assignments to the given sections (coordinator grant)', async () => {
      mockPrismaService.club_role_assignments.findMany.mockResolvedValue([]);

      await service.getClubLeadership(CLUB_ID, [7]);

      expect(
        mockPrismaService.club_role_assignments.findMany,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            club_sections: { main_club_id: CLUB_ID },
            club_section_id: { in: [7] },
          }),
        }),
      );
    });

    it('passes status="active" and ecclesiastical_year_id in the where clause', async () => {
      mockPrismaService.club_role_assignments.findMany.mockResolvedValue([]);

      await service.getClubLeadership(CLUB_ID);

      expect(
        mockPrismaService.club_role_assignments.findMany,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            active: true,
            status: 'active',
            ecclesiastical_year_id: YEAR_ID,
            club_sections: { main_club_id: CLUB_ID },
          }),
        }),
      );
    });

    it('returns only the active director, not the designated one', async () => {
      // findMany returns only rows that match the DB filter; in the real DB
      // designated rows are filtered out. We assert the WHERE, then also
      // verify shape with an active-only mock return.
      mockPrismaService.club_role_assignments.findMany.mockResolvedValue([
        activeDirectorRow,
      ]);

      const result = await service.getClubLeadership(CLUB_ID);

      expect(result.data.director).not.toBeNull();
      expect(result.data.director?.user_id).toBe('u1');
      expect(result.data.director?.name).toBe('John');
    });

    it('does NOT include designated-shaped rows (status assertion)', async () => {
      // Simulate a buggy DB returning a designated row (regression guard).
      // The query WHERE ensures this never comes back from the real DB, but
      // the test also confirms that if somehow it did, the where filter would
      // have stopped it. We verify the WHERE explicitly.
      mockPrismaService.club_role_assignments.findMany.mockResolvedValue([
        designatedDirectorRow,
      ]);

      // Regardless of what findMany returns, the call MUST have the status filter.
      await service.getClubLeadership(CLUB_ID);

      expect(
        mockPrismaService.club_role_assignments.findMany,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            status: 'active',
          }),
        }),
      );
    });

    it('returns empty leadership when getCurrentYear throws CLASS_ACTIVE_YEAR_NOT_FOUND', async () => {
      mockEcclesiasticalYearService.getCurrentYear.mockRejectedValue(
        new AppNotFoundException(ErrorCode.CLASS_ACTIVE_YEAR_NOT_FOUND),
      );

      const result = await service.getClubLeadership(CLUB_ID);

      expect(result.status).toBe('ok');
      expect(result.data.director).toBeNull();
      expect(result.data.deputies).toEqual([]);
      expect(result.data.secretaries).toEqual([]);
      expect(result.data.others).toEqual([]);
      // findMany must NOT have been called
      expect(
        mockPrismaService.club_role_assignments.findMany,
      ).not.toHaveBeenCalled();
    });

    it('groups deputies and secretaries correctly', async () => {
      const deputyRow = {
        ...activeDirectorRow,
        assignment_id: 3,
        user_id: 'u3',
        roles: { role_name: 'deputy-director', role_category: 'CLUB' },
        users: { ...activeDirectorRow.users, user_id: 'u3', name: 'Deputy' },
      };
      const secretaryRow = {
        ...activeDirectorRow,
        assignment_id: 4,
        user_id: 'u4',
        roles: { role_name: 'secretary', role_category: 'CLUB' },
        users: { ...activeDirectorRow.users, user_id: 'u4', name: 'Secretary' },
      };

      mockPrismaService.club_role_assignments.findMany.mockResolvedValue([
        activeDirectorRow,
        deputyRow,
        secretaryRow,
      ]);

      const result = await service.getClubLeadership(CLUB_ID);

      expect(result.data.director?.user_id).toBe('u1');
      expect(result.data.deputies).toHaveLength(1);
      expect(result.data.deputies[0].user_id).toBe('u3');
      expect(result.data.secretaries).toHaveLength(1);
      expect(result.data.secretaries[0].user_id).toBe('u4');
    });
  });
  describe('role eligibility enforcement (hard-fail)', () => {
    const violations = [
      ErrorCode.CLUB_ROLE_GUIDE_MAJOR_REQUIRED,
      ErrorCode.CLUB_ROLE_MEMBER_REQUIRES_GUIDE_MAJOR_SECTION,
    ];
    const reject = (code: ErrorCode) =>
      mockRoleEligibility.assertAssignment.mockRejectedValueOnce(
        new AppForbiddenException(code),
      );

    describe('assignRole', () => {
      beforeEach(() => {
        mockPrismaService.role_slot_limits.findUnique.mockResolvedValue(null);
        mockPrismaService.club_role_assignments.count.mockResolvedValue(0);
        mockPrismaService.roles.findFirst.mockResolvedValue({
          role_id: 'role-1',
        });
        mockPrismaService.roles.findUnique.mockResolvedValue({
          role_name: 'member',
        });
        mockPrismaService.roles.findMany.mockResolvedValue([]);
        mockPrismaService.club_role_assignments.create.mockResolvedValue(
          auditRow({
            assignment_id: 'assignment-1',
            users: { name: 'Ada', paternal_last_name: 'Lovelace' },
            roles: { role_name: 'member' },
          }),
        );
      });
      const dto = {
        user_id: 'user-1',
        role_id: 'role-1',
        club_section_id: 7,
        ecclesiastical_year_id: 2026,
      };

      it('asserts inside the tx and creates when allowed', async () => {
        await service.assignRole(dto, ACTOR_USER_ID);
        expect(mockRoleEligibility.assertAssignment).toHaveBeenCalledWith({
          userId: 'user-1',
          roleName: 'member',
          clubSectionId: 7,
          db: mockPrismaService,
        });
        expect(
          mockPrismaService.club_role_assignments.create,
        ).toHaveBeenCalled();
      });

      it.each(violations)('throws %s and creates no row', async (code) => {
        reject(code);
        await expect(
          service.assignRole(dto, ACTOR_USER_ID),
        ).rejects.toMatchObject({ code });
        expect(
          mockPrismaService.club_role_assignments.create,
        ).not.toHaveBeenCalled();
      });
    });

    describe('assignRole service-role rules (D1 membership, D4 duplicates)', () => {
      const dto = {
        user_id: 'user-1',
        role_id: 'role-counselor',
        club_section_id: 7,
        ecclesiastical_year_id: 2026,
      };
      const gmMemberRow = [
        { user_id: 'user-1', ecclesiastical_year_id: 2026, status: 'active' },
      ];
      beforeEach(() => {
        mockEcclesiasticalYearService.getCurrentYear.mockResolvedValue({
          year_id: 2026,
        });
        mockPrismaService.role_slot_limits.findUnique.mockResolvedValue(null);
        mockPrismaService.roles.findFirst.mockResolvedValue({
          role_id: 'role-counselor',
        });
        mockPrismaService.roles.findUnique.mockResolvedValue({
          role_name: 'counselor',
        });
        mockPrismaService.roles.findMany.mockResolvedValue([]);
        // One section row serves the audit context and the rules helper.
        mockPrismaService.club_sections.findUnique.mockResolvedValue({
          clubs: {
            club_id: 10,
            local_field_id: 1,
            local_fields: {
              local_field_id: 1,
              timezone: 'America/Mexico_City',
            },
          },
          main_club_id: 10,
          club_types: { name: 'Conquistadores' },
        });
        mockPrismaService.club_sections.findMany.mockResolvedValue([
          { club_section_id: 90, club_types: { name: 'Guías Mayores' } },
        ]);
        mockPrismaService.club_role_assignments.count.mockResolvedValue(0);
        mockPrismaService.club_role_assignments.findMany.mockResolvedValue(
          gmMemberRow,
        );
        mockPrismaService.club_role_assignments.create.mockResolvedValue(
          auditRow({
            assignment_id: 'assignment-1',
            roles: { role_name: 'counselor' },
          }),
        );
      });

      it('D1: rejects a service role in AV/CQ without a GM member row this year', async () => {
        mockPrismaService.club_role_assignments.findMany.mockResolvedValue([]);
        await expect(
          service.assignRole(dto, ACTOR_USER_ID),
        ).rejects.toMatchObject({
          code: ErrorCode.CLUB_ROLE_GM_MEMBERSHIP_REQUIRED,
        });
        expect(
          mockPrismaService.club_role_assignments.create,
        ).not.toHaveBeenCalled();
      });

      it('D4: rejects a second counselor row for the same person and section', async () => {
        mockPrismaService.club_role_assignments.count.mockResolvedValue(1);
        await expect(
          service.assignRole(dto, ACTOR_USER_ID),
        ).rejects.toMatchObject({ code: ErrorCode.CLUB_ROLE_ALREADY_HELD });
        expect(
          mockPrismaService.club_role_assignments.create,
        ).not.toHaveBeenCalled();
      });

      it('creates the role for an enrolled GM who holds nothing in the section', async () => {
        await service.assignRole(dto, ACTOR_USER_ID);
        expect(
          mockPrismaService.club_role_assignments.create,
        ).toHaveBeenCalledTimes(1);
      });
    });

    describe('role requirement (D5) and PATCH service-role rules (D1/D4)', () => {
      const dto = {
        user_id: 'user-1',
        role_id: 'role-counselor',
        club_section_id: 7,
        ecclesiastical_year_id: 2026,
      };
      const gmMemberRow = [
        { user_id: 'user-1', ecclesiastical_year_id: 2026, status: 'active' },
      ];
      const existingMember = {
        assignment_id: 'assignment-1',
        user_id: 'user-1',
        role_id: 'role-member',
        club_section_id: 7,
        active: true,
        status: 'active',
        start_date: new Date('2027-01-01'),
        end_date: null,
        ecclesiastical_year_id: 2026,
      };
      beforeEach(() => {
        mockEcclesiasticalYearService.getCurrentYear.mockResolvedValue({
          year_id: 2026,
        });
        mockPrismaService.role_slot_limits.findUnique.mockResolvedValue(null);
        mockPrismaService.roles.findFirst.mockResolvedValue({
          role_id: 'role-counselor',
        });
        mockPrismaService.roles.findUnique.mockResolvedValue({
          role_name: 'counselor',
        });
        mockPrismaService.roles.findMany.mockResolvedValue([]);
        mockPrismaService.club_sections.findUnique.mockResolvedValue({
          clubs: {
            club_id: 10,
            local_field_id: 1,
            local_fields: {
              local_field_id: 1,
              timezone: 'America/Mexico_City',
            },
          },
          main_club_id: 10,
          club_types: { name: 'Conquistadores' },
        });
        mockPrismaService.club_sections.findMany.mockResolvedValue([
          { club_section_id: 90, club_types: { name: 'Guías Mayores' } },
        ]);
        mockPrismaService.club_role_assignments.count.mockResolvedValue(0);
        mockPrismaService.club_role_assignments.findMany.mockResolvedValue(
          gmMemberRow,
        );
        mockPrismaService.club_role_assignments.create.mockResolvedValue(
          auditRow({
            assignment_id: 'assignment-1',
            roles: { role_name: 'counselor' },
          }),
        );
        mockPrismaService.club_role_assignments.findUnique.mockResolvedValue(
          auditRow(existingMember),
        );
        mockPrismaService.club_role_assignments.update.mockResolvedValue(
          auditRow({
            assignment_id: 'assignment-1',
            user_id: 'user-1',
            club_section_id: 7,
          }),
        );
      });

      it('POST answers 409 CLUB_ROLE_REQUIREMENT_MISSING when the requirement is enforced and unmet', async () => {
        mockRoleRequirements.assertMet.mockRejectedValue(
          new AppConflictException(ErrorCode.CLUB_ROLE_REQUIREMENT_MISSING),
        );
        await expect(
          service.assignRole(dto, ACTOR_USER_ID),
        ).rejects.toMatchObject({
          code: ErrorCode.CLUB_ROLE_REQUIREMENT_MISSING,
          status: 409,
        });
        expect(mockRoleRequirements.assertMet).toHaveBeenCalledWith(
          mockPrismaService,
          expect.objectContaining({
            userId: 'user-1',
            roleName: 'counselor',
            clubSectionId: 7,
          }),
        );
        expect(
          mockPrismaService.club_role_assignments.create,
        ).not.toHaveBeenCalled();
      });

      it('POST still creates the role when the requirement check passes (INFO / WARN / met)', async () => {
        await service.assignRole(dto, ACTOR_USER_ID);
        expect(mockRoleRequirements.assertMet).toHaveBeenCalledTimes(1);
        expect(
          mockPrismaService.club_role_assignments.create,
        ).toHaveBeenCalledTimes(1);
      });

      it('PATCH D1: a role change to a service role needs a GM member row this year', async () => {
        mockPrismaService.club_role_assignments.findMany.mockResolvedValue([]);
        await expect(
          service.updateRoleAssignment(
            'assignment-1',
            { role_id: 'role-counselor' },
            ACTOR_USER_ID,
          ),
        ).rejects.toMatchObject({
          code: ErrorCode.CLUB_ROLE_GM_MEMBERSHIP_REQUIRED,
        });
        expect(
          mockPrismaService.club_role_assignments.update,
        ).not.toHaveBeenCalled();
      });

      it('PATCH D4: a role change cannot duplicate another service role, excluding the edited row', async () => {
        mockPrismaService.club_role_assignments.count.mockResolvedValue(1);
        await expect(
          service.updateRoleAssignment(
            'assignment-1',
            { role_id: 'role-counselor' },
            ACTOR_USER_ID,
          ),
        ).rejects.toMatchObject({ code: ErrorCode.CLUB_ROLE_ALREADY_HELD });
        expect(
          mockPrismaService.club_role_assignments.count,
        ).toHaveBeenCalledWith({
          where: expect.objectContaining({
            assignment_id: { not: 'assignment-1' },
          }),
        });
        expect(
          mockPrismaService.club_role_assignments.update,
        ).not.toHaveBeenCalled();
      });

      it('PATCH D4: reactivating an ended service-role row is checked too', async () => {
        mockPrismaService.club_role_assignments.findUnique.mockResolvedValue(
          auditRow({
            ...existingMember,
            role_id: 'role-counselor',
            active: false,
            status: 'inactive',
          }),
        );
        mockPrismaService.club_role_assignments.count.mockResolvedValue(1);
        await expect(
          service.updateRoleAssignment(
            'assignment-1',
            { status: 'active' },
            ACTOR_USER_ID,
          ),
        ).rejects.toMatchObject({ code: ErrorCode.CLUB_ROLE_ALREADY_HELD });
      });

      it('PATCH requirement: a role change to a role with an enforced unmet requirement is 409', async () => {
        mockRoleRequirements.assertMet.mockRejectedValue(
          new AppConflictException(ErrorCode.CLUB_ROLE_REQUIREMENT_MISSING),
        );
        await expect(
          service.updateRoleAssignment(
            'assignment-1',
            { role_id: 'role-counselor' },
            ACTOR_USER_ID,
          ),
        ).rejects.toMatchObject({
          code: ErrorCode.CLUB_ROLE_REQUIREMENT_MISSING,
        });
        expect(
          mockPrismaService.club_role_assignments.update,
        ).not.toHaveBeenCalled();
      });

      it('PATCH passes a valid role change and checks the requirement', async () => {
        await service.updateRoleAssignment(
          'assignment-1',
          { role_id: 'role-counselor' },
          ACTOR_USER_ID,
        );
        expect(mockRoleRequirements.assertMet).toHaveBeenCalledWith(
          mockPrismaService,
          expect.objectContaining({
            userId: 'user-1',
            roleName: 'counselor',
            clubSectionId: 7,
          }),
        );
        expect(
          mockPrismaService.club_role_assignments.update,
        ).toHaveBeenCalledTimes(1);
      });

      it('PATCH of unrelated fields (dates) skips D1/D4 and the requirement', async () => {
        mockPrismaService.club_role_assignments.findMany.mockResolvedValue([]);
        mockPrismaService.club_role_assignments.count.mockResolvedValue(1);
        mockRoleRequirements.assertMet.mockRejectedValue(
          new AppConflictException(ErrorCode.CLUB_ROLE_REQUIREMENT_MISSING),
        );
        await service.updateRoleAssignment(
          'assignment-1',
          { end_date: new Date('2027-06-01') },
          ACTOR_USER_ID,
        );
        expect(mockRoleRequirements.assertMet).not.toHaveBeenCalled();
      });
    });

    describe('updateRoleAssignment', () => {
      const existing = {
        assignment_id: 'assignment-1',
        user_id: 'user-1',
        role_id: 'role-member',
        club_section_id: 7,
        active: true,
        status: 'active',
        start_date: new Date('2027-01-01'),
        end_date: null,
        ecclesiastical_year_id: 2026,
      };
      beforeEach(() => {
        mockPrismaService.club_role_assignments.findUnique.mockResolvedValue(
          auditRow(existing),
        );
        mockPrismaService.club_role_assignments.update.mockResolvedValue(
          auditRow({
            assignment_id: 'assignment-1',
            user_id: 'user-1',
            club_section_id: 7,
          }),
        );
        mockEcclesiasticalYearService.getCurrentYear.mockResolvedValue({
          year_id: 2026,
        });
        mockPrismaService.club_role_assignments.count.mockResolvedValue(0);
        // Not an AV/CQ section: D1 does not apply to these eligibility tests.
        mockPrismaService.club_sections.findUnique.mockResolvedValue({
          clubs: {
            club_id: 10,
            local_field_id: 1,
            local_fields: {
              local_field_id: 1,
              timezone: 'America/Mexico_City',
            },
          },
          main_club_id: 10,
          club_types: { name: 'Guías Mayores' },
        });
        mockPrismaService.club_role_assignments.findMany.mockResolvedValue([]);
        mockPrismaService.role_slot_limits.findUnique.mockResolvedValue(null);
        mockPrismaService.roles.findFirst.mockResolvedValue({
          role_id: 'role-secretary',
        });
        mockPrismaService.roles.findUnique.mockResolvedValue({
          role_name: 'secretary',
        });
        mockPrismaService.roles.findMany.mockResolvedValue([]);
      });

      it('asserts when the role changes', async () => {
        await service.updateRoleAssignment(
          'assignment-1',
          {
            role_id: 'role-secretary',
          },
          ACTOR_USER_ID,
        );
        expect(mockRoleEligibility.assertAssignment).toHaveBeenCalledWith({
          userId: 'user-1',
          roleName: 'secretary',
          clubSectionId: 7,
          db: mockPrismaService,
        });
      });

      it.each(violations)(
        'throws %s on role change and does not update',
        async (code) => {
          reject(code);
          await expect(
            service.updateRoleAssignment(
              'assignment-1',
              {
                role_id: 'role-secretary',
              },
              ACTOR_USER_ID,
            ),
          ).rejects.toMatchObject({ code });
          expect(
            mockPrismaService.club_role_assignments.update,
          ).not.toHaveBeenCalled();
        },
      );

      it('asserts when reactivating a non-active assignment', async () => {
        mockPrismaService.club_role_assignments.findUnique.mockResolvedValue(
          auditRow({
            ...existing,
            active: false,
            status: 'inactive',
          }),
        );
        await service.updateRoleAssignment(
          'assignment-1',
          {
            status: 'active',
          },
          ACTOR_USER_ID,
        );
        expect(mockRoleEligibility.assertAssignment).toHaveBeenCalledTimes(1);
      });

      it('never checks unrelated edits or ending (legacy violators)', async () => {
        reject(ErrorCode.CLUB_ROLE_GUIDE_MAJOR_REQUIRED);
        await service.updateRoleAssignment(
          'assignment-1',
          {
            end_date: new Date('2027-06-01'),
          },
          ACTOR_USER_ID,
        );
        await service.updateRoleAssignment(
          'assignment-1',
          {
            status: 'ended',
          },
          ACTOR_USER_ID,
        );
        expect(mockRoleEligibility.assertAssignment).not.toHaveBeenCalled();
      });
    });

    describe('director paths', () => {
      const actorUserId = '00000000-0000-0000-0000-000000000001';
      const directorRoleId = '00000000-0000-0000-0000-000000000006';
      beforeEach(() => {
        mockEcclesiasticalYearService.getCurrentYear.mockResolvedValue({
          year_id: 2026,
          start_date: new Date('2026-01-01'),
          end_date: new Date('2026-12-31'),
          active: true,
        });
        mockAuthorizationContextService.hasAnyGlobalRole.mockResolvedValue(
          true,
        );
        mockAuthorizationContextService.canManageClub.mockResolvedValue(true);
        mockPrismaService.club_sections.findUnique.mockResolvedValue({
          main_club_id: 99,
        });
        mockPrismaService.roles.findFirst.mockResolvedValue({
          role_id: directorRoleId,
        });
      });

      it.each(violations)(
        'assignInitialSectionDirector throws %s and creates nothing',
        async (code) => {
          const tx = {
            club_role_assignments: {
              count: jest.fn().mockResolvedValue(0),
              create: jest.fn(),
            },
          };
          mockPrismaService.$transaction = jest.fn((cb) => cb(tx));
          reject(code);
          await expect(
            service.assignInitialSectionDirector(7, actorUserId, {
              user_id: 'user-2',
              ecclesiastical_year_id: 2026,
            }),
          ).rejects.toMatchObject({ code });
          expect(mockRoleEligibility.assertAssignment).toHaveBeenCalledWith(
            expect.objectContaining({
              userId: 'user-2',
              roleName: 'director',
              clubSectionId: 7,
              db: tx,
            }),
          );
          expect(tx.club_role_assignments.create).not.toHaveBeenCalled();
        },
      );

      it.each(violations)(
        'succeedSectionDirector throws %s and neither ends nor creates',
        async (code) => {
          const tx = {
            club_role_assignments: {
              findUnique: jest.fn().mockResolvedValue({
                assignment_id: 'cur',
                user_id: 'old',
                club_section_id: 7,
                role_id: directorRoleId,
                active: true,
                status: 'active',
                ecclesiastical_year_id: 2026,
                roles: { role_name: 'director' },
              }),
              count: jest.fn().mockResolvedValue(0),
              update: jest.fn(),
              create: jest.fn(),
            },
          };
          mockPrismaService.$transaction = jest.fn((cb) => cb(tx));
          reject(code);
          await expect(
            service.succeedSectionDirector(7, actorUserId, {
              current_assignment_id: 'cur',
              successor_user_id: 'successor',
              ecclesiastical_year_id: 2026,
            }),
          ).rejects.toMatchObject({ code });
          expect(tx.club_role_assignments.update).not.toHaveBeenCalled();
          expect(tx.club_role_assignments.create).not.toHaveBeenCalled();
        },
      );
    });
  });

  /**
   * family-profiles C1/C2: a dependent (minor without an account) can only get
   * an ACTIVE club role once a guardian's consent is verified. Every write that
   * activates an assignment runs the gate in its own transaction.
   */
  describe('consent gate on activation (family-profiles)', () => {
    const dependentId = '20a9a762-a4fa-49dd-93a6-3851e27f8b69';
    const directorRoleId = '00000000-0000-0000-0000-000000000006';
    const actorUserId = '00000000-0000-0000-0000-000000000001';

    /** Gate models of a transaction client for one user. */
    const gateModels = (
      consent: 'adult' | 'unverified' | 'verified',
    ): {
      users: { findUnique: jest.Mock };
      guardianships: { findFirst: jest.Mock };
      $executeRaw: jest.Mock;
      users_pr: { updateMany: jest.Mock };
    } => ({
      users_pr: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
      users: {
        findUnique: jest
          .fn()
          .mockResolvedValue(
            consent === 'adult'
              ? gateAdultUser(dependentId)
              : gateDependentUser(dependentId),
          ),
      },
      guardianships: {
        findFirst: jest
          .fn()
          .mockResolvedValue(
            consent === 'verified' ? { guardianship_id: 'g-1' } : null,
          ),
      },
      $executeRaw: jest.fn().mockResolvedValue(1),
    });

    const useGateOnRootClient = (
      consent: 'adult' | 'unverified' | 'verified',
    ) => {
      const models = gateModels(consent);
      mockPrismaService.users.findUnique.mockImplementation(
        models.users.findUnique,
      );
      mockPrismaService.guardianships.findFirst.mockImplementation(
        models.guardianships.findFirst,
      );
      mockPrismaService.$executeRaw.mockImplementation(models.$executeRaw);
      mockPrismaService.$transaction = jest.fn(
        (callback: (tx: typeof mockPrismaService) => unknown) =>
          callback(mockPrismaService),
      );
    };

    afterEach(() => {
      mockPrismaService.users.findUnique.mockReset();
      mockPrismaService.guardianships.findFirst.mockReset();
      mockPrismaService.$executeRaw.mockReset();
    });

    describe('assignRole (POST /clubs/:clubId/sections/:sectionId/roles)', () => {
      const dto = {
        user_id: dependentId,
        role_id: 'role-member',
        club_section_id: 7,
        ecclesiastical_year_id: 2026,
      };
      beforeEach(() => {
        mockPrismaService.role_slot_limits.findUnique.mockResolvedValue(null);
        mockPrismaService.club_role_assignments.count.mockResolvedValue(0);
        mockPrismaService.roles.findFirst.mockResolvedValue({
          role_id: 'role-member',
        });
        mockPrismaService.roles.findUnique.mockResolvedValue({
          role_name: 'member',
        });
        mockPrismaService.roles.findMany.mockResolvedValue([]);
        mockPrismaService.club_role_assignments.create.mockResolvedValue(
          auditRow({
            assignment_id: 'assignment-1',
            users: { name: 'Ana', paternal_last_name: 'Pérez' },
            roles: { role_name: 'member' },
          }),
        );
      });

      it('rejects an unverified dependent with 409 MR_CONSENT_NOT_VERIFIED and writes nothing', async () => {
        useGateOnRootClient('unverified');

        await expect(
          service.assignRole(dto, ACTOR_USER_ID),
        ).rejects.toMatchObject({
          code: ErrorCode.MR_CONSENT_NOT_VERIFIED,
          status: 409,
        });
        expect(
          mockPrismaService.club_role_assignments.create,
        ).not.toHaveBeenCalled();
      });

      it('rejects an unverified self-registered 16-year-old (no dependent profile) with 409 and writes nothing (FP3-02)', async () => {
        useGateOnRootClient('unverified');
        mockPrismaService.users.findUnique.mockResolvedValue(
          gateTeenUser(dependentId, 16),
        );

        await expect(
          service.assignRole(dto, ACTOR_USER_ID),
        ).rejects.toMatchObject({
          code: ErrorCode.MR_CONSENT_NOT_VERIFIED,
          status: 409,
        });
        expect(
          mockPrismaService.club_role_assignments.create,
        ).not.toHaveBeenCalled();
      });

      it('serializes with verify/revoke (per-dependent lock) and assigns a verified dependent', async () => {
        useGateOnRootClient('verified');

        await service.assignRole(dto, ACTOR_USER_ID);

        expect(mockPrismaService.$executeRaw).toHaveBeenCalledTimes(1);
        expect(
          mockPrismaService.club_role_assignments.create,
        ).toHaveBeenCalled();
      });

      it('assigns an adult without any consent lookup', async () => {
        useGateOnRootClient('adult');

        await service.assignRole({ ...dto, user_id: 'adult-1' }, ACTOR_USER_ID);

        expect(
          mockPrismaService.guardianships.findFirst,
        ).not.toHaveBeenCalled();
        expect(mockPrismaService.$executeRaw).not.toHaveBeenCalled();
        expect(
          mockPrismaService.club_role_assignments.create,
        ).toHaveBeenCalled();
      });
    });

    describe('updateRoleAssignment (PATCH /club-roles/:assignmentId)', () => {
      const pendingRequest = {
        assignment_id: 'request-1',
        user_id: dependentId,
        role_id: 'role-member',
        club_section_id: 7,
        active: true,
        status: 'pending',
        start_date: new Date('2026-03-01'),
        end_date: null,
        ecclesiastical_year_id: 2026,
      };
      beforeEach(() => {
        mockPrismaService.club_role_assignments.findUnique.mockResolvedValue(
          auditRow(pendingRequest),
        );
        mockPrismaService.club_role_assignments.findMany.mockResolvedValue([]);
        mockPrismaService.club_role_assignments.update.mockResolvedValue(
          auditRow({
            assignment_id: 'request-1',
            user_id: dependentId,
            club_section_id: 7,
          }),
        );
        mockPrismaService.role_slot_limits.findUnique.mockResolvedValue(null);
        mockPrismaService.roles.findUnique.mockResolvedValue({
          role_name: 'member',
        });
        mockPrismaService.roles.findMany.mockResolvedValue([]);
      });

      it('rejects flipping an unverified dependent request to active with 409 and does not update', async () => {
        useGateOnRootClient('unverified');

        await expect(
          service.updateRoleAssignment(
            'request-1',
            { status: 'active' },
            ACTOR_USER_ID,
          ),
        ).rejects.toMatchObject({
          code: ErrorCode.MR_CONSENT_NOT_VERIFIED,
          status: 409,
        });
        expect(
          mockPrismaService.club_role_assignments.update,
        ).not.toHaveBeenCalled();
      });

      it('activates a verified dependent after taking the per-dependent lock', async () => {
        useGateOnRootClient('verified');

        await service.updateRoleAssignment(
          'request-1',
          { status: 'active' },
          ACTOR_USER_ID,
        );

        expect(mockPrismaService.$executeRaw).toHaveBeenCalledTimes(1);
        expect(
          mockPrismaService.club_role_assignments.update,
        ).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({ status: 'active' }),
          }),
        );
      });

      it('activates an adult without any consent lookup', async () => {
        useGateOnRootClient('adult');

        await service.updateRoleAssignment(
          'request-1',
          { status: 'active' },
          ACTOR_USER_ID,
        );

        expect(
          mockPrismaService.guardianships.findFirst,
        ).not.toHaveBeenCalled();
        expect(
          mockPrismaService.club_role_assignments.update,
        ).toHaveBeenCalled();
      });

      it('gates a PATCH carrying status active even when the pre-read says the row is already active (S-N2: the row may have gone back to pending since)', async () => {
        useGateOnRootClient('unverified');
        mockPrismaService.club_role_assignments.findUnique.mockResolvedValue(
          auditRow({
            ...pendingRequest,
            status: 'active',
          }),
        );

        await expect(
          service.updateRoleAssignment(
            'request-1',
            { status: 'active' },
            ACTOR_USER_ID,
          ),
        ).rejects.toMatchObject({
          code: ErrorCode.MR_CONSENT_NOT_VERIFIED,
          status: 409,
        });
        expect(
          mockPrismaService.club_role_assignments.update,
        ).not.toHaveBeenCalled();
      });

      it('never gates a write that does not activate (ending a dependent role)', async () => {
        useGateOnRootClient('unverified');
        mockPrismaService.club_role_assignments.findUnique.mockResolvedValue(
          auditRow({
            ...pendingRequest,
            status: 'active',
          }),
        );

        await service.updateRoleAssignment(
          'request-1',
          { status: 'ended' },
          ACTOR_USER_ID,
        );

        expect(mockPrismaService.users.findUnique).not.toHaveBeenCalled();
        expect(
          mockPrismaService.club_role_assignments.update,
        ).toHaveBeenCalled();
      });
    });

    describe('director paths', () => {
      beforeEach(() => {
        mockEcclesiasticalYearService.getCurrentYear.mockResolvedValue({
          year_id: 2026,
          start_date: new Date('2026-01-01'),
          end_date: new Date('2026-12-31'),
          active: true,
        });
        mockAuthorizationContextService.hasAnyGlobalRole.mockResolvedValue(
          true,
        );
        mockAuthorizationContextService.canManageClub.mockResolvedValue(true);
        mockPrismaService.club_sections.findUnique.mockResolvedValue({
          main_club_id: 99,
        });
        mockPrismaService.roles.findFirst.mockResolvedValue({
          role_id: directorRoleId,
        });
      });

      const initialTx = (consent: 'adult' | 'unverified' | 'verified') => {
        const tx = {
          ...gateModels(consent),
          club_role_assignments: {
            count: jest.fn().mockResolvedValue(0),
            create: jest.fn().mockResolvedValue(
              auditRow({
                assignment_id: 'new-director',
                user_id: dependentId,
              }),
            ),
          },
        };
        mockPrismaService.$transaction = jest.fn((cb) => cb(tx));
        return tx;
      };

      const successionTx = (consent: 'adult' | 'unverified' | 'verified') => {
        const tx = {
          ...gateModels(consent),
          club_role_assignments: {
            findUnique: jest.fn().mockResolvedValue({
              assignment_id: 'cur',
              user_id: 'old',
              club_section_id: 7,
              role_id: directorRoleId,
              active: true,
              status: 'active',
              ecclesiastical_year_id: 2026,
              start_date: new Date('2026-01-01T00:00:00.000Z'),
              end_date: null,
              expires_at: null,
              roles: { role_name: 'director' },
            }),
            count: jest.fn().mockResolvedValue(0),
            update: jest.fn().mockResolvedValue({
              assignment_id: 'cur',
              user_id: 'old',
              club_section_id: 7,
            }),
            create: jest.fn().mockResolvedValue({
              assignment_id: 'new',
              user_id: dependentId,
              club_section_id: 7,
              active: true,
              status: 'active',
              start_date: new Date('2026-10-01T00:00:00.000Z'),
              end_date: null,
              expires_at: null,
              ecclesiastical_year_id: 2026,
              roles: { role_name: 'director' },
            }),
          },
        };
        mockPrismaService.$transaction = jest.fn((cb) => cb(tx));
        return tx;
      };

      it('assignInitialSectionDirector rejects an unverified dependent with 409 and creates nothing', async () => {
        const tx = initialTx('unverified');

        await expect(
          service.assignInitialSectionDirector(7, actorUserId, {
            user_id: dependentId,
            ecclesiastical_year_id: 2026,
          }),
        ).rejects.toMatchObject({ code: ErrorCode.MR_CONSENT_NOT_VERIFIED });
        expect(tx.club_role_assignments.create).not.toHaveBeenCalled();
      });

      it('assignInitialSectionDirector creates for a verified dependent and an adult', async () => {
        for (const consent of ['verified', 'adult'] as const) {
          const tx = initialTx(consent);
          await service.assignInitialSectionDirector(7, actorUserId, {
            user_id: dependentId,
            ecclesiastical_year_id: 2026,
          });
          expect(tx.club_role_assignments.create).toHaveBeenCalledTimes(1);
        }
      });

      it('succeedSectionDirector rejects an unverified dependent successor with 409 and neither ends nor creates', async () => {
        const tx = successionTx('unverified');

        await expect(
          service.succeedSectionDirector(7, actorUserId, {
            current_assignment_id: 'cur',
            successor_user_id: dependentId,
            ecclesiastical_year_id: 2026,
          }),
        ).rejects.toMatchObject({ code: ErrorCode.MR_CONSENT_NOT_VERIFIED });
        expect(tx.club_role_assignments.update).not.toHaveBeenCalled();
        expect(tx.club_role_assignments.create).not.toHaveBeenCalled();
      });

      it('succeedSectionDirector hands over to a verified dependent and an adult', async () => {
        for (const consent of ['verified', 'adult'] as const) {
          const tx = successionTx(consent);
          await service.succeedSectionDirector(7, actorUserId, {
            current_assignment_id: 'cur',
            successor_user_id: dependentId,
            ecclesiastical_year_id: 2026,
          });
          expect(tx.club_role_assignments.create).toHaveBeenCalledTimes(1);
        }
      });
    });
  });

  describe('coordinator scope cache invalidation', () => {
    beforeEach(() => {
      mockScopeCache.invalidateAll.mockReset();
      mockPrismaService.clubs.findUnique.mockResolvedValue({
        club_id: 10,
        name: 'Club Norte',
        active: false,
      });
      mockPrismaService.clubs.create.mockResolvedValue({
        club_id: 1,
        name: 'Nuevo Club',
      });
      mockPrismaService.clubs.update.mockResolvedValue({ club_id: 10 });
      mockPrismaService.club_types.findMany.mockResolvedValue([
        { club_type_id: 1, name: 'Aventureros' },
      ]);
      mockPrismaService.club_types.findUnique.mockResolvedValue({
        club_type_id: 1,
        name: 'Aventureros',
        active: true,
      });
      mockPrismaService.districts.findUnique.mockResolvedValue({
        local_field_id: 1,
      });
      mockPrismaService.churches.findUnique.mockResolvedValue({
        districlub_type_id: 1,
      });
      mockPrismaService.club_sections.createMany.mockResolvedValue({
        count: 1,
      });
      mockPrismaService.club_sections.findFirst.mockResolvedValue(null);
      mockPrismaService.club_sections.findUnique.mockResolvedValue(null);
      mockPrismaService.club_sections.create.mockResolvedValue({
        club_section_id: 7,
        club_types: { name: 'Aventureros' },
      });
      mockPrismaService.club_sections.update.mockResolvedValue({
        club_section_id: 7,
        club_types: { name: 'Aventureros' },
      });
    });

    const writes: Array<[string, () => jest.Mock, () => Promise<unknown>]> = [
      [
        'create',
        () => mockPrismaService.clubs.create,
        () =>
          service.create({
            name: 'Nuevo Club',
            local_field_id: 1,
            districlub_type_id: 1,
            church_id: 1,
            enabled_club_type_ids: [1],
          }),
      ],
      [
        'update',
        () => mockPrismaService.clubs.update,
        () => service.update(10, { name: 'Otro' }),
      ],
      [
        'remove',
        () => mockPrismaService.clubs.update,
        () => service.remove(10),
      ],
      [
        'reactivate',
        () => mockPrismaService.clubs.update,
        () => service.reactivate(10),
      ],
      [
        'createSection',
        () => mockPrismaService.club_sections.create,
        () => service.createSection(10, { club_type_id: 1 }),
      ],
      [
        'updateSection',
        () => mockPrismaService.club_sections.update,
        () => service.updateSection(7, { meeting_day: [] }),
      ],
    ];

    it.each(writes)(
      '%s invalidates once after the write',
      async (_name, write, call) => {
        await call();

        expect(write()).toHaveBeenCalled();
        expect(mockScopeCache.invalidateAll).toHaveBeenCalledTimes(1);
      },
    );

    it.each(writes)(
      '%s does not invalidate when the write fails',
      async (_name, write, call) => {
        write().mockRejectedValueOnce(new Error('write failed'));

        await expect(call()).rejects.toThrow('write failed');
        expect(mockScopeCache.invalidateAll).not.toHaveBeenCalled();
      },
    );
  });
});
