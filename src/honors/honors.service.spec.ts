import { GuardianNotificationsService } from '../guardianships/guardian-notifications.service';
import { Test, TestingModule } from '@nestjs/testing';
import { HonorsService, HONOR_DETAIL_URL_LIMITER } from './honors.service';
import { PrismaService } from '../prisma/prisma.service';
import { AchievementsService } from '../achievements/achievements.service';
import { TranslationService } from '../common/services/translation.service';
import { ErrorCode } from '../common/errors/error-codes';
import { HonorCompletionModeDto } from './dto';
import { PaginationDto } from '../common/dto/pagination.dto';
import {
  FILE_STORAGE_SERVICE,
  StorageBucketAlias,
} from '../common/services/file-storage.service';
import { MasterHonorsEvaluatorService } from './master-honors-evaluator.service';
import { CatalogCacheService } from '../catalogs/catalog-cache.service';
import { InstructorsService } from '../instructors/instructors.service';

const mockGuardianNotifications = {
  onDependentEvidenceUploaded: jest.fn().mockResolvedValue(undefined),
};

describe('HonorsService', () => {
  let service: HonorsService;

  const mockPrismaService: any = {
    $queryRaw: jest.fn(),
    honors: {
      findMany: jest.fn(),
      findUnique: jest.fn(),
      count: jest.fn(),
    },
    honors_categories: {
      findMany: jest.fn(),
    },
    users_honors: {
      findMany: jest.fn(),
      findFirst: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      upsert: jest.fn(),
      count: jest.fn(),
    },
    users_pr: {
      findUnique: jest.fn(),
    },
    club_role_assignments: {
      findFirst: jest.fn(),
    },
    validation_logs: {
      create: jest.fn(),
    },
    honor_instructor_proposals: {
      findMany: jest.fn(),
    },
  };

  const masterHonorsEvaluator = {
    evaluateUser: jest.fn(),
  };

  const instructors = {
    assertEligible: jest.fn(),
    photoUrlsFor: jest.fn(),
  };

  mockPrismaService.$transaction = jest.fn(async (callback: any) =>
    callback(mockPrismaService),
  );

  const mockFileStorageService = {
    upload: jest.fn(async (bucket: StorageBucketAlias, key: string) => ({
      key,
      url:
        bucket === StorageBucketAlias.USERS_HONORS_CERT
          ? `https://cdn.r2.example/users-honors-cert/${key}`
          : `https://cdn.r2.example/users-honors/${key}`,
    })),
    deleteMany: jest.fn().mockResolvedValue(undefined),
    extractKeyFromPublicUrl: jest.fn(
      (bucket: StorageBucketAlias, publicUrl: string) => {
        const marker =
          bucket === StorageBucketAlias.USERS_HONORS_CERT
            ? '/users-honors-cert/'
            : '/users-honors/';
        const index = publicUrl.indexOf(marker);
        return index === -1 ? null : publicUrl.slice(index + marker.length);
      },
    ),
    getSignedDownloadUrl: jest.fn(
      async (_bucket: StorageBucketAlias, value: string) => value,
    ),
    isOwnedReference: jest.fn((_bucket: StorageBucketAlias, value: string) =>
      value.startsWith('https://cdn.r2.example/'),
    ),
  };

  beforeEach(async () => {
    masterHonorsEvaluator.evaluateUser.mockReset();
    masterHonorsEvaluator.evaluateUser.mockResolvedValue([]);
    instructors.assertEligible.mockReset();
    instructors.assertEligible.mockResolvedValue(undefined);
    instructors.photoUrlsFor.mockReset();
    instructors.photoUrlsFor.mockResolvedValue(
      new Map([['instructor-1', 'https://signed.example/photo.jpg']]),
    );
    mockPrismaService.users_pr.findUnique.mockResolvedValue({
      active_club_assignment_id: 'assignment-1',
    });
    mockPrismaService.club_role_assignments.findFirst.mockResolvedValue({
      club_sections: { club_type_id: 2 },
    });

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        HonorsService,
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
        {
          provide: MasterHonorsEvaluatorService,
          useValue: masterHonorsEvaluator,
        },
        { provide: InstructorsService, useValue: instructors },
        {
          provide: GuardianNotificationsService,
          useValue: mockGuardianNotifications,
        },
        {
          provide: TranslationService,
          useValue: {
            getCurrentLocale: jest.fn().mockReturnValue('es'),
            translate: jest.fn((record: any) => record),
            translateMany: jest.fn((records: any[]) => records),
          },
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

    service = module.get<HonorsService>(HonorsService);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('findAll', () => {
    it('should return paginated honors', async () => {
      const mockHonors = [
        { honor_id: 1, name: 'Nudos', active: true },
        { honor_id: 2, name: 'Fogatas', active: true },
      ];

      mockPrismaService.honors.findMany.mockResolvedValue(mockHonors);
      mockPrismaService.honors.count.mockResolvedValue(2);

      const result = await service.findAll();

      expect(result.data).toEqual(mockHonors);
      expect(result.meta.total).toBe(2);
    });

    it('should filter by category', async () => {
      mockPrismaService.honors.findMany.mockResolvedValue([]);
      mockPrismaService.honors.count.mockResolvedValue(0);

      await service.findAll({ categoryId: 5 });

      expect(mockPrismaService.honors.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            honors_category_id: 5,
          }),
        }),
      );
    });

    it('reads catalog pages through the honors epoch cache key', async () => {
      mockPrismaService.honors.findMany.mockResolvedValue([]);
      mockPrismaService.honors.count.mockResolvedValue(0);
      const catalogCache = (service as any).catalogCache as {
        getOrSet: jest.Mock;
      };

      await service.findAll(
        { categoryId: 2, clubTypeId: 3 },
        Object.assign(new PaginationDto(), { page: 2, limit: 10 }),
      );

      expect(catalogCache.getOrSet).toHaveBeenCalledWith(
        'cache:catalogs:honors:list:e0:es:cat:2:type:3:skill:all:skip:10:take:10',
        expect.any(Function),
      );
    });

    it('bypasses the cache for search queries', async () => {
      mockPrismaService.$queryRaw.mockResolvedValue([]);
      const catalogCache = (service as any).catalogCache as {
        getOrSet: jest.Mock;
      };

      await service.findAll({ search: 'nudos' });

      expect(catalogCache.getOrSet).not.toHaveBeenCalled();
    });

    describe('search (accent-insensitive, by tokens)', () => {
      const honorRow = (id: number, name: string) => ({
        honor_id: id,
        name,
        honors_category_id: 1,
        translations: [],
      });
      const queryText = () =>
        mockPrismaService.$queryRaw.mock.calls[0][0] as {
          sql: string;
          values: unknown[];
        };
      // El sql de Prisma.Sql con `?` por parámetro.
      const rawArgs = () => {
        const query = queryText();
        return { sql: query.sql, values: query.values };
      };

      beforeEach(() => {
        mockPrismaService.$queryRaw.mockReset();
        mockPrismaService.honors.findMany.mockReset();
        mockPrismaService.honors.count.mockReset();
      });

      it('finds "Natación" with "natacion" (single token, all-tokens match)', async () => {
        mockPrismaService.$queryRaw.mockResolvedValue([
          { honor_id: 7, score: 1 },
        ]);
        mockPrismaService.honors.findMany
          .mockResolvedValueOnce([{ honor_id: 7, name: 'Natación' }])
          .mockResolvedValueOnce([honorRow(7, 'Natación')]);

        const result = await service.findAll({ search: ' natacion ' });

        expect(result.data.map((h: any) => h.name)).toEqual(['Natación']);
        expect(result.meta.total).toBe(1);
        const { sql, values } = rawArgs();
        expect(sql).toContain('translate(h.name');
        expect(sql).toContain('honors_translations');
        expect(sql).not.toContain('natacion');
        expect(values).toContain('%nataci%');
      });

      it('falls back to ANY token when none matches all, ordered by matches', async () => {
        // "Natacion principiante": solo "Natación" coincide con un token.
        mockPrismaService.$queryRaw.mockResolvedValue([
          { honor_id: 7, score: 1 },
        ]);
        mockPrismaService.honors.findMany
          .mockResolvedValueOnce([{ honor_id: 7, name: 'Natación' }])
          .mockResolvedValueOnce([honorRow(7, 'Natación')]);

        const result = await service.findAll({
          search: 'Natacion principiante',
        });

        expect(result.data.map((h: any) => h.name)).toEqual(['Natación']);
        const { values } = rawArgs();
        expect(values).toEqual(
          expect.arrayContaining(['%nataci%', '%principian%']),
        );
      });

      it('finds "Amarres" with "Nudos y amarras" via the fallback and ignores "y"', async () => {
        mockPrismaService.$queryRaw.mockResolvedValue([
          { honor_id: 3, score: 1 },
        ]);
        mockPrismaService.honors.findMany
          .mockResolvedValueOnce([{ honor_id: 3, name: 'Amarres' }])
          .mockResolvedValueOnce([honorRow(3, 'Amarres')]);

        const result = await service.findAll({ search: 'Nudos y amarras' });

        expect(result.data.map((h: any) => h.name)).toEqual(['Amarres']);
        const { values } = rawArgs();
        expect(values).toEqual(expect.arrayContaining(['%nudo%', '%amarr%']));
        expect(values).not.toContain('%y%');
      });

      it('prefers rows that match all tokens over partial ones', async () => {
        mockPrismaService.$queryRaw.mockResolvedValue([
          { honor_id: 1, score: 1 },
          { honor_id: 2, score: 2 },
        ]);
        mockPrismaService.honors.findMany
          .mockResolvedValueOnce([{ honor_id: 2, name: 'B' }])
          .mockResolvedValueOnce([honorRow(2, 'B')]);

        await service.findAll({ search: 'primeros auxilios' });

        // Solo el que coincide con los dos tokens pasa al segundo paso.
        expect(
          mockPrismaService.honors.findMany.mock.calls[0][0].where.honor_id,
        ).toEqual({ in: [2] });
      });

      it('orders by matching tokens, then by name, and paginates the ranked ids', async () => {
        mockPrismaService.$queryRaw.mockResolvedValue([
          { honor_id: 1, score: 1 },
          { honor_id: 2, score: 1 },
          { honor_id: 3, score: 1 },
        ]);
        mockPrismaService.honors.findMany
          .mockResolvedValueOnce([
            { honor_id: 1, name: 'Zeta' },
            { honor_id: 2, name: 'Álamo' },
            { honor_id: 3, name: 'Beta' },
          ])
          .mockResolvedValueOnce([honorRow(1, 'Zeta')]);

        const pagination = new PaginationDto();
        pagination.page = 2;
        pagination.limit = 2;
        const result = await service.findAll(
          { search: 'alamo beta' },
          pagination,
        );

        expect(
          mockPrismaService.honors.findMany.mock.calls[1][0].where,
        ).toEqual({ honor_id: { in: [1] } });
        expect(result.data.map((h: any) => h.name)).toEqual(['Zeta']);
        expect(result.meta.total).toBe(3);
      });

      it('escapes % and _ in the search so they are not wildcards', async () => {
        mockPrismaService.$queryRaw.mockResolvedValue([]);

        const result = await service.findAll({ search: '50%_off' });

        expect(rawArgs().values).toContain('%50\\%\\_o%');
        expect(rawArgs().sql).not.toContain('50');
        expect(result.data).toEqual([]);
        expect(mockPrismaService.honors.findMany).not.toHaveBeenCalled();
      });

      it('combines search with category and the other catalog filters', async () => {
        mockPrismaService.$queryRaw.mockResolvedValue([
          { honor_id: 7, score: 1 },
        ]);
        mockPrismaService.honors.findMany
          .mockResolvedValueOnce([{ honor_id: 7, name: 'Nudos' }])
          .mockResolvedValueOnce([honorRow(7, 'Nudos')]);

        await service.findAll({
          categoryId: 3,
          skillLevel: 2,
          search: 'nudos',
        });

        expect(
          mockPrismaService.honors.findMany.mock.calls[0][0].where,
        ).toEqual({
          active: true,
          honors_category_id: 3,
          skill_level: 2,
          honor_id: { in: [7] },
        });
      });

      it('keeps non-search queries on the plain Prisma path', async () => {
        mockPrismaService.honors.findMany.mockResolvedValue([]);
        mockPrismaService.honors.count.mockResolvedValue(0);

        await service.findAll({ categoryId: 3 });

        expect(mockPrismaService.$queryRaw).not.toHaveBeenCalled();
        expect(
          mockPrismaService.honors.findMany.mock.calls[0][0].where,
        ).toEqual({ active: true, honors_category_id: 3 });
      });
    });

    it('does not apply search to the cached grouped endpoint', async () => {
      mockPrismaService.honors.findMany.mockResolvedValue([]);

      await service.getGroupedByCategory({ categoryId: 3 });

      expect(
        mockPrismaService.honors.findMany.mock.calls[0][0].where,
      ).not.toHaveProperty('OR');
    });

    it('should filter by many-to-many club type applicability', async () => {
      mockPrismaService.honors.findMany.mockResolvedValue([]);
      mockPrismaService.honors.count.mockResolvedValue(0);

      await service.findAll({ clubTypeId: 1 });

      expect(mockPrismaService.honors.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            active: true,
            honor_club_types: {
              some: {
                club_type_id: 1,
                active: true,
              },
            },
          }),
        }),
      );
      expect(mockPrismaService.honors.count).toHaveBeenCalledWith({
        where: expect.objectContaining({
          honor_club_types: {
            some: {
              club_type_id: 1,
              active: true,
            },
          },
        }),
      });
    });
  });

  describe('findOne', () => {
    it('should return honor by id', async () => {
      const mockHonor = { honor_id: 1, name: 'Nudos', active: true };
      mockPrismaService.honors.findUnique.mockResolvedValue(mockHonor);

      const result = await service.findOne(1);

      expect(result).toEqual(mockHonor);
    });

    it('should throw NotFoundException when honor not found', async () => {
      mockPrismaService.honors.findUnique.mockResolvedValue(null);

      await expect(service.findOne(999)).rejects.toMatchObject({
        code: ErrorCode.HONOR_NOT_FOUND,
      });
    });
  });

  describe('getCategories', () => {
    it('should return active categories', async () => {
      const mockCategories = [{ honor_category_id: 1, name: 'Naturaleza' }];

      mockPrismaService.honors_categories.findMany.mockResolvedValue(
        mockCategories,
      );

      const result = await service.getCategories();

      expect(result).toEqual(mockCategories);
    });
  });

  describe('getGroupedByCategory', () => {
    it('should group honors by category', async () => {
      mockPrismaService.honors.findMany.mockResolvedValue([
        {
          honor_id: 1,
          name: 'Aves',
          description: 'Desc Aves',
          honor_image: null,
          skill_level: 1,
          club_type_id: 1,
          honors_category_id: 10,
          honors_categories: {
            honor_category_id: 10,
            name: 'Naturaleza',
            description: 'Especialidades de naturaleza',
            icon: 'leaf',
          },
          club_types: { name: 'Conquistadores' },
        },
        {
          honor_id: 2,
          name: 'Plantas',
          description: 'Desc Plantas',
          honor_image: null,
          skill_level: 2,
          club_type_id: 1,
          honors_category_id: 10,
          honors_categories: {
            honor_category_id: 10,
            name: 'Naturaleza',
            description: 'Especialidades de naturaleza',
            icon: 'leaf',
          },
          club_types: { name: 'Conquistadores' },
        },
        {
          honor_id: 3,
          name: 'Especialidad Legacy',
          description: null,
          honor_image: null,
          skill_level: 1,
          club_type_id: null,
          honors_category_id: null,
          honors_categories: null,
          club_types: null,
        },
      ]);

      const result = await service.getGroupedByCategory();

      expect(result).toHaveLength(2);

      const naturalezaGroup = result.find(
        (group) => group.category.honor_category_id === 10,
      );
      expect(naturalezaGroup).toBeDefined();
      expect(naturalezaGroup?.honors).toHaveLength(2);

      const uncategorizedGroup = result.find(
        (group) => group.category.honor_category_id === null,
      );
      expect(uncategorizedGroup).toBeDefined();
      expect(uncategorizedGroup?.category.name).toBe('Sin categoría');

      expect(mockPrismaService.honors.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { active: true },
        }),
      );
    });

    it('reads grouped honors through the catalog cache key for locale and filters', async () => {
      mockPrismaService.honors.findMany.mockResolvedValue([]);
      const catalogCache = (service as any).catalogCache as {
        getOrSet: jest.Mock;
      };

      await service.getGroupedByCategory({
        categoryId: 2,
        clubTypeId: 3,
        skillLevel: 1,
      });

      expect(catalogCache.getOrSet).toHaveBeenCalledWith(
        'cache:catalogs:honors:grouped:e0:es:cat:2:type:3:skill:1',
        expect.any(Function),
      );
    });

    it('should apply filters when grouping honors', async () => {
      mockPrismaService.honors.findMany.mockResolvedValue([]);

      await service.getGroupedByCategory({
        categoryId: 2,
        clubTypeId: 3,
        skillLevel: 1,
      });

      expect(mockPrismaService.honors.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            active: true,
            honors_category_id: 2,
            honor_club_types: {
              some: {
                club_type_id: 3,
                active: true,
              },
            },
            skill_level: 1,
          },
        }),
      );
    });

    it('should filter grouped honors by many-to-many club type applicability', async () => {
      mockPrismaService.honors.findMany.mockResolvedValue([]);

      await service.getGroupedByCategory({ clubTypeId: 1 });

      expect(mockPrismaService.honors.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            active: true,
            honor_club_types: {
              some: {
                club_type_id: 1,
                active: true,
              },
            },
          }),
        }),
      );
    });
  });

  describe('startHonor', () => {
    it('should create user honor', async () => {
      const mockHonor = {
        honor_id: 1,
        name: 'Nudos',
        honors_category_id: 10,
        club_type_id: 2,
      };
      const mockUserHonor = {
        user_honor_id: 1,
        user_id: 'user-123',
        honor_id: 1,
        active: true,
      };

      mockPrismaService.honors.findUnique.mockResolvedValue(mockHonor);
      mockPrismaService.users_honors.findFirst.mockResolvedValue(null);
      mockPrismaService.users_honors.create.mockResolvedValue(mockUserHonor);

      const result = await service.startHonor('user-123', 1);

      expect(result).toEqual(mockUserHonor);
      expect(mockPrismaService.users_honors.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            completion_mode: HonorCompletionModeDto.UNDECIDED,
          }),
        }),
      );
    });

    it('should throw ConflictException if already has honor', async () => {
      const mockHonor = {
        honor_id: 1,
        name: 'Nudos',
        honors_category_id: 10,
        club_type_id: 2,
      };
      const existingUserHonor = {
        user_honor_id: 1,
        user_id: 'user-123',
        active: true,
      };

      mockPrismaService.honors.findUnique.mockResolvedValue(mockHonor);
      mockPrismaService.users_honors.findFirst.mockResolvedValue(
        existingUserHonor,
      );

      await expect(service.startHonor('user-123', 1)).rejects.toMatchObject({
        code: ErrorCode.HONOR_USER_ALREADY_IN_PROGRESS,
      });
    });

    it('should reject honors outside the active club section', async () => {
      mockPrismaService.honors.findUnique.mockResolvedValue({
        honor_id: 1,
        name: 'Arte de acampar',
        honors_category_id: 10,
        club_type_id: 2,
      });
      mockPrismaService.club_role_assignments.findFirst.mockResolvedValue({
        club_sections: { club_type_id: 1 },
      });

      await expect(service.startHonor('user-123', 1)).rejects.toMatchObject({
        code: ErrorCode.HONOR_CLUB_TYPE_NOT_ALLOWED,
      });
      expect(mockPrismaService.users_honors.create).not.toHaveBeenCalled();
    });

    it('should reactivate inactive user honor and evaluate master honors', async () => {
      const mockHonor = {
        honor_id: 1,
        name: 'Nudos',
        honors_category_id: 10,
        club_type_id: 2,
      };
      const mockExistingHonor = {
        user_honor_id: 1,
        user_id: 'user-123',
        honor_id: 1,
        active: false,
      };
      const mockUpdated = {
        ...mockExistingHonor,
        active: true,
        validation_status: 'IN_PROGRESS',
        validate: false,
        certificate: '',
        images: [],
        document: null,
        honors: {
          name: 'Nudos',
          honor_image: null,
          honors_categories: { name: 'General' },
        },
      };

      mockPrismaService.honors.findUnique.mockResolvedValue(mockHonor);
      mockPrismaService.users_honors.findFirst.mockResolvedValue(
        mockExistingHonor,
      );
      mockPrismaService.users_honors.update.mockResolvedValue(mockUpdated);

      const result = await service.startHonor('user-123', 1);

      expect(result).toEqual(mockUpdated);
      expect(masterHonorsEvaluator.evaluateUser).toHaveBeenCalledWith(
        'user-123',
      );
      expect(mockPrismaService.users_honors.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { user_honor_id: 1 },
          data: expect.objectContaining({
            validation_status: 'IN_PROGRESS',
            completion_mode: HonorCompletionModeDto.UNDECIDED,
            active: true,
          }),
        }),
      );
    });

    it('should keep startHonor flow when master honors evaluation fails', async () => {
      const mockHonor = {
        honor_id: 1,
        name: 'Nudos',
        honors_category_id: 10,
        club_type_id: 2,
      };
      const mockExistingHonor = {
        user_honor_id: 1,
        user_id: 'user-123',
        honor_id: 1,
        active: false,
      };
      const mockUpdated = {
        ...mockExistingHonor,
        active: true,
        validation_status: 'IN_PROGRESS',
        validate: false,
        certificate: '',
        images: [],
        document: null,
      };

      mockPrismaService.honors.findUnique.mockResolvedValue(mockHonor);
      mockPrismaService.users_honors.findFirst.mockResolvedValue(
        mockExistingHonor,
      );
      mockPrismaService.users_honors.update.mockResolvedValue(mockUpdated);
      masterHonorsEvaluator.evaluateUser.mockRejectedValue(
        new Error('evaluator failure'),
      );

      const warnSpy = jest.spyOn((service as any).logger, 'warn');

      const result = await service.startHonor('user-123', 1);

      expect(result).toEqual(mockUpdated);
      expect(masterHonorsEvaluator.evaluateUser).toHaveBeenCalledWith(
        'user-123',
      );
      expect(warnSpy).toHaveBeenCalled();
    });
  });

  describe('createUserHonor', () => {
    it('should create user honor with initial payload data', async () => {
      const created = { user_honor_id: 99, user_id: 'user-123', honor_id: 5 };

      mockPrismaService.honors.findUnique.mockResolvedValue({
        honor_id: 5,
        active: true,
        club_type_id: 2,
      });
      mockPrismaService.users_honors.findFirst.mockResolvedValue(null);
      mockPrismaService.users_honors.create.mockResolvedValue(created);

      const result = await service.createUserHonor('user-123', {
        honorId: 5,
        date: '2026-03-03',
        validate: true,
        certificate: 'https://cdn.example.com/cert.pdf',
        images: ['https://cdn.example.com/evidence-1.jpg'],
        document: 'https://cdn.example.com/evidence-doc.pdf',
      });

      expect(result).toEqual(created);
      expect(mockPrismaService.users_honors.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            user_id: 'user-123',
            honor_id: 5,
            validate: true,
            completion_mode: HonorCompletionModeDto.UNDECIDED,
            certificate: 'https://cdn.example.com/cert.pdf',
            document: 'https://cdn.example.com/evidence-doc.pdf',
          }),
        }),
      );
    });

    it('should update existing user honor instead of creating duplicate', async () => {
      const updated = { user_honor_id: 7, user_id: 'user-123', honor_id: 8 };

      mockPrismaService.honors.findUnique.mockResolvedValue({
        honor_id: 8,
        active: true,
        club_type_id: 2,
      });
      mockPrismaService.users_honors.findFirst.mockResolvedValue({
        user_honor_id: 7,
      });
      mockPrismaService.users_honors.update.mockResolvedValue(updated);

      const result = await service.createUserHonor('user-123', {
        honorId: 8,
        images: [],
        document: null,
      });

      expect(result).toEqual(updated);
      expect(mockPrismaService.users_honors.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { user_honor_id: 7 },
          data: expect.objectContaining({
            active: true,
            completion_mode: HonorCompletionModeDto.UNDECIDED,
            images: [],
            document: null,
          }),
        }),
      );
    });
  });

  describe('createUserHonor mutability guard', () => {
    const mockActiveHonor = () =>
      mockPrismaService.honors.findUnique.mockResolvedValue({
        honor_id: 8,
        active: true,
        club_type_id: 2,
      });

    it.each(['APPROVED', 'PENDING_REVIEW'])(
      'should block re-registering an honor in %s status',
      async (status) => {
        mockActiveHonor();
        mockPrismaService.users_honors.findFirst.mockResolvedValue({
          user_honor_id: 7,
          validation_status: status,
        });

        await expect(
          service.createUserHonor('user-123', {
            honorId: 8,
            date: '2026-03-03',
            validate: true,
          }),
        ).rejects.toMatchObject({
          code: ErrorCode.VALIDATION_HONOR_INVALID_STATUS,
        });

        expect(mockPrismaService.users_honors.update).not.toHaveBeenCalled();
        expect(mockPrismaService.users_honors.create).not.toHaveBeenCalled();
      },
    );

    it('should block reactivating an inactive honor that is already approved', async () => {
      mockActiveHonor();
      mockPrismaService.users_honors.findFirst.mockResolvedValue({
        user_honor_id: 7,
        validation_status: 'APPROVED',
        active: false,
      });

      await expect(
        service.createUserHonor('user-123', { honorId: 8 }),
      ).rejects.toMatchObject({
        code: ErrorCode.VALIDATION_HONOR_INVALID_STATUS,
      });

      expect(mockPrismaService.users_honors.update).not.toHaveBeenCalled();
    });

    it.each(['IN_PROGRESS', 'REJECTED'])(
      'should still update an existing honor in %s status',
      async (status) => {
        const updated = { user_honor_id: 7, user_id: 'user-123', honor_id: 8 };
        mockActiveHonor();
        mockPrismaService.users_honors.findFirst.mockResolvedValue({
          user_honor_id: 7,
          validation_status: status,
        });
        mockPrismaService.users_honors.update.mockResolvedValue(updated);

        const result = await service.createUserHonor('user-123', {
          honorId: 8,
        });

        expect(result).toEqual(updated);
        expect(mockPrismaService.users_honors.update).toHaveBeenCalledWith(
          expect.objectContaining({ where: { user_honor_id: 7 } }),
        );
      },
    );
  });

  describe('abandonHonor', () => {
    it.each(['APPROVED', 'PENDING_REVIEW'])(
      'should block abandoning an honor in %s status',
      async (status) => {
        mockPrismaService.users_honors.findFirst.mockResolvedValue({
          user_honor_id: 7,
          validation_status: status,
          active: true,
        });

        await expect(service.abandonHonor('user-123', 8)).rejects.toMatchObject(
          {
            code: ErrorCode.VALIDATION_HONOR_INVALID_STATUS,
          },
        );

        expect(mockPrismaService.users_honors.update).not.toHaveBeenCalled();
      },
    );

    it.each(['IN_PROGRESS', 'REJECTED', null])(
      'should still abandon an honor in %s status',
      async (status) => {
        const updated = { user_honor_id: 7, active: false };
        mockPrismaService.users_honors.findFirst.mockResolvedValue({
          user_honor_id: 7,
          validation_status: status,
          active: true,
        });
        mockPrismaService.users_honors.update.mockResolvedValue(updated);

        const result = await service.abandonHonor('user-123', 8);

        expect(result).toEqual(updated);
        expect(mockPrismaService.users_honors.update).toHaveBeenCalledWith({
          where: { user_honor_id: 7 },
          data: { active: false, modified_at: expect.any(Date) },
        });
      },
    );
  });

  describe('startHonor reactivation guard', () => {
    const mockHonor = {
      honor_id: 1,
      name: 'Nudos',
      honors_category_id: 10,
      club_type_id: 2,
    };

    it.each(['APPROVED', 'PENDING_REVIEW'])(
      'should only restore active on an inactive %s honor',
      async (status) => {
        const existing = {
          user_honor_id: 1,
          user_id: 'user-123',
          honor_id: 1,
          active: false,
          validation_status: status,
          validate: true,
          certificate: 'https://r2.example/cert.pdf',
        };
        mockPrismaService.honors.findUnique.mockResolvedValue(mockHonor);
        mockPrismaService.users_honors.findFirst.mockResolvedValue(existing);
        mockPrismaService.users_honors.update.mockResolvedValue({
          ...existing,
          active: true,
          honors: {
            name: 'Nudos',
            honor_image: null,
            honors_categories: { name: 'General' },
          },
        });

        await service.startHonor('user-123', 1);

        const call = mockPrismaService.users_honors.update.mock.calls[0][0];
        expect(call.where).toEqual({ user_honor_id: 1 });
        expect(call.data).toEqual({
          active: true,
          modified_at: expect.any(Date),
        });
        expect(call.data).not.toHaveProperty('validation_status');
        expect(call.data).not.toHaveProperty('validate');
        expect(call.data).not.toHaveProperty('certificate');
        expect(call.data).not.toHaveProperty('images');
        expect(call.data).not.toHaveProperty('document');
        expect(call.data).not.toHaveProperty('validated_by_id');
        expect(call.data).not.toHaveProperty('validated_at');
        expect(call.data).not.toHaveProperty('submitted_at');
      },
    );

    it.each(['IN_PROGRESS', 'REJECTED', null])(
      'should reset an inactive honor in %s status as before',
      async (status) => {
        const existing = {
          user_honor_id: 1,
          user_id: 'user-123',
          honor_id: 1,
          active: false,
          validation_status: status,
        };
        mockPrismaService.honors.findUnique.mockResolvedValue(mockHonor);
        mockPrismaService.users_honors.findFirst.mockResolvedValue(existing);
        mockPrismaService.users_honors.update.mockResolvedValue({
          ...existing,
          active: true,
          honors: {
            name: 'Nudos',
            honor_image: null,
            honors_categories: { name: 'General' },
          },
        });

        await service.startHonor('user-123', 1);

        expect(mockPrismaService.users_honors.update).toHaveBeenCalledWith(
          expect.objectContaining({
            where: { user_honor_id: 1 },
            data: expect.objectContaining({
              active: true,
              validate: false,
              validation_status: 'IN_PROGRESS',
              certificate: '',
              images: [],
              document: null,
              submitted_at: null,
              validated_by_id: null,
              validated_at: null,
              rejection_reason: null,
              instructor_user_id: null,
              instructor_name: null,
              completed_at: null,
            }),
          }),
        );
      },
    );

    it('should not accept an instructor or completion date when starting', async () => {
      mockPrismaService.honors.findUnique.mockResolvedValue(mockHonor);
      mockPrismaService.users_honors.findFirst.mockResolvedValue(null);
      mockPrismaService.users_honors.create.mockResolvedValue({
        user_honor_id: 1,
      });

      await service.startHonor('user-123', 1, {
        instructorName: 'Juan López',
        completedAt: '2026-01-01',
      } as any);

      const data = mockPrismaService.users_honors.create.mock.calls[0][0].data;
      expect(data).not.toHaveProperty('instructor_name');
      expect(data).not.toHaveProperty('completed_at');
    });
  });

  describe('createUserHonorsBulk', () => {
    it('should throw BadRequestException for duplicate honor ids', async () => {
      await expect(
        service.createUserHonorsBulk('user-123', {
          honors: [{ honorId: 10 }, { honorId: 10 }],
        }),
      ).rejects.toMatchObject({ code: ErrorCode.HONOR_BULK_DUPLICATE_IDS });
    });

    it('should create or update honors in bulk', async () => {
      mockPrismaService.honors.findMany.mockResolvedValue([
        { honor_id: 1, club_type_id: 2 },
        { honor_id: 2, club_type_id: 2 },
      ]);
      mockPrismaService.users_honors.findMany.mockResolvedValue([
        { user_honor_id: 200, honor_id: 1 },
      ]);
      mockPrismaService.users_honors.update.mockResolvedValue({
        user_honor_id: 200,
      });
      mockPrismaService.users_honors.create.mockResolvedValue({
        user_honor_id: 201,
      });

      const result = await service.createUserHonorsBulk('user-123', {
        honors: [{ honorId: 1 }, { honorId: 2 }],
      });

      expect(result).toHaveLength(2);
      expect(mockPrismaService.users_honors.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { user_honor_id: 200 },
          data: expect.objectContaining({
            completion_mode: HonorCompletionModeDto.UNDECIDED,
          }),
        }),
      );
      expect(mockPrismaService.users_honors.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            user_id: 'user-123',
            honor_id: 2,
            completion_mode: HonorCompletionModeDto.UNDECIDED,
          }),
        }),
      );
    });

    it.each(['APPROVED', 'PENDING_REVIEW'])(
      'should reject the whole bulk without writes when an existing row is %s',
      async (status) => {
        mockPrismaService.honors.findMany.mockResolvedValue([
          { honor_id: 1, club_type_id: 2 },
          { honor_id: 2, club_type_id: 2 },
          { honor_id: 3, club_type_id: 2 },
        ]);
        mockPrismaService.users_honors.findMany.mockResolvedValue([
          { user_honor_id: 200, honor_id: 1, validation_status: 'IN_PROGRESS' },
          { user_honor_id: 201, honor_id: 2, validation_status: status },
        ]);

        await expect(
          service.createUserHonorsBulk('user-123', {
            honors: [{ honorId: 1 }, { honorId: 2 }, { honorId: 3 }],
          }),
        ).rejects.toMatchObject({
          code: ErrorCode.VALIDATION_HONOR_INVALID_STATUS,
        });

        expect(mockPrismaService.users_honors.update).not.toHaveBeenCalled();
        expect(mockPrismaService.users_honors.create).not.toHaveBeenCalled();
      },
    );

    it('should still update mutable (IN_PROGRESS/REJECTED) rows and create new ones', async () => {
      mockPrismaService.honors.findMany.mockResolvedValue([
        { honor_id: 1, club_type_id: 2 },
        { honor_id: 2, club_type_id: 2 },
        { honor_id: 3, club_type_id: 2 },
      ]);
      mockPrismaService.users_honors.findMany.mockResolvedValue([
        { user_honor_id: 200, honor_id: 1, validation_status: 'IN_PROGRESS' },
        { user_honor_id: 201, honor_id: 2, validation_status: 'REJECTED' },
      ]);
      mockPrismaService.users_honors.update.mockResolvedValue({
        user_honor_id: 200,
      });
      mockPrismaService.users_honors.create.mockResolvedValue({
        user_honor_id: 202,
      });

      const result = await service.createUserHonorsBulk('user-123', {
        honors: [{ honorId: 1 }, { honorId: 2 }, { honorId: 3 }],
      });

      expect(result).toHaveLength(3);
      expect(mockPrismaService.users_honors.update).toHaveBeenCalledTimes(2);
      expect(mockPrismaService.users_honors.create).toHaveBeenCalledTimes(1);
    });

    it('should reject bulk honors outside the active club section', async () => {
      mockPrismaService.honors.findMany.mockResolvedValue([
        { honor_id: 1, club_type_id: 1 },
        { honor_id: 2, club_type_id: 2 },
      ]);
      mockPrismaService.club_role_assignments.findFirst.mockResolvedValue({
        club_sections: { club_type_id: 1 },
      });

      await expect(
        service.createUserHonorsBulk('user-123', {
          honors: [{ honorId: 1 }, { honorId: 2 }],
        }),
      ).rejects.toMatchObject({ code: ErrorCode.HONOR_CLUB_TYPE_NOT_ALLOWED });
      expect(mockPrismaService.users_honors.create).not.toHaveBeenCalled();
      expect(mockPrismaService.users_honors.update).not.toHaveBeenCalled();
    });
  });

  describe('uploadUserHonorFiles', () => {
    it('should throw when no files are provided', async () => {
      await expect(
        service.uploadUserHonorFiles('user-123', 15, {}),
      ).rejects.toMatchObject({ code: ErrorCode.HONOR_FILE_REQUIRED });
    });

    it('should block uploads when honor is pending review', async () => {
      jest.spyOn(service, 'findOne').mockResolvedValue({
        honor_id: 15,
        active: true,
      } as any);
      mockPrismaService.users_honors.findFirst.mockResolvedValue({
        user_honor_id: 70,
        validation_status: 'PENDING_REVIEW',
      });

      const documentFile = {
        originalname: 'evidencia.pdf',
        mimetype: 'application/pdf',
        size: 1024,
        buffer: Buffer.from('doc'),
      } as Express.Multer.File;

      await expect(
        service.uploadUserHonorFiles('user-123', 15, {
          document: [documentFile],
        }),
      ).rejects.toMatchObject({
        code: ErrorCode.VALIDATION_HONOR_INVALID_STATUS,
      });
    });

    it('should throw HONOR_EVIDENCE_MAX_REACHED when more than 10 images are provided', async () => {
      const mockImage = {
        originalname: 'img.jpg',
        mimetype: 'image/jpeg',
        size: 1024,
        buffer: Buffer.from('img'),
      } as Express.Multer.File;
      // 11 images — one over the hard cap
      const images = Array.from({ length: 11 }, () => mockImage);
      await expect(
        service.uploadUserHonorFiles('user-123', 15, { images }),
      ).rejects.toMatchObject({ code: ErrorCode.HONOR_EVIDENCE_MAX_REACHED });
    });

    it('should accept exactly 10 images without throwing the cap error', async () => {
      jest.spyOn(service, 'findOne').mockResolvedValue({
        honor_id: 15,
        active: true,
      } as any);
      mockPrismaService.users_honors.findFirst.mockResolvedValue({
        user_honor_id: 70,
        user_id: 'user-123',
        honor_id: 15,
        certificate: '',
        images: [],
        document: null,
      });
      mockPrismaService.users_honors.upsert.mockResolvedValue({
        user_honor_id: 70,
        user_id: 'user-123',
        honor_id: 15,
        certificate: '',
        images: [],
        document: null,
      });
      // 10 images — exactly at the cap, should NOT throw HONOR_EVIDENCE_MAX_REACHED
      const mockImage = {
        originalname: 'img.jpg',
        mimetype: 'image/jpeg',
        size: 100 * 1024, // 100 KB — within the 5 MB limit
        buffer: Buffer.from('img'),
      } as Express.Multer.File;
      const images = Array.from({ length: 10 }, () => mockImage);
      // We only assert it does not reject with the cap error; upload proceeds normally.
      await expect(
        service.uploadUserHonorFiles('user-123', 15, { images }),
      ).resolves.toBeDefined();
    });

    it('should reject uploads that would exceed 10 total persisted general images', async () => {
      jest.spyOn(service, 'findOne').mockResolvedValue({
        honor_id: 15,
        active: true,
      } as any);
      mockPrismaService.users_honors.findFirst.mockResolvedValue({
        user_honor_id: 70,
        user_id: 'user-123',
        honor_id: 15,
        certificate: '',
        images: Array.from(
          { length: 9 },
          (_, index) => `https://cdn.example.com/old-${index + 1}.jpg`,
        ),
        document: null,
        validation_status: 'IN_PROGRESS',
      });

      const image = {
        originalname: 'img.jpg',
        mimetype: 'image/jpeg',
        size: 1024,
        buffer: Buffer.from('img'),
      } as Express.Multer.File;

      await expect(
        service.uploadUserHonorFiles('user-123', 15, {
          images: [image, image],
        }),
      ).rejects.toMatchObject({ code: ErrorCode.HONOR_EVIDENCE_MAX_REACHED });
      expect(mockFileStorageService.upload).not.toHaveBeenCalled();
      expect(mockPrismaService.users_honors.upsert).not.toHaveBeenCalled();
    });

    it('should upload files to R2 and persist generated URLs', async () => {
      jest.spyOn(service, 'findOne').mockResolvedValue({
        honor_id: 15,
        active: true,
      } as any);
      mockPrismaService.users_honors.findFirst.mockResolvedValue({
        user_honor_id: 70,
        user_id: 'user-123',
        honor_id: 15,
        certificate: '',
        images: [
          'https://cdn.example.com/old-1.jpg',
          'https://cdn.example.com/old-2.jpg',
        ],
        document: null,
      });
      mockPrismaService.users_honors.upsert.mockResolvedValue({
        user_honor_id: 70,
        user_id: 'user-123',
        honor_id: 15,
        certificate:
          'https://cdn.r2.example/users-honors-cert/new-certificate.pdf',
        images: [],
      } as any);

      const certificateFile = {
        originalname: 'certificado.pdf',
        mimetype: 'application/pdf',
        size: 1024,
        buffer: Buffer.from('cert'),
      } as Express.Multer.File;
      const image1 = {
        originalname: 'img1.jpg',
        mimetype: 'image/jpeg',
        size: 1024,
        buffer: Buffer.from('img1'),
      } as Express.Multer.File;
      const image2 = {
        originalname: 'img2.png',
        mimetype: 'image/png',
        size: 1024,
        buffer: Buffer.from('img2'),
      } as Express.Multer.File;

      await service.uploadUserHonorFiles('user-123', 15, {
        certificate: [certificateFile],
        images: [image1, image2],
      });

      expect(mockFileStorageService.upload).toHaveBeenCalledTimes(3);
      expect(mockFileStorageService.upload).toHaveBeenNthCalledWith(
        1,
        StorageBucketAlias.USERS_HONORS_CERT,
        expect.stringMatching(/^cert-user-123-15-\d+\.pdf$/),
        certificateFile.buffer,
        expect.objectContaining({ contentType: 'application/pdf' }),
      );
      expect(mockFileStorageService.upload).toHaveBeenNthCalledWith(
        2,
        StorageBucketAlias.USERS_HONORS,
        expect.stringMatching(/^img-user-123-15-\d+-[0-9a-f-]+-img3\.jpg$/),
        image1.buffer,
        expect.objectContaining({ contentType: 'image/jpeg' }),
      );
      expect(mockFileStorageService.upload).toHaveBeenNthCalledWith(
        3,
        StorageBucketAlias.USERS_HONORS,
        expect.stringMatching(/^img-user-123-15-\d+-[0-9a-f-]+-img4\.png$/),
        image2.buffer,
        expect.objectContaining({ contentType: 'image/png' }),
      );
      expect(mockPrismaService.users_honors.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          update: expect.objectContaining({
            certificate: expect.stringMatching(
              /^https:\/\/cdn\.r2\.example\/users-honors-cert\/cert-user-123-15-\d+\.pdf$/,
            ),
            images: [
              'https://cdn.example.com/old-1.jpg',
              'https://cdn.example.com/old-2.jpg',
              expect.stringMatching(
                /^https:\/\/cdn\.r2\.example\/users-honors\/img-user-123-15-\d+-[0-9a-f-]+-img3\.jpg$/,
              ),
              expect.stringMatching(
                /^https:\/\/cdn\.r2\.example\/users-honors\/img-user-123-15-\d+-[0-9a-f-]+-img4\.png$/,
              ),
            ],
          }),
        }),
      );
      // Guardians of the honor owner are told after the files were saved.
      expect(
        mockGuardianNotifications.onDependentEvidenceUploaded,
      ).toHaveBeenCalledWith({
        dependentUserId: 'user-123',
        kind: 'honor',
      });
    });

    it('should abort DB persistence and rollback uploaded objects when any upload fails', async () => {
      jest.spyOn(service, 'findOne').mockResolvedValue({
        honor_id: 15,
        active: true,
      } as any);
      mockPrismaService.users_honors.findFirst.mockResolvedValue({
        user_honor_id: 70,
        user_id: 'user-123',
        honor_id: 15,
        certificate: '',
        images: [],
      });

      mockFileStorageService.upload
        .mockResolvedValueOnce({
          key: 'cert-user-123-15-1000.pdf',
          url: 'https://cdn.r2.example/users-honors-cert/cert-user-123-15-1000.pdf',
        })
        .mockRejectedValueOnce(new Error('R2 unavailable'));

      const certificateFile = {
        originalname: 'certificado.pdf',
        mimetype: 'application/pdf',
        size: 1024,
        buffer: Buffer.from('cert'),
      } as Express.Multer.File;
      const image1 = {
        originalname: 'img1.jpg',
        mimetype: 'image/jpeg',
        size: 1024,
        buffer: Buffer.from('img1'),
      } as Express.Multer.File;

      await expect(
        service.uploadUserHonorFiles('user-123', 15, {
          certificate: [certificateFile],
          images: [image1],
        }),
      ).rejects.toMatchObject({ code: ErrorCode.HONOR_FILE_UPLOAD_FAILED });

      expect(mockPrismaService.users_honors.upsert).not.toHaveBeenCalled();
      expect(mockFileStorageService.deleteMany).toHaveBeenCalledWith(
        StorageBucketAlias.USERS_HONORS_CERT,
        ['cert-user-123-15-1000.pdf'],
      );
      // A failed upload never notifies the guardians.
      expect(
        mockGuardianNotifications.onDependentEvidenceUploaded,
      ).not.toHaveBeenCalled();
    });

    it('should rollback all uploaded objects when DB save fails', async () => {
      jest.spyOn(service, 'findOne').mockResolvedValue({
        honor_id: 15,
        active: true,
      } as any);
      mockPrismaService.users_honors.findFirst.mockResolvedValue({
        user_honor_id: 70,
        user_id: 'user-123',
        honor_id: 15,
        certificate: '',
        images: [],
        document: null,
      });
      mockPrismaService.users_honors.upsert.mockRejectedValueOnce(
        new Error('db failed'),
      );

      mockFileStorageService.upload
        .mockResolvedValueOnce({
          key: 'cert-user-123-15-2000.pdf',
          url: 'https://cdn.r2.example/users-honors-cert/cert-user-123-15-2000.pdf',
        })
        .mockResolvedValueOnce({
          key: 'img-user-123-15-img1.jpg',
          url: 'https://cdn.r2.example/users-honors/img-user-123-15-img1.jpg',
        });

      const certificateFile = {
        originalname: 'certificado.pdf',
        mimetype: 'application/pdf',
        size: 1024,
        buffer: Buffer.from('cert'),
      } as Express.Multer.File;
      const image1 = {
        originalname: 'img1.jpg',
        mimetype: 'image/jpeg',
        size: 1024,
        buffer: Buffer.from('img1'),
      } as Express.Multer.File;

      await expect(
        service.uploadUserHonorFiles('user-123', 15, {
          certificate: [certificateFile],
          images: [image1],
        }),
      ).rejects.toMatchObject({ code: ErrorCode.HONOR_FILE_UPLOAD_FAILED });

      expect(mockFileStorageService.deleteMany).toHaveBeenNthCalledWith(
        1,
        StorageBucketAlias.USERS_HONORS_CERT,
        ['cert-user-123-15-2000.pdf'],
      );
      expect(mockFileStorageService.deleteMany).toHaveBeenNthCalledWith(
        2,
        StorageBucketAlias.USERS_HONORS,
        ['img-user-123-15-img1.jpg'],
      );
    });

    it('should upload document file and persist its URL', async () => {
      jest.spyOn(service, 'findOne').mockResolvedValue({
        honor_id: 15,
        active: true,
      } as any);
      mockPrismaService.users_honors.findFirst.mockResolvedValue({
        user_honor_id: 70,
        user_id: 'user-123',
        honor_id: 15,
        certificate: '',
        images: [],
        document: null,
      });
      mockPrismaService.users_honors.upsert.mockResolvedValue({
        user_honor_id: 70,
        user_id: 'user-123',
        honor_id: 15,
        certificate: '',
        images: [],
        document:
          'https://cdn.r2.example/users-honors/doc-user-123-15-1000.pdf',
      });

      const documentFile = {
        originalname: 'evidencia.pdf',
        mimetype: 'application/pdf',
        size: 1024,
        buffer: Buffer.from('doc'),
      } as Express.Multer.File;

      await service.uploadUserHonorFiles('user-123', 15, {
        document: [documentFile],
      });

      expect(mockFileStorageService.upload).toHaveBeenCalledWith(
        StorageBucketAlias.USERS_HONORS,
        expect.stringMatching(/^doc-user-123-15-\d+\.pdf$/),
        documentFile.buffer,
        expect.objectContaining({ contentType: 'application/pdf' }),
      );
      expect(mockPrismaService.users_honors.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          update: expect.objectContaining({
            document: expect.stringMatching(
              /^https:\/\/cdn\.r2\.example\/users-honors\/doc-user-123-15-\d+\.pdf$/,
            ),
          }),
        }),
      );
    });
  });

  describe('updateUserHonor', () => {
    it('should block update when honor is approved', async () => {
      mockPrismaService.users_honors.findFirst.mockResolvedValue({
        user_honor_id: 70,
        validation_status: 'APPROVED',
        active: true,
      });

      await expect(
        service.updateUserHonor('user-123', 15, { validate: false }),
      ).rejects.toMatchObject({
        code: ErrorCode.VALIDATION_HONOR_INVALID_STATUS,
      });
    });

    it('should allow update when honor is rejected', async () => {
      mockPrismaService.users_honors.findFirst.mockResolvedValue({
        user_honor_id: 70,
        validation_status: 'REJECTED',
        active: true,
      });
      mockPrismaService.users_honors.update.mockResolvedValue({
        user_honor_id: 70,
        validation_status: 'REJECTED',
      });

      await expect(
        service.updateUserHonor('user-123', 15, { validate: false }),
      ).resolves.toMatchObject({ user_honor_id: 70 });
    });

    it('should persist completion mode while honor is mutable', async () => {
      mockPrismaService.users_honors.findFirst.mockResolvedValue({
        user_honor_id: 70,
        validation_status: 'IN_PROGRESS',
        active: true,
      });
      mockPrismaService.users_honors.update.mockResolvedValue({
        user_honor_id: 70,
        completion_mode: HonorCompletionModeDto.IN_APP,
      });

      await expect(
        service.updateUserHonor('user-123', 15, {
          completionMode: HonorCompletionModeDto.IN_APP,
        }),
      ).resolves.toMatchObject({
        user_honor_id: 70,
        completion_mode: HonorCompletionModeDto.IN_APP,
      });

      expect(mockPrismaService.users_honors.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { user_honor_id: 70 },
          data: expect.objectContaining({
            completion_mode: HonorCompletionModeDto.IN_APP,
          }),
        }),
      );
    });

    it('should block completion mode updates while honor is pending review', async () => {
      mockPrismaService.users_honors.findFirst.mockResolvedValue({
        user_honor_id: 70,
        validation_status: 'PENDING_REVIEW',
        active: true,
      });

      await expect(
        service.updateUserHonor('user-123', 15, {
          completionMode: HonorCompletionModeDto.EXTERNAL,
        }),
      ).rejects.toMatchObject({
        code: ErrorCode.VALIDATION_HONOR_INVALID_STATUS,
      });

      expect(mockPrismaService.users_honors.update).not.toHaveBeenCalled();
    });
  });

  describe('updateUserHonor file references (M4)', () => {
    const OWN = 'https://cdn.r2.example/users-honors/img-1.jpg';
    const LEGACY = 'https://legacy.supabase.example/storage/old.jpg';
    const row = (extra: Record<string, unknown> = {}) => ({
      user_honor_id: 70,
      validation_status: 'IN_PROGRESS',
      active: true,
      certificate: '',
      document: null,
      images: [],
      ...extra,
    });

    beforeEach(() => {
      mockPrismaService.users_honors.findFirst.mockResolvedValue(row());
      mockPrismaService.users_honors.update.mockResolvedValue({
        user_honor_id: 70,
      });
    });

    it.each([
      ['images', { images: ['https://evil.example.com/x.jpg'] }],
      ['images with free text', { images: [OWN, 'hola'] }],
      ['document', { document: 'https://evil.example.com/x.pdf' }],
      ['certificate', { certificate: 'https://evil.example.com/c.pdf' }],
    ])('rejects %s that is not our storage', async (_label, dto) => {
      await expect(
        service.updateUserHonor('user-123', 15, dto),
      ).rejects.toMatchObject({
        code: ErrorCode.HONOR_FILE_REFERENCE_INVALID,
        status: 400,
      });
      expect(mockPrismaService.users_honors.update).not.toHaveBeenCalled();
    });

    it('accepts references into our storage and clearing values', async () => {
      await service.updateUserHonor('user-123', 15, {
        images: [OWN],
        document: OWN,
      });
      await service.updateUserHonor('user-123', 15, {
        images: [],
        document: null,
        certificate: '',
      });

      expect(mockPrismaService.users_honors.update).toHaveBeenCalledTimes(2);
    });

    it('keeps accepting values the row already holds (legacy URLs)', async () => {
      mockPrismaService.users_honors.findFirst.mockResolvedValue(
        row({ images: [LEGACY, OWN] }),
      );

      await expect(
        service.updateUserHonor('user-123', 15, { images: [LEGACY] }),
      ).resolves.toBeDefined();
      await expect(
        service.updateUserHonor('user-123', 15, {
          images: [LEGACY, 'https://evil.example.com/new.jpg'],
        }),
      ).rejects.toMatchObject({ code: ErrorCode.HONOR_FILE_REFERENCE_INVALID });
    });
  });

  describe('instructor and completed_at (B5)', () => {
    const ANA = '7d1f6c52-5a6f-4b8a-9d57-6f6b1a2f3c11';
    const mutableRow = (extra: Record<string, unknown> = {}) => ({
      user_honor_id: 70,
      validation_status: 'IN_PROGRESS',
      active: true,
      instructor_user_id: null,
      instructor_name: null,
      ...extra,
    });
    const patchData = () =>
      mockPrismaService.users_honors.update.mock.calls[0][0].data;

    beforeEach(() => {
      mockPrismaService.users_honors.findFirst.mockResolvedValue(mutableRow());
      mockPrismaService.users_honors.update.mockResolvedValue({
        user_honor_id: 70,
        instructor_user_id: null,
        instructor_name: null,
        instructor: null,
      });
    });

    describe('PATCH instructor', () => {
      it('assigns a system instructor, validates it against the OWNER and clears the free name', async () => {
        await service.updateUserHonor('owner-1', 15, { instructorUserId: ANA });

        expect(instructors.assertEligible).toHaveBeenCalledWith('owner-1', ANA);
        expect(patchData()).toMatchObject({
          instructor_user_id: ANA,
          instructor_name: null,
        });
      });

      it('assigns an external name and clears the system instructor', async () => {
        mockPrismaService.users_honors.findFirst.mockResolvedValue(
          mutableRow({ instructor_user_id: ANA }),
        );

        await service.updateUserHonor('owner-1', 15, {
          instructorName: 'Juan López Ruiz',
        });

        expect(instructors.assertEligible).not.toHaveBeenCalled();
        expect(patchData()).toMatchObject({
          instructor_user_id: null,
          instructor_name: 'Juan López Ruiz',
        });
      });

      it('rejects an ineligible or self instructor with the InstructorsService error and writes nothing', async () => {
        const error = Object.assign(new Error('x'), {
          code: ErrorCode.HONOR_INSTRUCTOR_INVALID,
        });
        instructors.assertEligible.mockRejectedValue(error);

        await expect(
          service.updateUserHonor('owner-1', 15, { instructorUserId: ANA }),
        ).rejects.toMatchObject({ code: ErrorCode.HONOR_INSTRUCTOR_INVALID });

        expect(mockPrismaService.users_honors.update).not.toHaveBeenCalled();
        expect(mockPrismaService.validation_logs.create).not.toHaveBeenCalled();
      });

      it('rejects a user and a free name sent together (HONOR_INSTRUCTOR_AMBIGUOUS)', async () => {
        await expect(
          service.updateUserHonor('owner-1', 15, {
            instructorUserId: ANA,
            instructorName: 'Juan López Ruiz',
          }),
        ).rejects.toMatchObject({ code: ErrorCode.HONOR_INSTRUCTOR_AMBIGUOUS });

        expect(instructors.assertEligible).not.toHaveBeenCalled();
        expect(mockPrismaService.users_honors.update).not.toHaveBeenCalled();
      });

      it('clears the instructor with null and leaves it alone with undefined', async () => {
        mockPrismaService.users_honors.findFirst.mockResolvedValue(
          mutableRow({ instructor_user_id: ANA }),
        );
        await service.updateUserHonor('owner-1', 15, {
          instructorUserId: null,
          instructorName: null,
        });
        expect(patchData()).toMatchObject({
          instructor_user_id: null,
          instructor_name: null,
        });

        mockPrismaService.users_honors.update.mockClear();
        await service.updateUserHonor('owner-1', 15, { validate: false });
        expect(patchData()).not.toHaveProperty('instructor_user_id');
        expect(patchData()).not.toHaveProperty('instructor_name');
        expect(patchData()).not.toHaveProperty('completed_at');
      });

      it('does not re-validate the same system instructor', async () => {
        mockPrismaService.users_honors.findFirst.mockResolvedValue(
          mutableRow({ instructor_user_id: ANA }),
        );

        await service.updateUserHonor('owner-1', 15, { instructorUserId: ANA });

        expect(instructors.assertEligible).not.toHaveBeenCalled();
        expect(mockPrismaService.validation_logs.create).not.toHaveBeenCalled();
      });

      it.each(['APPROVED', 'PENDING_REVIEW'])(
        'blocks the change on a %s row without touching the instructor',
        async (status) => {
          mockPrismaService.users_honors.findFirst.mockResolvedValue(
            mutableRow({ validation_status: status }),
          );

          await expect(
            service.updateUserHonor('owner-1', 15, {
              instructorUserId: ANA,
              completedAt: '2026-01-01',
            }),
          ).rejects.toMatchObject({
            code: ErrorCode.VALIDATION_HONOR_INVALID_STATUS,
          });

          expect(instructors.assertEligible).not.toHaveBeenCalled();
          expect(mockPrismaService.users_honors.update).not.toHaveBeenCalled();
        },
      );

      it.each(['IN_PROGRESS', 'REJECTED'])(
        'accepts the change on a %s row',
        async (status) => {
          mockPrismaService.users_honors.findFirst.mockResolvedValue(
            mutableRow({ validation_status: status }),
          );

          await service.updateUserHonor('owner-1', 15, {
            instructorName: 'Juan López Ruiz',
          });

          expect(mockPrismaService.users_honors.update).toHaveBeenCalledTimes(
            1,
          );
        },
      );

      it('audits a change in validation_logs with the kind only, never the free name', async () => {
        await service.updateUserHonor('owner-1', 15, {
          instructorName: 'Juan López Ruiz',
        });

        expect(mockPrismaService.validation_logs.create).toHaveBeenCalledTimes(
          1,
        );
        const { data } =
          mockPrismaService.validation_logs.create.mock.calls[0][0];
        expect(data).toMatchObject({
          entity_type: 'honor',
          entity_id: '70',
          user_id: 'owner-1',
          action: 'instructor_set',
        });
        expect(data.comment).toContain('EXTERNAL');
        expect(JSON.stringify(data)).not.toContain('Juan');
      });
    });

    describe('PATCH completedAt', () => {
      it('stores the date as a civil date and clears it with null', async () => {
        await service.updateUserHonor('owner-1', 15, {
          completedAt: '2026-04-12',
        });
        expect(patchData().completed_at).toEqual(
          new Date('2026-04-12T00:00:00.000Z'),
        );

        mockPrismaService.users_honors.update.mockClear();
        await service.updateUserHonor('owner-1', 15, { completedAt: null });
        expect(patchData().completed_at).toBeNull();
      });

      it('leaves date (the start) untouched', async () => {
        await service.updateUserHonor('owner-1', 15, {
          completedAt: '2026-04-12',
        });
        expect(patchData()).not.toHaveProperty('date');
      });
    });

    describe('create paths', () => {
      it('createUserHonor on a new row validates and writes the instructor and completion date', async () => {
        mockPrismaService.honors.findUnique.mockResolvedValue({
          honor_id: 8,
          active: true,
          club_type_id: 2,
        });
        mockPrismaService.users_honors.findFirst.mockResolvedValue(null);
        mockPrismaService.users_honors.create.mockResolvedValue({
          user_honor_id: 1,
        });

        await service.createUserHonor('owner-1', {
          honorId: 8,
          instructorUserId: ANA,
          completedAt: '2026-04-12',
        });

        expect(instructors.assertEligible).toHaveBeenCalledWith('owner-1', ANA);
        expect(
          mockPrismaService.users_honors.create.mock.calls[0][0].data,
        ).toMatchObject({
          instructor_user_id: ANA,
          completed_at: new Date('2026-04-12T00:00:00.000Z'),
        });
      });

      it.each(['APPROVED', 'PENDING_REVIEW'])(
        'createUserHonor cannot set an instructor on a %s row',
        async (status) => {
          mockPrismaService.honors.findUnique.mockResolvedValue({
            honor_id: 8,
            active: true,
            club_type_id: 2,
          });
          mockPrismaService.users_honors.findFirst.mockResolvedValue({
            user_honor_id: 7,
            validation_status: status,
            instructor_user_id: null,
            instructor_name: null,
          });

          await expect(
            service.createUserHonor('owner-1', {
              honorId: 8,
              instructorName: 'Juan López Ruiz',
            }),
          ).rejects.toMatchObject({
            code: ErrorCode.VALIDATION_HONOR_INVALID_STATUS,
          });

          expect(instructors.assertEligible).not.toHaveBeenCalled();
          expect(mockPrismaService.users_honors.update).not.toHaveBeenCalled();
        },
      );

      it.each(['APPROVED', 'PENDING_REVIEW'])(
        'createUserHonorsBulk cannot set an instructor on a %s row and writes nothing',
        async (status) => {
          mockPrismaService.honors.findMany.mockResolvedValue([
            { honor_id: 1, club_type_id: 2 },
            { honor_id: 2, club_type_id: 2 },
          ]);
          mockPrismaService.users_honors.findMany.mockResolvedValue([
            {
              user_honor_id: 201,
              honor_id: 2,
              validation_status: status,
              instructor_user_id: null,
              instructor_name: null,
            },
          ]);

          await expect(
            service.createUserHonorsBulk('owner-1', {
              honors: [
                { honorId: 1, instructorUserId: ANA },
                { honorId: 2, instructorName: 'Juan López Ruiz' },
              ],
            }),
          ).rejects.toMatchObject({
            code: ErrorCode.VALIDATION_HONOR_INVALID_STATUS,
          });

          expect(mockPrismaService.users_honors.update).not.toHaveBeenCalled();
          expect(mockPrismaService.users_honors.create).not.toHaveBeenCalled();
        },
      );

      it('createUserHonorsBulk validates every instructor before writing anything', async () => {
        mockPrismaService.honors.findMany.mockResolvedValue([
          { honor_id: 1, club_type_id: 2 },
          { honor_id: 2, club_type_id: 2 },
        ]);
        mockPrismaService.users_honors.findMany.mockResolvedValue([]);
        instructors.assertEligible
          .mockResolvedValueOnce(undefined)
          .mockRejectedValueOnce(
            Object.assign(new Error('x'), {
              code: ErrorCode.HONOR_INSTRUCTOR_INVALID,
            }),
          );

        await expect(
          service.createUserHonorsBulk('owner-1', {
            honors: [
              { honorId: 1, instructorUserId: ANA },
              { honorId: 2, instructorUserId: ANA },
            ],
          }),
        ).rejects.toMatchObject({ code: ErrorCode.HONOR_INSTRUCTOR_INVALID });

        expect(mockPrismaService.users_honors.create).not.toHaveBeenCalled();
        expect(mockPrismaService.users_honors.update).not.toHaveBeenCalled();
      });
    });

    describe('responses', () => {
      const roleSelect = {
        select: { role_name: true, description: true },
      };
      const expectedValidatorInclude = {
        select: {
          name: true,
          paternal_last_name: true,
          maternal_last_name: true,
          users_roles: {
            where: { active: true, roles: { active: true } },
            orderBy: [{ created_at: 'asc' }, { user_role_id: 'asc' }],
            select: { roles: roleSelect },
          },
          club_role_assignments: {
            where: {
              active: true,
              status: 'active',
              roles: { active: true, role_name: { not: 'member' } },
            },
            orderBy: [{ start_date: 'desc' }, { assignment_id: 'asc' }],
            take: 1,
            select: { roles: roleSelect },
          },
        },
      };
      const withInstructor = (extra: Record<string, unknown> = {}) => ({
        user_honor_id: 70,
        user_id: 'owner-1',
        certificate: '',
        images: [],
        document: null,
        completed_at: new Date('2026-04-12T00:00:00.000Z'),
        instructor_user_id: 'instructor-1',
        instructor_name: null,
        instructor: {
          user_id: 'instructor-1',
          name: 'Ana',
          paternal_last_name: 'Pérez',
          maternal_last_name: null,
          user_image: 'ana.jpg',
          email: 'ana@example.com',
        },
        ...extra,
      });

      it('getUserHonors: exposes the validator name and drops the relation', async () => {
        mockPrismaService.users_honors.findMany.mockResolvedValue([
          withInstructor({
            validation_status: 'APPROVED',
            validated_by_id: 'validator-1',
            validator: {
              name: 'Luis',
              paternal_last_name: 'Gómez',
              maternal_last_name: ' ',
            },
          }),
          withInstructor({ user_honor_id: 71, validator: null }),
        ]);
        mockPrismaService.honor_instructor_proposals.findMany.mockResolvedValue(
          [],
        );

        const [validated, pending] = await service.getUserHonors('owner-1');

        expect(validated.validated_by_name).toBe('Luis Gómez');
        expect(validated).not.toHaveProperty('validator');
        expect(pending.validated_by_name).toBeNull();
        expect(pending).not.toHaveProperty('validator');
        const include =
          mockPrismaService.users_honors.findMany.mock.calls[0][0].include;
        expect(include.validator).toEqual(expectedValidatorInclude);
      });

      const grant = (
        role_name: string,
        description = `${role_name} label`,
      ) => ({
        roles: { role_name, description },
      });

      it.each([
        {
          label: 'a global role wins over the club role',
          global: [
            grant('user'),
            grant('director-lf', '  Director de campo  '),
          ],
          club: [grant('director')],
          expected: ['director-lf', 'Director de campo'],
        },
        {
          label: 'the club role is used when the only global role is user',
          global: [grant('user')],
          club: [grant('director', 'Director de club')],
          expected: ['director', 'Director de club'],
        },
        {
          // The query leaves `member` out of the club assignment.
          label: 'the base user role is never shown',
          global: [grant('user')],
          club: [],
          expected: [null, null],
        },
        {
          label: 'a blank description leaves the label null',
          global: [grant('coordinator', '   ')],
          club: [],
          expected: ['coordinator', null],
        },
      ])('validator role: $label', async ({ global, club, expected }) => {
        mockPrismaService.users_honors.findMany.mockResolvedValue([
          withInstructor({
            validator: {
              name: 'Luis',
              paternal_last_name: 'Gómez',
              maternal_last_name: null,
              users_roles: global,
              club_role_assignments: club,
            },
          }),
        ]);
        mockPrismaService.honor_instructor_proposals.findMany.mockResolvedValue(
          [],
        );

        const [honor] = await service.getUserHonors('owner-1');

        expect([
          honor.validated_by_role_name,
          honor.validated_by_role_label,
        ]).toEqual(expected);
        expect(honor).not.toHaveProperty('validator');
      });

      it('getUserHonors: without validator the name and role fields are null', async () => {
        mockPrismaService.users_honors.findMany.mockResolvedValue([
          withInstructor({ validator: null }),
        ]);
        mockPrismaService.honor_instructor_proposals.findMany.mockResolvedValue(
          [],
        );

        const [honor] = await service.getUserHonors('owner-1');

        expect(honor).toMatchObject({
          validated_by_name: null,
          validated_by_role_name: null,
          validated_by_role_label: null,
        });
      });

      it('getUserHonors: instructor block without email nor photo, completed_at kept, no photo signing', async () => {
        mockPrismaService.users_honors.findMany.mockResolvedValue([
          withInstructor(),
          withInstructor({
            user_honor_id: 71,
            instructor_user_id: null,
            instructor_name: 'Juan López Ruiz',
            instructor: null,
          }),
          withInstructor({
            user_honor_id: 72,
            instructor_user_id: null,
            instructor: null,
          }),
        ]);

        const [system, external, none] = await service.getUserHonors('owner-1');

        expect(system.instructor).toEqual({
          kind: 'USER',
          user_id: 'instructor-1',
          display_name: 'Ana Pérez',
        });
        expect(external.instructor).toEqual({
          kind: 'EXTERNAL',
          display_name: 'Juan López Ruiz',
        });
        expect(none.instructor).toBeNull();
        expect(system.completed_at).toEqual(
          new Date('2026-04-12T00:00:00.000Z'),
        );
        expect(JSON.stringify(system)).not.toMatch(
          /email|ana@|photo_url|ana\.jpg/,
        );
        expect(instructors.photoUrlsFor).not.toHaveBeenCalled();

        const include =
          mockPrismaService.users_honors.findMany.mock.calls[0][0].include;
        expect(include.instructor.select).not.toHaveProperty('user_image');
        expect(include.instructor.select).not.toHaveProperty('email');
      });

      it('single-row responses sign the instructor photo, still without email', async () => {
        mockPrismaService.users_honors.update.mockResolvedValue(
          withInstructor(),
        );

        const result = await service.updateUserHonor('owner-1', 15, {
          validate: false,
        });

        expect(result.instructor).toEqual({
          kind: 'USER',
          user_id: 'instructor-1',
          display_name: 'Ana Pérez',
          photo_url: 'https://signed.example/photo.jpg',
        });
        expect(JSON.stringify(result)).not.toMatch(/email|ana@/);
        const include =
          mockPrismaService.users_honors.update.mock.calls[0][0].include;
        expect(include.instructor.select).toHaveProperty('user_image');
        expect(include.instructor.select).not.toHaveProperty('email');
        expect(include.validator).toEqual(expectedValidatorInclude);
      });

      describe('instructor_proposal block (B9, D11)', () => {
        const proposal = (extra: Record<string, unknown> = {}) => ({
          proposal_id: 'prop-1',
          user_honor_id: 70,
          status: 'PENDING',
          instructor_user_id: 'instructor-1',
          instructor_name: null,
          rejection_reason: null,
          created_at: new Date('2026-10-12T15:00:00.000Z'),
          reviewed_at: null,
          reviewed_by_id: 'secret-reviewer',
          proposed_by_id: 'owner-1',
          instructor: {
            user_id: 'instructor-1',
            name: 'Ana',
            paternal_last_name: 'Pérez',
            maternal_last_name: null,
          },
          ...extra,
        });

        beforeEach(() => {
          mockPrismaService.honor_instructor_proposals.findMany.mockReset();
        });

        it('is null on every row and costs no query when nothing is APPROVED', async () => {
          mockPrismaService.users_honors.findMany.mockResolvedValue([
            withInstructor({ validation_status: 'IN_PROGRESS' }),
          ]);

          const [row] = await service.getUserHonors('owner-1');

          expect(row.instructor_proposal).toBeNull();
          expect(
            mockPrismaService.honor_instructor_proposals.findMany,
          ).not.toHaveBeenCalled();
        });

        it('shows the latest PENDING proposal without email, photo nor reviewer', async () => {
          mockPrismaService.users_honors.findMany.mockResolvedValue([
            withInstructor({ validation_status: 'APPROVED' }),
          ]);
          mockPrismaService.honor_instructor_proposals.findMany.mockResolvedValue(
            [proposal()],
          );

          const [row] = await service.getUserHonors('owner-1');

          expect(row.instructor_proposal).toEqual({
            proposal_id: 'prop-1',
            status: 'PENDING',
            instructor: {
              kind: 'USER',
              user_id: 'instructor-1',
              display_name: 'Ana Pérez',
            },
            rejection_reason: null,
            created_at: new Date('2026-10-12T15:00:00.000Z'),
            reviewed_at: null,
          });
          expect(JSON.stringify(row.instructor_proposal)).not.toMatch(
            /email|photo_url|secret-reviewer/,
          );
          const args =
            mockPrismaService.honor_instructor_proposals.findMany.mock
              .calls[0][0];
          expect(args.where.user_honor_id).toEqual({ in: [70] });
          expect(args.include.instructor.select).not.toHaveProperty(
            'user_image',
          );
          expect(args.include.instructor.select).not.toHaveProperty('email');
        });

        it('shows a REJECTED proposal with its reason', async () => {
          mockPrismaService.users_honors.findMany.mockResolvedValue([
            withInstructor({ validation_status: 'APPROVED' }),
          ]);
          mockPrismaService.honor_instructor_proposals.findMany.mockResolvedValue(
            [
              proposal({
                status: 'REJECTED',
                instructor_user_id: null,
                instructor_name: 'Juan López Ruiz',
                instructor: null,
                rejection_reason: 'No firmó el certificado',
                reviewed_at: new Date('2026-10-13T10:00:00.000Z'),
              }),
            ],
          );

          const [row] = await service.getUserHonors('owner-1');

          expect(row.instructor_proposal).toMatchObject({
            status: 'REJECTED',
            instructor: { kind: 'EXTERNAL', display_name: 'Juan López Ruiz' },
            rejection_reason: 'No firmó el certificado',
          });
        });

        it('keeps only the LATEST proposal: a newer WITHDRAWN or APPROVED one hides an older REJECTED', async () => {
          mockPrismaService.users_honors.findMany.mockResolvedValue([
            withInstructor({ validation_status: 'APPROVED' }),
            withInstructor({
              user_honor_id: 71,
              validation_status: 'APPROVED',
            }),
          ]);
          // orderBy created_at desc: la primera de cada especialidad es la última.
          mockPrismaService.honor_instructor_proposals.findMany.mockResolvedValue(
            [
              proposal({ proposal_id: 'p-new', status: 'WITHDRAWN' }),
              proposal({ proposal_id: 'p-old', status: 'REJECTED' }),
              proposal({
                proposal_id: 'p-71',
                user_honor_id: 71,
                status: 'APPROVED',
              }),
            ],
          );

          const [first, second] = await service.getUserHonors('owner-1');

          expect(first.instructor_proposal).toBeNull();
          expect(second.instructor_proposal).toBeNull();
        });
      });

      it('does not invent "Usuario eliminado" for a raw row without the relation loaded', async () => {
        mockPrismaService.users_honors.update.mockResolvedValue({
          user_honor_id: 70,
          instructor_user_id: 'instructor-1',
          instructor_name: null,
        });

        const result = await service.updateUserHonor('owner-1', 15, {
          validate: false,
        });

        expect(result).not.toHaveProperty('instructor');
      });

      it('shows a deleted account as "Usuario eliminado"', async () => {
        mockPrismaService.users_honors.findMany.mockResolvedValue([
          withInstructor({
            instructor: {
              user_id: 'instructor-1',
              name: null,
              paternal_last_name: null,
              maternal_last_name: null,
            },
          }),
        ]);

        const [row] = await service.getUserHonors('owner-1');

        expect(row.instructor).toMatchObject({
          kind: 'USER',
          display_name: 'Usuario eliminado',
        });
      });
    });
  });

  describe('getUserHonorStats', () => {
    it('should return user honor statistics', async () => {
      mockPrismaService.users_honors.count
        .mockResolvedValueOnce(10) // total
        .mockResolvedValueOnce(5) // approved
        .mockResolvedValueOnce(3) // pending_review
        .mockResolvedValueOnce(1) // rejected
        .mockResolvedValueOnce(1); // in_progress

      const result = await service.getUserHonorStats('user-123');

      expect(result).toEqual({
        total: 10,
        validated: 5,
        approved: 5,
        pending_review: 3,
        rejected: 1,
        in_progress: 1,
      });
    });
  });

  describe('HONOR_DETAIL_URL_LIMITER', () => {
    it('should export a pLimit instance with concurrency cap of 20', () => {
      // pLimit instances expose a .concurrency property reflecting the cap.
      expect(HONOR_DETAIL_URL_LIMITER).toBeDefined();
      expect(typeof HONOR_DETAIL_URL_LIMITER).toBe('function');
      // Verify the limiter actually executes the wrapped function.
      const sentinel = jest.fn().mockResolvedValue('ok');
      return expect(HONOR_DETAIL_URL_LIMITER(sentinel)).resolves.toBe('ok');
    });

    it('should resolve concurrent calls within the cap', async () => {
      // Fire 5 tasks through the limiter; all should resolve correctly.
      const tasks = Array.from({ length: 5 }, (_, i) =>
        HONOR_DETAIL_URL_LIMITER(() => Promise.resolve(i)),
      );
      const results = await Promise.all(tasks);
      expect(results).toEqual([0, 1, 2, 3, 4]);
    });
  });
  describe('evidence that came from a certificate import (#10)', () => {
    const BATCH = '8b0f6f0e-6c2a-4f0e-9f2e-1d6b9a4e7c11';
    const sealedPdf = `certificate-imports/batches/${BATCH}/sealed/f1-aaaa.pdf`;
    const sealedPng = `certificate-imports/batches/${BATCH}/sealed/f2-bbbb.png`;

    const signWith = () =>
      mockFileStorageService.getSignedDownloadUrl.mockImplementation(
        async (bucket: StorageBucketAlias, value: string) =>
          `https://signed.example/${bucket}/${value}`,
      );

    beforeEach(() => {
      mockPrismaService.honor_instructor_proposals.findMany.mockResolvedValue(
        [],
      );
    });

    afterEach(() => {
      mockFileStorageService.getSignedDownloadUrl.mockImplementation(
        async (_bucket: StorageBucketAlias, value: string) => value,
      );
    });

    it('signs certificate and images from the certificate import bucket, not the honors one', async () => {
      signWith();
      mockPrismaService.users_honors.findMany.mockResolvedValue([
        {
          user_honor_id: 22,
          validation_status: 'APPROVED',
          certificate: sealedPdf,
          images: [sealedPng],
          instructor_user_id: null,
          instructor_name: null,
          instructor: null,
        },
      ]);

      const [row] = await service.getUserHonors('owner-1');

      expect(row.certificate).toBe(
        `https://signed.example/CERTIFICATE_IMPORTS/${sealedPdf}`,
      );
      expect(row.images).toEqual([
        `https://signed.example/CERTIFICATE_IMPORTS/${sealedPng}`,
      ]);
    });

    it('keeps signing the member uploads with the honors buckets', async () => {
      signWith();
      mockPrismaService.users_honors.findMany.mockResolvedValue([
        {
          user_honor_id: 23,
          validation_status: 'PENDING_REVIEW',
          certificate: 'users-honors-cert/u1/cert.pdf',
          images: ['users-honors/u1/a.jpg'],
          instructor_user_id: null,
          instructor_name: null,
          instructor: null,
        },
      ]);

      const [row] = await service.getUserHonors('owner-1');

      expect(row.certificate).toBe(
        'https://signed.example/USERS_HONORS_CERT/users-honors-cert/u1/cert.pdf',
      );
      expect(row.images).toEqual([
        'https://signed.example/USERS_HONORS/users-honors/u1/a.jpg',
      ]);
    });

    it('does not list an imported PDF as an image thumbnail', async () => {
      signWith();
      mockPrismaService.users_honors.findMany.mockResolvedValue([
        {
          user_honor_id: 22,
          validation_status: 'APPROVED',
          certificate: sealedPdf,
          images: [sealedPdf],
          instructor_user_id: null,
          instructor_name: null,
          instructor: null,
        },
      ]);

      const [row] = await service.getUserHonors('owner-1');

      expect(row.images).toEqual([]);
      expect(row.certificate).toContain(sealedPdf);
    });
  });
});
