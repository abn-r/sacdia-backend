import { Test, TestingModule } from '@nestjs/testing';
import { FinancesService } from './finances.service';
import { PrismaService } from '../prisma/prisma.service';
import { ForbiddenException } from '@nestjs/common';
import { ErrorCode } from '../common/errors/error-codes';
import {
  FinancePeriodService,
  closedPeriodKey,
} from './finance-period.service';
import { FinanceAggregationService } from './finance-aggregation.service';
import { TranslationService } from '../common/services/translation.service';
import { CatalogCacheService } from '../catalogs/catalog-cache.service';
import {
  FILE_STORAGE_SERVICE,
  StorageBucketAlias,
} from '../common/services/file-storage.service';

describe('FinancesService', () => {
  let service: FinancesService;

  const mockPrismaService = {
    finances: {
      findMany: jest.fn(),
      findUnique: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      count: jest.fn(),
    },
    finances_categories: {
      findMany: jest.fn(),
      findUnique: jest.fn(),
    },
    clubs: {
      findUnique: jest.fn(),
    },
    club_sections: {
      findUnique: jest.fn(),
    },
    ecclesiastical_years: {
      findFirst: jest.fn(),
    },
    financePeriodClosing: {
      findMany: jest.fn(),
    },
    finance_evidence_files: {
      count: jest.fn(),
      create: jest.fn(),
      findMany: jest.fn(),
    },
    finance_post_closing_changes: {
      create: jest.fn(),
      groupBy: jest.fn(),
      findMany: jest.fn(),
    },
    $transaction: jest.fn(),
  };

  const mockFinancePeriodService = {
    validatePeriodOpen: jest.fn(),
    getClosedPeriodKeys: jest.fn(),
    getClosedPeriods: jest.fn(),
    canWriteClosedPeriod: jest.fn(),
    lockPeriods: jest.fn(),
  };

  const mockAggregation = {
    resolveClubScope: jest.fn(),
    aggregate: jest.fn(),
  };

  const openGuard = { closed: false, note: null, closed_at: null };

  const mockTranslationService: Partial<TranslationService> = {
    getCurrentLocale: jest.fn().mockReturnValue('es'),
    translateMany: jest.fn().mockImplementation((records) => records),
  };

  const mockFileStorageService = {
    upload: jest.fn(),
    deleteMany: jest.fn(),
    getSignedDownloadUrl: jest.fn(),
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        FinancesService,
        { provide: PrismaService, useValue: mockPrismaService },
        { provide: FinancePeriodService, useValue: mockFinancePeriodService },
        { provide: FinanceAggregationService, useValue: mockAggregation },
        { provide: TranslationService, useValue: mockTranslationService },
        {
          provide: CatalogCacheService,
          useValue: {
            getEpoch: jest.fn().mockResolvedValue(0),
            getOrSet: jest.fn((_key: string, loader: () => Promise<unknown>) =>
              loader(),
            ),
          },
        },
        { provide: FILE_STORAGE_SERVICE, useValue: mockFileStorageService },
      ],
    }).compile();

    service = module.get<FinancesService>(FinancesService);
    // The transaction client is the same mock: every query lands on it.
    mockPrismaService.$transaction.mockImplementation(
      (cb: (tx: unknown) => unknown) => cb(mockPrismaService),
    );
    mockPrismaService.finance_evidence_files.findMany.mockResolvedValue([]);
    mockFinancePeriodService.getClosedPeriodKeys.mockResolvedValue(new Set());
    mockFinancePeriodService.getClosedPeriods.mockResolvedValue(new Map());
    mockFinancePeriodService.canWriteClosedPeriod.mockResolvedValue(false);
    mockPrismaService.finance_post_closing_changes.groupBy.mockResolvedValue(
      [],
    );
    mockPrismaService.finance_post_closing_changes.findMany.mockResolvedValue(
      [],
    );
    mockFinancePeriodService.validatePeriodOpen.mockResolvedValue(openGuard);
    mockFileStorageService.getSignedDownloadUrl.mockImplementation(
      async (_bucket, value) => value,
    );
  });

  afterEach(() => {
    jest.resetAllMocks();
    mockTranslationService.getCurrentLocale = jest.fn().mockReturnValue('es');
    mockTranslationService.translateMany = jest
      .fn()
      .mockImplementation((records) => records);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('getCategories', () => {
    it('should return active finance categories', async () => {
      const mockCategories = [
        { finance_category_id: 1, name: 'Cuotas', type: 0 },
        { finance_category_id: 2, name: 'Materiales', type: 1 },
      ];

      mockPrismaService.finances_categories.findMany.mockResolvedValue(
        mockCategories,
      );

      const result = await service.getCategories();

      expect(result).toEqual(mockCategories);
    });

    it('should filter by type', async () => {
      mockPrismaService.finances_categories.findMany.mockResolvedValue([]);

      await service.getCategories(0); // Income only

      expect(
        mockPrismaService.finances_categories.findMany,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            type: 0,
          }),
        }),
      );
    });
  });

  describe('findByClub', () => {
    it('should return paginated finances for a club', async () => {
      const mockClub = {
        club_id: 1,
        club_sections: [{ club_section_id: 1 }],
      };
      const mockFinances = [
        {
          finance_id: 1,
          amount: 1000,
          description: 'Cuota mensual',
          active: true,
        },
      ];

      mockPrismaService.clubs.findUnique.mockResolvedValue(mockClub);
      mockPrismaService.finances.findMany.mockResolvedValue(mockFinances);
      mockPrismaService.finances.count.mockResolvedValue(1);

      const result = await service.findByClub(1);

      expect(result.data).toEqual(
        mockFinances.map((finance) => ({
          ...finance,
          evidences: [],
          period_closed: false,
          created_by_name: null,
          modified_by_name: null,
          evidence_count: 0,
          period_closed_at: null,
          post_closing_change_count: 0,
          deleted: false,
          deletion: null,
        })),
      );
      expect(result.meta.total).toBe(1);
      expect(result.meta.viewer).toEqual({ can_write_closed_period: false });
      // Admin path filters through the section relation: no section pre-fetch.
      expect(mockPrismaService.clubs.findUnique).toHaveBeenCalledWith({
        where: { club_id: 1 },
        select: { club_id: true },
      });
      expect(mockPrismaService.finances.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            active: true,
            club_sections: { main_club_id: 1 },
          }),
        }),
      );
    });

    it('scopes a member to their own section', async () => {
      mockPrismaService.clubs.findUnique.mockResolvedValue({ club_id: 1 });
      mockPrismaService.finances.findMany.mockResolvedValue([]);
      mockPrismaService.finances.count.mockResolvedValue(0);

      await service.findByClub(1, undefined, undefined, 7);

      const where = mockPrismaService.finances.findMany.mock.calls[0][0].where;
      expect(where).toMatchObject({ active: true, club_section_id: 7 });
      expect(where).not.toHaveProperty('club_sections');
    });

    it('filters by an exact section of the club', async () => {
      mockPrismaService.clubs.findUnique.mockResolvedValue({ club_id: 1 });
      mockPrismaService.finances.findMany.mockResolvedValue([]);
      mockPrismaService.finances.count.mockResolvedValue(0);

      await service.findByClub(1, { clubSectionId: 9 });

      const where = mockPrismaService.finances.findMany.mock.calls[0][0].where;
      expect(where).toMatchObject({
        active: true,
        club_section_id: 9,
        club_sections: { main_club_id: 1 },
      });
    });

    it('lets a section-scoped member ask for their own section', async () => {
      mockPrismaService.clubs.findUnique.mockResolvedValue({ club_id: 1 });
      mockPrismaService.finances.findMany.mockResolvedValue([]);
      mockPrismaService.finances.count.mockResolvedValue(0);

      await service.findByClub(1, { clubSectionId: 7 }, undefined, 7);

      const where = mockPrismaService.finances.findMany.mock.calls[0][0].where;
      expect(where).toMatchObject({ club_section_id: 7 });
    });

    it('rejects a section-scoped member asking for another section', async () => {
      await expect(
        service.findByClub(1, { clubSectionId: 8 }, undefined, 7),
      ).rejects.toMatchObject({ code: ErrorCode.GUARD_PERMISSION_DENIED });
      expect(mockPrismaService.finances.findMany).not.toHaveBeenCalled();
    });

    it('should throw NotFoundException when club not found', async () => {
      mockPrismaService.clubs.findUnique.mockResolvedValue(null);

      await expect(service.findByClub(999)).rejects.toMatchObject({
        code: ErrorCode.FINANCE_CLUB_NOT_FOUND,
      });
    });
  });

  describe('findByClub — post-closing filters and fields', () => {
    const baseRow = {
      finance_id: 1,
      year: 2026,
      month: 4,
      active: true,
      users: { name: 'Ana', paternal_last_name: 'Lopez', user_image: null },
      modified_by: { name: 'Luis', paternal_last_name: 'Gomez' },
    };

    beforeEach(() => {
      mockPrismaService.clubs.findUnique.mockResolvedValue({ club_id: 1 });
      mockPrismaService.finances.findMany.mockResolvedValue([]);
      mockPrismaService.finances.count.mockResolvedValue(0);
    });

    const whereOfLastCall = () =>
      mockPrismaService.finances.findMany.mock.calls[0][0].where;

    it('filters by type through the category type (0 income, 1 expense)', async () => {
      await service.findByClub(1, { type: 'income' });
      expect(whereOfLastCall()).toMatchObject({
        finances_categories: { type: 0 },
      });

      mockPrismaService.finances.findMany.mockClear();
      await service.findByClub(1, { type: 'expense' });
      expect(whereOfLastCall()).toMatchObject({
        finances_categories: { type: 1 },
      });
    });

    it('escapes LIKE wildcards in search over description and category', async () => {
      await service.findByClub(1, { search: 'cuota%_1' });

      const escaped = 'cuota\\%\\_1';
      expect(whereOfLastCall().OR).toEqual([
        { description: { contains: escaped, mode: 'insensitive' } },
        {
          finances_categories: {
            name: { contains: escaped, mode: 'insensitive' },
          },
        },
      ]);
    });

    it('post_closing=changed lists only active movements with history', async () => {
      await service.findByClub(1, { postClosing: 'changed' });

      expect(whereOfLastCall()).toMatchObject({
        active: true,
        post_closing_changes: { some: {} },
      });
    });

    it('post_closing=deleted lists only inactive movements with a delete row', async () => {
      await service.findByClub(1, { postClosing: 'deleted' });

      expect(whereOfLastCall()).toMatchObject({
        active: false,
        post_closing_changes: { some: { action: 'delete' } },
      });
    });

    it('without post_closing only active movements are listed and no filter on history', async () => {
      await service.findByClub(1, {});

      const where = whereOfLastCall();
      expect(where.active).toBe(true);
      expect(where).not.toHaveProperty('post_closing_changes');
      expect(where).not.toHaveProperty('OR');
      expect(where).not.toHaveProperty('finances_categories');
    });

    it('adds names, counts, closing date and viewer with one query per concern', async () => {
      mockPrismaService.finances.findMany.mockResolvedValue([
        baseRow,
        { ...baseRow, finance_id: 2, month: 5, modified_by: null },
      ]);
      mockPrismaService.finances.count.mockResolvedValue(2);
      mockPrismaService.finance_evidence_files.findMany.mockResolvedValue([
        { finance_evidence_file_id: 9, finance_id: 1, file_url: 'a' },
        { finance_evidence_file_id: 10, finance_id: 1, file_url: 'b' },
      ]);
      mockFinancePeriodService.getClosedPeriods.mockResolvedValue(
        new Map([[closedPeriodKey(2026, 4), new Date('2026-05-01T06:00:00Z')]]),
      );
      mockFinancePeriodService.canWriteClosedPeriod.mockResolvedValue(true);
      mockPrismaService.finance_post_closing_changes.groupBy.mockResolvedValue([
        { finance_id: 1, _count: { _all: 3 } },
      ]);

      const result = await service.findByClub(
        1,
        {},
        undefined,
        null,
        'admin-1',
      );

      expect(result.data[0]).toMatchObject({
        finance_id: 1,
        created_by_name: 'Ana Lopez',
        modified_by_name: 'Luis Gomez',
        evidence_count: 2,
        period_closed: true,
        period_closed_at: '2026-05-01T06:00:00.000Z',
        post_closing_change_count: 3,
        deleted: false,
        deletion: null,
      });
      expect(result.data[0]).not.toHaveProperty('modified_by');
      expect(result.data[1]).toMatchObject({
        modified_by_name: null,
        period_closed: false,
        period_closed_at: null,
        post_closing_change_count: 0,
      });
      expect(result.meta.viewer).toEqual({ can_write_closed_period: true });
      expect(mockFinancePeriodService.getClosedPeriods).toHaveBeenCalledTimes(
        1,
      );
      expect(
        mockPrismaService.finance_post_closing_changes.groupBy,
      ).toHaveBeenCalledTimes(1);
      expect(
        mockPrismaService.finance_post_closing_changes.groupBy,
      ).toHaveBeenCalledWith({
        by: ['finance_id'],
        where: { finance_id: { in: [1, 2] } },
        _count: { _all: true },
      });
      // Active listing never loads delete rows.
      expect(
        mockPrismaService.finance_post_closing_changes.findMany,
      ).not.toHaveBeenCalled();
    });

    it('deleted mode attaches the latest delete row per movement in one batch query', async () => {
      mockPrismaService.finances.findMany.mockResolvedValue([
        { ...baseRow, finance_id: 1, active: false },
        { ...baseRow, finance_id: 2, active: false },
      ]);
      mockPrismaService.finances.count.mockResolvedValue(2);
      // Newest first: for finance 1 the first row wins.
      mockPrismaService.finance_post_closing_changes.findMany.mockResolvedValue(
        [
          {
            finance_id: 1,
            created_at: new Date('2026-06-02T10:00:00Z'),
            note: 'duplicado',
            actor: { name: 'Root', paternal_last_name: 'Admin' },
          },
          {
            finance_id: 1,
            created_at: new Date('2026-05-02T10:00:00Z'),
            note: 'viejo',
            actor: { name: 'Otro', paternal_last_name: 'Admin' },
          },
          {
            finance_id: 2,
            created_at: new Date('2026-06-03T10:00:00Z'),
            note: 'error de captura',
            actor: null,
          },
        ],
      );

      const result = await service.findByClub(1, { postClosing: 'deleted' });

      expect(result.data[0]).toMatchObject({
        deleted: true,
        deletion: {
          deleted_at: '2026-06-02T10:00:00.000Z',
          deleted_by_name: 'Root Admin',
          note: 'duplicado',
        },
      });
      expect(result.data[1].deletion).toEqual({
        deleted_at: '2026-06-03T10:00:00.000Z',
        deleted_by_name: null,
        note: 'error de captura',
      });
      expect(
        mockPrismaService.finance_post_closing_changes.findMany,
      ).toHaveBeenCalledTimes(1);
      expect(
        mockPrismaService.finance_post_closing_changes.findMany.mock.calls[0][0]
          .where,
      ).toEqual({ finance_id: { in: [1, 2] }, action: 'delete' });
    });

    it('skips the history queries on an empty page', async () => {
      await service.findByClub(1, { postClosing: 'deleted' });

      expect(
        mockPrismaService.finance_post_closing_changes.groupBy,
      ).not.toHaveBeenCalled();
      expect(
        mockPrismaService.finance_post_closing_changes.findMany,
      ).not.toHaveBeenCalled();
    });
  });

  describe('getPostClosingChanges', () => {
    it('returns the history newest first with string ids, actor and periods', async () => {
      mockPrismaService.finances.findUnique.mockResolvedValue({
        finance_id: 5,
      });
      mockPrismaService.finance_post_closing_changes.findMany.mockResolvedValue(
        [
          {
            finance_post_closing_change_id: BigInt('9007199254740993'),
            action: 'delete',
            created_at: new Date('2026-06-02T10:00:00Z'),
            actor_user_id: 'u-1',
            actor: { name: 'Root', paternal_last_name: 'Admin' },
            note: 'duplicado',
            from_year: 2026,
            from_month: 4,
            to_year: 2026,
            to_month: 4,
            closed_periods: [
              { year: 2026, month: 4, closed_at: '2026-05-01T06:00:00.000Z' },
            ],
            changes: { active: { from: true, to: false } },
          },
        ],
      );

      const result = await service.getPostClosingChanges(5);

      expect(
        mockPrismaService.finance_post_closing_changes.findMany,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { finance_id: 5 },
          orderBy: [
            { created_at: 'desc' },
            { finance_post_closing_change_id: 'desc' },
          ],
        }),
      );
      expect(result).toEqual({
        data: [
          {
            id: '9007199254740993',
            action: 'delete',
            created_at: '2026-06-02T10:00:00.000Z',
            actor: { user_id: 'u-1', name: 'Root Admin' },
            note: 'duplicado',
            from_period: { year: 2026, month: 4 },
            to_period: { year: 2026, month: 4 },
            closed_periods: [
              { year: 2026, month: 4, closed_at: '2026-05-01T06:00:00.000Z' },
            ],
            changes: { active: { from: true, to: false } },
          },
        ],
      });
      expect(() => JSON.stringify(result)).not.toThrow();
    });

    it('reads a deleted movement (no active filter on the lookup)', async () => {
      mockPrismaService.finances.findUnique.mockResolvedValue({
        finance_id: 5,
      });

      await expect(service.getPostClosingChanges(5)).resolves.toEqual({
        data: [],
      });
      expect(mockPrismaService.finances.findUnique).toHaveBeenCalledWith({
        where: { finance_id: 5 },
        select: { finance_id: true },
      });
    });

    it('404s when the movement does not exist', async () => {
      mockPrismaService.finances.findUnique.mockResolvedValue(null);

      await expect(service.getPostClosingChanges(99)).rejects.toMatchObject({
        code: ErrorCode.FINANCE_TRANSACTION_NOT_FOUND,
      });
    });
  });

  describe('member photos', () => {
    const movement = {
      finance_id: 1,
      year: 2026,
      month: 2,
      club_section_id: 10,
      active: true,
      users: { name: 'Ana', paternal_last_name: 'Lopez', user_image: 'a.jpg' },
    };

    beforeEach(() => {
      mockFileStorageService.getSignedDownloadUrl.mockImplementation(
        async (_bucket, value) => `signed:${value}`,
      );
      mockPrismaService.club_sections.findUnique.mockResolvedValue({
        main_club_id: 1,
      });
    });

    it('findByClub signs the photo of who registered each movement', async () => {
      mockPrismaService.clubs.findUnique.mockResolvedValue({ club_id: 1 });
      mockPrismaService.finances.findMany.mockResolvedValue([movement]);
      mockPrismaService.finances.count.mockResolvedValue(1);

      const result = await service.findByClub(1);

      expect(result.data[0].users.user_image).toBe('signed:a.jpg');
    });

    it('findOne signs the photo of who registered the movement', async () => {
      mockPrismaService.finances.findUnique.mockResolvedValue(movement);

      const result = await service.findOne(1);

      expect(result.users?.user_image).toBe('signed:a.jpg');
    });
  });

  describe('findOne — deleted flag', () => {
    it('labels an inactive movement as deleted', async () => {
      mockPrismaService.finances.findUnique.mockResolvedValue({
        finance_id: 1,
        year: 2026,
        month: 2,
        club_section_id: 10,
        active: false,
      });
      mockPrismaService.club_sections.findUnique.mockResolvedValue({
        main_club_id: 1,
      });

      const result = await service.findOne(1);

      expect(result.deleted).toBe(true);
    });
  });

  describe('getAllTransactions search', () => {
    it('escapes LIKE wildcards in description and category search', async () => {
      mockPrismaService.clubs.findUnique.mockResolvedValue({
        club_sections: [{ club_section_id: 7 }],
      });
      mockPrismaService.finances.findMany.mockResolvedValue([]);
      mockPrismaService.finances.count.mockResolvedValue(0);

      await service.getAllTransactions(1, { search: 'cuota%_1' }, null);

      const { where } = mockPrismaService.finances.findMany.mock.calls[0][0];
      const escaped = 'cuota\\%\\_1';
      expect(where.OR).toEqual([
        { description: { contains: escaped, mode: 'insensitive' } },
        {
          finances_categories: {
            name: { contains: escaped, mode: 'insensitive' },
          },
        },
      ]);
    });
  });

  describe('getSummary', () => {
    const scope = (ids: number[]) => ({
      club: { club_id: 1, name: 'ACV' },
      sections: ids.map((id) => ({ club_section_id: id, name: 'Conq' })),
      sectionIds: ids,
    });
    const totals = (over: Partial<Record<string, number>> = {}) => ({
      income: 1500,
      expenses: 300,
      net: 1200,
      movements: 3,
      balance: 5000,
      ...over,
    });

    it('returns the period totals plus the all-time balance (no period)', async () => {
      mockAggregation.resolveClubScope.mockResolvedValue(scope([1]));
      mockAggregation.aggregate.mockResolvedValue(totals({ balance: 1200 }));

      const result = await service.getSummary(1);

      expect(mockAggregation.aggregate).toHaveBeenCalledWith([1], {});
      expect(result).toEqual({
        club_id: 1,
        period: 'all',
        total_income: 1500,
        total_expense: 300,
        net: 1200,
        balance: 1200,
        movement_count: 3,
        year_income: 1500,
        year_expenses: 300,
        period_closed: null,
        period_closed_at: null,
        ecclesiastical_year: null,
        viewer: { can_write_closed_period: false },
      });
    });

    it('year + month: period totals of the month, all-time balance, ecclesiastical year to date and period_closed', async () => {
      mockAggregation.resolveClubScope.mockResolvedValue(scope([10]));
      // 1st call: the month. 2nd call: ecclesiastical year to date.
      mockAggregation.aggregate
        .mockResolvedValueOnce(
          totals({
            income: 400,
            expenses: 100,
            net: 300,
            movements: 2,
            balance: 9000,
          }),
        )
        .mockResolvedValueOnce(
          totals({ income: 2100, expenses: 500, net: 1600, movements: 9 }),
        );
      mockPrismaService.ecclesiastical_years.findFirst.mockResolvedValue({
        year_id: 4,
        start_date: new Date('2025-10-01T00:00:00.000Z'),
        end_date: new Date('2026-09-30T00:00:00.000Z'),
      });
      mockFinancePeriodService.getClosedPeriods.mockResolvedValue(
        new Map([[closedPeriodKey(2026, 4), new Date('2026-05-01T06:00:00Z')]]),
      );
      mockFinancePeriodService.canWriteClosedPeriod.mockResolvedValue(true);

      const result = await service.getSummary(
        1,
        2026,
        4,
        undefined,
        undefined,
        'admin-1',
      );

      expect(mockAggregation.aggregate).toHaveBeenNthCalledWith(1, [10], {
        from: { year: 2026, month: 4 },
        to: { year: 2026, month: 4 },
      });
      expect(mockAggregation.aggregate).toHaveBeenNthCalledWith(2, [10], {
        from: { year: 2025, month: 10 },
        to: { year: 2026, month: 4 },
      });
      expect(result).toMatchObject({
        period: '2026-04',
        total_income: 400,
        total_expense: 100,
        net: 300,
        balance: 9000,
        movement_count: 2,
        year_income: 2100,
        year_expenses: 500,
        period_closed: true,
        period_closed_at: '2026-05-01T06:00:00.000Z',
        ecclesiastical_year: {
          year_id: 4,
          name: '2025-2026',
          start_date: '2025-10-01',
          end_date: '2026-09-30',
        },
        viewer: { can_write_closed_period: true },
      });
      expect(
        mockFinancePeriodService.canWriteClosedPeriod,
      ).toHaveBeenCalledWith('admin-1');
    });

    it('year only: whole calendar year range', async () => {
      mockAggregation.resolveClubScope.mockResolvedValue(scope([1, 2]));
      mockAggregation.aggregate.mockResolvedValue(totals());

      const result = await service.getSummary(1, 2026);

      expect(mockAggregation.aggregate).toHaveBeenCalledWith([1, 2], {
        from: { year: 2026, month: 1 },
        to: { year: 2026, month: 12 },
      });
      expect(result.period).toBe('2026');
      expect(result.period_closed).toBeNull();
    });

    it('passes the member section and the requested section to the scope resolver', async () => {
      mockAggregation.resolveClubScope.mockResolvedValue(scope([7]));
      mockAggregation.aggregate.mockResolvedValue(totals());

      await service.getSummary(1, undefined, undefined, 7, 7);

      expect(mockAggregation.resolveClubScope).toHaveBeenCalledWith(1, 7, 7);
      expect(mockAggregation.aggregate).toHaveBeenCalledWith([7], {});
    });

    it('never reads the closing snapshots for totals', async () => {
      mockAggregation.resolveClubScope.mockResolvedValue(scope([10]));
      mockAggregation.aggregate.mockResolvedValue(totals());
      mockPrismaService.ecclesiastical_years.findFirst.mockResolvedValue(null);

      await service.getSummary(1, 2026, 1);

      expect(
        mockPrismaService.financePeriodClosing.findMany,
      ).not.toHaveBeenCalled();
    });
  });

  describe('uploadEvidence', () => {
    const imageFile = {
      buffer: Buffer.from([0xff, 0xd8, 0xff, 0x00]),
      mimetype: 'image/jpeg',
      originalname: 'recibo.jpg',
      size: 4,
    } as Express.Multer.File;

    it('uploads an image evidence while the movement has fewer than 3 active evidences', async () => {
      mockPrismaService.finances.findUnique.mockResolvedValue({
        finance_id: 100,
      });
      mockPrismaService.finance_evidence_files.count.mockResolvedValue(2);
      mockFileStorageService.upload.mockResolvedValue({
        key: 'finances/100/evidence-1.jpg',
        url: 'finances/100/evidence-1.jpg',
      });
      mockPrismaService.finance_evidence_files.create.mockResolvedValue({
        finance_evidence_file_id: 12,
        finance_id: 100,
        file_url: 'finances/100/evidence-1.jpg',
        file_name: 'recibo.jpg',
        file_type: 'image/jpeg',
        file_size: 4,
        uploaded_by_id: 'user-abc',
        uploaded_at: new Date('2026-06-19T00:00:00.000Z'),
        active: true,
      });

      const result = await service.uploadEvidence(100, 'user-abc', imageFile);

      expect(mockFileStorageService.upload).toHaveBeenCalledWith(
        StorageBucketAlias.EVIDENCE_FILES,
        expect.stringMatching(/^finances\/100\/evidence-/),
        imageFile.buffer,
        { contentType: 'image/jpeg' },
      );
      expect(result).toMatchObject({
        evidence_id: 12,
        finance_id: 100,
        file_name: 'recibo.jpg',
      });
    });

    it('rejects evidence upload when the movement already has 3 active evidences', async () => {
      mockPrismaService.finances.findUnique.mockResolvedValue({
        finance_id: 100,
      });
      mockPrismaService.finance_evidence_files.count.mockResolvedValue(3);

      await expect(
        service.uploadEvidence(100, 'user-abc', imageFile),
      ).rejects.toMatchObject({
        code: ErrorCode.FINANCE_EVIDENCE_LIMIT_EXCEEDED,
      });
      expect(mockFileStorageService.upload).not.toHaveBeenCalled();
    });
  });

  describe('create', () => {
    it('should create a finance record', async () => {
      const createDto = {
        year: 2026,
        month: 1,
        amount: 1000,
        club_type_id: 2,
        finance_category_id: 1,
        finance_date: '2026-01-15',
        club_section_id: 1,
      };

      const mockFinance = { finance_id: 1, ...createDto };
      mockPrismaService.finances_categories.findUnique.mockResolvedValue({
        finance_category_id: 1,
        active: true,
        type: 0,
      });
      mockPrismaService.finances.create.mockResolvedValue(mockFinance);

      const result = await service.create(createDto, 'user-123', 1);

      expect(result).toEqual({
        ...mockFinance,
        period_closed: false,
        evidences: [],
      });
    });

    it('rejects a finance category that does not exist', async () => {
      const createDto = {
        year: 2026,
        month: 1,
        amount: 1000,
        club_type_id: 2,
        finance_category_id: 999,
        finance_date: '2026-01-15',
        club_section_id: 1,
      };
      mockPrismaService.finances_categories.findUnique.mockResolvedValue(null);

      await expect(
        service.create(createDto, 'user-123', 1),
      ).rejects.toMatchObject({
        code: 'FINANCE_CATEGORY_NOT_FOUND',
      });
      expect(mockPrismaService.finances.create).not.toHaveBeenCalled();
    });

    it('rejects an inactive finance category', async () => {
      const createDto = {
        year: 2026,
        month: 1,
        amount: 1000,
        club_type_id: 2,
        finance_category_id: 2,
        finance_date: '2026-01-15',
        club_section_id: 1,
      };
      mockPrismaService.finances_categories.findUnique.mockResolvedValue({
        finance_category_id: 2,
        active: false,
        type: 1,
      });

      await expect(
        service.create(createDto, 'user-123', 1),
      ).rejects.toMatchObject({
        code: 'FINANCE_CATEGORY_INACTIVE',
      });
      expect(mockPrismaService.finances.create).not.toHaveBeenCalled();
    });

    it('rejects a finance category with an unsupported type', async () => {
      const createDto = {
        year: 2026,
        month: 1,
        amount: 1000,
        club_type_id: 2,
        finance_category_id: 3,
        finance_date: '2026-01-15',
        club_section_id: 1,
      };
      mockPrismaService.finances_categories.findUnique.mockResolvedValue({
        finance_category_id: 3,
        active: true,
        type: 2,
      });

      await expect(
        service.create(createDto, 'user-123', 1),
      ).rejects.toMatchObject({
        code: 'FINANCE_CATEGORY_TYPE_INVALID',
      });
      expect(mockPrismaService.finances.create).not.toHaveBeenCalled();
    });
  });

  describe('findOne', () => {
    it('should return finance by id', async () => {
      const mockFinance = {
        finance_id: 1,
        amount: 1000,
        year: 2026,
        month: 2,
        club_section_id: 10,
        active: true,
      };
      mockPrismaService.finances.findUnique.mockResolvedValue(mockFinance);
      mockPrismaService.club_sections.findUnique.mockResolvedValue({
        main_club_id: 1,
      });

      const result = await service.findOne(1);

      expect(result).toEqual({
        ...mockFinance,
        deleted: false,
        period_closed: false,
        evidences: [],
      });
    });

    it('marks period_closed when the movement month is closed', async () => {
      mockPrismaService.finances.findUnique.mockResolvedValue({
        finance_id: 1,
        year: 2026,
        month: 2,
        club_section_id: 10,
      });
      mockPrismaService.club_sections.findUnique.mockResolvedValue({
        main_club_id: 1,
      });
      mockFinancePeriodService.getClosedPeriodKeys.mockResolvedValue(
        new Set([closedPeriodKey(2026, 2)]),
      );

      const result = await service.findOne(1);

      expect(result.period_closed).toBe(true);
    });

    it('treats a legacy movement without section as closed (club unknown)', async () => {
      mockPrismaService.finances.findUnique.mockResolvedValue({
        finance_id: 1,
        year: 2026,
        month: 2,
        club_section_id: null,
      });

      const result = await service.findOne(1);

      expect(result.period_closed).toBe(true);
    });

    it('should throw NotFoundException when not found', async () => {
      mockPrismaService.finances.findUnique.mockResolvedValue(null);

      await expect(service.findOne(999)).rejects.toMatchObject({
        code: ErrorCode.FINANCE_TRANSACTION_NOT_FOUND,
      });
    });
  });

  describe('create — period validation', () => {
    const createDto = {
      year: 2026,
      month: 2,
      amount: 1000,
      club_type_id: 2,
      finance_category_id: 1,
      finance_date: '2026-02-15',
      club_section_id: 10,
    };

    const okCategory = () =>
      mockPrismaService.finances_categories.findUnique.mockResolvedValue({
        finance_category_id: 1,
        active: true,
        type: 0,
      });

    it('calls validatePeriodOpen with the note before creating a movement', async () => {
      okCategory();
      mockPrismaService.finances.create.mockResolvedValue({
        finance_id: 1,
        ...createDto,
      });

      await service.create(createDto, 'user-123', 1);

      expect(mockFinancePeriodService.validatePeriodOpen).toHaveBeenCalledWith(
        1,
        2026,
        2,
        'user-123',
        undefined,
        mockPrismaService,
      );
    });

    it('throws when the period is closed for a non-admin', async () => {
      mockFinancePeriodService.validatePeriodOpen.mockRejectedValue(
        new ForbiddenException('El periodo 2/2026 está cerrado'),
      );

      await expect(service.create(createDto, 'user-123', 1)).rejects.toThrow(
        ForbiddenException,
      );
      expect(mockPrismaService.finances.create).not.toHaveBeenCalled();
    });

    it('stores the guard note and flags period_closed in a closed month', async () => {
      const dtoWithNote = {
        ...createDto,
        post_closing_note: '  Ajuste autorizado  ',
      };
      okCategory();
      mockFinancePeriodService.validatePeriodOpen.mockResolvedValue({
        closed: true,
        note: 'Ajuste autorizado',
        closed_at: new Date('2026-03-01T00:00:00.000Z'),
      });
      mockPrismaService.finances.create.mockResolvedValue({
        finance_id: 1,
        ...dtoWithNote,
      });

      const result = await service.create(dtoWithNote, 'admin-user', 1);

      expect(mockFinancePeriodService.validatePeriodOpen).toHaveBeenCalledWith(
        1,
        2026,
        2,
        'admin-user',
        '  Ajuste autorizado  ',
        mockPrismaService,
      );
      expect(mockPrismaService.finances.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            post_closing_note: 'Ajuste autorizado',
          }),
        }),
      );
      expect(result.period_closed).toBe(true);
    });

    it('does not create when the closed-month note is missing', async () => {
      mockFinancePeriodService.validatePeriodOpen.mockRejectedValue({
        code: ErrorCode.FINANCE_CLOSED_PERIOD_NOTE_REQUIRED,
      });

      await expect(
        service.create(createDto, 'admin-user', 1),
      ).rejects.toMatchObject({
        code: ErrorCode.FINANCE_CLOSED_PERIOD_NOTE_REQUIRED,
      });
      expect(mockPrismaService.finances.create).not.toHaveBeenCalled();
    });

    it('keeps an optional note in an open month', async () => {
      okCategory();
      mockPrismaService.finances.create.mockResolvedValue({ finance_id: 1 });

      await service.create(
        { ...createDto, post_closing_note: ' nota libre ' },
        'user-123',
        1,
      );

      expect(mockPrismaService.finances.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ post_closing_note: 'nota libre' }),
        }),
      );
    });
  });

  describe('create — post-closing history', () => {
    const createDto = {
      year: 2026,
      month: 2,
      amount: 1000,
      description: 'Cuota',
      club_type_id: 2,
      finance_category_id: 1,
      finance_date: '2026-02-28',
      club_section_id: 10,
      post_closing_note: 'Alta tardía autorizada',
    };

    beforeEach(() => {
      mockPrismaService.finances_categories.findUnique.mockResolvedValue({
        finance_category_id: 1,
        active: true,
        type: 0,
      });
      mockPrismaService.finances.create.mockResolvedValue({ finance_id: 55 });
    });

    it('locks the period and writes a create row with from: null in a closed month', async () => {
      const closedAt = new Date('2026-03-01T00:00:00.000Z');
      mockFinancePeriodService.validatePeriodOpen.mockResolvedValue({
        closed: true,
        note: 'Alta tardía autorizada',
        closed_at: closedAt,
      });

      const result = await service.create(createDto, 'admin-user', 4);

      expect(mockFinancePeriodService.lockPeriods).toHaveBeenCalledWith(
        mockPrismaService,
        4,
        [{ year: 2026, month: 2 }],
      );
      expect(
        mockPrismaService.finance_post_closing_changes.create,
      ).toHaveBeenCalledWith({
        data: expect.objectContaining({
          finance_id: 55,
          club_id: 4,
          club_section_id: 10,
          action: 'create',
          from_year: 2026,
          from_month: 2,
          to_year: 2026,
          to_month: 2,
          note: 'Alta tardía autorizada',
          actor_user_id: 'admin-user',
          closed_periods: [
            { year: 2026, month: 2, closed_at: closedAt.toISOString() },
          ],
          changes: {
            amount: { from: null, to: 1000 },
            description: { from: null, to: 'Cuota' },
            finance_category_id: { from: null, to: 1 },
            finance_date: { from: null, to: '2026-02-28' },
            year: { from: null, to: 2026 },
            month: { from: null, to: 2 },
          },
        }),
      });
      expect(result.period_closed).toBe(true);
    });

    it('does not write history in an open month', async () => {
      await service.create(createDto, 'user-123', 4);

      expect(
        mockPrismaService.finance_post_closing_changes.create,
      ).not.toHaveBeenCalled();
    });
  });

  describe('update / remove', () => {
    const closedAt = new Date('2026-03-01T00:00:00.000Z');
    const closedGuard = (note = 'Corrección autorizada') => ({
      closed: true,
      note,
      closed_at: closedAt,
    });

    const movement = (over: Record<string, unknown> = {}) => ({
      finance_id: 1,
      year: 2026,
      month: 2,
      amount: 1000,
      description: 'Cuota',
      finance_category_id: 1,
      finance_date: new Date('2026-02-10T00:00:00.000Z'),
      active: true,
      club_section_id: 10,
      ...over,
    });

    /** Validation mock: months listed in `closed` answer closed. */
    const closeMonths = (...months: number[]) =>
      mockFinancePeriodService.validatePeriodOpen.mockImplementation(
        async (
          _club: number,
          _year: number,
          month: number,
          _user: string,
          note?: string,
        ) => {
          if (!months.includes(month)) return openGuard;
          if (!note) {
            throw Object.assign(new Error('note required'), {
              code: ErrorCode.FINANCE_CLOSED_PERIOD_NOTE_REQUIRED,
            });
          }
          return { ...closedGuard(note.trim()), closed_at: closedAt };
        },
      );

    const historyCreate = () =>
      mockPrismaService.finance_post_closing_changes.create;

    beforeEach(() => {
      mockPrismaService.club_sections.findUnique.mockResolvedValue({
        club_section_id: 10,
        main_club_id: 1,
      });
      mockPrismaService.finances.update.mockImplementation(
        async ({ data }: { data: Record<string, unknown> }) => ({
          finance_id: 1,
          ...data,
        }),
      );
    });

    describe('update', () => {
      it('same month: keeps year/month and validates only the stored period', async () => {
        mockPrismaService.finances.findUnique.mockResolvedValue(movement());

        await service.update(
          1,
          { amount: 2000, finance_date: '2026-02-28' },
          'user-123',
        );

        const data = mockPrismaService.finances.update.mock.calls[0][0].data;
        expect(data).not.toHaveProperty('year');
        expect(data).not.toHaveProperty('month');
        expect(data.finance_date).toEqual(new Date('2026-02-28'));
        expect(
          mockFinancePeriodService.validatePeriodOpen,
        ).toHaveBeenCalledTimes(1);
        expect(mockFinancePeriodService.lockPeriods).toHaveBeenCalledWith(
          mockPrismaService,
          1,
          [{ year: 2026, month: 2 }],
        );
      });

      it('month-end date does not shift the period (UTC)', async () => {
        mockPrismaService.finances.findUnique.mockResolvedValue(
          movement({
            finance_date: new Date('2026-01-31T00:00:00.000Z'),
            month: 1,
          }),
        );

        await service.update(1, { finance_date: '2026-01-31' }, 'user-123');

        const data = mockPrismaService.finances.update.mock.calls[0][0].data;
        expect(data).not.toHaveProperty('month');
      });

      it('different month: recalculates year and month and returns the final period state', async () => {
        mockPrismaService.finances.findUnique.mockResolvedValue(movement());

        const result = await service.update(
          1,
          { finance_date: '2026-03-01' },
          'user-123',
        );

        expect(mockPrismaService.finances.update).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({ year: 2026, month: 3 }),
          }),
        );
        const validated =
          mockFinancePeriodService.validatePeriodOpen.mock.calls.map(
            (c) => c[2],
          );
        expect(validated).toEqual([2, 3]);
        expect(mockFinancePeriodService.lockPeriods).toHaveBeenCalledWith(
          mockPrismaService,
          1,
          [
            { year: 2026, month: 2 },
            { year: 2026, month: 3 },
          ],
        );
        expect(result.period_closed).toBe(false);
        expect(historyCreate()).not.toHaveBeenCalled();
      });

      it('origin closed, destination open: one update row with closed_periods=[origin]', async () => {
        mockPrismaService.finances.findUnique.mockResolvedValue(movement());
        closeMonths(2);

        const result = await service.update(
          1,
          { finance_date: '2026-03-05', post_closing_note: ' Mover a marzo ' },
          'admin-user',
        );

        expect(historyCreate()).toHaveBeenCalledTimes(1);
        expect(historyCreate()).toHaveBeenCalledWith({
          data: expect.objectContaining({
            action: 'update',
            club_id: 1,
            from_month: 2,
            to_month: 3,
            note: 'Mover a marzo',
            closed_periods: [
              { year: 2026, month: 2, closed_at: closedAt.toISOString() },
            ],
            changes: {
              finance_date: { from: '2026-02-10', to: '2026-03-05' },
              month: { from: 2, to: 3 },
            },
          }),
        });
        expect(result.period_closed).toBe(false);
      });

      it('origin open, destination closed: closed_periods=[destination]', async () => {
        mockPrismaService.finances.findUnique.mockResolvedValue(movement());
        closeMonths(3);

        const result = await service.update(
          1,
          { finance_date: '2026-03-05', post_closing_note: 'Mover a marzo' },
          'admin-user',
        );

        expect(historyCreate()).toHaveBeenCalledTimes(1);
        expect(historyCreate().mock.calls[0][0].data.closed_periods).toEqual([
          { year: 2026, month: 3, closed_at: closedAt.toISOString() },
        ]);
        expect(result.period_closed).toBe(true);
      });

      it('both closed: one row with both periods, stored note', async () => {
        mockPrismaService.finances.findUnique.mockResolvedValue(movement());
        closeMonths(2, 3);

        await service.update(
          1,
          { finance_date: '2026-03-05', post_closing_note: 'Mover a marzo' },
          'admin-user',
        );

        expect(historyCreate()).toHaveBeenCalledTimes(1);
        const row = historyCreate().mock.calls[0][0].data;
        expect(row.closed_periods).toEqual([
          { year: 2026, month: 2, closed_at: closedAt.toISOString() },
          { year: 2026, month: 3, closed_at: closedAt.toISOString() },
        ]);
        expect(mockPrismaService.finances.update).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({
              post_closing_note: 'Mover a marzo',
            }),
          }),
        );
      });

      it('non-admin moving into a closed month is refused and nothing is written', async () => {
        mockPrismaService.finances.findUnique.mockResolvedValue(movement());
        mockFinancePeriodService.validatePeriodOpen.mockImplementation(
          async (_c: number, _y: number, month: number) => {
            if (month === 3) {
              throw Object.assign(new Error('period closed'), {
                code: ErrorCode.FINANCE_PERIOD_CLOSED,
              });
            }
            return openGuard;
          },
        );

        await expect(
          service.update(1, { finance_date: '2026-03-05' }, 'lf-user'),
        ).rejects.toMatchObject({ code: ErrorCode.FINANCE_PERIOD_CLOSED });
        expect(mockPrismaService.finances.update).not.toHaveBeenCalled();
        expect(historyCreate()).not.toHaveBeenCalled();
      });

      it('closed month without note: 400 and nothing written', async () => {
        mockPrismaService.finances.findUnique.mockResolvedValue(movement());
        closeMonths(2);

        await expect(
          service.update(1, { amount: 2000 }, 'admin-user'),
        ).rejects.toMatchObject({
          code: ErrorCode.FINANCE_CLOSED_PERIOD_NOTE_REQUIRED,
        });
        expect(mockPrismaService.finances.update).not.toHaveBeenCalled();
        expect(historyCreate()).not.toHaveBeenCalled();
      });

      it('open month edit stores no history', async () => {
        mockPrismaService.finances.findUnique.mockResolvedValue(movement());

        await service.update(1, { amount: 2000 }, 'user-123');

        expect(historyCreate()).not.toHaveBeenCalled();
      });

      it('closed month with identical values keeps the note but writes no history', async () => {
        mockPrismaService.finances.findUnique.mockResolvedValue(movement());
        closeMonths(2);

        await service.update(
          1,
          {
            amount: 1000,
            description: 'Cuota',
            finance_date: '2026-02-10',
            post_closing_note: 'Sin cambios reales',
          },
          'admin-user',
        );

        expect(mockPrismaService.finances.update).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({
              post_closing_note: 'Sin cambios reales',
            }),
          }),
        );
        expect(historyCreate()).not.toHaveBeenCalled();
      });

      it('closed month: "before" values come from the row re-read inside the transaction', async () => {
        mockPrismaService.finances.findUnique
          .mockResolvedValueOnce(movement({ amount: 1000 }))
          .mockResolvedValueOnce(movement({ amount: 1500 }));
        closeMonths(2);

        await service.update(
          1,
          { amount: 2000, post_closing_note: 'Corrige monto' },
          'admin-user',
        );

        expect(historyCreate().mock.calls[0][0].data.changes).toEqual({
          amount: { from: 1500, to: 2000 },
        });
      });

      it('retries when a concurrent move changed the locked periods', async () => {
        mockPrismaService.finances.findUnique
          .mockResolvedValueOnce(movement({ month: 2 }))
          .mockResolvedValueOnce(movement({ month: 3 }))
          .mockResolvedValueOnce(movement({ month: 3 }));

        await service.update(1, { amount: 2000 }, 'user-123');

        expect(mockPrismaService.$transaction).toHaveBeenCalledTimes(2);
        expect(
          mockFinancePeriodService.validatePeriodOpen.mock.calls[0][2],
        ).toBe(3);
      });

      it('deleted movement: 404 and no write', async () => {
        mockPrismaService.finances.findUnique.mockResolvedValue(
          movement({ active: false }),
        );

        await expect(
          service.update(1, { amount: 2000 }, 'admin-user'),
        ).rejects.toMatchObject({
          code: ErrorCode.FINANCE_TRANSACTION_NOT_FOUND,
        });
        expect(mockPrismaService.finances.update).not.toHaveBeenCalled();
      });

      it('refuses a legacy movement without section (club unknown)', async () => {
        mockPrismaService.finances.findUnique.mockResolvedValue(
          movement({ club_section_id: null }),
        );

        await expect(
          service.update(1, { amount: 2000 }, 'admin-user'),
        ).rejects.toMatchObject({
          code: ErrorCode.GUARD_CLUB_SCOPE_REQUIRED,
        });
        expect(mockPrismaService.finances.update).not.toHaveBeenCalled();
      });

      it('rejects replacing the category with an inactive one', async () => {
        mockPrismaService.finances.findUnique.mockResolvedValue(movement());
        mockPrismaService.finances_categories.findUnique.mockResolvedValue({
          finance_category_id: 2,
          active: false,
          type: 1,
        });

        await expect(
          service.update(1, { finance_category_id: 2 }, 'user-123'),
        ).rejects.toMatchObject({ code: 'FINANCE_CATEGORY_INACTIVE' });
        expect(mockPrismaService.finances.update).not.toHaveBeenCalled();
      });

      it('club_id of the history row comes from the section main club', async () => {
        mockPrismaService.club_sections.findUnique.mockResolvedValue({
          main_club_id: 77,
        });
        mockPrismaService.finances.findUnique.mockResolvedValue(movement());
        closeMonths(2);

        await service.update(
          1,
          { amount: 5, post_closing_note: 'Nota válida' },
          'admin-user',
        );

        expect(historyCreate().mock.calls[0][0].data).toMatchObject({
          club_id: 77,
          club_section_id: 10,
        });
        expect(mockFinancePeriodService.lockPeriods).toHaveBeenCalledWith(
          mockPrismaService,
          77,
          expect.any(Array),
        );
      });
    });

    describe('remove', () => {
      it('validates the period with the reason and persists it as post_closing_note', async () => {
        mockPrismaService.finances.findUnique.mockResolvedValue(movement());

        await service.remove(1, 'user-123', 'Error de duplicado');

        expect(
          mockFinancePeriodService.validatePeriodOpen,
        ).toHaveBeenCalledWith(
          1,
          2026,
          2,
          'user-123',
          'Error de duplicado',
          mockPrismaService,
        );
        expect(mockPrismaService.finances.update).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({
              active: false,
              post_closing_note: 'Error de duplicado',
            }),
          }),
        );
        expect(historyCreate()).not.toHaveBeenCalled();
      });

      it('closed month: writes a delete row with {active: {from:true,to:false}}', async () => {
        mockPrismaService.finances.findUnique.mockResolvedValue(movement());
        closeMonths(2);

        await service.remove(1, 'admin-user', 'Duplicado confirmado');

        expect(historyCreate()).toHaveBeenCalledWith({
          data: expect.objectContaining({
            finance_id: 1,
            club_id: 1,
            action: 'delete',
            from_month: 2,
            to_month: 2,
            note: 'Duplicado confirmado',
            actor_user_id: 'admin-user',
            closed_periods: [
              { year: 2026, month: 2, closed_at: closedAt.toISOString() },
            ],
            changes: { active: { from: true, to: false } },
          }),
        });
      });

      it('closed month without reason is rejected and the movement stays active', async () => {
        mockPrismaService.finances.findUnique.mockResolvedValue(movement());
        closeMonths(2);

        await expect(service.remove(1, 'admin-user')).rejects.toMatchObject({
          code: ErrorCode.FINANCE_CLOSED_PERIOD_NOTE_REQUIRED,
        });
        expect(mockPrismaService.finances.update).not.toHaveBeenCalled();
        expect(historyCreate()).not.toHaveBeenCalled();
      });

      it('already deleted movement: 404 and no write', async () => {
        mockPrismaService.finances.findUnique.mockResolvedValue(
          movement({ active: false }),
        );

        await expect(
          service.remove(1, 'admin-user', 'Otra vez'),
        ).rejects.toMatchObject({
          code: ErrorCode.FINANCE_TRANSACTION_NOT_FOUND,
        });
        expect(mockPrismaService.finances.update).not.toHaveBeenCalled();
      });

      it('refuses a legacy movement without section (club unknown)', async () => {
        mockPrismaService.finances.findUnique.mockResolvedValue(
          movement({ club_section_id: null }),
        );

        await expect(
          service.remove(1, 'admin-user', 'Duplicado legado'),
        ).rejects.toMatchObject({
          code: ErrorCode.GUARD_CLUB_SCOPE_REQUIRED,
        });
        expect(mockPrismaService.finances.update).not.toHaveBeenCalled();
      });
    });
  });
});
