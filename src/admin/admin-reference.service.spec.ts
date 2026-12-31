import { Test, TestingModule } from '@nestjs/testing';
import { ErrorCode } from '../common/errors/error-codes';
import { AdminReferenceService } from './admin-reference.service';
import { PrismaService } from '../prisma/prisma.service';
import { EcclesiasticalYearService } from '../common/services/ecclesiastical-year.service';
import {
  CatalogCacheService,
  CATALOG_CACHE_KEYS,
} from '../catalogs/catalog-cache.service';
import { TranslationService } from '../common/services/translation.service';
import {
  AppBadRequestException,
  AppConflictException,
} from '../common/errors/app.exception';
import { CoordinatorScopeCache } from '../common/services/coordinator-scope-cache.service';

const scopeCacheMock = { invalidateAll: jest.fn() };

// ─── Fixtures ────────────────────────────────────────────────────────────────

const ACTOR_ID = 'actor-uuid';

const baseAllergy = {
  allergy_id: 1,
  name: 'Polen',
  description: 'Alergia al polen',
  active: true,
  created_at: new Date(),
  modified_at: new Date(),
};

const baseClubIdeal = {
  club_ideal_id: 2,
  name: 'Leal',
  ideal: 'El conquistador es leal a Dios.',
  ideal_order: 1,
  club_type_id: 1,
  active: true,
  created_at: new Date(),
  modified_at: new Date(),
};

const baseClubType = {
  club_type_id: 1,
  name: 'Conquistadores',
  active: true,
  created_at: new Date(),
  modified_at: new Date(),
};

const baseActivityType = {
  activity_type_id: 3,
  code: 'CULTO',
  name: 'Culto',
  description: 'Servicio de adoración',
  active: true,
  created_at: new Date(),
  modified_at: new Date(),
};

const baseRelationshipType = {
  relationship_type_id: 'uuid-rel-type-1',
  name: 'Padre',
  description: 'Relación padre',
  active: true,
  created_at: new Date(),
  modified_at: new Date(),
};

// ─── Mock factories ───────────────────────────────────────────────────────────

const makePrismaMock = () => ({
  activity_types: {
    findMany: jest.fn(),
    findUnique: jest.fn(),
    findFirst: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
  },
  relationship_types: {
    findMany: jest.fn(),
    findUnique: jest.fn(),
    findFirst: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
    count: jest.fn(),
  },
  allergies: {
    findMany: jest.fn(),
    findUnique: jest.fn(),
    findFirst: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
    count: jest.fn(),
  },
  diseases: {
    findMany: jest.fn(),
    findUnique: jest.fn(),
    findFirst: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
    count: jest.fn(),
  },
  medicines: {
    findMany: jest.fn(),
    findUnique: jest.fn(),
    findFirst: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
    count: jest.fn(),
  },
  club_types: {
    findMany: jest.fn(),
    findUnique: jest.fn(),
    findFirst: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
    count: jest.fn(),
  },
  club_ideals: {
    findMany: jest.fn(),
    findUnique: jest.fn(),
    findFirst: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
    count: jest.fn(),
  },
  ecclesiastical_years: {
    findMany: jest.fn(),
    findUnique: jest.fn(),
    findFirst: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
    updateMany: jest.fn(),
  },
  honors_categories: {
    findMany: jest.fn(),
    findUniqueOrThrow: jest.fn(),
    findUnique: jest.fn(),
    findFirst: jest.fn(),
    count: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
  },
  users_allergies: { count: jest.fn() },
  users_diseases: { count: jest.fn() },
  users_medicines: { count: jest.fn() },
  guardianships: { count: jest.fn() },
  club_sections: { count: jest.fn() },
  club_role_assignments: { count: jest.fn() },
  activities: { count: jest.fn() },
  honors: { count: jest.fn() },
  year_end_closures: {
    findUnique: jest.fn(),
    update: jest.fn(),
  },
  $transaction: jest.fn(),
});

const makeCacheMock = () => ({
  invalidate: jest.fn().mockResolvedValue(undefined),
  invalidateMany: jest.fn().mockResolvedValue(undefined),
  invalidateAll: jest.fn().mockResolvedValue(undefined),
  bumpEpoch: jest.fn().mockResolvedValue(undefined),
});

const makeTranslationMock = () => ({
  validateTranslations: jest.fn(),
  upsertTranslations: jest.fn().mockResolvedValue(undefined),
  getCurrentLocale: jest.fn().mockReturnValue('es'),
  translateMany: jest.fn().mockImplementation((records: any[]) => records),
});

// ─── Test suite ──────────────────────────────────────────────────────────────

