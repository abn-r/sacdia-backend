import { Test, TestingModule } from '@nestjs/testing';
import { CatalogsService } from './catalogs.service';
import { PrismaService } from '../prisma/prisma.service';
import { CatalogCacheService } from './catalog-cache.service';
import { ErrorCode } from '../common/errors/error-codes';

describe('CatalogsService', () => {
  let service: CatalogsService;

  const mockPrismaService = {
    $queryRaw: jest.fn(),
    club_types: {
      findMany: jest.fn(),
    },
    activity_types: {
      findMany: jest.fn(),
    },
    relationship_types: {
      findMany: jest.fn(),
    },
    countries: {
      findMany: jest.fn(),
    },
    unions: {
      findMany: jest.fn(),
    },
    local_fields: {
      findMany: jest.fn(),
    },
    districts: {
      findMany: jest.fn(),
    },
    churches: {
      findMany: jest.fn(),
    },
    roles: {
      findMany: jest.fn(),
    },
    ecclesiastical_years: {
      findMany: jest.fn(),
      findFirst: jest.fn(),
    },
    club_ideals: {
      findMany: jest.fn(),
    },
    allergies: {
      findMany: jest.fn(),
    },
    diseases: {
      findMany: jest.fn(),
    },
  };

  // Simulate a permanent cache miss so all existing Prisma assertions
  // continue to work: getOrSet always calls the loader (DB query).
  const mockCatalogCacheService: Partial<CatalogCacheService> = {
    getOrSet: jest.fn().mockImplementation((_key, loader) => loader()),
    invalidate: jest.fn().mockResolvedValue(undefined),
    invalidateMany: jest.fn().mockResolvedValue(undefined),
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        CatalogsService,
        { provide: PrismaService, useValue: mockPrismaService },
        { provide: CatalogCacheService, useValue: mockCatalogCacheService },
      ],
    }).compile();

    service = module.get<CatalogsService>(CatalogsService);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('getClubTypes', () => {
    it('should return active club types', async () => {
      const mockClubTypes = [
        { club_type_id: 1, name: 'Aventureros', active: true },
        { club_type_id: 2, name: 'Conquistadores', active: true },
        { club_type_id: 3, name: 'Guías Mayores', active: true },
      ];

      mockPrismaService.club_types.findMany.mockResolvedValue(mockClubTypes);

      const result = await service.getClubTypes();

      expect(result).toEqual(mockClubTypes);
      expect(mockPrismaService.club_types.findMany).toHaveBeenCalledWith({
        where: { active: true },
        select: {
          club_type_id: true,
          name: true,
        },
        orderBy: { name: 'asc' },
      });
    });
  });

  describe('getActivityTypes', () => {
    it('should return active activity types', async () => {
      const mockActivityTypes = [
        { activity_type_id: 1, code: 'regular', name: 'Regular' },
        { activity_type_id: 2, code: 'special', name: 'Especial' },
      ];

      mockPrismaService.activity_types.findMany.mockResolvedValue(
        mockActivityTypes,
      );

      const result = await service.getActivityTypes();

      expect(result).toEqual(mockActivityTypes);
      expect(mockPrismaService.activity_types.findMany).toHaveBeenCalledWith({
        where: { active: true },
        select: {
          activity_type_id: true,
          code: true,
          name: true,
          description: true,
        },
        orderBy: { activity_type_id: 'asc' },
      });
    });
  });

  describe('getRelationshipTypes', () => {
    it('should return active relationship types', async () => {
      const mockRelationshipTypes = [
        {
          relationship_type_id: '11111111-1111-1111-1111-111111111111',
          name: 'Padre',
          description: 'Padre del menor',
        },
      ];

      mockPrismaService.relationship_types.findMany.mockResolvedValue(
        mockRelationshipTypes,
      );

      const result = await service.getRelationshipTypes();

      expect(result).toEqual(mockRelationshipTypes);
      expect(
        mockPrismaService.relationship_types.findMany,
      ).toHaveBeenCalledWith({
        where: { active: true },
        select: {
          relationship_type_id: true,
          name: true,
          description: true,
        },
        orderBy: { name: 'asc' },
      });
    });
  });

  describe('getCountries', () => {
    it('should return active countries', async () => {
      const mockCountries = [{ country_id: 1, name: 'México', active: true }];

      mockPrismaService.countries.findMany.mockResolvedValue(mockCountries);

      const result = await service.getCountries();

      expect(result).toEqual(mockCountries);
      expect(mockPrismaService.countries.findMany).toHaveBeenCalled();
    });

    it('filters cached countries to the actor country without changing the cache key', async () => {
      const mockCountries = [
        { country_id: 1, name: 'México' },
        { country_id: 52, name: 'Colombia' },
      ];

      mockPrismaService.countries.findMany.mockResolvedValue(mockCountries);

      const result = await service.getCountries(52);

      expect(result).toEqual([{ country_id: 52, name: 'Colombia' }]);
      expect(mockCatalogCacheService.getOrSet).toHaveBeenCalledWith(
        'cache:catalogs:countries',
        expect.any(Function),
      );
    });
  });

  describe('getDivisions', () => {
    it('should return active divisions from the catalog cache loader', async () => {
      const mockDivisions = [
        {
          division_id: 1,
          code: 'DIA',
          name: 'División Interamericana',
          abbreviation: 'DIA',
        },
      ];

      mockPrismaService.$queryRaw.mockResolvedValue(mockDivisions);

      const result = await service.getDivisions();

      expect(result).toEqual(mockDivisions);
      expect(mockCatalogCacheService.getOrSet).toHaveBeenCalledWith(
        expect.stringContaining('cache:catalogs:divisions'),
        expect.any(Function),
      );
      expect(mockPrismaService.$queryRaw).toHaveBeenCalledTimes(1);
    });
  });

  describe('getUnions', () => {
    it('should return unions filtered by country', async () => {
      const mockUnions = [
        {
          union_id: 1,
          name: 'Unión Mexicana del Norte',
          country_id: 1,
          division_id: 1,
        },
      ];

      mockPrismaService.$queryRaw
        .mockResolvedValueOnce([{ division_id: 1 }])
        .mockResolvedValueOnce(mockUnions);

      const result = await service.getUnions(1);

      expect(result).toEqual(mockUnions);
      expect(mockCatalogCacheService.getOrSet).toHaveBeenCalledWith(
        'cache:catalogs:unions:country:1',
        expect.any(Function),
      );
      expect(mockPrismaService.$queryRaw).toHaveBeenCalledTimes(2);
    });

    it('should return all unions when no filter', async () => {
      const mockUnions = [
        { union_id: 1, name: 'Unión 1', country_id: 1, division_id: 1 },
        { union_id: 2, name: 'Unión 2', country_id: 1, division_id: 1 },
      ];

      mockPrismaService.$queryRaw.mockResolvedValue(mockUnions);

      const result = await service.getUnions();

      expect(result).toEqual(mockUnions);
      expect(mockCatalogCacheService.getOrSet).toHaveBeenCalledWith(
        'cache:catalogs:unions:all',
        expect.any(Function),
      );
    });

    it('should return unions filtered by division', async () => {
      const mockUnions = [
        { union_id: 1, name: 'Unión 1', country_id: 1, division_id: 1 },
      ];

      mockPrismaService.$queryRaw.mockResolvedValue(mockUnions);

      const result = await service.getUnions({ divisionId: 1 });

      expect(result).toEqual(mockUnions);
      expect(mockCatalogCacheService.getOrSet).toHaveBeenCalledWith(
        'cache:catalogs:unions:division:1',
        expect.any(Function),
      );
      expect(mockPrismaService.$queryRaw).toHaveBeenCalledTimes(1);
    });

    it('should reject legacy country-only filtering when country maps to multiple divisions', async () => {
      mockPrismaService.$queryRaw.mockResolvedValueOnce([
        { division_id: 1 },
        { division_id: 2 },
      ]);

      await expect(service.getUnions({ countryId: 1 })).rejects.toMatchObject({
        code: ErrorCode.HIERARCHY_COUNTRY_DIVISION_AMBIGUOUS,
      });
      expect(mockCatalogCacheService.getOrSet).not.toHaveBeenCalledWith(
        'cache:catalogs:unions:country:1',
        expect.any(Function),
      );
    });

    it('filters the full unions cache by actor country and skips the alias check', async () => {
      const mockUnions = [
        { union_id: 1, name: 'UMN', country_id: 52, division_id: 1 },
        { union_id: 2, name: 'SAD union', country_id: 7, division_id: 2 },
        { union_id: 3, name: 'UMS', country_id: 52, division_id: 1 },
      ];

      mockPrismaService.$queryRaw.mockResolvedValue(mockUnions);

      const result = await service.getUnions({ actorCountryId: 52 });

      expect(result).toEqual([
        { union_id: 1, name: 'UMN', country_id: 52, division_id: 1 },
        { union_id: 3, name: 'UMS', country_id: 52, division_id: 1 },
      ]);
      expect(mockCatalogCacheService.getOrSet).toHaveBeenCalledWith(
        'cache:catalogs:unions:all',
        expect.any(Function),
      );
      expect(mockPrismaService.$queryRaw).toHaveBeenCalledTimes(1);
    });
  });

  describe('division recorte', () => {
    const unions = [
      { union_id: 1, name: 'UMN', country_id: 52, division_id: 1 },
      { union_id: 2, name: 'SAD union', country_id: 7, division_id: 2 },
      { union_id: 4, name: 'Guatemala', country_id: 61, division_id: 1 },
    ];

    it('lists the unions of the division across countries', async () => {
      mockPrismaService.$queryRaw.mockResolvedValue(unions);

      const result = await service.getUnions({
        actorRecorte: { divisionId: 1 },
      });

      expect(result.map((u) => u.union_id)).toEqual([1, 4]);
    });

    it('narrows the division unions by country', async () => {
      mockPrismaService.$queryRaw.mockResolvedValue(unions);

      const result = await service.getUnions({
        actorRecorte: { divisionId: 1 },
        countryId: 61,
      });

      expect(result.map((u) => u.union_id)).toEqual([4]);
    });

    it('lists the local fields of the division', async () => {
      mockPrismaService.local_fields.findMany.mockResolvedValue([
        { local_field_id: 9, name: 'Campo Norte', union_id: 1 },
        { local_field_id: 10, name: 'Campo sur', union_id: 2 },
        { local_field_id: 11, name: 'Campo GT', union_id: 4 },
      ]);
      mockPrismaService.$queryRaw.mockResolvedValue(unions);

      const result = await service.getLocalFields(undefined, { divisionId: 1 });

      expect(result.map((f) => f.local_field_id)).toEqual([9, 11]);
    });
  });

  describe('getLocalFields', () => {
    it('filters cached fields to unions in the actor country', async () => {
      mockPrismaService.local_fields.findMany.mockResolvedValue([
        { local_field_id: 9, name: 'Campo Norte', union_id: 1 },
        { local_field_id: 10, name: 'Campo extra', union_id: 2 },
      ]);
      mockPrismaService.$queryRaw.mockResolvedValue([
        { union_id: 1, name: 'UMN', country_id: 52, division_id: 1 },
        { union_id: 2, name: 'Otra', country_id: 7, division_id: 2 },
      ]);

      const result = await service.getLocalFields(undefined, 52);

      expect(result).toEqual([
        { local_field_id: 9, name: 'Campo Norte', union_id: 1 },
      ]);
      expect(mockCatalogCacheService.getOrSet).toHaveBeenCalledWith(
        'cache:catalogs:local_fields:all',
        expect.any(Function),
      );
    });
  });

  describe('getRoles', () => {
    it('should return roles filtered by category', async () => {
      const mockRoles = [
        { role_id: '1', role_name: 'director', role_category: 'CLUB' },
      ];

      mockPrismaService.roles.findMany.mockResolvedValue(mockRoles);

      const result = await service.getRoles('CLUB');

      expect(result).toEqual([
        { role_id: '1', name: 'director', role_category: 'CLUB' },
      ]);
      expect(mockPrismaService.roles.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            role_category: 'CLUB',
          }),
        }),
      );
    });
  });

  describe('getEcclesiasticalYears', () => {
    it('should return all ecclesiastical years with mapped shape', async () => {
      const mockYears = [
        {
          year_id: 1,
          start_date: new Date('2025-08-01'),
          end_date: new Date('2026-07-31'),
          active: true,
        },
        {
          year_id: 2,
          start_date: new Date('2024-08-01'),
          end_date: new Date('2025-07-31'),
          active: false,
        },
      ];

      mockPrismaService.ecclesiastical_years.findMany.mockResolvedValue(
        mockYears,
      );

      const result = await service.getEcclesiasticalYears();

      expect(result).toEqual([
        {
          ecclesiastical_year_id: 1,
          name: '2025-2026',
          start_date: new Date('2025-08-01'),
          end_date: new Date('2026-07-31'),
          active: true,
        },
        {
          ecclesiastical_year_id: 2,
          name: '2024-2025',
          start_date: new Date('2024-08-01'),
          end_date: new Date('2025-07-31'),
          active: false,
        },
      ]);
      expect(
        mockPrismaService.ecclesiastical_years.findMany,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          select: expect.objectContaining({
            year_id: true,
            start_date: true,
            end_date: true,
            active: true,
          }),
          orderBy: { start_date: 'desc' },
        }),
      );
    });

    it('labels a calendar year by its UTC dates, whatever the server timezone', async () => {
      const originalTz = process.env.TZ;
      process.env.TZ = 'America/Mexico_City';
      try {
        mockPrismaService.ecclesiastical_years.findMany.mockResolvedValue([
          {
            year_id: 1,
            start_date: new Date('2026-01-01T00:00:00.000Z'),
            end_date: new Date('2026-12-31T00:00:00.000Z'),
            active: true,
          },
        ]);

        const [year] = await service.getEcclesiasticalYears();

        expect(year.name).toBe('2026');
      } finally {
        process.env.TZ = originalTz;
      }
    });

    it('should return empty array when no ecclesiastical years exist', async () => {
      mockPrismaService.ecclesiastical_years.findMany.mockResolvedValue([]);

      const result = await service.getEcclesiasticalYears();

      expect(result).toEqual([]);
    });
  });

  describe('getCurrentEcclesiasticalYear', () => {
    it('should return active ecclesiastical year', async () => {
      const mockYear = {
        year_id: 1,
        start_date: new Date('2025-08-01'),
        end_date: new Date('2026-07-31'),
        active: true,
      };

      mockPrismaService.ecclesiastical_years.findFirst.mockResolvedValue(
        mockYear,
      );

      const result = await service.getCurrentEcclesiasticalYear();

      expect(result).toEqual({
        ecclesiastical_year_id: 1,
        name: '2025-2026',
        start_date: new Date('2025-08-01'),
        end_date: new Date('2026-07-31'),
        active: true,
      });
      expect(
        mockPrismaService.ecclesiastical_years.findFirst,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            start_date: expect.any(Object),
            end_date: expect.any(Object),
          }),
        }),
      );
    });
  });

  describe('getDistricts', () => {
    it('should return districts with mapped shape', async () => {
      const mockDistricts = [
        {
          districlub_type_id: 1,
          name: 'Distrito Centro',
          local_field_id: 10,
        },
        {
          districlub_type_id: 2,
          name: 'Distrito Norte',
          local_field_id: 10,
        },
      ];

      mockPrismaService.districts.findMany.mockResolvedValue(mockDistricts);

      const result = await service.getDistricts();

      expect(result).toEqual([
        {
          district_id: 1,
          name: 'Distrito Centro',
          local_field_id: 10,
        },
        {
          district_id: 2,
          name: 'Distrito Norte',
          local_field_id: 10,
        },
      ]);
      expect(mockPrismaService.districts.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            active: true,
          }),
          select: expect.objectContaining({
            districlub_type_id: true,
            name: true,
            local_field_id: true,
          }),
          orderBy: { name: 'asc' },
        }),
      );
    });

    it('should return empty array when no districts exist', async () => {
      mockPrismaService.districts.findMany.mockResolvedValue([]);

      const result = await service.getDistricts();

      expect(result).toEqual([]);
    });

    it('should filter districts by localFieldId', async () => {
      const mockDistricts = [
        {
          districlub_type_id: 1,
          name: 'Distrito Centro',
          local_field_id: 10,
        },
      ];

      mockPrismaService.districts.findMany.mockResolvedValue(mockDistricts);

      const result = await service.getDistricts(10);

      expect(result).toEqual([
        {
          district_id: 1,
          name: 'Distrito Centro',
          local_field_id: 10,
        },
      ]);
      expect(mockPrismaService.districts.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            active: true,
            local_field_id: 10,
          }),
        }),
      );
    });
  });

  describe('getAllergies', () => {
    it('should return active allergies', async () => {
      const mockAllergies = [
        { allergy_id: 1, name: 'Polen', description: 'Alergia al polen' },
      ];

      mockPrismaService.allergies.findMany.mockResolvedValue(mockAllergies);

      const result = await service.getAllergies();

      expect(result).toEqual(mockAllergies);
      expect(mockPrismaService.allergies.findMany).toHaveBeenCalledWith({
        where: { active: true },
        select: {
          allergy_id: true,
          name: true,
          description: true,
          is_other: true,
        },
        orderBy: [{ is_other: 'asc' }, { name: 'asc' }],
      });
    });
  });

  describe('getDiseases', () => {
    it('should return active diseases', async () => {
      const mockDiseases = [
        { disease_id: 10, name: 'Asma', description: 'Asma controlada' },
      ];

      mockPrismaService.diseases.findMany.mockResolvedValue(mockDiseases);

      const result = await service.getDiseases();

      expect(result).toEqual(mockDiseases);
      expect(mockPrismaService.diseases.findMany).toHaveBeenCalledWith({
        where: { active: true },
        select: {
          disease_id: true,
          name: true,
          description: true,
        },
        orderBy: { name: 'asc' },
      });
    });
  });
});
