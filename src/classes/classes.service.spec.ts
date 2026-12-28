import { GuardianNotificationsService } from '../guardianships/guardian-notifications.service';
import { Test, TestingModule } from '@nestjs/testing';
import { ClassesService } from './classes.service';
import { PrismaService } from '../prisma/prisma.service';
import { FILE_STORAGE_SERVICE } from '../common/services/file-storage.service';
import { AchievementsService } from '../achievements/achievements.service';
import { TranslationService } from '../common/services/translation.service';
import { ErrorCode } from '../common/errors/error-codes';
import { EVIDENCE_URL_LIMITER } from './classes.service';
import { PaginationDto } from '../common/dto/pagination.dto';
import { CatalogCacheService } from '../catalogs/catalog-cache.service';
import { ClassProgressAccessService } from './class-progress-access.service';
import { ClassRequirementEligibilityService } from './class-requirement-eligibility.service';
import { ClassEnrollmentPolicyService } from './class-enrollment-policy.service';
import { AppForbiddenException } from '../common/errors/app.exception';
import { businessToday } from '../common/clock/business-today';

const mockGuardianNotifications = {
  onDependentEvidenceUploaded: jest.fn().mockResolvedValue(undefined),
};

describe('ClassesService', () => {
  let service: ClassesService;

  const createTransactionMock = () => ({
    $executeRaw: jest.fn().mockResolvedValue(0),
    investiture_authorization_people: {
      findFirst: (...args: unknown[]) =>
        mockPrismaService.investiture_authorization_people.findFirst(...args),
    },
    enrollments: { findUnique: jest.fn() },
    class_section_progress: mockPrismaService.class_section_progress,
    class_module_progress: {
      findFirst: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue({ module_progress_id: 1 }),
      update: jest.fn().mockResolvedValue({ module_progress_id: 1 }),
    },
    evidence_files: mockPrismaService.evidence_files,
  });

  let transactionMock: ReturnType<typeof createTransactionMock>;

  const mockPrismaService = {
    $transaction: jest.fn(),
    classes: {
      findMany: jest.fn(),
      count: jest.fn(),
      findUnique: jest.fn(),
      findFirst: jest.fn(),
    },
    ecclesiastical_years: { findFirst: jest.fn(), findUnique: jest.fn() },
    enrollments: { findMany: jest.fn(), findUnique: jest.fn() },
    certificate_bulk_import_items: {
      findMany: jest.fn().mockResolvedValue([]),
    },
    class_sections: {
      findFirst: jest.fn(),
      findMany: jest.fn(),
      groupBy: jest.fn(),
    },
    class_modules: { findMany: jest.fn() },
    class_honors: { findMany: jest.fn() },
    users_honors: { findMany: jest.fn() },
    class_prerequisites: { findMany: jest.fn() },
    class_section_progress: {
      findMany: jest.fn(),
      findFirst: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      groupBy: jest.fn(),
    },
    evidence_files: {
      create: jest.fn(),
      count: jest.fn(),
      findFirst: jest.fn(),
      update: jest.fn(),
    },
    club_types: {
      findMany: jest
        .fn()
        .mockResolvedValue([{ club_type_id: 1 }, { club_type_id: 2 }]),
    },
    investiture_authorization_people: {
      findFirst: jest.fn().mockResolvedValue(null),
    },
  };
  const mockClassProgressAccessService = {
    assertCanAccessProgress: jest.fn(),
  };
  const mockRequirementEligibilityService = {
    calculateForEnrollment: jest.fn(),
    calculateForEnrollmentRecords: jest.fn(),
  };
  const mockClassEnrollmentPolicyService = {
    assertOperationalYearWrite: jest.fn(),
    evaluate: jest.fn(),
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    mockPrismaService.certificate_bulk_import_items.findMany.mockResolvedValue(
      [],
    );
    mockPrismaService.class_sections.findMany.mockResolvedValue([]);
    mockClassProgressAccessService.assertCanAccessProgress.mockResolvedValue(
      undefined,
    );
    mockRequirementEligibilityService.calculateForEnrollment.mockResolvedValue(
      null,
    );
    mockRequirementEligibilityService.calculateForEnrollmentRecords.mockResolvedValue(
      new Map(),
    );
    mockClassEnrollmentPolicyService.assertOperationalYearWrite.mockResolvedValue(
      undefined,
    );
    mockClassEnrollmentPolicyService.evaluate.mockResolvedValue({ kind: 'ok' });
    mockPrismaService.investiture_authorization_people.findFirst.mockResolvedValue(
      null,
    );

    transactionMock = createTransactionMock();

    mockPrismaService.$transaction.mockImplementation(
      (
        callback: (
          tx: ReturnType<typeof createTransactionMock>,
        ) => Promise<unknown>,
      ) => callback(transactionMock),
    );

    mockPrismaService.classes.findUnique.mockResolvedValue({
      class_id: 7,
      name: 'Amigo',
      description: null,
      club_type_id: 1,
      advanced_enabled: false,
      available_from_year_id: null,
      available_until_year_id: null,
      min_duration_years: 1,
      max_duration_years: 1,
      class_modules: [
        {
          module_id: 11,
          name: 'Modulo 1',
          description: null,
          class_sections: [
            {
              section_id: 101,
              name: 'Seccion 1',
              description: null,
              requirement_track: 'BASIC',
              required_for_investiture: true,
              display_order: 0,
            },
            {
              section_id: 102,
              name: 'Seccion 2',
              description: null,
              requirement_track: 'BASIC',
              required_for_investiture: true,
              display_order: 1,
            },
          ],
        },
      ],
    });
    mockPrismaService.class_sections.findFirst.mockResolvedValue({
      section_id: 101,
      module_id: 11,
    });
    mockPrismaService.class_sections.groupBy.mockResolvedValue([]);
    mockPrismaService.class_modules.findMany.mockResolvedValue([]);
    mockPrismaService.class_section_progress.groupBy.mockResolvedValue([]);
    mockPrismaService.class_section_progress.findMany.mockReset();
    mockPrismaService.class_section_progress.findMany.mockResolvedValue([]);
    mockPrismaService.class_section_progress.findFirst.mockResolvedValue(null);
    mockPrismaService.class_section_progress.create.mockResolvedValue({
      section_progress_id: 123,
      enrollment_id: 901,
      section_id: 101,
      status: 'PENDING',
    });
    mockPrismaService.class_section_progress.update.mockResolvedValue({
      section_progress_id: 123,
      section_id: 101,
      status: 'SUBMITTED',
      submitted_at: new Date('2026-05-10T00:00:00.000Z'),
    });
    mockPrismaService.evidence_files.create.mockResolvedValue({
      evidence_file_id: 55,
      file_url: 'https://r2.example/class/123.pdf',
      file_name: 'Evidencia 01.pdf',
      file_type: 'document',
      uploaded_at: new Date('2026-05-10T00:00:00.000Z'),
      uploaded_by: null,
    });
    mockPrismaService.evidence_files.count.mockResolvedValue(0);

    const mockFileStorageService = {
      upload: jest.fn(),
      deleteMany: jest.fn(),
      extractKeyFromPublicUrl: jest.fn(),
      getSignedDownloadUrl: jest.fn(),
    };

    const mockTranslationService: Partial<TranslationService> = {
      getCurrentLocale: jest.fn().mockReturnValue('es'),
      translateMany: jest.fn().mockImplementation((records) => records),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ClassesService,
        { provide: PrismaService, useValue: mockPrismaService },
        { provide: FILE_STORAGE_SERVICE, useValue: mockFileStorageService },
        {
          provide: AchievementsService,
          useValue: {
            emitEvent: jest
              .fn()
              .mockResolvedValue({ eventLogId: 1, queued: true }),
          },
        },
        { provide: TranslationService, useValue: mockTranslationService },
        {
          provide: ClassProgressAccessService,
          useValue: mockClassProgressAccessService,
        },
        {
          provide: ClassRequirementEligibilityService,
          useValue: mockRequirementEligibilityService,
        },
        {
          provide: ClassEnrollmentPolicyService,
          useValue: mockClassEnrollmentPolicyService,
        },
        {
          provide: GuardianNotificationsService,
          useValue: mockGuardianNotifications,
        },
        {
          provide: CatalogCacheService,
          useValue: {
            getEpoch: jest.fn().mockResolvedValue(0),
            getOrSet: jest.fn((_key: string, loader: () => Promise<unknown>) =>
              loader(),
            ),
          },
        },
      ],
    }).compile();

    service = module.get<ClassesService>(ClassesService);
  });

  describe('class availability windows', () => {
    it('resolves the current ecclesiastical year by date range before falling back to active flag', async () => {
      const currentYearStart = new Date('2026-01-01T00:00:00.000Z');
      mockPrismaService.ecclesiastical_years.findFirst.mockResolvedValueOnce({
        year_id: 2026,
        start_date: currentYearStart,
      });
      mockPrismaService.classes.findMany.mockResolvedValue([]);
      mockPrismaService.classes.count.mockResolvedValue(0);

      await service.findAll(undefined, new PaginationDto());

      expect(
        mockPrismaService.ecclesiastical_years.findFirst,
      ).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({
          where: {
            start_date: { lte: expect.any(Date) },
            end_date: { gte: expect.any(Date) },
          },
        }),
      );
    });

    it('reads the classes list through the classes epoch cache key for the current institutional day', async () => {
      mockPrismaService.ecclesiastical_years.findFirst.mockResolvedValue({
        year_id: 2026,
        start_date: new Date('2026-01-01T00:00:00.000Z'),
      });
      mockPrismaService.classes.findMany.mockResolvedValue([]);
      mockPrismaService.classes.count.mockResolvedValue(0);
      const catalogCache = (service as any).catalogCache as {
        getOrSet: jest.Mock;
      };
      const day = businessToday().toISOString().slice(0, 10);

      await service.findAll(2, new PaginationDto());

      expect(catalogCache.getOrSet).toHaveBeenCalledWith(
        `cache:catalogs:classes:list:e0:es:day:${day}:type:2:skip:0:take:20`,
        expect.any(Function),
      );
    });

    it('lists only classes startable in the current active ecclesiastical year', async () => {
      const activeYearStart = new Date('2026-01-01T00:00:00.000Z');
      mockPrismaService.ecclesiastical_years.findFirst.mockResolvedValue({
        year_id: 2026,
        start_date: activeYearStart,
      });
      mockPrismaService.classes.findMany.mockResolvedValue([
        {
          class_id: 1,
          name: 'Actual',
          available_until_year_id: null,
          translations: [],
        },
      ]);
      mockPrismaService.classes.count.mockResolvedValue(1);

      const result = await service.findAll(undefined, new PaginationDto());

      expect(result.data).toHaveLength(1);
      expect(mockPrismaService.classes.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            active: true,
            AND: expect.arrayContaining([
              expect.objectContaining({
                OR: expect.arrayContaining([
                  { available_until_year_id: null },
                  {
                    available_until_year: {
                      start_date: { gte: activeYearStart },
                    },
                  },
                ]),
              }),
            ]),
          }),
        }),
      );
    });
  });

  describe('getUserEnrollments', () => {
    it('counts VALIDATED sections in summary progress even when score is zero', async () => {
      mockPrismaService.enrollments.findMany.mockResolvedValue([
        {
          enrollment_id: 501,
          user_id: 'user-1',
          class_id: 7,
          ecclesiastical_year_id: 2026,
          enrollment_date: new Date('2026-01-01T00:00:00.000Z'),
          investiture_status: 'SUBMITTED_FOR_VALIDATION',
          submitted_for_validation: true,
          submitted_at: null,
          validated_by: null,
          validated_at: null,
          locked_for_validation: true,
          cross_type_enrollment: false,
          created_at: new Date('2026-01-01T00:00:00.000Z'),
          modified_at: new Date('2026-01-01T00:00:00.000Z'),
          classes: {
            class_id: 7,
            name: 'Guía',
            description: null,
            asset_code: 'CQ-06',
            advanced_enabled: false,
            club_type_id: 2,
            club_types: { name: 'Conquistadores' },
          },
          ecclesiastical_year: {
            start_date: new Date('2026-01-01T00:00:00.000Z'),
            end_date: new Date('2026-12-31T00:00:00.000Z'),
          },
        },
      ]);
      mockRequirementEligibilityService.calculateForEnrollmentRecords.mockResolvedValueOnce(
        new Map([
          [
            501,
            {
              overall_progress: 100,
              basic_progress: { total: 2, completed: 2, percentage: 100 },
              advanced_progress: { total: 0, completed: 0, percentage: 0 },
              extra_progress: { total: 0, completed: 0, percentage: 0 },
              investiture_eligibility: { eligible: true },
              advanced_eligibility: { enabled: false, eligible: false },
            },
          ],
        ]),
      );

      const result = await service.getUserEnrollments('user-1');

      // Computed from the loaded row: no per-enrollment re-read by id.
      expect(
        mockRequirementEligibilityService.calculateForEnrollment,
      ).not.toHaveBeenCalled();
      expect(
        mockRequirementEligibilityService.calculateForEnrollmentRecords,
      ).toHaveBeenCalledWith([
        {
          enrollment_id: 501,
          user_id: 'user-1',
          class_id: 7,
          ecclesiastical_year_id: 2026,
          cross_type_enrollment: false,
          classes: { class_id: 7, club_type_id: 2, advanced_enabled: false },
          ecclesiastical_year: {
            year_id: 2026,
            start_date: new Date('2026-01-01T00:00:00.000Z'),
          },
        },
      ]);
      // The eligibility-only field does not leak into the response.
      expect(result[0].classes).not.toHaveProperty('club_type_id');
      expect(result[0]).toMatchObject({
        enrollment_id: 501,
        overall_progress: 100,
        course_open: true,
        progress_archive: null,
        investiture_eligibility: expect.objectContaining({ eligible: true }),
      });
    });

    it('keeps a historical certificate visible with its proof and archived progress', async () => {
      mockPrismaService.enrollments.findMany.mockResolvedValue([
        {
          enrollment_id: 80,
          user_id: 'user-1',
          class_id: 8,
          ecclesiastical_year_id: 1999,
          enrollment_date: new Date('2026-09-23T00:00:00.000Z'),
          investiture_status: 'INVESTIDO',
          investiture_date: new Date('1999-06-01T00:00:00.000Z'),
          record_kind: 'HISTORICAL_CERTIFICATE',
          submitted_for_validation: false,
          submitted_at: null,
          validated_by: null,
          validated_at: null,
          locked_for_validation: true,
          cross_type_enrollment: false,
          created_at: new Date('2026-09-23T00:00:00.000Z'),
          modified_at: new Date('2026-09-23T00:00:00.000Z'),
          classes: {
            class_id: 8,
            name: 'Guía Mayor',
            description: null,
            asset_code: 'GM-01',
            advanced_enabled: false,
            club_types: { name: 'Guías Mayores' },
          },
          ecclesiastical_year: {
            start_date: new Date('1999-01-01T00:00:00.000Z'),
            end_date: new Date('1999-12-31T00:00:00.000Z'),
          },
        },
      ]);
      mockPrismaService.certificate_bulk_import_items.findMany.mockResolvedValue(
        [
          {
            applied_entity_id: 80,
            batch_id: 'batch-gm',
            batch: { files: [{ file_id: 'file-gm' }] },
          },
        ],
      );
      mockPrismaService.class_section_progress.findMany.mockResolvedValue([
        {
          enrollment_id: 80,
          section_id: 3,
          score: 4,
          status: 'VALIDATED',
        },
      ]);
      mockPrismaService.class_sections.findMany.mockResolvedValue([
        {
          section_id: 3,
          name: 'Nudos',
          class_modules: { name: 'Campamento' },
        },
      ]);

      const result = await service.getUserEnrollments('user-1');

      expect(
        mockRequirementEligibilityService.calculateForEnrollmentRecords,
      ).toHaveBeenCalledWith([]);
      expect(result[0]).toMatchObject({
        enrollment_id: 80,
        record_kind: 'HISTORICAL_CERTIFICATE',
        course_open: false,
        overall_progress: null,
        certificate_proof: { batch_id: 'batch-gm', file_id: 'file-gm' },
        progress_archive: [
          {
            section_name: 'Nudos',
            module_name: 'Campamento',
            score: 4,
            status: 'VALIDATED',
          },
        ],
      });
    });
  });

  describe('getUserProgress historical archive', () => {
    beforeEach(() => {
      mockPrismaService.enrollments.findUnique.mockResolvedValue({
        enrollment_id: 80,
        user_id: 'member-1',
        class_id: 7,
        ecclesiastical_year_id: 1999,
        investiture_status: 'INVESTIDO',
        locked_for_validation: false,
        record_kind: 'HISTORICAL_CERTIFICATE',
      });
      mockPrismaService.class_section_progress.findMany.mockResolvedValue([
        { section_id: 3, score: 4, status: 'VALIDATED' },
      ]);
      mockPrismaService.class_sections.findMany.mockResolvedValue([
        { section_id: 3, name: 'Nudos', class_modules: { name: 'Campamento' } },
      ]);
    });

    it('checks progress access before reading the archive', async () => {
      mockClassProgressAccessService.assertCanAccessProgress.mockRejectedValueOnce(
        new AppForbiddenException(ErrorCode.GUARD_PERMISSION_DENIED),
      );

      await expect(
        service.getUserProgress('member-1', 7, 80, 'stranger-1'),
      ).rejects.toMatchObject({ code: ErrorCode.GUARD_PERMISSION_DENIED });

      expect(
        mockClassProgressAccessService.assertCanAccessProgress,
      ).toHaveBeenCalledWith({
        actorUserId: 'stranger-1',
        targetUserId: 'member-1',
        classId: 7,
        ecclesiasticalYearId: 1999,
      });
      expect(
        mockPrismaService.class_section_progress.findMany,
      ).not.toHaveBeenCalled();
    });

    it('returns the archive once access is granted', async () => {
      await expect(
        service.getUserProgress('member-1', 7, 80),
      ).resolves.toMatchObject({
        enrollment_id: 80,
        record_kind: 'HISTORICAL_CERTIFICATE',
        progress_archive: [
          {
            section_name: 'Nudos',
            module_name: 'Campamento',
            score: 4,
            status: 'VALIDATED',
          },
        ],
      });
      expect(
        mockClassProgressAccessService.assertCanAccessProgress,
      ).toHaveBeenCalledTimes(1);
    });
  });

  describe('getUserProgress', () => {
    it('resolves a single active-year enrollment automatically', async () => {
      mockPrismaService.ecclesiastical_years.findFirst.mockResolvedValue({
        year_id: 2026,
      });
      mockPrismaService.enrollments.findMany.mockResolvedValue([
        {
          enrollment_id: 501,
          user_id: 'user-1',
          class_id: 7,
          ecclesiastical_year_id: 2026,
          investiture_status: 'SUBMITTED_FOR_VALIDATION',
        },
      ]);
      mockPrismaService.class_section_progress.findMany.mockResolvedValue([
        {
          enrollment_id: 501,
          module_id: 11,
          section_id: 101,
          score: 90,
          status: 'VALIDATED',
          evidences: null,
          submitted_by: {
            name: 'Consejero',
            paternal_last_name: 'Uno',
            maternal_last_name: null,
          },
          submitted_at: new Date('2026-05-10T00:00:00.000Z'),
          validated_by_user: {
            name: 'Director',
            paternal_last_name: 'Local',
            maternal_last_name: null,
          },
          validated_at: new Date('2026-05-11T00:00:00.000Z'),
          evidence_files: [],
        },
        {
          enrollment_id: 501,
          module_id: 11,
          section_id: 102,
          score: 0,
          evidences: null,
          status: 'VALIDATED',
          submitted_by: null,
          validated_by_user: null,
          evidence_files: [],
        },
      ]);

      const result = await service.getUserProgress('user-1', 7);

      expect(result.enrollment_id).toBe(501);
      expect(
        mockClassEnrollmentPolicyService.assertOperationalYearWrite,
      ).not.toHaveBeenCalled();
      expect(result.investiture_status).toBe('SUBMITTED_FOR_VALIDATION');
      expect(
        mockPrismaService.class_section_progress.findMany,
      ).toHaveBeenCalledWith({
        where: {
          enrollment_id: 501,
          active: true,
        },
        include: {
          submitted_by: {
            select: {
              name: true,
              paternal_last_name: true,
              maternal_last_name: true,
            },
          },
          validated_by_user: {
            select: {
              name: true,
              paternal_last_name: true,
              maternal_last_name: true,
            },
          },
          evidence_files: {
            where: { active: true },
            select: {
              evidence_file_id: true,
              file_url: true,
              file_name: true,
              file_type: true,
              uploaded_at: true,
              uploaded_by: {
                select: {
                  name: true,
                  paternal_last_name: true,
                  maternal_last_name: true,
                },
              },
            },
            orderBy: { uploaded_at: 'asc' },
          },
        },
      });
      expect(result.modules[0].sections[0]).toMatchObject({
        submitted_by_name: 'Consejero Uno',
        validated_by_name: 'Director Local',
        submitted_at: '2026-05-10T00:00:00.000Z',
        validated_at: '2026-05-11T00:00:00.000Z',
      });
      expect(result).toMatchObject({
        completed_sections: 2,
        overall_progress: 100,
      });
      expect(result.modules[0]).toMatchObject({
        completed_sections: 2,
        progress_percentage: 100,
      });
      expect(result.modules[0].sections[1]).toMatchObject({
        completed: true,
        status: 'VALIDATED',
      });
      expect(result.modules[0].sections[0].max_files).toBe(10);
      expect(result.modules[0].sections[1].max_files).toBe(10);
    });

    it('accepts an explicit enrollment override when ownership matches', async () => {
      mockPrismaService.enrollments.findUnique.mockResolvedValue({
        enrollment_id: 777,
        user_id: 'user-1',
        class_id: 7,
        ecclesiastical_year_id: 2025,
        investiture_status: 'CLUB_APPROVED',
      });
      mockPrismaService.class_section_progress.findMany.mockResolvedValue([]);

      const result = await service.getUserProgress('user-1', 7, 777);

      expect(result.enrollment_id).toBe(777);
      expect(result.investiture_status).toBe('CLUB_APPROVED');
      expect(
        mockPrismaService.ecclesiastical_years.findFirst,
      ).not.toHaveBeenCalled();
      expect(mockPrismaService.enrollments.findMany).not.toHaveBeenCalled();
    });

    it('throws not found when no active-year enrollment exists', async () => {
      mockPrismaService.ecclesiastical_years.findFirst.mockResolvedValue({
        year_id: 2026,
      });
      mockPrismaService.enrollments.findMany.mockResolvedValue([]);

      await expect(service.getUserProgress('user-1', 7)).rejects.toMatchObject({
        code: ErrorCode.CLASS_ACTIVE_YEAR_NOT_FOUND,
      });
    });

    it('never counts a REJECTED section as completed regardless of score', async () => {
      mockPrismaService.ecclesiastical_years.findFirst.mockResolvedValue({
        year_id: 2026,
      });
      mockPrismaService.enrollments.findMany.mockResolvedValue([
        {
          enrollment_id: 501,
          user_id: 'user-1',
          class_id: 7,
          ecclesiastical_year_id: 2026,
          investiture_status: 'IN_PROGRESS',
        },
      ]);
      mockPrismaService.class_section_progress.findMany.mockResolvedValue([
        {
          enrollment_id: 501,
          module_id: 11,
          section_id: 101,
          score: 100,
          evidences: null,
          status: 'REJECTED',
          submitted_by: null,
          validated_by_user: null,
          evidence_files: [],
        },
        {
          enrollment_id: 501,
          module_id: 11,
          section_id: 102,
          score: 0,
          evidences: null,
          status: 'VALIDATED',
          submitted_by: null,
          validated_by_user: null,
          evidence_files: [],
        },
      ]);

      const result = await service.getUserProgress('user-1', 7);

      expect(result.modules[0].sections[0]).toMatchObject({
        completed: false,
        status: 'REJECTED',
      });
      expect(result.modules[0].sections[1]).toMatchObject({
        completed: true,
        status: 'VALIDATED',
      });
      expect(result.completed_sections).toBe(1);
    });

    it('does not count a PENDING section with a high self-reported score (2026-11-02)', async () => {
      mockPrismaService.ecclesiastical_years.findFirst.mockResolvedValue({
        year_id: 2026,
      });
      mockPrismaService.enrollments.findMany.mockResolvedValue([
        {
          enrollment_id: 501,
          user_id: 'user-1',
          class_id: 7,
          ecclesiastical_year_id: 2026,
          investiture_status: 'IN_PROGRESS',
        },
      ]);
      mockPrismaService.class_section_progress.findMany.mockResolvedValue([
        {
          enrollment_id: 501,
          module_id: 11,
          section_id: 101,
          score: 80,
          evidences: null,
          status: 'PENDING',
          submitted_by: null,
          validated_by_user: null,
          evidence_files: [],
        },
      ]);

      const result = await service.getUserProgress('user-1', 7);

      expect(result.modules[0].sections[0]).toMatchObject({
        completed: false,
        status: 'PENDING',
      });
    });

    it('throws conflict when class-scoped resolution is ambiguous', async () => {
      mockPrismaService.ecclesiastical_years.findFirst.mockResolvedValue({
        year_id: 2026,
      });
      mockPrismaService.enrollments.findMany.mockResolvedValue([
        { enrollment_id: 1 },
        { enrollment_id: 2 },
      ]);

      await expect(service.getUserProgress('user-1', 7)).rejects.toMatchObject({
        code: ErrorCode.CLASS_ENROLLMENT_AMBIGUOUS,
      });
    });
  });

  describe('updateSectionProgress', () => {
    it('writes section and module progress using enrollment ownership', async () => {
      mockPrismaService.enrollments.findUnique.mockResolvedValue({
        enrollment_id: 901,
        user_id: 'user-1',
        class_id: 7,
        ecclesiastical_year_id: 2026,
        investiture_status: 'IN_PROGRESS',
        locked_for_validation: false,
      });
      transactionMock.class_section_progress.findMany.mockResolvedValue([
        {
          score: 80,
        },
      ]);

      await service.updateSectionProgress(
        'user-1',
        7,
        11,
        101,
        80,
        { urls: ['https://example.com/evidence'] },
        901,
      );

      const sectionCreateMock = transactionMock.class_section_progress.create;
      const moduleCreateMock = transactionMock.class_module_progress.create;
      const sectionCreateCall = sectionCreateMock.mock.calls[0]?.[0] as {
        data: {
          user_id: string;
          class_id: number;
          module_id: number;
          section_id: number;
          enrollment_id: number;
        };
      };
      const moduleCreateCall = moduleCreateMock.mock.calls[0]?.[0] as {
        data: {
          user_id: string;
          class_id: number;
          module_id: number;
          enrollment_id: number;
          score: number;
        };
      };

      expect(sectionCreateCall.data).toMatchObject({
        user_id: 'user-1',
        class_id: 7,
        module_id: 11,
        section_id: 101,
        enrollment_id: 901,
      });
      expect(moduleCreateCall.data).toMatchObject({
        user_id: 'user-1',
        class_id: 7,
        module_id: 11,
        enrollment_id: 901,
        score: 80,
      });
    });

    it('throws CLASS_PROGRESS_LOCKED when enrollment is locked_for_validation', async () => {
      mockPrismaService.enrollments.findUnique.mockResolvedValue({
        enrollment_id: 901,
        user_id: 'user-1',
        class_id: 7,
        ecclesiastical_year_id: 2026,
        investiture_status: 'IN_PROGRESS',
        locked_for_validation: true,
      });

      await expect(
        service.updateSectionProgress('user-1', 7, 11, 101, 80, undefined, 901),
      ).rejects.toMatchObject({
        code: ErrorCode.CLASS_PROGRESS_LOCKED,
      });
    });

    it('blocks progress and evidence writes while that enrollment has a pending request', async () => {
      mockPrismaService.enrollments.findUnique.mockResolvedValue({
        enrollment_id: 901,
        user_id: 'user-1',
        class_id: 7,
        ecclesiastical_year_id: 2026,
        investiture_status: 'IN_PROGRESS',
        locked_for_validation: false,
      });
      mockPrismaService.investiture_authorization_people.findFirst.mockResolvedValue(
        { person_id: 'pending-person' },
      );

      await expect(
        service.updateSectionProgress(
          'user-1',
          7,
          11,
          101,
          80,
          { note: 'evidencia' },
          901,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.INVESTITURE_REQUEST_PROGRESS_LOCKED,
      });
      expect(transactionMock.$executeRaw).toHaveBeenCalled();
      expect(
        transactionMock.class_section_progress.create,
      ).not.toHaveBeenCalled();
      expect(
        transactionMock.class_section_progress.update,
      ).not.toHaveBeenCalled();
    });

    it('does not block progress of another enrollment of the same person', async () => {
      mockPrismaService.enrollments.findUnique.mockResolvedValue({
        enrollment_id: 902,
        user_id: 'user-1',
        class_id: 8,
        ecclesiastical_year_id: 2026,
        investiture_status: 'IN_PROGRESS',
        locked_for_validation: false,
      });
      mockPrismaService.investiture_authorization_people.findFirst.mockImplementation(
        async (args: { where: { enrollment_id: number } }) =>
          args.where.enrollment_id === 901
            ? { person_id: 'pending-person' }
            : null,
      );
      transactionMock.class_section_progress.findMany.mockResolvedValue([
        { score: 80 },
      ]);

      await expect(
        service.updateSectionProgress('user-1', 8, 11, 101, 80, undefined, 902),
      ).resolves.toBeDefined();
    });

    it.each(['INVESTIDO', 'EXPIRED'])(
      'throws CLASS_PROGRESS_LOCKED when investiture_status is %s',
      async (investitureStatus) => {
        mockPrismaService.enrollments.findUnique.mockResolvedValue({
          enrollment_id: 901,
          user_id: 'user-1',
          class_id: 7,
          ecclesiastical_year_id: 2026,
          investiture_status: investitureStatus,
          locked_for_validation: false,
        });

        await expect(
          service.updateSectionProgress(
            'user-1',
            7,
            11,
            101,
            80,
            undefined,
            901,
          ),
        ).rejects.toMatchObject({
          code: ErrorCode.CLASS_PROGRESS_LOCKED,
        });
      },
    );

    // Un expediente de la cadena anterior ya liberado (locked_for_validation=false)
    // sigue siendo editable: solo bloquean el candado y los estados terminales.
    it.each([
      'IN_PROGRESS',
      'REJECTED',
      'SUBMITTED_FOR_VALIDATION',
      'CLUB_APPROVED',
      'COORDINATOR_APPROVED',
      'FIELD_APPROVED',
      'APPROVED',
    ])(
      'allows updateSectionProgress when investiture_status is %s',
      async (investitureStatus) => {
        mockPrismaService.enrollments.findUnique.mockResolvedValue({
          enrollment_id: 901,
          user_id: 'user-1',
          class_id: 7,
          ecclesiastical_year_id: 2026,
          investiture_status: investitureStatus,
          locked_for_validation: false,
        });
        transactionMock.class_section_progress.findMany.mockResolvedValue([
          { score: 80 },
        ]);

        await expect(
          service.updateSectionProgress(
            'user-1',
            7,
            11,
            101,
            80,
            undefined,
            901,
          ),
        ).resolves.toBeDefined();
      },
    );

    it('throws CLASS_SECTION_NOT_FOUND when the section does not belong to the module', async () => {
      mockPrismaService.enrollments.findUnique.mockResolvedValue({
        enrollment_id: 901,
        user_id: 'user-1',
        class_id: 7,
        ecclesiastical_year_id: 2026,
        investiture_status: 'IN_PROGRESS',
        locked_for_validation: false,
      });
      mockPrismaService.class_sections.findFirst.mockResolvedValue(null);

      await expect(
        service.updateSectionProgress('user-1', 7, 11, 101, 80, undefined, 901),
      ).rejects.toMatchObject({
        code: ErrorCode.CLASS_SECTION_NOT_FOUND,
      });
    });

    it('throws CLASS_SECTION_NOT_FOUND when the module does not belong to the class', async () => {
      mockPrismaService.enrollments.findUnique.mockResolvedValue({
        enrollment_id: 901,
        user_id: 'user-1',
        class_id: 7,
        ecclesiastical_year_id: 2026,
        investiture_status: 'IN_PROGRESS',
        locked_for_validation: false,
      });
      mockPrismaService.class_sections.findFirst.mockResolvedValue(null);

      await expect(
        service.updateSectionProgress(
          'user-1',
          7,
          999,
          101,
          80,
          undefined,
          901,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.CLASS_SECTION_NOT_FOUND,
      });
    });

    it('throws CLASS_SECTION_NOT_FOUND when the section or module is inactive', async () => {
      mockPrismaService.enrollments.findUnique.mockResolvedValue({
        enrollment_id: 901,
        user_id: 'user-1',
        class_id: 7,
        ecclesiastical_year_id: 2026,
        investiture_status: 'IN_PROGRESS',
        locked_for_validation: false,
      });
      mockPrismaService.class_sections.findFirst.mockResolvedValue(null);

      await expect(
        service.updateSectionProgress('user-1', 7, 11, 101, 80, undefined, 901),
      ).rejects.toMatchObject({
        code: ErrorCode.CLASS_SECTION_NOT_FOUND,
      });
    });

    it('writes progress when the section is valid for the module and class', async () => {
      mockPrismaService.enrollments.findUnique.mockResolvedValue({
        enrollment_id: 901,
        user_id: 'user-1',
        class_id: 7,
        ecclesiastical_year_id: 2026,
        investiture_status: 'IN_PROGRESS',
        locked_for_validation: false,
      });
      transactionMock.class_section_progress.findMany.mockResolvedValue([
        { score: 80 },
      ]);

      await expect(
        service.updateSectionProgress('user-1', 7, 11, 101, 80, undefined, 901),
      ).resolves.toBeDefined();
      expect(mockPrismaService.class_sections.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            section_id: 101,
            module_id: 11,
            active: true,
            class_modules: expect.objectContaining({
              module_id: 11,
              class_id: 7,
              active: true,
            }),
          }),
        }),
      );
    });

    it('A13 rejects progress writes when the enrollment year is not operational, including owner', async () => {
      mockPrismaService.enrollments.findUnique.mockResolvedValue({
        enrollment_id: 901,
        user_id: 'user-1',
        class_id: 7,
        ecclesiastical_year_id: 2025,
        investiture_status: 'IN_PROGRESS',
        locked_for_validation: false,
      });
      mockClassEnrollmentPolicyService.assertOperationalYearWrite.mockRejectedValue(
        new AppForbiddenException(
          ErrorCode.CLASS_PROGRESS_YEAR_NOT_OPERATIONAL,
        ),
      );

      await expect(
        service.updateSectionProgress('user-1', 7, 11, 101, 80, undefined, 901),
      ).rejects.toMatchObject({
        code: ErrorCode.CLASS_PROGRESS_YEAR_NOT_OPERATIONAL,
      });
      expect(
        mockClassEnrollmentPolicyService.assertOperationalYearWrite,
      ).toHaveBeenCalledWith(2025);
      expect(
        transactionMock.class_section_progress.create,
      ).not.toHaveBeenCalled();
      expect(
        transactionMock.class_section_progress.update,
      ).not.toHaveBeenCalled();
    });

    it('A13 rejects evidence upload when the enrollment year is not operational', async () => {
      mockPrismaService.enrollments.findUnique.mockResolvedValue({
        enrollment_id: 901,
        user_id: 'user-1',
        class_id: 7,
        ecclesiastical_year_id: 2025,
        investiture_status: 'IN_PROGRESS',
        locked_for_validation: false,
      });
      mockPrismaService.class_sections.findFirst.mockResolvedValue({
        section_id: 101,
        module_id: 11,
      });
      mockClassEnrollmentPolicyService.assertOperationalYearWrite.mockRejectedValue(
        new AppForbiddenException(
          ErrorCode.CLASS_PROGRESS_YEAR_NOT_OPERATIONAL,
        ),
      );

      await expect(
        (service as any).uploadSectionFile(
          'user-1',
          'user-1',
          7,
          101,
          {
            buffer: Buffer.from('pdf'),
            mimetype: 'application/pdf',
            originalname: 'evidence.pdf',
          },
          901,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.CLASS_PROGRESS_YEAR_NOT_OPERATIONAL,
      });
    });

    it('A13 rejects section submit when the enrollment year is not operational', async () => {
      mockPrismaService.enrollments.findUnique.mockResolvedValue({
        enrollment_id: 901,
        user_id: 'user-1',
        class_id: 7,
        ecclesiastical_year_id: 2025,
        investiture_status: 'IN_PROGRESS',
        locked_for_validation: false,
      });
      mockClassEnrollmentPolicyService.assertOperationalYearWrite.mockRejectedValue(
        new AppForbiddenException(
          ErrorCode.CLASS_PROGRESS_YEAR_NOT_OPERATIONAL,
        ),
      );

      await expect(
        (service as any).submitSection('user-1', 'user-1', 7, 101, 901),
      ).rejects.toMatchObject({
        code: ErrorCode.CLASS_PROGRESS_YEAR_NOT_OPERATIONAL,
      });
    });

    describe('BC-11 / BCR-2 submitSection guard', () => {
      const pendingProgress = {
        section_progress_id: 123,
        section_id: 101,
        status: 'PENDING',
        evidence_files: [{ evidence_file_id: 55 }],
      };

      function enrollment(
        investiture_status: string,
        locked_for_validation = false,
      ) {
        return {
          enrollment_id: 901,
          user_id: 'user-1',
          class_id: 7,
          ecclesiastical_year_id: 2026,
          investiture_status,
          locked_for_validation,
          record_kind: 'OPERATIONAL',
        };
      }

      it.each(['INVESTIDO', 'EXPIRED'])(
        'rejects section submit on %s inside the transaction without writing',
        async (investiture_status) => {
          // La lectura previa a la transaccion todavia ve un estado abierto:
          // el INVESTIDO llega despues, bajo el candado del enrollment.
          mockPrismaService.enrollments.findUnique.mockResolvedValue(
            enrollment('IN_PROGRESS'),
          );
          mockPrismaService.class_section_progress.findFirst.mockResolvedValue(
            pendingProgress,
          );
          transactionMock.enrollments.findUnique.mockResolvedValue({
            investiture_status,
          });

          await expect(
            (service as any).submitSection('user-1', 'user-1', 7, 101, 901),
          ).rejects.toMatchObject({ code: ErrorCode.CLASS_PROGRESS_LOCKED });

          expect(transactionMock.$executeRaw).toHaveBeenCalled();
          expect(transactionMock.enrollments.findUnique).toHaveBeenCalledTimes(
            1,
          );
          expect(
            mockPrismaService.class_section_progress.update,
          ).not.toHaveBeenCalled();
        },
      );

      it.each([
        ['SUBMITTED_FOR_VALIDATION', false],
        ['SUBMITTED', false],
        ['CLUB_APPROVED', false],
        ['COORDINATOR_APPROVED', false],
        ['FIELD_APPROVED', false],
        ['IN_PROGRESS', true],
      ])(
        'keeps 113d8ba behavior: submits on legacy state %s (locked_for_validation=%s)',
        async (investiture_status, locked_for_validation) => {
          mockPrismaService.enrollments.findUnique.mockResolvedValue(
            enrollment(investiture_status, locked_for_validation),
          );
          mockPrismaService.class_section_progress.findFirst.mockResolvedValue(
            pendingProgress,
          );
          transactionMock.enrollments.findUnique.mockResolvedValue({
            investiture_status,
          });

          await (service as any).submitSection('user-1', 'user-1', 7, 101, 901);

          expect(
            mockPrismaService.class_section_progress.update,
          ).toHaveBeenCalledTimes(1);
        },
      );
    });
  });

  describe('class evidence files', () => {
    it('uploads delegated evidence under the target enrollment and records the actor as uploader', async () => {
      mockPrismaService.enrollments.findUnique.mockResolvedValue({
        enrollment_id: 901,
        user_id: 'member-1',
        class_id: 7,
        ecclesiastical_year_id: 2026,
        investiture_status: 'EN_PROGRESO',
      });
      const fileStorage = (service as any).fileStorage;
      fileStorage.upload.mockResolvedValue({
        url: 'https://r2.example/class/123.pdf',
      });
      fileStorage.getSignedDownloadUrl.mockResolvedValue(
        'https://signed.example/class/123.pdf',
      );

      await (service as any).uploadSectionFile(
        'member-1',
        'counselor-1',
        7,
        101,
        {
          buffer: Buffer.from('pdf'),
          mimetype: 'application/pdf',
          originalname: 'evidence.pdf',
        },
        901,
      );

      expect(
        mockPrismaService.class_section_progress.create,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            user_id: 'member-1',
            class_id: 7,
            enrollment_id: 901,
          }),
        }),
      );
      expect(mockPrismaService.evidence_files.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            uploaded_by_id: 'counselor-1',
          }),
        }),
      );
      expect(
        mockClassProgressAccessService.assertCanAccessProgress,
      ).toHaveBeenCalledWith({
        actorUserId: 'counselor-1',
        targetUserId: 'member-1',
        classId: 7,
        ecclesiasticalYearId: 2026,
      });
      // Guardians of the target are told AFTER the upload, except the actor.
      expect(
        mockGuardianNotifications.onDependentEvidenceUploaded,
      ).toHaveBeenCalledWith({
        dependentUserId: 'member-1',
        kind: 'class_section',
        actorUserId: 'counselor-1',
      });
    });

    it('submits delegated evidence under the target enrollment and records the actor as submitter', async () => {
      mockPrismaService.enrollments.findUnique.mockResolvedValue({
        enrollment_id: 901,
        user_id: 'member-1',
        class_id: 7,
        ecclesiastical_year_id: 2026,
        investiture_status: 'EN_PROGRESO',
      });
      mockPrismaService.class_section_progress.findFirst.mockResolvedValue({
        section_progress_id: 123,
        section_id: 101,
        status: 'PENDING',
        evidence_files: [{ evidence_file_id: 55 }],
      });

      await (service as any).submitSection(
        'member-1',
        'counselor-1',
        7,
        101,
        901,
      );

      expect(
        mockPrismaService.class_section_progress.update,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            submitted_by_id: 'counselor-1',
          }),
        }),
      );
      expect(transactionMock.$executeRaw).toHaveBeenCalled();
      expect(
        mockClassProgressAccessService.assertCanAccessProgress,
      ).toHaveBeenCalledWith({
        actorUserId: 'counselor-1',
        targetUserId: 'member-1',
        classId: 7,
        ecclesiasticalYearId: 2026,
      });
    });

    it('uploads evidence against an explicit enrollment-owned section progress', async () => {
      mockPrismaService.enrollments.findUnique.mockResolvedValue({
        enrollment_id: 901,
        user_id: 'user-1',
        class_id: 7,
        ecclesiastical_year_id: 2026,
      });
      const fileStorage = (service as any).fileStorage;
      fileStorage.upload.mockResolvedValue({
        url: 'https://r2.example/class/123.pdf',
      });
      fileStorage.getSignedDownloadUrl.mockResolvedValue(
        'https://signed.example/class/123.pdf',
      );

      await (service as any).uploadSectionFile(
        'user-1',
        'user-1',
        7,
        101,
        {
          buffer: Buffer.from('pdf'),
          mimetype: 'application/pdf',
          originalname: 'evidence.pdf',
        },
        901,
      );

      expect(
        mockPrismaService.class_section_progress.findFirst,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            enrollment_id: 901,
            section_id: 101,
            active: true,
          }),
        }),
      );
      expect(mockPrismaService.evidence_files.count).toHaveBeenCalledWith({
        where: { section_progress_id: 123 },
      });
      expect(mockPrismaService.evidence_files.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            section_progress_id: 123,
            file_name: 'Evidencia 01.pdf',
          }),
        }),
      );
    });

    it('submits evidence using explicit enrollment ownership', async () => {
      mockPrismaService.enrollments.findUnique.mockResolvedValue({
        enrollment_id: 901,
        user_id: 'user-1',
        class_id: 7,
        ecclesiastical_year_id: 2026,
        investiture_status: 'IN_PROGRESS',
        locked_for_validation: false,
      });
      mockPrismaService.class_section_progress.findFirst.mockResolvedValue({
        section_progress_id: 123,
        section_id: 101,
        status: 'PENDING',
        evidence_files: [{ evidence_file_id: 55 }],
      });

      await (service as any).submitSection('user-1', 'user-1', 7, 101, 901);

      expect(
        mockPrismaService.class_section_progress.findFirst,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            enrollment_id: 901,
            section_id: 101,
            active: true,
          }),
        }),
      );
    });

    it('rejects an upload when the requirement already has 10 active files', async () => {
      mockPrismaService.enrollments.findUnique.mockResolvedValue({
        enrollment_id: 901,
        user_id: 'user-1',
        class_id: 7,
        ecclesiastical_year_id: 2026,
        investiture_status: 'IN_PROGRESS',
        locked_for_validation: false,
      });
      mockPrismaService.class_section_progress.findFirst.mockResolvedValue({
        section_progress_id: 123,
        enrollment_id: 901,
        section_id: 101,
        status: 'PENDING',
      });
      mockPrismaService.evidence_files.count.mockResolvedValue(10);
      const fileStorage = (service as any).fileStorage;
      fileStorage.upload.mockClear();

      await expect(
        (service as any).uploadSectionFile(
          'user-1',
          'user-1',
          7,
          101,
          {
            buffer: Buffer.from('pdf'),
            mimetype: 'application/pdf',
            originalname: 'evidence.pdf',
          },
          901,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.CLASS_EVIDENCE_MAX_FILES_REACHED,
      });
      expect(mockPrismaService.evidence_files.count).toHaveBeenCalledWith({
        where: { section_progress_id: 123, active: true },
      });
      expect(fileStorage.upload).not.toHaveBeenCalled();
      expect(mockPrismaService.evidence_files.create).not.toHaveBeenCalled();
    });

    it('throws CLASS_PROGRESS_LOCKED on upload when enrollment is locked', async () => {
      mockPrismaService.enrollments.findUnique.mockResolvedValue({
        enrollment_id: 901,
        user_id: 'user-1',
        class_id: 7,
        ecclesiastical_year_id: 2026,
        investiture_status: 'IN_PROGRESS',
        locked_for_validation: true,
      });

      await expect(
        (service as any).uploadSectionFile(
          'user-1',
          'user-1',
          7,
          101,
          {
            buffer: Buffer.from('pdf'),
            mimetype: 'application/pdf',
            originalname: 'evidence.pdf',
          },
          901,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.CLASS_PROGRESS_LOCKED,
      });
      // A rejected upload never reaches the guardians.
      expect(
        mockGuardianNotifications.onDependentEvidenceUploaded,
      ).not.toHaveBeenCalled();
    });

    it.each(['INVESTIDO', 'EXPIRED'])(
      'throws CLASS_PROGRESS_LOCKED on upload when investiture_status is %s',
      async (investitureStatus) => {
        mockPrismaService.enrollments.findUnique.mockResolvedValue({
          enrollment_id: 901,
          user_id: 'user-1',
          class_id: 7,
          ecclesiastical_year_id: 2026,
          investiture_status: investitureStatus,
          locked_for_validation: false,
        });

        await expect(
          (service as any).uploadSectionFile(
            'user-1',
            'user-1',
            7,
            101,
            {
              buffer: Buffer.from('pdf'),
              mimetype: 'application/pdf',
              originalname: 'evidence.pdf',
            },
            901,
          ),
        ).rejects.toMatchObject({
          code: ErrorCode.CLASS_PROGRESS_LOCKED,
        });
      },
    );

    // Un expediente de la cadena anterior ya liberado (locked_for_validation=false)
    // sigue siendo editable: solo bloquean el candado y los estados terminales.
    it.each([
      'IN_PROGRESS',
      'REJECTED',
      'SUBMITTED_FOR_VALIDATION',
      'CLUB_APPROVED',
      'COORDINATOR_APPROVED',
      'FIELD_APPROVED',
      'APPROVED',
    ])(
      'allows upload when investiture_status is %s',
      async (investitureStatus) => {
        mockPrismaService.enrollments.findUnique.mockResolvedValue({
          enrollment_id: 901,
          user_id: 'user-1',
          class_id: 7,
          ecclesiastical_year_id: 2026,
          investiture_status: investitureStatus,
          locked_for_validation: false,
        });
        const fileStorage = (service as any).fileStorage;
        fileStorage.upload.mockResolvedValue({
          url: 'https://r2.example/class/123.pdf',
        });
        fileStorage.getSignedDownloadUrl.mockResolvedValue(
          'https://signed.example/class/123.pdf',
        );

        await expect(
          (service as any).uploadSectionFile(
            'user-1',
            'user-1',
            7,
            101,
            {
              buffer: Buffer.from('pdf'),
              mimetype: 'application/pdf',
              originalname: 'evidence.pdf',
            },
            901,
          ),
        ).resolves.toBeDefined();
      },
    );

    it('blocks submit, upload and delete while that enrollment has a pending request', async () => {
      mockPrismaService.enrollments.findUnique.mockResolvedValue({
        enrollment_id: 901,
        user_id: 'user-1',
        class_id: 7,
        ecclesiastical_year_id: 2026,
        investiture_status: 'IN_PROGRESS',
        locked_for_validation: false,
        record_kind: 'OPERATIONAL',
      });
      mockPrismaService.investiture_authorization_people.findFirst.mockResolvedValue(
        { person_id: 'pending-person' },
      );
      mockPrismaService.class_section_progress.findFirst.mockResolvedValue({
        section_progress_id: 123,
        section_id: 101,
        status: 'PENDING',
        evidence_files: [{ evidence_file_id: 55 }],
      });
      mockPrismaService.evidence_files.findFirst.mockResolvedValue({
        evidence_file_id: 55,
        file_url: 'https://r2.example/class/123.pdf',
        uploaded_by: {
          name: 'A',
          paternal_last_name: 'B',
          maternal_last_name: 'C',
        },
      });
      const fileStorage = (service as any).fileStorage;

      await expect(
        (service as any).submitSection('user-1', 'user-1', 7, 101, 901),
      ).rejects.toMatchObject({
        code: ErrorCode.INVESTITURE_REQUEST_PROGRESS_LOCKED,
      });
      await expect(
        (service as any).uploadSectionFile(
          'user-1',
          'user-1',
          7,
          101,
          {
            buffer: Buffer.from('pdf'),
            mimetype: 'application/pdf',
            originalname: 'evidence.pdf',
          },
          901,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.INVESTITURE_REQUEST_PROGRESS_LOCKED,
      });
      await expect(
        (service as any).deleteSectionFile('user-1', 'user-1', 7, 101, 55, 901),
      ).rejects.toMatchObject({
        code: ErrorCode.INVESTITURE_REQUEST_PROGRESS_LOCKED,
      });

      expect(
        mockPrismaService.class_section_progress.update,
      ).not.toHaveBeenCalled();
      expect(mockPrismaService.evidence_files.create).not.toHaveBeenCalled();
      expect(mockPrismaService.evidence_files.update).not.toHaveBeenCalled();
      expect(fileStorage.upload).not.toHaveBeenCalled();
      expect(fileStorage.deleteMany).not.toHaveBeenCalled();
    });

    it('throws CLASS_PROGRESS_LOCKED on delete when enrollment is locked', async () => {
      mockPrismaService.enrollments.findUnique.mockResolvedValue({
        enrollment_id: 901,
        user_id: 'user-1',
        class_id: 7,
        ecclesiastical_year_id: 2026,
        investiture_status: 'IN_PROGRESS',
        locked_for_validation: true,
      });

      await expect(
        (service as any).deleteSectionFile('user-1', 'user-1', 7, 101, 55, 901),
      ).rejects.toMatchObject({
        code: ErrorCode.CLASS_PROGRESS_LOCKED,
      });
    });

    it.each(['INVESTIDO', 'EXPIRED'])(
      'throws CLASS_PROGRESS_LOCKED on delete when investiture_status is %s',
      async (investitureStatus) => {
        mockPrismaService.enrollments.findUnique.mockResolvedValue({
          enrollment_id: 901,
          user_id: 'user-1',
          class_id: 7,
          ecclesiastical_year_id: 2026,
          investiture_status: investitureStatus,
          locked_for_validation: false,
        });

        await expect(
          (service as any).deleteSectionFile(
            'user-1',
            'user-1',
            7,
            101,
            55,
            901,
          ),
        ).rejects.toMatchObject({
          code: ErrorCode.CLASS_PROGRESS_LOCKED,
        });
      },
    );

    // Un expediente de la cadena anterior ya liberado (locked_for_validation=false)
    // sigue siendo editable: solo bloquean el candado y los estados terminales.
    it.each([
      'IN_PROGRESS',
      'REJECTED',
      'SUBMITTED_FOR_VALIDATION',
      'CLUB_APPROVED',
      'COORDINATOR_APPROVED',
      'FIELD_APPROVED',
      'APPROVED',
    ])(
      'allows delete when investiture_status is %s',
      async (investitureStatus) => {
        mockPrismaService.enrollments.findUnique.mockResolvedValue({
          enrollment_id: 901,
          user_id: 'user-1',
          class_id: 7,
          ecclesiastical_year_id: 2026,
          investiture_status: investitureStatus,
          locked_for_validation: false,
        });
        mockPrismaService.class_section_progress.findFirst.mockResolvedValue({
          section_progress_id: 123,
        });
        mockPrismaService.evidence_files.findFirst.mockResolvedValue({
          evidence_file_id: 55,
          file_url: 'https://r2.example/class/123.pdf',
          uploaded_by: {
            name: 'A',
            paternal_last_name: 'B',
            maternal_last_name: 'C',
          },
        });
        mockPrismaService.evidence_files.update.mockResolvedValue({
          evidence_file_id: 55,
          active: false,
          file_url: 'https://r2.example/class/123.pdf',
          file_name: 'Evidencia 01.pdf',
          file_type: 'document',
          uploaded_at: new Date('2026-05-10T00:00:00.000Z'),
          uploaded_by: {
            name: 'A',
            paternal_last_name: 'B',
            maternal_last_name: 'C',
          },
        });
        const fileStorage = (service as any).fileStorage;
        fileStorage.extractKeyFromPublicUrl.mockReturnValue('class/123.pdf');
        fileStorage.deleteMany.mockResolvedValue(undefined);

        await expect(
          (service as any).deleteSectionFile(
            'user-1',
            'user-1',
            7,
            101,
            55,
            901,
          ),
        ).resolves.toBeDefined();
      },
    );
  });

  // FP3-45: a linked device is the child's own account (actor === target), so
  // the route owner rule is satisfied for the child's own userId. The only
  // handle left to reach a SIBLING's progress through that userId is the
  // optional `enrollmentId`; the service must refuse an enrollment that is not
  // the target's, before any access check, upload, insert or update.
  describe('a linked device passing its own userId with a sibling enrollmentId', () => {
    const CHILD = 'child-1';
    const SIBLING = 'sibling-1';
    const SIBLING_ENROLLMENT = 902;

    beforeEach(() => {
      mockPrismaService.enrollments.findUnique.mockResolvedValue({
        enrollment_id: SIBLING_ENROLLMENT,
        user_id: SIBLING,
        class_id: 7,
        ecclesiastical_year_id: 2026,
        investiture_status: 'EN_PROGRESO',
        locked_for_validation: false,
        record_kind: 'OPERATIONAL',
      });
    });

    const expectNothingWritten = () => {
      expect(
        mockClassProgressAccessService.assertCanAccessProgress,
      ).not.toHaveBeenCalled();
      expect(mockPrismaService.$transaction).not.toHaveBeenCalled();
      expect(
        mockPrismaService.class_section_progress.create,
      ).not.toHaveBeenCalled();
      expect(
        mockPrismaService.class_section_progress.update,
      ).not.toHaveBeenCalled();
      expect(mockPrismaService.evidence_files.create).not.toHaveBeenCalled();
      expect(mockPrismaService.evidence_files.update).not.toHaveBeenCalled();
      expect((service as any).fileStorage.upload).not.toHaveBeenCalled();
      expect(
        mockGuardianNotifications.onDependentEvidenceUploaded,
      ).not.toHaveBeenCalled();
    };

    it('upload is CLASS_ENROLLMENT_NOT_FOUND and writes nothing', async () => {
      await expect(
        (service as any).uploadSectionFile(
          CHILD,
          CHILD,
          7,
          101,
          {
            buffer: Buffer.from('pdf'),
            mimetype: 'application/pdf',
            originalname: 'evidence.pdf',
          },
          SIBLING_ENROLLMENT,
        ),
      ).rejects.toMatchObject({ code: ErrorCode.CLASS_ENROLLMENT_NOT_FOUND });
      expectNothingWritten();
    });

    it('submit is CLASS_ENROLLMENT_NOT_FOUND and writes nothing', async () => {
      await expect(
        (service as any).submitSection(
          CHILD,
          CHILD,
          7,
          101,
          SIBLING_ENROLLMENT,
        ),
      ).rejects.toMatchObject({ code: ErrorCode.CLASS_ENROLLMENT_NOT_FOUND });
      expectNothingWritten();
    });

    it('delete is CLASS_ENROLLMENT_NOT_FOUND and writes nothing', async () => {
      await expect(
        (service as any).deleteSectionFile(
          CHILD,
          CHILD,
          7,
          101,
          55,
          SIBLING_ENROLLMENT,
        ),
      ).rejects.toMatchObject({ code: ErrorCode.CLASS_ENROLLMENT_NOT_FOUND });
      expectNothingWritten();
    });

    it('read is CLASS_ENROLLMENT_NOT_FOUND and returns no progress', async () => {
      await expect(
        service.getUserProgress(CHILD, 7, SIBLING_ENROLLMENT, CHILD),
      ).rejects.toMatchObject({ code: ErrorCode.CLASS_ENROLLMENT_NOT_FOUND });
      expect(
        mockClassProgressAccessService.assertCanAccessProgress,
      ).not.toHaveBeenCalled();
      expect(
        mockPrismaService.class_section_progress.findMany,
      ).not.toHaveBeenCalled();
    });
  });

  describe('findOne', () => {
    it('includes active prerequisites and excludes inactive ones via query filter', async () => {
      mockPrismaService.classes.findUnique.mockResolvedValue({
        class_id: 7,
        name: 'Compañero',
        description: null,
        club_type_id: 1,
        advanced_enabled: false,
        available_from_year_id: null,
        available_until_year_id: null,
        min_duration_years: 1,
        max_duration_years: 1,
        club_types: { name: 'Aventureros' },
        translations: [],
        prerequisites: [
          {
            class_prerequisite_id: 1,
            prerequisite: { class_id: 5, name: 'Amigo' },
          },
        ],
        class_modules: [],
      });

      const result = await service.findOne(7);

      expect(result.prerequisites).toEqual([{ class_id: 5, name: 'Amigo' }]);
      expect(mockPrismaService.classes.findUnique).toHaveBeenCalledWith(
        expect.objectContaining({
          include: expect.objectContaining({
            prerequisites: expect.objectContaining({
              where: { active: true },
            }),
          }),
        }),
      );
    });
  });

  describe('getClassHonors', () => {
    it('returns active class-honor relations for an existing class', async () => {
      mockPrismaService.classes.findFirst.mockResolvedValue({ class_id: 7 });
      mockPrismaService.class_honors.findMany.mockResolvedValue([
        {
          class_honor_id: 1,
          honor_id: 50,
          module_id: null,
          relation_type: 'RECOMMENDED',
          honor: {
            honor_id: 50,
            name: 'Nudos',
            honor_image: null,
            material_url: 'https://cdn/nudos.pdf',
            honors_category_id: 2,
            skill_level: 1,
          },
          module: null,
        },
        {
          class_honor_id: 2,
          honor_id: 51,
          module_id: 12,
          relation_type: 'REQUIRED',
          honor: {
            honor_id: 51,
            name: 'Primeros Auxilios',
            honor_image: 'https://cdn/honor.png',
            material_url: null,
            honors_category_id: 3,
            skill_level: 2,
          },
          module: { module_id: 12, name: 'Vida al aire libre' },
        },
      ]);

      const result = await service.getClassHonors(7);

      expect(result).toEqual([
        {
          class_honor_id: 1,
          relation_type: 'RECOMMENDED',
          module_id: null,
          module_name: null,
          honor: expect.objectContaining({
            honor_id: 50,
            name: 'Nudos',
            material_url: 'https://cdn/nudos.pdf',
          }),
          user_status: null,
        },
        {
          class_honor_id: 2,
          relation_type: 'REQUIRED',
          module_id: 12,
          module_name: 'Vida al aire libre',
          honor: expect.objectContaining({
            honor_id: 51,
            name: 'Primeros Auxilios',
            material_url: null,
          }),
          user_status: null,
        },
      ]);
      expect(mockPrismaService.users_honors.findMany).not.toHaveBeenCalled();
    });

    it('throws CLASS_NOT_FOUND when class does not exist', async () => {
      mockPrismaService.classes.findFirst.mockResolvedValue(null);

      await expect(service.getClassHonors(999)).rejects.toMatchObject({
        code: ErrorCode.CLASS_NOT_FOUND,
      });
    });

    it('includes user_status when userId is provided', async () => {
      mockPrismaService.classes.findFirst.mockResolvedValue({ class_id: 7 });
      mockPrismaService.class_honors.findMany.mockResolvedValue([
        {
          class_honor_id: 1,
          honor_id: 50,
          module_id: null,
          relation_type: 'RECOMMENDED',
          honor: {
            honor_id: 50,
            name: 'Nudos',
            honor_image: null,
            material_url: null,
            honors_category_id: 2,
            skill_level: 1,
          },
          module: null,
        },
      ]);
      mockPrismaService.users_honors.findMany.mockResolvedValue([
        { honor_id: 50, validation_status: 'VALIDATED' },
      ]);

      const result = await service.getClassHonors(7, 'user-1');

      expect(result[0].user_status).toBe('VALIDATED');
      expect(mockPrismaService.users_honors.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            user_id: 'user-1',
            honor_id: { in: [50] },
          }),
        }),
      );
    });
  });

  describe('enrollUser', () => {
    // Reusable mock for prisma.$transaction
    //
    // enrollments.findFirst is called up to 4 times in enrollUser:
    //   1. GM investiture pre-condition check (step 2, only if requires_invested_gm)
    //   2. Last enrollment for display-order validation (step 3, any investiture_status,
    //      cross_type_enrollment=false, ordered by display_order desc)
    //   3. Invested Guía Mayor (GM-01) check (step 4, Aventureros/Conquistadores only)
    //   4. Target class already INVESTIDO (step 4, Aventureros/Conquistadores only)
    //
    // ecclesiasticalYear provides targetYear (start_date used for year comparison in step 3).
    // The lastEnrollment result must include ecclesiastical_year: { start_date } when non-null.
    //
    // club_types.findMany is called only for Aventureros/Conquistadores pool check (step 4).
    // For GM classes the pool check uses club_type_id directly — no findMany call.
    //
    // targetClass MUST include club_types: { name } so the service can classify the pool
    // without relying on hardcoded exact-match strings.
    const setupTransactionMock = (mocks: {
      clubTypes?: any[];
      targetClass?: any;
      findFirstResults?: any[];
      activeCount?: number;
      countResults?: number[];
      existingEnrollment?: any;
      createResult?: any;
      updateResult?: any;
      ecclesiasticalYear?: any;
      prerequisites?: any[];
      investedEnrollments?: any[];
    }) => {
      // Build a findFirst that returns successive values from the array
      const findFirstResults = mocks.findFirstResults ?? [null];
      let findFirstCallIndex = 0;
      let countCallIndex = 0;
      const findFirstFn = jest.fn().mockImplementation(() => {
        const result = findFirstResults[findFirstCallIndex] ?? null;
        findFirstCallIndex++;
        return Promise.resolve(result);
      });

      const txMock = {
        club_types: {
          findMany: jest
            .fn()
            .mockResolvedValue(
              mocks.clubTypes ?? [{ club_type_id: 1 }, { club_type_id: 2 }],
            ),
        },
        classes: {
          findUnique: jest.fn().mockResolvedValue(mocks.targetClass ?? null),
        },
        class_prerequisites: {
          findMany: jest.fn().mockResolvedValue(mocks.prerequisites ?? []),
        },
        enrollments: {
          findFirst: findFirstFn,
          findMany: jest
            .fn()
            .mockResolvedValue(mocks.investedEnrollments ?? []),
          count: jest.fn().mockImplementation(() => {
            if (mocks.countResults) {
              const next = mocks.countResults[countCallIndex] ?? 0;
              countCallIndex += 1;
              return Promise.resolve(next);
            }
            return Promise.resolve(mocks.activeCount ?? 0);
          }),
          findUnique: jest
            .fn()
            .mockResolvedValue(mocks.existingEnrollment ?? null),
          create: jest
            .fn()
            .mockResolvedValue(mocks.createResult ?? { enrollment_id: 1 }),
          update: jest
            .fn()
            .mockResolvedValue(mocks.updateResult ?? { enrollment_id: 1 }),
        },
        ecclesiastical_years: {
          findUnique: jest.fn().mockResolvedValue(
            mocks.ecclesiasticalYear ?? {
              start_date: new Date('2099-01-01'),
              end_date: new Date('2099-12-31'),
            },
          ),
        },
      };

      // Note: mockPrismaService.$transaction is already defined in the module setup (jest.fn())
      mockPrismaService.$transaction.mockImplementation(
        async (callback: (tx: any) => Promise<any>) => callback(txMock),
      );

      return txMock;
    };

    const userId = 'test-user-uuid';
    const classId = 10;
    const yearId = 1;

    it('should block enrollment when the class is not available for the target ecclesiastical year', async () => {
      setupTransactionMock({
        targetClass: {
          class_id: 10,
          club_type_id: 1,
          requires_invested_gm: false,
          display_order: 1,
          available_from_year: null,
          available_until_year: { start_date: new Date('2025-01-01') },
          club_types: { name: 'Aventureros' },
        },
        ecclesiasticalYear: {
          start_date: new Date('2026-01-01'),
          end_date: new Date('2026-12-31'),
        },
      });

      await expect(
        service.enrollUser(userId, classId, yearId),
      ).rejects.toMatchObject({ code: ErrorCode.CLASS_NOT_AVAILABLE_FOR_YEAR });
    });

    it('should allow first enrollment in Aventureros when no active enrollments exist', async () => {
      // findFirst call: lastEnrollment (null = first-ever, early return)
      setupTransactionMock({
        targetClass: {
          class_id: 10,
          club_type_id: 1,
          requires_invested_gm: false,
          display_order: 1,
          club_types: { name: 'Aventureros' },
        },
        findFirstResults: [null],
        activeCount: 0,
        createResult: { enrollment_id: 1, class_id: 10 },
      });

      const result = await service.enrollUser(userId, classId, yearId);
      expect(result).toMatchObject({ enrollment_id: 1, class_id: 10 });
    });

    it('should block Conquistadores enrollment when 1 active Aventureros enrollment exists', async () => {
      // findFirst call: lastEnrollment (null), then enrollment limit fires with activeCount: 1
      setupTransactionMock({
        targetClass: {
          class_id: 10,
          club_type_id: 2,
          requires_invested_gm: false,
          display_order: 1,
          club_types: { name: 'Conquistadores' },
        },
        findFirstResults: [null],
        activeCount: 1,
      });

      await expect(
        service.enrollUser(userId, classId, yearId),
      ).rejects.toMatchObject({
        code: ErrorCode.CLASS_MAX_AVENTU_CONQUIS_ACTIVE,
      });
    });

    it('should block Aventureros enrollment when 1 active Conquistadores enrollment exists', async () => {
      setupTransactionMock({
        targetClass: {
          class_id: 10,
          club_type_id: 1,
          requires_invested_gm: false,
          display_order: 1,
          club_types: { name: 'Aventureros' },
        },
        findFirstResults: [null],
        activeCount: 1,
      });

      await expect(
        service.enrollUser(userId, classId, yearId),
      ).rejects.toMatchObject({
        code: ErrorCode.CLASS_MAX_AVENTU_CONQUIS_ACTIVE,
      });
    });

    it('should block GM class with requires_invested_gm when no prior investiture', async () => {
      // findFirst call 1: GM investiture check → null → throws ForbiddenException
      setupTransactionMock({
        targetClass: {
          class_id: 10,
          club_type_id: 3,
          requires_invested_gm: true,
          display_order: 1,
          club_types: { name: 'Guías Mayores' },
        },
        findFirstResults: [null],
      });

      await expect(
        service.enrollUser(userId, classId, yearId),
      ).rejects.toMatchObject({
        code: ErrorCode.CLASS_GM_INVESTITURE_REQUIRED,
      });
    });

    it('should allow GM class with requires_invested_gm when INVESTIDO exists', async () => {
      // findFirst calls:
      //   1. GM investiture check → found (INVESTIDO in GM)
      //   2. lastEnrollment for display-order → display_order 1 in previous year
      //      target year is later → maxAllowedOrder = 1+1 = 2 = target → ALLOW
      const txMock = setupTransactionMock({
        targetClass: {
          class_id: 10,
          club_type_id: 3,
          requires_invested_gm: true,
          display_order: 2,
          club_types: { name: 'Guías Mayores' },
        },
        findFirstResults: [
          { enrollment_id: 99, investiture_status: 'INVESTIDO' },
          {
            enrollment_id: 99,
            investiture_status: 'INVESTIDO',
            classes: { display_order: 1 },
            ecclesiastical_year: { start_date: new Date('2025-01-01') },
          },
        ],
        ecclesiasticalYear: {
          start_date: new Date('2026-01-01'),
          end_date: new Date('2026-12-31'),
        },
        activeCount: 0,
        createResult: { enrollment_id: 2, class_id: 10 },
      });

      const result = await service.enrollUser(userId, classId, yearId);
      expect(result).toMatchObject({ enrollment_id: 2, class_id: 10 });
      expect(txMock.enrollments.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            user_id: userId,
            investiture_status: 'INVESTIDO',
          }),
        }),
      );
      const investitureWhere = txMock.enrollments.findFirst.mock.calls[0][0]
        .where as Record<string, unknown>;
      expect(investitureWhere).not.toHaveProperty('record_kind');
    });

    it('should allow GM class without requires_invested_gm (no investiture needed)', async () => {
      // findFirst call: lastEnrollment (null = first-ever, early return)
      setupTransactionMock({
        targetClass: {
          class_id: 10,
          club_type_id: 3,
          requires_invested_gm: false,
          display_order: 1,
          club_types: { name: 'Guías Mayores' },
        },
        findFirstResults: [null],
        activeCount: 0,
        createResult: { enrollment_id: 3, class_id: 10 },
      });

      const result = await service.enrollUser(userId, classId, yearId);
      expect(result).toMatchObject({ enrollment_id: 3, class_id: 10 });
    });

    it('should block enrollment when an explicit prerequisite is not INVESTIDO', async () => {
      setupTransactionMock({
        targetClass: {
          class_id: 10,
          club_type_id: 1,
          requires_invested_gm: false,
          display_order: 2,
          club_types: { name: 'Aventureros' },
        },
        findFirstResults: [null],
        prerequisites: [
          {
            prerequisite_class_id: 5,
            prerequisite: { class_id: 5, name: 'Amigo' },
          },
        ],
        investedEnrollments: [],
      });

      await expect(
        service.enrollUser(userId, classId, yearId),
      ).rejects.toMatchObject({
        code: ErrorCode.CLASS_PREREQUISITE_NOT_MET,
      });
    });

    it('should allow enrollment when prerequisite class is INVESTIDO', async () => {
      const txMock = setupTransactionMock({
        targetClass: {
          class_id: 10,
          club_type_id: 1,
          requires_invested_gm: false,
          display_order: 2,
          club_types: { name: 'Aventureros' },
        },
        // lastEnrollment at display_order 1 from previous year → maxAllowed = 1+1 = 2 = target
        findFirstResults: [
          {
            enrollment_id: 1,
            investiture_status: 'INVESTIDO',
            classes: { display_order: 1 },
            ecclesiastical_year: { start_date: new Date('2025-01-01') },
          },
        ],
        ecclesiasticalYear: {
          start_date: new Date('2026-01-01'),
          end_date: new Date('2026-12-31'),
        },
        prerequisites: [
          {
            prerequisite_class_id: 5,
            prerequisite: { class_id: 5, name: 'Amigo' },
          },
        ],
        investedEnrollments: [{ class_id: 5 }],
        activeCount: 0,
        createResult: { enrollment_id: 4, class_id: 10 },
      });

      const result = await service.enrollUser(userId, classId, yearId);
      expect(result).toMatchObject({ enrollment_id: 4, class_id: 10 });
      expect(txMock.enrollments.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            user_id: userId,
            investiture_status: 'INVESTIDO',
            class_id: { in: [5] },
          }),
        }),
      );
      const prerequisiteWhere = txMock.enrollments.findMany.mock.calls[0][0]
        .where as Record<string, unknown>;
      expect(prerequisiteWhere).not.toHaveProperty('record_kind');
    });

    it('should ignore inactive prerequisites by querying only active ones', async () => {
      const txMock = setupTransactionMock({
        targetClass: {
          class_id: 10,
          club_type_id: 1,
          requires_invested_gm: false,
          display_order: 1,
          club_types: { name: 'Aventureros' },
        },
        findFirstResults: [null],
        prerequisites: [],
        activeCount: 0,
        createResult: { enrollment_id: 5, class_id: 10 },
      });

      const result = await service.enrollUser(userId, classId, yearId);
      expect(result).toMatchObject({ enrollment_id: 5, class_id: 10 });
      expect(txMock.class_prerequisites.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { class_id: classId, active: true },
        }),
      );
    });

    it('should block GM enrollment when 1 active GM enrollment already exists', async () => {
      // findFirst call: lastEnrollment (null = first-ever), then enrollment limit fires
      setupTransactionMock({
        targetClass: {
          class_id: 10,
          club_type_id: 3,
          requires_invested_gm: false,
          display_order: 1,
          club_types: { name: 'Guías Mayores' },
        },
        findFirstResults: [null],
        activeCount: 1,
      });

      await expect(
        service.enrollUser(userId, classId, yearId),
      ).rejects.toMatchObject({ code: ErrorCode.CLASS_MAX_GM_ACTIVE });
    });

    it('should block reactivation when enrollment limit is reached', async () => {
      setupTransactionMock({
        targetClass: {
          class_id: 10,
          club_type_id: 1,
          requires_invested_gm: false,
          display_order: 1,
          club_types: { name: 'Aventureros' },
        },
        findFirstResults: [null],
        activeCount: 1,
        existingEnrollment: { enrollment_id: 5, active: false },
      });

      await expect(
        service.enrollUser(userId, classId, yearId),
      ).rejects.toMatchObject({
        code: ErrorCode.CLASS_MAX_AVENTU_CONQUIS_ACTIVE,
      });
    });

    it('should allow reactivation when under enrollment limit', async () => {
      setupTransactionMock({
        targetClass: {
          class_id: 10,
          club_type_id: 1,
          requires_invested_gm: false,
          display_order: 1,
          club_types: { name: 'Aventureros' },
        },
        findFirstResults: [null],
        activeCount: 0,
        existingEnrollment: { enrollment_id: 5, active: false },
        updateResult: { enrollment_id: 5, active: true },
      });

      const result = await service.enrollUser(userId, classId, yearId);
      expect(result).toMatchObject({ enrollment_id: 5, active: true });
    });

    it('should classify club type using partial name match (unaccented DB variant)', async () => {
      // Simulates a DB that stores "Guias Mayores" without the accent on the i.
      // The service uses contains('guia') so it still resolves to the GM pool.
      setupTransactionMock({
        targetClass: {
          class_id: 10,
          club_type_id: 3,
          requires_invested_gm: false,
          display_order: 1,
          club_types: { name: 'Guias Mayores' },
        },
        findFirstResults: [null],
        activeCount: 0,
        createResult: { enrollment_id: 3, class_id: 10 },
      });

      const result = await service.enrollUser(userId, classId, yearId);
      expect(result).toMatchObject({ enrollment_id: 3, class_id: 10 });
    });

    it('should throw NotFoundException when target class does not exist', async () => {
      setupTransactionMock({
        targetClass: null,
      });

      await expect(
        service.enrollUser(userId, classId, yearId),
      ).rejects.toMatchObject({ code: ErrorCode.CLASS_NOT_FOUND });
    });

    it('should throw NotFoundException when target class is inactive', async () => {
      setupTransactionMock({
        targetClass: {
          class_id: 10,
          active: false,
          club_type_id: 1,
          requires_invested_gm: false,
          display_order: 1,
          club_types: { name: 'Aventureros' },
        },
      });

      await expect(
        service.enrollUser(userId, classId, yearId),
      ).rejects.toMatchObject({ code: ErrorCode.CLASS_NOT_FOUND });
    });

    it('should throw ConflictException when enrollment already exists and is active (regression)', async () => {
      setupTransactionMock({
        targetClass: {
          class_id: 10,
          club_type_id: 1,
          requires_invested_gm: false,
          display_order: 1,
        },
        findFirstResults: [null],
        activeCount: 0,
        existingEnrollment: { enrollment_id: 7, active: true },
      });

      await expect(
        service.enrollUser(userId, classId, yearId),
      ).rejects.toMatchObject({ code: ErrorCode.CLASS_ALREADY_ENROLLED });
    });

    it('does not adopt a HISTORICAL_CERTIFICATE enrollment as operational', async () => {
      setupTransactionMock({
        targetClass: {
          class_id: 10,
          club_type_id: 3,
          requires_invested_gm: false,
          display_order: 1,
          club_types: { name: 'Guías Mayores' },
        },
        findFirstResults: [null],
        activeCount: 0,
        existingEnrollment: {
          enrollment_id: 15,
          active: false,
          record_kind: 'HISTORICAL_CERTIFICATE',
        },
      });

      await expect(
        service.enrollUser(userId, classId, yearId),
      ).rejects.toMatchObject({ code: ErrorCode.CLASS_ALREADY_ENROLLED });
    });

    it('does not create a second Guía Mayor GM-01 enrollment when a prior row exists', async () => {
      setupTransactionMock({
        targetClass: {
          class_id: 10,
          club_type_id: 3,
          requires_invested_gm: false,
          display_order: 1,
          asset_code: 'GM-01',
          club_types: { name: 'Guías Mayores' },
        },
        findFirstResults: [
          null,
          { enrollment_id: 15, record_kind: 'HISTORICAL_CERTIFICATE' },
        ],
        activeCount: 0,
      });

      await expect(
        service.enrollUser(userId, classId, yearId),
      ).rejects.toMatchObject({ code: ErrorCode.CLASS_ALREADY_ENROLLED });
    });

    describe('cross-type enrollment for invested Guía Mayor', () => {
      const aventurerosClass = {
        class_id: 10,
        club_type_id: 1,
        requires_invested_gm: false,
        display_order: 1,
        club_types: { name: 'Aventureros' },
      };

      it('should enroll an invested GM in Aventureros and mark the row as cross-type', async () => {
        const txMock = setupTransactionMock({
          targetClass: aventurerosClass,
          // findFirst[0]: lastEnrollment (null = first-ever, early return)
          // findFirst[1]: investedGuiaMayor → found INVESTIDO
          // findFirst[2]: investedInTargetClass → null
          findFirstResults: [
            null,
            { enrollment_id: 50, investiture_status: 'INVESTIDO' },
            null,
          ],
          activeCount: 0,
          createResult: {
            enrollment_id: 9,
            class_id: 10,
            cross_type_enrollment: true,
          },
        });

        const result = await service.enrollUser(userId, classId, yearId);

        expect(result).toMatchObject({
          enrollment_id: 9,
          cross_type_enrollment: true,
        });
        expect(txMock.enrollments.create).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({
              user_id: userId,
              class_id: classId,
              ecclesiastical_year_id: yearId,
              cross_type_enrollment: true,
            }),
          }),
        );
        const investedGmWhere = txMock.enrollments.findFirst.mock.calls.find(
          (call) =>
            call[0]?.where?.classes?.asset_code !== undefined ||
            call[0]?.where?.investiture_status === 'INVESTIDO',
        )?.[0]?.where as Record<string, unknown> | undefined;
        expect(investedGmWhere).toEqual(
          expect.objectContaining({
            user_id: userId,
            investiture_status: 'INVESTIDO',
          }),
        );
        expect(investedGmWhere).not.toHaveProperty('record_kind');
      });

      it('should reactivate an inactive Aventureros enrollment as cross-type for an invested GM', async () => {
        const txMock = setupTransactionMock({
          targetClass: aventurerosClass,
          // findFirst[0]: lastEnrollment (null), findFirst[1]: investedGM, findFirst[2]: investedInTarget
          findFirstResults: [
            null,
            { enrollment_id: 50, investiture_status: 'INVESTIDO' },
            null,
          ],
          activeCount: 0,
          existingEnrollment: { enrollment_id: 5, active: false },
          updateResult: {
            enrollment_id: 5,
            active: true,
            cross_type_enrollment: true,
          },
        });

        const result = await service.enrollUser(userId, classId, yearId);

        expect(result).toMatchObject({
          enrollment_id: 5,
          cross_type_enrollment: true,
        });
        expect(txMock.enrollments.update).toHaveBeenCalledWith(
          expect.objectContaining({
            data: {
              active: true,
              cross_type_enrollment: true,
            },
          }),
        );
      });

      it('should block a second Aventureros/Conquistadores class even for an invested GM', async () => {
        setupTransactionMock({
          targetClass: {
            ...aventurerosClass,
            club_type_id: 2,
            club_types: { name: 'Conquistadores' },
          },
          findFirstResults: [
            null,
            { enrollment_id: 50, investiture_status: 'INVESTIDO' },
            null,
          ],
          activeCount: 1,
        });

        await expect(
          service.enrollUser(userId, classId, yearId),
        ).rejects.toMatchObject({
          code: ErrorCode.CLASS_MAX_AVENTU_CONQUIS_ACTIVE,
        });
      });

      it('should block cross-type enrollment when the target class is already invested', async () => {
        setupTransactionMock({
          targetClass: aventurerosClass,
          findFirstResults: [
            null,
            { enrollment_id: 50, investiture_status: 'INVESTIDO' },
            { enrollment_id: 8, investiture_status: 'INVESTIDO' },
          ],
        });

        await expect(
          service.enrollUser(userId, classId, yearId),
        ).rejects.toMatchObject({
          code: ErrorCode.CLASS_ALREADY_INVESTED,
        });
      });

      it('should block a non-invested GM from adding Aventureros while another class is active', async () => {
        setupTransactionMock({
          targetClass: aventurerosClass,
          // findFirst[0]: lastEnrollment (null), findFirst[1]: investedGM (null), findFirst[2]: investedInTarget (null)
          findFirstResults: [null, null, null],
          countResults: [0, 1],
        });

        await expect(
          service.enrollUser(userId, classId, yearId),
        ).rejects.toMatchObject({
          code: ErrorCode.CLASS_CROSS_TYPE_GM_REQUIRED,
        });
      });
    });

    // ========================================
    // DISPLAY-ORDER PROGRESSION TESTS
    // ========================================

    describe('display-order progression restriction', () => {
      it('should block enrollment when target display_order exceeds last enrollment + 1', async () => {
        // lastEnrollment at display_order 2 (same year), target 4 → maxAllowed=2, BLOCK
        setupTransactionMock({
          targetClass: {
            class_id: 10,
            club_type_id: 1,
            requires_invested_gm: false,
            display_order: 4,
            club_types: { name: 'Aventureros' },
          },
          findFirstResults: [
            {
              enrollment_id: 50,
              investiture_status: 'INVESTIDO',
              classes: { display_order: 2 },
              ecclesiastical_year: { start_date: new Date('2026-01-01') },
            },
          ],
          ecclesiasticalYear: {
            start_date: new Date('2026-01-01'),
            end_date: new Date('2026-12-31'),
          },
          activeCount: 0,
        });

        await expect(
          service.enrollUser(userId, classId, yearId),
        ).rejects.toMatchObject({ code: ErrorCode.CLASS_LEVEL_TOO_HIGH });
      });

      it('should allow enrollment when target display_order equals last enrollment + 1 in new year', async () => {
        // lastEnrollment at display_order 2 in previous year → maxAllowed=2+1=3 = target → ALLOW
        setupTransactionMock({
          targetClass: {
            class_id: 10,
            club_type_id: 1,
            requires_invested_gm: false,
            display_order: 3,
            club_types: { name: 'Aventureros' },
          },
          findFirstResults: [
            {
              enrollment_id: 50,
              investiture_status: 'INVESTIDO',
              classes: { display_order: 2 },
              ecclesiastical_year: { start_date: new Date('2025-01-01') },
            },
          ],
          ecclesiasticalYear: {
            start_date: new Date('2026-01-01'),
            end_date: new Date('2026-12-31'),
          },
          activeCount: 0,
          createResult: { enrollment_id: 10, class_id: 10 },
        });

        const result = await service.enrollUser(userId, classId, yearId);
        expect(result).toMatchObject({ enrollment_id: 10, class_id: 10 });
      });

      it('should allow re-enrollment in lower class (display_order <= max)', async () => {
        // lastEnrollment at display_order 3 (same year) → maxAllowed=3, target 2 ≤ 3 → ALLOW
        setupTransactionMock({
          targetClass: {
            class_id: 10,
            club_type_id: 1,
            requires_invested_gm: false,
            display_order: 2,
            club_types: { name: 'Aventureros' },
          },
          findFirstResults: [
            {
              enrollment_id: 50,
              investiture_status: 'INVESTIDO',
              classes: { display_order: 3 },
              ecclesiastical_year: { start_date: new Date('2026-01-01') },
            },
          ],
          ecclesiasticalYear: {
            start_date: new Date('2026-01-01'),
            end_date: new Date('2026-12-31'),
          },
          activeCount: 0,
          createResult: { enrollment_id: 11, class_id: 10 },
        });

        const result = await service.enrollUser(userId, classId, yearId);
        expect(result).toMatchObject({ enrollment_id: 11 });
      });

      it('should block enrollment above last class in same year', async () => {
        // lastEnrollment at display_order 1 (same year) → maxAllowed=1, target 2 → BLOCK
        setupTransactionMock({
          targetClass: {
            class_id: 10,
            club_type_id: 1,
            requires_invested_gm: false,
            display_order: 2,
          },
          findFirstResults: [
            {
              enrollment_id: 60,
              classes: { display_order: 1 },
              ecclesiastical_year: { start_date: new Date('2026-01-01') },
            },
          ],
          ecclesiasticalYear: {
            start_date: new Date('2026-01-01'),
            end_date: new Date('2026-12-31'),
          },
          activeCount: 0,
        });

        await expect(
          service.enrollUser(userId, classId, yearId),
        ).rejects.toMatchObject({ code: ErrorCode.CLASS_LEVEL_TOO_HIGH });
      });

      it('should allow enrollment at same display_order (same year)', async () => {
        // lastEnrollment at display_order 2 (same year) → maxAllowed=2, target 2 ≤ 2 → ALLOW
        setupTransactionMock({
          targetClass: {
            class_id: 10,
            club_type_id: 1,
            requires_invested_gm: false,
            display_order: 2,
          },
          findFirstResults: [
            {
              enrollment_id: 60,
              classes: { display_order: 2 },
              ecclesiastical_year: { start_date: new Date('2026-01-01') },
            },
          ],
          ecclesiasticalYear: {
            start_date: new Date('2026-01-01'),
            end_date: new Date('2026-12-31'),
          },
          activeCount: 0,
          createResult: { enrollment_id: 12, class_id: 10 },
        });

        const result = await service.enrollUser(userId, classId, yearId);
        expect(result).toMatchObject({ enrollment_id: 12 });
      });

      it('should block next class when last enrollment is in the same year (not INVESTIDO)', async () => {
        // lastEnrollment at display_order 1 (same year, any investiture_status) → maxAllowed=1
        // target 2 > 1 → BLOCK (no advancement within same year)
        setupTransactionMock({
          targetClass: {
            class_id: 10,
            club_type_id: 1,
            requires_invested_gm: false,
            display_order: 2,
          },
          findFirstResults: [
            {
              enrollment_id: 60,
              investiture_status: 'IN_PROGRESS',
              classes: { display_order: 1 },
              ecclesiastical_year: { start_date: new Date('2026-01-01') },
            },
          ],
          ecclesiasticalYear: {
            start_date: new Date('2026-01-01'),
            end_date: new Date('2026-12-31'),
          },
          activeCount: 0,
        });

        await expect(
          service.enrollUser(userId, classId, yearId),
        ).rejects.toMatchObject({ code: ErrorCode.CLASS_LEVEL_TOO_HIGH });
      });

      it('should allow next class when last enrollment is in a previous year', async () => {
        // lastEnrollment at display_order 1 in 2025, target year 2026 (later start_date)
        // → maxAllowed = 1+1 = 2 = target display_order → ALLOW
        setupTransactionMock({
          targetClass: {
            class_id: 10,
            club_type_id: 1,
            requires_invested_gm: false,
            display_order: 2,
          },
          findFirstResults: [
            {
              enrollment_id: 60,
              classes: { display_order: 1 },
              ecclesiastical_year: { start_date: new Date('2025-01-01') },
            },
          ],
          activeCount: 0,
          createResult: { enrollment_id: 13, class_id: 10 },
          ecclesiasticalYear: {
            start_date: new Date('2026-01-01'),
            end_date: new Date('2026-12-31'),
          },
        });

        const result = await service.enrollUser(userId, classId, yearId);
        expect(result).toMatchObject({ enrollment_id: 13 });
      });

      it('should still block skipping classes even in a new year', async () => {
        // lastEnrollment at display_order 1 in previous year → maxAllowed = 1+1 = 2
        // target 3 > 2 → BLOCK (no +2 even across years)
        setupTransactionMock({
          targetClass: {
            class_id: 10,
            club_type_id: 1,
            requires_invested_gm: false,
            display_order: 3,
          },
          findFirstResults: [
            {
              enrollment_id: 60,
              classes: { display_order: 1 },
              ecclesiastical_year: { start_date: new Date('2025-01-01') },
            },
          ],
          activeCount: 0,
          ecclesiasticalYear: {
            start_date: new Date('2026-01-01'),
            end_date: new Date('2026-12-31'),
          },
        });

        await expect(
          service.enrollUser(userId, classId, yearId),
        ).rejects.toMatchObject({ code: ErrorCode.CLASS_LEVEL_TOO_HIGH });
      });

      it('should allow first-ever enrollment regardless of display_order (post-registration)', async () => {
        // No lastEnrollment → early return → allow any display_order
        setupTransactionMock({
          targetClass: {
            class_id: 10,
            club_type_id: 1,
            requires_invested_gm: false,
            display_order: 5,
          },
          findFirstResults: [null],
          activeCount: 0,
          createResult: { enrollment_id: 14, class_id: 10 },
        });

        const result = await service.enrollUser(userId, classId, yearId);
        expect(result).toMatchObject({ enrollment_id: 14 });
      });
    });
  });

  describe('getUserProgress — evidence URL presign concurrency cap', () => {
    // Helper: build a classes.findUnique mock with N sections in one module,
    // and matching sectionProgress rows each with F evidence files.
    const buildEvidenceFixture = (
      sectionCount: number,
      filesPerSection: number,
    ) => {
      const makeEvidenceFile = (id: number) => ({
        evidence_file_id: id,
        file_url: `evidence/file-${id}.pdf`,
        file_name: `file-${id}.pdf`,
        file_type: 'application/pdf',
        uploaded_at: new Date('2026-01-01'),
        uploaded_by: {
          name: 'Test',
          paternal_last_name: 'User',
          maternal_last_name: null,
        },
      });

      const classSections = Array.from({ length: sectionCount }, (_, si) => ({
        section_id: 200 + si,
        name: `Section ${si + 1}`,
      }));

      const sectionProgress = classSections.map((sec, si) => ({
        enrollment_id: 501,
        module_id: 11,
        section_id: sec.section_id,
        score: 90,
        evidences: null,
        active: true,
        status: 'PENDING',
        submitted_at: null,
        validated_at: null,
        rejection_reason: null,
        evidence_files: Array.from({ length: filesPerSection }, (__, fi) =>
          makeEvidenceFile(si * filesPerSection + fi + 1),
        ),
      }));

      const classData = {
        class_id: 7,
        name: 'Amigo',
        class_modules: [
          {
            module_id: 11,
            name: 'Module 1',
            class_sections: classSections,
          },
        ],
      };

      return {
        classData,
        sectionProgress,
        totalFiles: sectionCount * filesPerSection,
      };
    };

    it('signs all evidence files correctly when there are 100+ files (output completeness)', async () => {
      // 5 sections × 20 files = 100 total. Exceeds the cap of 20, so the limiter
      // batches execution — but the output must still contain all 100 signed URLs.
      const { classData, sectionProgress, totalFiles } = buildEvidenceFixture(
        5,
        20,
      );

      mockPrismaService.classes.findUnique.mockResolvedValue(classData);
      mockPrismaService.ecclesiastical_years.findFirst.mockResolvedValue({
        year_id: 2026,
      });
      mockPrismaService.enrollments.findMany.mockResolvedValue([
        {
          enrollment_id: 501,
          user_id: 'user-1',
          class_id: 7,
          ecclesiastical_year_id: 2026,
          investiture_status: 'SUBMITTED_FOR_VALIDATION',
        },
      ]);
      mockPrismaService.class_section_progress.findMany.mockResolvedValue(
        sectionProgress,
      );

      const fileStorage = service['fileStorage'] as unknown as {
        getSignedDownloadUrl: jest.Mock;
      };
      fileStorage.getSignedDownloadUrl.mockImplementation(
        (_bucket: unknown, key: string) => Promise.resolve(`signed://${key}`),
      );

      const result = await service.getUserProgress('user-1', 7);

      const allEvidenceFiles = (result as any).modules
        .flatMap((m: any) => m.sections)
        .flatMap((s: any) => s.evidence_files ?? []);

      expect(allEvidenceFiles).toHaveLength(totalFiles);
      for (const ef of allEvidenceFiles) {
        expect(ef.file_url).toMatch(/^signed:\/\//);
      }
      expect(fileStorage.getSignedDownloadUrl).toHaveBeenCalledTimes(
        totalFiles,
      );
    });

    it('never exceeds 20 concurrent active presign calls under heavy load', async () => {
      // 10 sections × 20 files = 200 evidence entries — the documented worst case.
      // The mock samples EVIDENCE_URL_LIMITER.activeCount on each call to verify
      // the cap held across the entire batch.
      const { classData, sectionProgress, totalFiles } = buildEvidenceFixture(
        10,
        20,
      );

      mockPrismaService.classes.findUnique.mockResolvedValue(classData);
      mockPrismaService.ecclesiastical_years.findFirst.mockResolvedValue({
        year_id: 2026,
      });
      mockPrismaService.enrollments.findMany.mockResolvedValue([
        {
          enrollment_id: 501,
          user_id: 'user-1',
          class_id: 7,
          ecclesiastical_year_id: 2026,
          investiture_status: 'SUBMITTED_FOR_VALIDATION',
        },
      ]);
      mockPrismaService.class_section_progress.findMany.mockResolvedValue(
        sectionProgress,
      );

      const fileStorage = service['fileStorage'] as unknown as {
        getSignedDownloadUrl: jest.Mock;
      };

      let peakActive = 0;
      fileStorage.getSignedDownloadUrl.mockImplementation(
        (_bucket: unknown, key: string) => {
          // activeCount is sampled synchronously at call entry — the limiter
          // has already incremented it for the current slot.
          const current = EVIDENCE_URL_LIMITER.activeCount;
          if (current > peakActive) peakActive = current;
          return Promise.resolve(`signed://${key}`);
        },
      );

      await service.getUserProgress('user-1', 7);

      expect(fileStorage.getSignedDownloadUrl).toHaveBeenCalledTimes(
        totalFiles,
      );
      // The limiter must have held concurrent calls to at most 20.
      expect(peakActive).toBeLessThanOrEqual(20);
      // Sanity: the limiter ran at least one call (not trivially zero).
      expect(peakActive).toBeGreaterThan(0);
    });
  });
});