describe('AdminReferenceService', () => {
  let service: AdminReferenceService;
  let prismaMock: ReturnType<typeof makePrismaMock>;
  let cacheMock: ReturnType<typeof makeCacheMock>;
  let translationMock: ReturnType<typeof makeTranslationMock>;
  let txMock: Record<string, any>;
  const yearsMock = { invalidateCurrentYearCache: jest.fn() };

  beforeEach(async () => {
    prismaMock = makePrismaMock();
    cacheMock = makeCacheMock();
    translationMock = makeTranslationMock();

    txMock = {
      activity_types: prismaMock.activity_types,
      relationship_types: prismaMock.relationship_types,
      allergies: prismaMock.allergies,
      diseases: prismaMock.diseases,
      medicines: prismaMock.medicines,
      club_types: prismaMock.club_types,
      club_ideals: prismaMock.club_ideals,
      ecclesiastical_years: prismaMock.ecclesiastical_years,
      year_end_closures: prismaMock.year_end_closures,
      $executeRaw: jest.fn().mockResolvedValue(0),
      honors_categories: prismaMock.honors_categories,
      allergies_translations: { upsert: jest.fn(), deleteMany: jest.fn() },
      diseases_translations: { upsert: jest.fn(), deleteMany: jest.fn() },
      medicines_translations: { upsert: jest.fn(), deleteMany: jest.fn() },
      club_types_translations: { upsert: jest.fn(), deleteMany: jest.fn() },
      club_ideals_translations: { upsert: jest.fn(), deleteMany: jest.fn() },
      activity_types_translations: { upsert: jest.fn(), deleteMany: jest.fn() },
      relationship_types_translations: {
        upsert: jest.fn(),
        deleteMany: jest.fn(),
      },
      honors_categories_translations: {
        upsert: jest.fn(),
        deleteMany: jest.fn(),
      },
    };

    prismaMock.$transaction.mockImplementation(
      async (fn: (tx: typeof txMock) => Promise<any>) => fn(txMock),
    );

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AdminReferenceService,
        { provide: PrismaService, useValue: prismaMock },
        { provide: CatalogCacheService, useValue: cacheMock },
        { provide: TranslationService, useValue: translationMock },
        { provide: EcclesiasticalYearService, useValue: yearsMock },
        { provide: CoordinatorScopeCache, useValue: scopeCacheMock },
      ],
    }).compile();

    service = module.get<AdminReferenceService>(AdminReferenceService);

    jest.clearAllMocks();

    prismaMock.$transaction.mockImplementation(
      async (fn: (tx: typeof txMock) => Promise<any>) => fn(txMock),
    );
    cacheMock.invalidate.mockResolvedValue(undefined);
    cacheMock.invalidateMany.mockResolvedValue(undefined);
    cacheMock.bumpEpoch.mockResolvedValue(undefined);
    translationMock.upsertTranslations.mockResolvedValue(undefined);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  // =========================================================
  // HONOR CATEGORIES (pre-existing tests — unchanged logic)
  // =========================================================

  describe('listHonorCategories', () => {
    it('searches without accents and paginates the matches', async () => {
      const item = (id: number, name: string) => ({
        honor_category_id: id,
        name,
        _count: { honors: 2 },
      });
      prismaMock.honors_categories.findMany.mockResolvedValue([
        item(1, 'Acuáticas'),
        item(2, 'Naturaleza'),
        item(3, 'Deportes acuáticos'),
      ]);

      const result = await service.listHonorCategories({
        page: 2,
        limit: 1,
        search: ' acuatic ',
      } as unknown as Parameters<typeof service.listHonorCategories>[0]);

      expect(result).toEqual({
        items: [item(3, 'Deportes acuáticos')],
        total: 2,
        page: 2,
        limit: 1,
      });
    });

    it('should list all categories without search', async () => {
      prismaMock.honors_categories.findMany.mockResolvedValue([]);
      prismaMock.honors_categories.count.mockResolvedValue(0);

      await service.listHonorCategories();

      expect(prismaMock.honors_categories.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          skip: 0,
          take: 20,
        }),
      );
    });

    // The panel edits what this list returns: without the translations, saving
    // the form would overwrite the stored ones.
    it.each([undefined, 'natur'])(
      'should include the translations (search: %s)',
      async (search) => {
        prismaMock.honors_categories.findMany.mockResolvedValue([]);
        prismaMock.honors_categories.count.mockResolvedValue(0);

        await service.listHonorCategories({
          search,
        } as unknown as Parameters<typeof service.listHonorCategories>[0]);

        expect(prismaMock.honors_categories.findMany).toHaveBeenCalledWith(
          expect.objectContaining({
            include: expect.objectContaining({
              translations: {
                select: { locale: true, name: true, description: true },
              },
            }),
          }),
        );
      },
    );
  });

  describe('getHonorCategory', () => {
    it('should return honor category by id', async () => {
      const category = {
        honor_category_id: 3,
        name: 'Espiritualidad',
        _count: { honors: 4 },
      };

      prismaMock.honors_categories.findUniqueOrThrow.mockResolvedValue(
        category,
      );

      const result = await service.getHonorCategory(3);

      expect(result).toEqual(category);
      expect(
        prismaMock.honors_categories.findUniqueOrThrow,
      ).toHaveBeenCalledWith({
        where: { honor_category_id: 3 },
        include: {
          _count: {
            select: { honors: true },
          },
        },
      });
    });
  });

  describe('createHonorCategory', () => {
    it('should create a new honor category', async () => {
      const created = {
        honor_category_id: 7,
        name: 'Naturaleza',
        description: 'Especialidades de naturaleza',
        icon: 12,
        active: true,
        _count: { honors: 0 },
      };

      prismaMock.honors_categories.findFirst.mockResolvedValue(null);
      prismaMock.honors_categories.create.mockResolvedValue(created);

      const result = await service.createHonorCategory(
        {
          name: '  Naturaleza  ',
          description: 'Especialidades de naturaleza',
          icon: 12,
        },
        'actor-1',
      );

      expect(result).toEqual(created);
      expect(cacheMock.bumpEpoch).toHaveBeenCalledWith('honors');
      expect(prismaMock.honors_categories.findFirst).toHaveBeenCalledWith({
        where: {
          name: { equals: 'Naturaleza', mode: 'insensitive' },
        },
      });
      expect(prismaMock.honors_categories.create).toHaveBeenCalledWith({
        data: {
          name: 'Naturaleza',
          description: 'Especialidades de naturaleza',
          icon: 12,
          active: true,
        },
        include: {
          _count: {
            select: { honors: true },
          },
        },
      });
    });

    it('should throw when honor category already exists', async () => {
      prismaMock.honors_categories.findFirst.mockResolvedValue({
        honor_category_id: 1,
      });

      await expect(
        service.createHonorCategory({ name: 'Naturaleza' }, 'actor-1'),
      ).rejects.toMatchObject({
        code: ErrorCode.ADMIN_HONOR_CATEGORY_NAME_CONFLICT,
      });
    });
  });

  describe('updateHonorCategory', () => {
    it('should update an honor category', async () => {
      const current = {
        honor_category_id: 5,
        name: 'Naturaleza',
        active: true,
      };
      const updated = {
        honor_category_id: 5,
        name: 'Naturaleza renovada',
        description: 'Nueva descripción',
        icon: null,
        active: false,
        modified_at: new Date('2026-03-18T00:00:00.000Z'),
        _count: { honors: 1 },
      };

      prismaMock.honors_categories.findUnique.mockResolvedValue(current);
      prismaMock.honors_categories.findFirst.mockResolvedValue(null);
      prismaMock.honors_categories.update.mockResolvedValue(updated);

      const result = await service.updateHonorCategory(
        5,
        {
          name: ' Naturaleza renovada ',
          description: 'Nueva descripción',
          icon: null,
          active: false,
        },
        'actor-2',
        true,
      );

      expect(result).toEqual(updated);
      expect(cacheMock.bumpEpoch).toHaveBeenCalledWith('honors');
      expect(prismaMock.honors_categories.findUnique).toHaveBeenCalledWith({
        where: { honor_category_id: 5 },
      });
      expect(prismaMock.honors_categories.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { honor_category_id: 5 },
          data: expect.objectContaining({
            name: 'Naturaleza renovada',
            description: 'Nueva descripción',
            icon: null,
            active: false,
          }),
          include: {
            _count: {
              select: { honors: true },
            },
          },
        }),
      );
    });

    it('should throw when honor category is missing', async () => {
      prismaMock.honors_categories.findUnique.mockResolvedValue(null);

      await expect(
        service.updateHonorCategory(9, { name: 'Nuevo nombre' }, 'actor-2'),
      ).rejects.toMatchObject({
        code: ErrorCode.ADMIN_HONOR_CATEGORY_NOT_FOUND,
      });
    });
  });

  describe('deleteHonorCategory', () => {
    it('should deactivate an honor category when not in use', async () => {
      const existing = { honor_category_id: 11, name: 'Servicio' };
      const deleted = {
        honor_category_id: 11,
        name: 'Servicio',
        active: false,
        _count: { honors: 0 },
      };

      prismaMock.honors_categories.findUnique.mockResolvedValue(existing);
      prismaMock.honors.count.mockResolvedValue(0);
      prismaMock.honors_categories.update.mockResolvedValue(deleted);

      const result = await service.deleteHonorCategory(11, 'actor-3');

      expect(result).toEqual(deleted);
      expect(cacheMock.bumpEpoch).toHaveBeenCalledWith('honors');
      expect(prismaMock.honors.count).toHaveBeenCalledWith({
        where: {
          honors_category_id: 11,
          active: true,
        },
      });
      expect(prismaMock.honors_categories.update).toHaveBeenCalledWith({
        where: { honor_category_id: 11 },
        data: {
          active: false,
          modified_at: expect.any(Date),
        },
        include: {
          _count: {
            select: { honors: true },
          },
        },
      });
    });

    it('should throw when honor category is in use', async () => {
      prismaMock.honors_categories.findUnique.mockResolvedValue({
        honor_category_id: 12,
      });
      prismaMock.honors.count.mockResolvedValue(1);

      await expect(
        service.deleteHonorCategory(12, 'actor-3'),
      ).rejects.toMatchObject({
        code: ErrorCode.ADMIN_HONOR_CATEGORY_IN_USE,
      });
    });
  });

  describe('listClubIdeals', () => {
    it('should return all club ideals ordered by club type and ideal order (with translations)', async () => {
      const ideals = [
        {
          club_ideal_id: 2,
          name: 'Amor',
          ideal_order: 1,
          club_type_id: 1,
          translations: [],
        },
        {
          club_ideal_id: 4,
          name: 'Servicio',
          ideal_order: 2,
          club_type_id: 1,
          translations: [],
        },
      ];

      prismaMock.club_ideals.findMany.mockResolvedValue(ideals);

      const result = await service.listClubIdeals();

      expect(result).toEqual(ideals);
      expect(prismaMock.club_ideals.findMany).toHaveBeenCalledWith({
        orderBy: [{ club_type_id: 'asc' }, { ideal_order: 'asc' }],
        take: 200,
        include: { translations: true },
      });
    });
  });

  // =========================================================
  // ALLERGIES — createAllergy (PR-3)
  // =========================================================

  describe('createAllergy', () => {
    it('TC01 - creates allergy with pt-BR and en translations → upsertTranslations called with correct args', async () => {
      prismaMock.allergies.findFirst.mockResolvedValue(null);
      prismaMock.allergies.create.mockResolvedValue(baseAllergy);

      const dto = {
        name: 'Polen',
        translations: [
          {
            locale: 'pt-BR' as const,
            name: 'Pólen',
            description: 'Alergia ao pólen',
          },
          {
            locale: 'en' as const,
            name: 'Pollen',
            description: 'Pollen allergy',
          },
        ],
      };

      const result = await service.createAllergy(dto, ACTOR_ID);

      expect(translationMock.validateTranslations).toHaveBeenCalledWith(
        dto.translations,
      );
      expect(prismaMock.allergies.create).toHaveBeenCalledWith({
        data: { name: 'Polen', description: undefined, active: true },
      });
      expect(translationMock.upsertTranslations).toHaveBeenCalledWith(
        txMock,
        'allergies_translations',
        'allergy_id',
        'allergies_translations_unique_locale',
        baseAllergy.allergy_id,
        dto.translations,
        ['name', 'description'],
      );
      expect(cacheMock.invalidate).toHaveBeenCalledWith(
        CATALOG_CACHE_KEYS.ALLERGIES,
      );
      expect(result).toEqual(baseAllergy);
    });

    it('TC02 - creates allergy without translations → upsertTranslations called with undefined', async () => {
      prismaMock.allergies.findFirst.mockResolvedValue(null);
      prismaMock.allergies.create.mockResolvedValue(baseAllergy);

      await service.createAllergy({ name: 'Polen' }, ACTOR_ID);

      expect(translationMock.upsertTranslations).toHaveBeenCalledWith(
        txMock,
        'allergies_translations',
        'allergy_id',
        'allergies_translations_unique_locale',
        baseAllergy.allergy_id,
        undefined,
        ['name', 'description'],
      );
    });

    it('TC03 - validateTranslations throws for "es" locale → error propagates, create not called', async () => {
      prismaMock.allergies.findFirst.mockResolvedValue(null);
      translationMock.validateTranslations.mockImplementation(() => {
        throw new AppBadRequestException(ErrorCode.TRANSLATIONS_ES_NOT_ALLOWED);
      });

      await expect(
        service.createAllergy(
          { name: 'Polen', translations: [{ locale: 'es' as any, name: 'X' }] },
          ACTOR_ID,
        ),
      ).rejects.toThrow(AppBadRequestException);

      expect(prismaMock.allergies.create).not.toHaveBeenCalled();
    });
  });

  // =========================================================
  // ALLERGIES — updateAllergy
  // =========================================================

  describe('updateAllergy', () => {
    beforeEach(() => {
      prismaMock.allergies.findUnique.mockResolvedValue(baseAllergy);
      prismaMock.allergies.findFirst.mockResolvedValue(null);
      prismaMock.allergies.update.mockResolvedValue(baseAllergy);
    });

    it('TC04 - update with translations: [] → upsertTranslations called with empty array (delete-all semantics)', async () => {
      await service.updateAllergy(1, { translations: [] }, ACTOR_ID);

      expect(translationMock.upsertTranslations).toHaveBeenCalledWith(
        txMock,
        'allergies_translations',
        'allergy_id',
        'allergies_translations_unique_locale',
        1,
        [],
        ['name', 'description'],
      );
    });

    it('TC05 - update without translations field → upsertTranslations called with undefined (no-op)', async () => {
      await service.updateAllergy(1, { name: 'Polvo' }, ACTOR_ID);

      expect(translationMock.upsertTranslations).toHaveBeenCalledWith(
        txMock,
        'allergies_translations',
        'allergy_id',
        'allergies_translations_unique_locale',
        1,
        undefined,
        ['name', 'description'],
      );
    });
  });

  // =========================================================
  // CLUB IDEALS — createClubIdeal (critical: fields=['name','ideal'])
  // =========================================================

  describe('createClubIdeal', () => {
    it('TC06 - creates club ideal with en translation → upsertTranslations called with fields: ["name","ideal"]', async () => {
      prismaMock.club_types.findUnique.mockResolvedValue(baseClubType);
      prismaMock.club_ideals.create.mockResolvedValue(baseClubIdeal);

      const dto = {
        name: 'Leal',
        club_type_id: 1,
        ideal_order: 1,
        ideal: 'El conquistador es leal a Dios.',
        translations: [
          {
            locale: 'en' as const,
            name: 'Loyal',
            ideal: 'The pathfinder is loyal to God.',
          },
        ],
      };

      await service.createClubIdeal(dto, ACTOR_ID);

      expect(translationMock.upsertTranslations).toHaveBeenCalledWith(
        txMock,
        'club_ideals_translations',
        'club_ideal_id',
        'club_ideals_translations_unique_locale',
        baseClubIdeal.club_ideal_id,
        dto.translations,
        ['name', 'ideal'],
      );
    });

    it('TC07 - club ideal upsertTranslations is called with fields ["name","ideal"] — NOT ["name","description"]', async () => {
      prismaMock.club_types.findUnique.mockResolvedValue(baseClubType);
      prismaMock.club_ideals.create.mockResolvedValue(baseClubIdeal);

      const translations = [
        {
          locale: 'pt-BR' as const,
          name: 'Leal',
          ideal: 'O desbravador é leal.',
        },
      ];
      await service.createClubIdeal(
        { name: 'Leal', club_type_id: 1, ideal_order: 1, translations },
        ACTOR_ID,
      );

      const call = translationMock.upsertTranslations.mock.calls[0];
      // 7th argument (index 6) is the fields array
      expect(call[6]).toEqual(['name', 'ideal']);
      expect(call[6]).not.toContain('description');
    });

    it('TC08 - creates club ideal without translations → upsertTranslations called with undefined', async () => {
      prismaMock.club_types.findUnique.mockResolvedValue(baseClubType);
      prismaMock.club_ideals.create.mockResolvedValue(baseClubIdeal);

      await service.createClubIdeal(
        { name: 'Leal', club_type_id: 1, ideal_order: 1 },
        ACTOR_ID,
      );

      expect(translationMock.upsertTranslations).toHaveBeenCalledWith(
        txMock,
        'club_ideals_translations',
        'club_ideal_id',
        'club_ideals_translations_unique_locale',
        baseClubIdeal.club_ideal_id,
        undefined,
        ['name', 'ideal'],
      );
    });
  });

  // =========================================================
  // CLUB IDEALS — updateClubIdeal
  // =========================================================

  describe('updateClubIdeal', () => {
    beforeEach(() => {
      prismaMock.club_ideals.findUnique.mockResolvedValue(baseClubIdeal);
      prismaMock.club_ideals.update.mockResolvedValue(baseClubIdeal);
    });

    it('TC09 - update with translations: [] → upsertTranslations called with [] and fields: ["name","ideal"]', async () => {
      await service.updateClubIdeal(2, { translations: [] }, ACTOR_ID);

      expect(translationMock.upsertTranslations).toHaveBeenCalledWith(
        txMock,
        'club_ideals_translations',
        'club_ideal_id',
        'club_ideals_translations_unique_locale',
        2,
        [],
        ['name', 'ideal'],
      );
    });

    it('TC10 - update without translations field → upsertTranslations called with undefined (no-op)', async () => {
      await service.updateClubIdeal(2, { name: 'Puro' }, ACTOR_ID);

      expect(translationMock.upsertTranslations).toHaveBeenCalledWith(
        txMock,
        'club_ideals_translations',
        'club_ideal_id',
        'club_ideals_translations_unique_locale',
        2,
        undefined,
        ['name', 'ideal'],
      );
    });
  });

  // =========================================================
  // CLUB TYPES — createClubType (name only, description ignored)
  // =========================================================

  describe('createClubType', () => {
    it('TC11 - creates club type with translations → upsertTranslations called with fields: ["name"] only', async () => {
      prismaMock.club_types.findFirst.mockResolvedValue(null);
      prismaMock.club_types.create.mockResolvedValue(baseClubType);

      const dto = {
        name: 'Conquistadores',
        translations: [
          {
            locale: 'en' as const,
            name: 'Pathfinders',
            description: 'should be ignored by helper',
          },
        ],
      };

      await service.createClubType(dto, ACTOR_ID);

      const call = translationMock.upsertTranslations.mock.calls[0];
      expect(call[6]).toEqual(['name']);
      // description is silently ignored — not in the fields array passed to the helper
      expect(call[6]).not.toContain('description');
    });
  });

  // =========================================================
  // ACTIVITY TYPES — createActivityType (code NOT translated)
  // =========================================================

  describe('createActivityType', () => {
    it('TC12 - creates activity type → code field is NOT in translation fields', async () => {
      prismaMock.activity_types.findFirst.mockResolvedValue(null);
      prismaMock.activity_types.create.mockResolvedValue(baseActivityType);

      const dto = {
        code: 'CULTO',
        name: 'Culto',
        translations: [
          {
            locale: 'en' as const,
            name: 'Worship',
            description: 'Weekly worship service',
          },
        ],
      };

      await service.createActivityType(dto, ACTOR_ID);

      expect(translationMock.upsertTranslations).toHaveBeenCalledWith(
        txMock,
        'activity_types_translations',
        'activity_type_id',
        'activity_types_translations_unique_locale',
        baseActivityType.activity_type_id,
        dto.translations,
        ['name', 'description'],
      );

      const call = translationMock.upsertTranslations.mock.calls[0];
      expect(call[6]).not.toContain('code');
    });
  });

  describe('createActivityType without code', () => {
    it('derives the code from the name when the form does not send one', async () => {
      prismaMock.activity_types.findFirst.mockResolvedValue(null);
      prismaMock.activity_types.create.mockResolvedValue(baseActivityType);

      await service.createActivityType(
        { name: 'Reunión de Líderes' },
        ACTOR_ID,
      );

      expect(prismaMock.activity_types.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          code: 'REUNION_DE_LIDERES',
          name: 'Reunión de Líderes',
        }),
      });
    });

    it('appends a numeric suffix when the derived code is taken', async () => {
      const taken = new Set(['REUNION', 'REUNION_2']);
      prismaMock.activity_types.findFirst.mockImplementation(
        async ({ where }: any) =>
          where.code && taken.has(where.code.equals)
            ? { activity_type_id: 99 }
            : null,
      );
      prismaMock.activity_types.create.mockResolvedValue(baseActivityType);

      await service.createActivityType({ name: 'Reunión' }, ACTOR_ID);

      expect(prismaMock.activity_types.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ code: 'REUNION_3' }),
      });
    });

    it('keeps an explicit code untouched', async () => {
      prismaMock.activity_types.findFirst.mockResolvedValue(null);
      prismaMock.activity_types.create.mockResolvedValue(baseActivityType);

      await service.createActivityType(
        { code: ' Culto ', name: 'Culto de Adoración' },
        ACTOR_ID,
      );

      expect(prismaMock.activity_types.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ code: 'Culto' }),
      });
    });
  });

  // =========================================================
  // RELATIONSHIP TYPES — createRelationshipType (UUID PK)
  // =========================================================

  describe('createRelationshipType', () => {
    it('TC13 - creates relationship type with UUID PK → recordId passed as string (no Int coercion)', async () => {
      prismaMock.relationship_types.findFirst.mockResolvedValue(null);
      prismaMock.relationship_types.create.mockResolvedValue(
        baseRelationshipType,
      );

      const dto = {
        name: 'Padre',
        translations: [
          {
            locale: 'en' as const,
            name: 'Father',
            description: 'Parent-child relation',
          },
        ],
      };

      await service.createRelationshipType(dto, ACTOR_ID);

      const call = translationMock.upsertTranslations.mock.calls[0];
      const recordId = call[4];
      expect(typeof recordId).toBe('string');
      expect(recordId).toBe(baseRelationshipType.relationship_type_id);
    });

    it('TC14 - creates relationship type with translations → upsertTranslations called with correct unique name', async () => {
      prismaMock.relationship_types.findFirst.mockResolvedValue(null);
      prismaMock.relationship_types.create.mockResolvedValue(
        baseRelationshipType,
      );

      const dto = {
        name: 'Padre',
        translations: [
          {
            locale: 'pt-BR' as const,
            name: 'Pai',
            description: 'Relação pai-filho',
          },
        ],
      };

      await service.createRelationshipType(dto, ACTOR_ID);

      expect(translationMock.upsertTranslations).toHaveBeenCalledWith(
        txMock,
        'relationship_types_translations',
        'relationship_type_id',
        'relationship_types_translations_unique_locale',
        baseRelationshipType.relationship_type_id,
        dto.translations,
        ['name', 'description'],
      );
    });
  });

  // =========================================================
  // RELATIONSHIP TYPES — updateRelationshipType
  // =========================================================

  describe('updateRelationshipType', () => {
    beforeEach(() => {
      prismaMock.relationship_types.findUnique.mockResolvedValue(
        baseRelationshipType,
      );
      prismaMock.relationship_types.findFirst.mockResolvedValue(null);
      prismaMock.relationship_types.update.mockResolvedValue(
        baseRelationshipType,
      );
    });

    it('TC15 - update with translations: [] → upsertTranslations called with empty array (delete-all)', async () => {
      await service.updateRelationshipType(
        'uuid-rel-type-1',
        { translations: [] },
        ACTOR_ID,
      );

      expect(translationMock.upsertTranslations).toHaveBeenCalledWith(
        txMock,
        'relationship_types_translations',
        'relationship_type_id',
        'relationship_types_translations_unique_locale',
        'uuid-rel-type-1',
        [],
        ['name', 'description'],
      );
    });

    it('TC16 - update without translations field → upsertTranslations called with undefined (no-op)', async () => {
      await service.updateRelationshipType(
        'uuid-rel-type-1',
        { name: 'Madre' },
        ACTOR_ID,
      );

      expect(translationMock.upsertTranslations).toHaveBeenCalledWith(
        txMock,
        'relationship_types_translations',
        'relationship_type_id',
        'relationship_types_translations_unique_locale',
        'uuid-rel-type-1',
        undefined,
        ['name', 'description'],
      );
    });
  });

  describe('deleteRelationshipType', () => {
    beforeEach(() => {
      prismaMock.relationship_types.findUnique.mockResolvedValue(
        baseRelationshipType,
      );
      prismaMock.relationship_types.update.mockResolvedValue({
        ...baseRelationshipType,
        active: false,
      });
      prismaMock.guardianships.count.mockResolvedValue(0);
    });

    it('deactivates a relationship type nobody references', async () => {
      await service.deleteRelationshipType('uuid-rel-type-1', ACTOR_ID);

      expect(prismaMock.relationship_types.update).toHaveBeenCalledWith({
        where: { relationship_type_id: 'uuid-rel-type-1' },
        data: { active: false, modified_at: expect.any(Date) },
      });
    });

    it('refuses while a guardianship uses it (FP-81)', async () => {
      prismaMock.guardianships.count.mockResolvedValue(2);

      await expect(
        service.deleteRelationshipType('uuid-rel-type-1', ACTOR_ID),
      ).rejects.toMatchObject({
        code: ErrorCode.ADMIN_RELATIONSHIP_TYPE_IN_USE,
      });
      expect(prismaMock.guardianships.count).toHaveBeenCalledWith({
        where: { relationship_type_id: 'uuid-rel-type-1' },
      });
      expect(prismaMock.relationship_types.update).not.toHaveBeenCalled();
    });
  });

  describe('ecclesiastical year ranges', () => {
    it('creates an inactive historical year without replacing the active year', async () => {
      prismaMock.ecclesiastical_years.findFirst.mockResolvedValue(null);
      prismaMock.ecclesiastical_years.create.mockResolvedValue({
        year_id: 9,
        active: false,
      });

      await service.createEcclesiasticalYear(
        { start_date: '2004-01-01', end_date: '2004-12-31' },
        ACTOR_ID,
      );

      expect(prismaMock.ecclesiastical_years.updateMany).not.toHaveBeenCalled();
      expect(prismaMock.ecclesiastical_years.create).toHaveBeenCalledWith({
        data: {
          start_date: new Date('2004-01-01T00:00:00.000Z'),
          end_date: new Date('2004-12-31T00:00:00.000Z'),
          active: false,
        },
      });
      expect(yearsMock.invalidateCurrentYearCache).toHaveBeenCalled();
      expect(cacheMock.bumpEpoch).toHaveBeenCalledWith('classes');
    });

    it('rejects an overlapping range before insert or activation', async () => {
      prismaMock.ecclesiastical_years.findFirst.mockResolvedValue({
        year_id: 3,
      });

      await expect(
        service.createEcclesiasticalYear(
          { start_date: '2004-06-01', end_date: '2005-05-31', active: true },
          ACTOR_ID,
        ),
      ).rejects.toBeInstanceOf(AppConflictException);

      expect(prismaMock.ecclesiastical_years.create).not.toHaveBeenCalled();
      expect(prismaMock.ecclesiastical_years.updateMany).not.toHaveBeenCalled();
    });

    it('still deactivates the current year when a non-overlapping year is activated', async () => {
      prismaMock.ecclesiastical_years.findFirst.mockResolvedValue(null);
      prismaMock.ecclesiastical_years.create.mockResolvedValue({
        year_id: 10,
        active: true,
      });

      await service.createEcclesiasticalYear(
        { start_date: '2005-01-01', end_date: '2005-12-31', active: true },
        ACTOR_ID,
      );

      expect(prismaMock.ecclesiastical_years.updateMany).toHaveBeenCalledWith({
        where: { active: true },
        data: expect.objectContaining({ active: false }),
      });
    });

    it('rejects an edit that would overlap another period', async () => {
      prismaMock.ecclesiastical_years.findUnique.mockResolvedValue({
        year_id: 9,
        start_date: new Date('2090-01-01T00:00:00.000Z'),
        end_date: new Date('2090-12-31T00:00:00.000Z'),
        active: false,
      });
      prismaMock.ecclesiastical_years.findFirst.mockResolvedValue({
        year_id: 10,
      });

      await expect(
        service.updateEcclesiasticalYear(
          9,
          { start_date: '2090-07-01', end_date: '2091-06-30' },
          ACTOR_ID,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.ADMIN_ECCLESIASTICAL_YEAR_OVERLAP,
      });

      expect(prismaMock.ecclesiastical_years.update).not.toHaveBeenCalled();
      expect(prismaMock.ecclesiastical_years.updateMany).not.toHaveBeenCalled();
    });

    it.each([
      ['starts mid-month', '2090-01-15', '2091-01-14'],
      ['ends before the last day of a month', '2090-01-01', '2090-12-30'],
    ])(
      'rejects a year that %s (ADMIN_ECCLESIASTICAL_YEAR_MONTH_BOUNDS)',
      async (_label, start, end) => {
        prismaMock.ecclesiastical_years.findFirst.mockResolvedValue(null);

        await expect(
          service.createEcclesiasticalYear(
            { start_date: start, end_date: end },
            ACTOR_ID,
          ),
        ).rejects.toMatchObject({
          code: ErrorCode.ADMIN_ECCLESIASTICAL_YEAR_MONTH_BOUNDS,
        });
        expect(prismaMock.ecclesiastical_years.create).not.toHaveBeenCalled();
      },
    );

    it('rejects a year that does not last 12 months (ADMIN_ECCLESIASTICAL_YEAR_LENGTH)', async () => {
      prismaMock.ecclesiastical_years.findFirst.mockResolvedValue(null);

      await expect(
        service.createEcclesiasticalYear(
          { start_date: '2090-10-01', end_date: '2091-06-30' },
          ACTOR_ID,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.ADMIN_ECCLESIASTICAL_YEAR_LENGTH,
      });
      expect(prismaMock.ecclesiastical_years.create).not.toHaveBeenCalled();
    });

    it('accepts an October-September year', async () => {
      prismaMock.ecclesiastical_years.findFirst.mockResolvedValue(null);
      prismaMock.ecclesiastical_years.create.mockResolvedValue({
        year_id: 11,
        active: false,
      });

      await service.createEcclesiasticalYear(
        { start_date: '2090-10-01', end_date: '2091-09-30' },
        ACTOR_ID,
      );

      expect(prismaMock.ecclesiastical_years.create).toHaveBeenCalled();
    });

    it('rejects a gap after the previous year (ADMIN_ECCLESIASTICAL_YEAR_GAP)', async () => {
      prismaMock.ecclesiastical_years.findFirst
        .mockResolvedValueOnce(null) // overlap
        .mockResolvedValueOnce({
          year_id: 8,
          end_date: new Date('2089-11-30T00:00:00.000Z'),
        }) // previous
        .mockResolvedValueOnce(null); // next

      await expect(
        service.createEcclesiasticalYear(
          { start_date: '2090-01-01', end_date: '2090-12-31' },
          ACTOR_ID,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.ADMIN_ECCLESIASTICAL_YEAR_GAP,
      });
      expect(prismaMock.ecclesiastical_years.create).not.toHaveBeenCalled();
    });

    it('rejects a gap before the next year (ADMIN_ECCLESIASTICAL_YEAR_GAP)', async () => {
      prismaMock.ecclesiastical_years.findFirst
        .mockResolvedValueOnce(null) // overlap
        .mockResolvedValueOnce({
          year_id: 8,
          end_date: new Date('2089-12-31T00:00:00.000Z'),
        }) // previous: contiguous
        .mockResolvedValueOnce({
          year_id: 12,
          start_date: new Date('2091-02-01T00:00:00.000Z'),
        }); // next

      await expect(
        service.createEcclesiasticalYear(
          { start_date: '2090-01-01', end_date: '2090-12-31' },
          ACTOR_ID,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.ADMIN_ECCLESIASTICAL_YEAR_GAP,
      });
    });

    it('accepts a year contiguous with both neighbours', async () => {
      prismaMock.ecclesiastical_years.findFirst
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({
          year_id: 8,
          end_date: new Date('2089-12-31T00:00:00.000Z'),
        })
        .mockResolvedValueOnce({
          year_id: 12,
          start_date: new Date('2091-01-01T00:00:00.000Z'),
        });
      prismaMock.ecclesiastical_years.create.mockResolvedValue({
        year_id: 13,
        active: false,
      });

      await service.createEcclesiasticalYear(
        { start_date: '2090-01-01', end_date: '2090-12-31' },
        ACTOR_ID,
      );

      expect(prismaMock.ecclesiastical_years.create).toHaveBeenCalled();
    });

    it.each(['running', 'completed'])(
      'locks the dates of a year whose closing is %s (ADMIN_ECCLESIASTICAL_YEAR_CLOSED_LOCKED)',
      async (status) => {
        prismaMock.ecclesiastical_years.findUnique.mockResolvedValue({
          year_id: 9,
          start_date: new Date('2004-01-01T00:00:00.000Z'),
          end_date: new Date('2004-12-31T00:00:00.000Z'),
          active: false,
        });
        prismaMock.year_end_closures.findUnique.mockResolvedValue({ status });

        await expect(
          service.updateEcclesiasticalYear(
            9,
            { start_date: '2004-02-01', end_date: '2005-01-31' },
            ACTOR_ID,
          ),
        ).rejects.toMatchObject({
          code: ErrorCode.ADMIN_ECCLESIASTICAL_YEAR_CLOSED_LOCKED,
        });
        expect(prismaMock.year_end_closures.findUnique).toHaveBeenCalledWith({
          where: { year_id: 9 },
          select: { status: true },
        });
        expect(prismaMock.ecclesiastical_years.update).not.toHaveBeenCalled();
      },
    );

    it('keeps the dates editable while the year has no closing, even past its end', async () => {
      prismaMock.ecclesiastical_years.findUnique.mockResolvedValue({
        year_id: 9,
        start_date: new Date('2004-01-01T00:00:00.000Z'),
        end_date: new Date('2004-12-31T00:00:00.000Z'),
        active: false,
      });
      prismaMock.year_end_closures.findUnique.mockResolvedValue(null);
      prismaMock.ecclesiastical_years.findFirst.mockResolvedValue(null);
      prismaMock.ecclesiastical_years.update.mockResolvedValue({ year_id: 9 });

      await service.updateEcclesiasticalYear(
        9,
        { start_date: '2004-02-01', end_date: '2005-01-31' },
        ACTOR_ID,
      );

      expect(prismaMock.ecclesiastical_years.update).toHaveBeenCalled();
    });

    it('activates a new year at once when it covers today and the previous year already closed without a successor', async () => {
      const today = new Date();
      const start = new Date(
        Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - 1, 1),
      );
      const end = new Date(
        Date.UTC(start.getUTCFullYear() + 1, start.getUTCMonth(), 0),
      );
      const iso = (date: Date) => date.toISOString().slice(0, 10);
      prismaMock.ecclesiastical_years.findFirst
        .mockResolvedValueOnce(null) // overlap
        .mockResolvedValueOnce({
          year_id: 8,
          end_date: new Date(start.getTime() - 86_400_000),
        }) // previous: contiguous
        .mockResolvedValueOnce(null) // next
        .mockResolvedValueOnce({ year_id: 8 }); // predecessor of the new year
      prismaMock.ecclesiastical_years.create.mockResolvedValue({
        year_id: 14,
        active: false,
      });
      prismaMock.year_end_closures.findUnique.mockResolvedValue({
        status: 'completed',
        next_year_id: null,
      });

      const year = await service.createEcclesiasticalYear(
        { start_date: iso(start), end_date: iso(end) },
        ACTOR_ID,
      );

      expect(year.active).toBe(true);
      expect(prismaMock.ecclesiastical_years.update).toHaveBeenCalledWith({
        where: { year_id: 14 },
        data: expect.objectContaining({ active: true }),
      });
      expect(prismaMock.year_end_closures.update).toHaveBeenCalledWith({
        where: { year_id: 8 },
        data: expect.objectContaining({ next_year_id: 14 }),
      });
    });

    it('a year that already ended can still change only its active flag', async () => {
      prismaMock.ecclesiastical_years.findUnique.mockResolvedValue({
        year_id: 9,
        start_date: new Date('2004-01-01T00:00:00.000Z'),
        end_date: new Date('2004-12-31T00:00:00.000Z'),
        active: true,
      });
      prismaMock.ecclesiastical_years.findFirst.mockResolvedValue(null);
      prismaMock.ecclesiastical_years.update.mockResolvedValue({
        year_id: 9,
        active: false,
      });

      await service.updateEcclesiasticalYear(
        9,
        { active: false },
        ACTOR_ID,
        true,
      );

      expect(prismaMock.ecclesiastical_years.update).toHaveBeenCalled();
    });
  });

  // =========================================================
  // STATUS CHANGE VIA PATCH (D1), ADMIN LISTS, CACHE, SUMMARY
  // =========================================================

  describe('status change through PATCH', () => {
    it('forbids a status change without the delete permission', async () => {
      prismaMock.activity_types.findUnique.mockResolvedValue(baseActivityType);

      await expect(
        service.updateActivityType(3, { active: false }, ACTOR_ID),
      ).rejects.toMatchObject({
        code: ErrorCode.ADMIN_CATALOG_STATUS_FORBIDDEN,
      });
      expect(prismaMock.activity_types.update).not.toHaveBeenCalled();
    });

    it('runs the same guard as delete and reports the count', async () => {
      prismaMock.activity_types.findUnique.mockResolvedValue(baseActivityType);
      (prismaMock.activities.count as jest.Mock).mockResolvedValue(4);

      const error = await service
        .updateActivityType(3, { active: false }, ACTOR_ID, true)
        .catch((e) => e);

      expect(error.code).toBe(ErrorCode.ADMIN_ACTIVITY_TYPE_IN_USE);
      expect(error.getResponse().data).toEqual({ id: 3, count: 4 });
      expect(prismaMock.activity_types.update).not.toHaveBeenCalled();
    });

    it('keeps the string id for uuid-keyed catalogs in the conflict data', async () => {
      prismaMock.relationship_types.findUnique.mockResolvedValue(
        baseRelationshipType,
      );
      prismaMock.guardianships.count.mockResolvedValue(2);

      const error = await service
        .updateRelationshipType(
          'uuid-rel-type-1',
          { active: false },
          ACTOR_ID,
          true,
        )
        .catch((e) => e);

      expect(error.getResponse().data).toEqual({
        id: 'uuid-rel-type-1',
        count: 2,
      });
    });

    it('deactivates through PATCH when nothing depends on the row', async () => {
      prismaMock.allergies.findUnique.mockResolvedValue(baseAllergy);
      prismaMock.users_allergies.count.mockResolvedValue(0);
      prismaMock.allergies.update.mockResolvedValue({
        ...baseAllergy,
        active: false,
      });

      await service.updateAllergy(1, { active: false }, ACTOR_ID, true);

      expect(prismaMock.allergies.update.mock.calls[0][0].data.active).toBe(
        false,
      );
    });

    it('ignores an unchanged active value without checking anything', async () => {
      prismaMock.allergies.findUnique.mockResolvedValue(baseAllergy);
      prismaMock.allergies.findFirst.mockResolvedValue(null);
      prismaMock.allergies.update.mockResolvedValue(baseAllergy);

      await service.updateAllergy(1, { active: true, name: 'Polen' }, ACTOR_ID);

      expect(prismaMock.users_allergies.count).not.toHaveBeenCalled();
      expect(
        prismaMock.allergies.update.mock.calls[0][0].data,
      ).not.toHaveProperty('active');
    });

    it('blocks deactivating an ecclesiastical year with active assignments', async () => {
      prismaMock.ecclesiastical_years.findUnique.mockResolvedValue({
        year_id: 9,
        start_date: new Date('2026-01-01T00:00:00.000Z'),
        end_date: new Date('2026-12-31T00:00:00.000Z'),
        active: true,
      });
      prismaMock.club_role_assignments.count.mockResolvedValue(6);

      const error = await service
        .updateEcclesiasticalYear(9, { active: false }, ACTOR_ID, true)
        .catch((e) => e);

      expect(error.code).toBe(
        ErrorCode.ADMIN_ECCLESIASTICAL_YEAR_HAS_ACTIVE_ASSIGNMENTS,
      );
      expect(error.getResponse().data).toEqual({ id: 9, count: 6 });
    });
  });

  describe('admin lists', () => {
    it('lists ecclesiastical years without an active filter', async () => {
      prismaMock.ecclesiastical_years.findMany.mockResolvedValue([
        { year_id: 1, active: false },
        { year_id: 2, active: true },
      ]);

      const rows = await service.listEcclesiasticalYears();

      expect(rows).toHaveLength(2);
      expect(
        prismaMock.ecclesiastical_years.findMany.mock.calls[0][0],
      ).not.toHaveProperty('where');
    });
  });

  describe('medicines public cache', () => {
    const medicine = {
      medicine_id: 4,
      name: 'Ibuprofeno',
      description: null,
      active: true,
    };

    it('invalidates the medicines key on create, update and delete', async () => {
      prismaMock.medicines.findFirst.mockResolvedValue(null);
      prismaMock.medicines.create.mockResolvedValue(medicine);
      prismaMock.medicines.findUnique.mockResolvedValue(medicine);
      prismaMock.medicines.update.mockResolvedValue(medicine);
      prismaMock.users_medicines.count.mockResolvedValue(0);

      await service.createMedicine({ name: 'Ibuprofeno' }, ACTOR_ID);
      await service.updateMedicine(4, { name: 'Ibuprofeno' }, ACTOR_ID);
      await service.deleteMedicine(4, ACTOR_ID);

      const medicineCalls = cacheMock.invalidate.mock.calls.filter(
        ([key]) => key === CATALOG_CACHE_KEYS.MEDICINES,
      );
      expect(medicineCalls).toHaveLength(3);
    });
  });

  describe('getCatalogsSummary', () => {
    it('returns the 24 panel catalogs with active and inactive counts', async () => {
      const groupsByTable: Record<string, unknown[]> = {
        allergies: [
          { active: true, _count: { _all: 5 } },
          { active: false, _count: { _all: 2 } },
        ],
        certifications: [{ active: true, _count: { _all: 3 } }],
      };
      const prisma = new Proxy(
        {},
        {
          get: (_target, table: string) => ({
            groupBy: jest.fn().mockResolvedValue(groupsByTable[table] ?? []),
          }),
        },
      );
      const summaryService = new AdminReferenceService(
        prisma as never,
        cacheMock as never,
        translationMock as never,
        yearsMock as never,
        scopeCacheMock as never,
      );

      const { items } = await summaryService.getCatalogsSummary();

      expect(items).toHaveLength(24);
      expect(items.map((item) => item.catalog)).toEqual([
        'divisions',
        'countries',
        'unions',
        'local-fields',
        'districts',
        'churches',
        'club-types',
        'club-ideals',
        'classes',
        'class-modules',
        'class-sections',
        'certifications',
        'ecclesiastical-years',
        'activity-types',
        'honor-categories',
        'honors',
        'master-honors',
        'allergies',
        'diseases',
        'medicines',
        'relationship-types',
        'finance-categories',
        'inventory-categories',
        'camporee-event-types',
      ]);
      expect(items.find((i) => i.catalog === 'allergies')).toEqual({
        catalog: 'allergies',
        active: 5,
        inactive: 2,
      });
      expect(items.find((i) => i.catalog === 'certifications')).toEqual({
        catalog: 'certifications',
        active: 3,
        inactive: 0,
      });
      expect(items.find((i) => i.catalog === 'districts')).toEqual({
        catalog: 'districts',
        active: 0,
        inactive: 0,
      });
    });
  });

  describe('coordinator scope cache invalidation', () => {
    beforeEach(() => {
      prismaMock.club_types.findUnique.mockResolvedValue(baseClubType);
      prismaMock.club_types.findFirst.mockResolvedValue(null);
      prismaMock.club_types.update.mockResolvedValue(baseClubType);
      prismaMock.club_sections.count.mockResolvedValue(0);
    });

    const writes: Array<[string, () => Promise<unknown>]> = [
      [
        'updateClubType',
        () => service.updateClubType(1, { name: 'Aventureros' }, ACTOR_ID),
      ],
      ['deleteClubType', () => service.deleteClubType(1, ACTOR_ID)],
    ];

    it.each(writes)('%s invalidates once after the write', async (_n, call) => {
      await call();

      expect(prismaMock.club_types.update).toHaveBeenCalled();
      expect(scopeCacheMock.invalidateAll).toHaveBeenCalledTimes(1);
    });

    it.each(writes)(
      '%s does not invalidate when the write fails',
      async (_n, call) => {
        prismaMock.club_types.update.mockRejectedValueOnce(
          new Error('write failed'),
        );

        await expect(call()).rejects.toThrow('write failed');
        expect(scopeCacheMock.invalidateAll).not.toHaveBeenCalled();
      },
    );
  });
});
