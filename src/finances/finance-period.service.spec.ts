import { Test, TestingModule } from '@nestjs/testing';
import {
  FinancePeriodService,
  listUtcMonthsThroughPrevious,
  previousUtcMonth,
  utcMonthClosedAt,
} from './finance-period.service';
import { PrismaService } from '../prisma/prisma.service';
import { AuthorizationContextService } from '../common/services/authorization-context.service';
import { EcclesiasticalYearService } from '../common/services/ecclesiastical-year.service';
import { CronRunLogger } from '../common/services/cron-run-logger.service';
import { ErrorCode } from '../common/errors/error-codes';

describe('previousUtcMonth', () => {
  it('closes August when cron fires at 1 Sep 00:00 UTC', () => {
    const getMonth = jest.spyOn(Date.prototype, 'getMonth');
    const getFullYear = jest.spyOn(Date.prototype, 'getFullYear');

    expect(previousUtcMonth(new Date('2026-09-01T00:00:00.000Z'))).toEqual({
      year: 2026,
      month: 8,
    });

    expect(getMonth).not.toHaveBeenCalled();
    expect(getFullYear).not.toHaveBeenCalled();
    getMonth.mockRestore();
    getFullYear.mockRestore();
  });

  it('wraps January UTC to December of the previous year', () => {
    expect(previousUtcMonth(new Date('2026-01-01T00:00:00.000Z'))).toEqual({
      year: 2025,
      month: 12,
    });
  });
});

describe('utcMonthClosedAt', () => {
  it('stamps closing at 00:00 UTC on the first of the next month', () => {
    expect(utcMonthClosedAt(2026, 4).toISOString()).toBe(
      '2026-05-01T00:00:00.000Z',
    );
  });

  it('rolls December into January of the next year', () => {
    expect(utcMonthClosedAt(2026, 12).toISOString()).toBe(
      '2027-01-01T00:00:00.000Z',
    );
  });
});

describe('listUtcMonthsThroughPrevious', () => {
  it('includes January through August when now is mid-September UTC', () => {
    expect(
      listUtcMonthsThroughPrevious(
        new Date('2026-01-01T00:00:00.000Z'),
        new Date('2026-09-19T21:00:00.000Z'),
      ),
    ).toEqual([
      { year: 2026, month: 1 },
      { year: 2026, month: 2 },
      { year: 2026, month: 3 },
      { year: 2026, month: 4 },
      { year: 2026, month: 5 },
      { year: 2026, month: 6 },
      { year: 2026, month: 7 },
      { year: 2026, month: 8 },
    ]);
  });
});

describe('FinancePeriodService', () => {
  let service: FinancePeriodService;

  const mockPrismaService = {
    clubs: { findMany: jest.fn() },
    club_sections: { findMany: jest.fn() },
    finances: { findMany: jest.fn(), groupBy: jest.fn() },
    financePeriodClosing: {
      findUnique: jest.fn(),
      findMany: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
    },
    ecclesiastical_years: { findFirst: jest.fn() },
    $executeRaw: jest.fn(),
    $transaction: jest.fn((cb: (tx: unknown) => unknown) => cb(mockTx())),
  };

  // The transaction client is the same mock: every query lands on it.
  function mockTx() {
    return mockPrismaService;
  }

  const mockAuthorizationContextService = {
    hasAnyGlobalRole: jest.fn(),
  };

  const mockEcclesiasticalYears = {
    findYearClosingInMonth: jest.fn(),
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        FinancePeriodService,
        { provide: PrismaService, useValue: mockPrismaService },
        {
          provide: AuthorizationContextService,
          useValue: mockAuthorizationContextService,
        },
        {
          provide: CronRunLogger,
          useValue: {
            track: jest.fn(async (_name: string, fn: () => Promise<any>) =>
              fn(),
            ),
            trackSkipped: jest.fn().mockResolvedValue(undefined),
          },
        },
        {
          provide: EcclesiasticalYearService,
          useValue: mockEcclesiasticalYears,
        },
      ],
    }).compile();

    service = module.get<FinancePeriodService>(FinancePeriodService);
    jest.clearAllMocks();
  });

  describe('closeMonthForClub', () => {
    it('should aggregate movements and create a closing record', async () => {
      const clubId = 1,
        year = 2026,
        month = 2;

      mockPrismaService.club_sections.findMany.mockResolvedValue([
        { club_section_id: 10, club_types: { name: 'Conquistadores' } },
        { club_section_id: 11, club_types: { name: 'Aventureros' } },
      ]);

      mockPrismaService.finances.findMany.mockResolvedValue([
        {
          finance_id: 1,
          amount: 5000,
          club_section_id: 10,
          finance_category_id: 1,
          finances_categories: {
            finance_category_id: 1,
            name: 'Cuotas',
            type: 0,
          },
        },
        {
          finance_id: 2,
          amount: 2000,
          club_section_id: 10,
          finance_category_id: 3,
          finances_categories: {
            finance_category_id: 3,
            name: 'Materiales',
            type: 1,
          },
        },
        {
          finance_id: 3,
          amount: 3000,
          club_section_id: 11,
          finance_category_id: 1,
          finances_categories: {
            finance_category_id: 1,
            name: 'Cuotas',
            type: 0,
          },
        },
      ]);

      mockPrismaService.financePeriodClosing.findUnique.mockResolvedValue(null);
      const mockClosing = {
        finance_period_closing_id: 1,
        club_id: clubId,
        year,
        month,
      };
      mockPrismaService.financePeriodClosing.create.mockResolvedValue(
        mockClosing,
      );

      const result = await service.closeMonthForClub(clubId, year, month);

      expect(
        mockPrismaService.financePeriodClosing.create,
      ).toHaveBeenCalledWith({
        data: expect.objectContaining({
          club_id: clubId,
          year,
          month,
          total_income: 8000,
          total_expense: 2000,
          balance: 6000,
          movement_count: 3,
          breakdown: expect.objectContaining({
            by_category: expect.any(Array),
            by_section: expect.any(Array),
          }),
          closed_at: expect.any(Date),
          closed_by: null,
        }),
      });
      expect(result).toEqual(mockClosing);
    });

    it('should create a closing record with zero totals when no movements exist', async () => {
      mockPrismaService.club_sections.findMany.mockResolvedValue([
        { club_section_id: 10, club_types: { name: 'Conquistadores' } },
      ]);
      mockPrismaService.finances.findMany.mockResolvedValue([]);
      mockPrismaService.financePeriodClosing.findUnique.mockResolvedValue(null);
      const mockClosing = { finance_period_closing_id: 2, club_id: 1 };
      mockPrismaService.financePeriodClosing.create.mockResolvedValue(
        mockClosing,
      );

      await service.closeMonthForClub(1, 2026, 3);

      expect(
        mockPrismaService.financePeriodClosing.create,
      ).toHaveBeenCalledWith({
        data: expect.objectContaining({
          total_income: 0,
          total_expense: 0,
          balance: 0,
          movement_count: 0,
        }),
      });
    });

    it('should replace an existing closing when replace is true', async () => {
      mockPrismaService.club_sections.findMany.mockResolvedValue([
        { club_section_id: 10, club_types: { name: 'Conquistadores' } },
      ]);
      mockPrismaService.finances.findMany.mockResolvedValue([
        {
          finance_id: 12,
          amount: 100,
          club_section_id: 10,
          finance_category_id: 1,
          finances_categories: {
            finance_category_id: 1,
            name: 'Ventas',
            type: 0,
          },
        },
      ]);
      mockPrismaService.financePeriodClosing.findUnique.mockResolvedValue({
        finance_period_closing_id: 99,
        club_id: 1,
        year: 2026,
        month: 8,
      });
      const closedAt = utcMonthClosedAt(2026, 8);
      mockPrismaService.financePeriodClosing.update.mockResolvedValue({
        finance_period_closing_id: 99,
      });

      const result = await service.closeMonthForClub(1, 2026, 8, null, {
        replace: true,
        closedAt,
      });

      expect(result).toEqual({ finance_period_closing_id: 99 });
      expect(
        mockPrismaService.financePeriodClosing.create,
      ).not.toHaveBeenCalled();
      expect(
        mockPrismaService.financePeriodClosing.update,
      ).toHaveBeenCalledWith({
        where: { finance_period_closing_id: 99 },
        data: expect.objectContaining({
          total_income: 100,
          total_expense: 0,
          movement_count: 1,
          closed_at: closedAt,
          closed_by: null,
        }),
      });
    });

    it('should skip if a closing already exists for the period', async () => {
      mockPrismaService.club_sections.findMany.mockResolvedValue([
        { club_section_id: 10, club_types: { name: 'Conquistadores' } },
      ]);
      mockPrismaService.financePeriodClosing.findUnique.mockResolvedValue({
        finance_period_closing_id: 99,
        club_id: 1,
        year: 2026,
        month: 2,
      });

      const result = await service.closeMonthForClub(1, 2026, 2);
      expect(result).toBeNull();
      expect(
        mockPrismaService.financePeriodClosing.create,
      ).not.toHaveBeenCalled();
    });

    it('should build correct breakdown by category and section', async () => {
      mockPrismaService.club_sections.findMany.mockResolvedValue([
        { club_section_id: 10, club_types: { name: 'Conquistadores' } },
        { club_section_id: 11, club_types: { name: 'Aventureros' } },
      ]);

      mockPrismaService.finances.findMany.mockResolvedValue([
        {
          finance_id: 1,
          amount: 5000,
          club_section_id: 10,
          finance_category_id: 1,
          finances_categories: {
            finance_category_id: 1,
            name: 'Cuotas',
            type: 0,
          },
        },
        {
          finance_id: 2,
          amount: 2000,
          club_section_id: 11,
          finance_category_id: 1,
          finances_categories: {
            finance_category_id: 1,
            name: 'Cuotas',
            type: 0,
          },
        },
        {
          finance_id: 3,
          amount: 1500,
          club_section_id: 10,
          finance_category_id: 3,
          finances_categories: {
            finance_category_id: 3,
            name: 'Materiales',
            type: 1,
          },
        },
      ]);

      mockPrismaService.financePeriodClosing.findUnique.mockResolvedValue(null);
      mockPrismaService.financePeriodClosing.create.mockImplementation(
        ({ data }) =>
          Promise.resolve({ finance_period_closing_id: 1, ...data }),
      );

      await service.closeMonthForClub(1, 2026, 2);

      const createCall =
        mockPrismaService.financePeriodClosing.create.mock.calls[0][0];
      const breakdown = createCall.data.breakdown;

      expect(breakdown.by_category).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            finance_category_id: 1,
            name: 'Cuotas',
            type: 0,
            total: 7000,
          }),
          expect.objectContaining({
            finance_category_id: 3,
            name: 'Materiales',
            type: 1,
            total: 1500,
          }),
        ]),
      );

      expect(breakdown.by_section).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            club_section_id: 10,
            club_type_name: 'Conquistadores',
            income: 5000,
            expense: 1500,
            balance: 3500,
          }),
          expect.objectContaining({
            club_section_id: 11,
            club_type_name: 'Aventureros',
            income: 2000,
            expense: 0,
            balance: 2000,
          }),
        ]),
      );
    });
  });

  describe('validatePeriodOpen', () => {
    const closedAt = new Date('2026-03-01T00:00:00.000Z');
    const closing = {
      finance_period_closing_id: 1,
      club_id: 1,
      year: 2026,
      month: 2,
      closed_at: closedAt,
    };

    it('allows an open month without checking the role or the note', async () => {
      mockPrismaService.financePeriodClosing.findUnique.mockResolvedValue(null);

      await expect(
        service.validatePeriodOpen(1, 2026, 2, 'user-123'),
      ).resolves.toEqual({ closed: false, note: null, closed_at: null });

      expect(
        mockAuthorizationContextService.hasAnyGlobalRole,
      ).not.toHaveBeenCalled();
    });

    it('rejects a closed month for a non-admin, even with a note', async () => {
      mockPrismaService.financePeriodClosing.findUnique.mockResolvedValue(
        closing,
      );
      mockAuthorizationContextService.hasAnyGlobalRole.mockResolvedValue(false);

      await expect(
        service.validatePeriodOpen(1, 2026, 2, 'user-123', 'Nota válida'),
      ).rejects.toMatchObject({ code: ErrorCode.FINANCE_PERIOD_CLOSED });
    });

    it('allows a closed month for an admin with a valid note and returns it trimmed', async () => {
      mockPrismaService.financePeriodClosing.findUnique.mockResolvedValue(
        closing,
      );
      mockAuthorizationContextService.hasAnyGlobalRole.mockResolvedValue(true);

      await expect(
        service.validatePeriodOpen(
          1,
          2026,
          2,
          'admin-user-456',
          '  Ajuste autorizado  ',
        ),
      ).resolves.toEqual({
        closed: true,
        note: 'Ajuste autorizado',
        closed_at: closedAt,
      });

      expect(
        mockAuthorizationContextService.hasAnyGlobalRole,
      ).toHaveBeenCalledWith('admin-user-456', [
        'admin',
        'assistant-admin',
        'super-admin',
      ]);
    });

    it.each([
      ['missing', undefined],
      ['null', null],
      ['blank', '     '],
      ['too short', 'abcd'],
      ['too long', 'x'.repeat(501)],
      ['emoji counted as 1 char (4 real chars)', 'ok 👍'],
      ['501 real chars with emoji', '👍'.repeat(501)],
    ])(
      'requires a 5-500 char note in a closed month (%s)',
      async (_n, note) => {
        mockPrismaService.financePeriodClosing.findUnique.mockResolvedValue(
          closing,
        );
        mockAuthorizationContextService.hasAnyGlobalRole.mockResolvedValue(
          true,
        );

        await expect(
          service.validatePeriodOpen(1, 2026, 2, 'admin-user', note),
        ).rejects.toMatchObject({
          code: ErrorCode.FINANCE_CLOSED_PERIOD_NOTE_REQUIRED,
        });
      },
    );

    it('accepts the boundary lengths 5 and 500', async () => {
      mockPrismaService.financePeriodClosing.findUnique.mockResolvedValue(
        closing,
      );
      mockAuthorizationContextService.hasAnyGlobalRole.mockResolvedValue(true);

      await expect(
        service.validatePeriodOpen(1, 2026, 2, 'a', 'abcde'),
      ).resolves.toMatchObject({ closed: true });
      await expect(
        service.validatePeriodOpen(1, 2026, 2, 'a', 'x'.repeat(500)),
      ).resolves.toMatchObject({ closed: true });
    });

    it('measures real characters: 5 with an emoji and 500 emoji pass', async () => {
      mockPrismaService.financePeriodClosing.findUnique.mockResolvedValue(
        closing,
      );
      mockAuthorizationContextService.hasAnyGlobalRole.mockResolvedValue(true);

      await expect(
        service.validatePeriodOpen(1, 2026, 2, 'a', 'ok 👍👍'),
      ).resolves.toMatchObject({ closed: true });
      await expect(
        service.validatePeriodOpen(1, 2026, 2, 'a', '👍'.repeat(500)),
      ).resolves.toMatchObject({ closed: true });
    });
  });

  describe('lockPeriods', () => {
    it('takes one advisory lock per distinct period in ascending order', async () => {
      const tx = { $executeRaw: jest.fn().mockResolvedValue(1) };

      await service.lockPeriods(tx as never, 7, [
        { year: 2026, month: 3 },
        { year: 2025, month: 12 },
        { year: 2026, month: 3 },
        { year: 2026, month: 1 },
      ]);

      const keys = tx.$executeRaw.mock.calls.map((c) => c[1]);
      expect(keys).toEqual([
        'finance-period:7:2025:12',
        'finance-period:7:2026:1',
        'finance-period:7:2026:3',
      ]);
    });
  });

  describe('canWriteClosedPeriod', () => {
    it('asks for the admin global roles', async () => {
      mockAuthorizationContextService.hasAnyGlobalRole.mockResolvedValue(true);

      await expect(service.canWriteClosedPeriod('u1')).resolves.toBe(true);
      expect(
        mockAuthorizationContextService.hasAnyGlobalRole,
      ).toHaveBeenCalledWith('u1', ['admin', 'assistant-admin', 'super-admin']);
    });
  });

  describe('closeMonthForClub locking', () => {
    it('takes the period lock before reading the movements', async () => {
      const order: string[] = [];
      mockPrismaService.$executeRaw.mockImplementation(async () => {
        order.push('lock');
      });
      mockPrismaService.financePeriodClosing.findUnique.mockImplementation(
        async () => {
          order.push('closing-read');
          return null;
        },
      );
      mockPrismaService.club_sections.findMany.mockResolvedValue([]);
      mockPrismaService.finances.findMany.mockImplementation(async () => {
        order.push('movements-read');
        return [];
      });
      mockPrismaService.financePeriodClosing.create.mockResolvedValue({});

      await service.closeMonthForClub(4, 2026, 5);

      expect(order).toEqual(['lock', 'closing-read', 'movements-read']);
      expect(mockPrismaService.$executeRaw.mock.calls[0][1]).toBe(
        'finance-period:4:2026:5',
      );
    });
  });

  describe('getClosedPeriodKeys', () => {
    const closedAt = new Date('2026-03-01T06:00:00.000Z');

    it('returns the closed months of the club in one query', async () => {
      mockPrismaService.financePeriodClosing.findMany.mockResolvedValue([
        { year: 2026, month: 2, closed_at: closedAt },
      ]);

      const keys = await service.getClosedPeriodKeys(1, [
        { year: 2026, month: 2 },
        { year: 2026, month: 2 },
        { year: 2026, month: 3 },
      ]);

      expect(keys).toEqual(new Set(['2026-2']));
      expect(
        mockPrismaService.financePeriodClosing.findMany,
      ).toHaveBeenCalledTimes(1);
      expect(
        mockPrismaService.financePeriodClosing.findMany,
      ).toHaveBeenCalledWith({
        where: {
          club_id: 1,
          OR: [
            { year: 2026, month: 2 },
            { year: 2026, month: 3 },
          ],
        },
        select: { year: true, month: true, closed_at: true },
      });
    });

    it('getClosedPeriods maps each closed month to its closing date', async () => {
      mockPrismaService.financePeriodClosing.findMany.mockResolvedValue([
        { year: 2026, month: 2, closed_at: closedAt },
      ]);

      const closed = await service.getClosedPeriods(1, [
        { year: 2026, month: 2 },
        { year: 2026, month: 3 },
      ]);

      expect(closed).toEqual(new Map([['2026-2', closedAt]]));
    });

    it('skips the query when there is nothing to check', async () => {
      await expect(service.getClosedPeriodKeys(1, [])).resolves.toEqual(
        new Set(),
      );
      expect(
        mockPrismaService.financePeriodClosing.findMany,
      ).not.toHaveBeenCalled();
    });
  });

  describe('handleMonthlyClosing', () => {
    beforeEach(() => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-04-01T12:00:00'));
      jest.spyOn(service, 'closeMonthForClub').mockResolvedValue(null);
      mockEcclesiasticalYears.findYearClosingInMonth.mockResolvedValue(null);
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    it('should process all active clubs for the previous month', async () => {
      mockPrismaService.clubs.findMany
        .mockResolvedValueOnce([
          { club_id: 1, name: 'Club Alpha' },
          { club_id: 2, name: 'Club Beta' },
        ])
        .mockResolvedValueOnce([]);

      jest
        .spyOn(service, 'closeMonthForClub')
        .mockResolvedValueOnce({ finance_period_closing_id: 1 } as any)
        .mockResolvedValueOnce({ finance_period_closing_id: 2 } as any);

      await service.handleMonthlyClosing();

      expect(service.closeMonthForClub).toHaveBeenCalledWith(1, 2026, 3);
      expect(service.closeMonthForClub).toHaveBeenCalledWith(2, 2026, 3);
    });

    it('reads the previous month in the ecclesiastical-year zone: 00:00Z on Sep 1 is still Aug 31 in Mexico', async () => {
      jest.setSystemTime(new Date('2026-09-01T00:00:00.000Z'));
      mockPrismaService.clubs.findMany
        .mockResolvedValueOnce([{ club_id: 1, name: 'ACV' }])
        .mockResolvedValueOnce([]);

      await service.handleMonthlyClosing();

      expect(service.closeMonthForClub).toHaveBeenCalledWith(1, 2026, 7);
    });

    it('closes August at 00:00 of Sep 1 in Mexico (06:00Z)', async () => {
      jest.setSystemTime(new Date('2026-09-01T06:00:00.000Z'));
      mockPrismaService.clubs.findMany
        .mockResolvedValueOnce([{ club_id: 1, name: 'ACV' }])
        .mockResolvedValueOnce([]);

      await service.handleMonthlyClosing();

      expect(
        mockEcclesiasticalYears.findYearClosingInMonth,
      ).toHaveBeenCalledWith(2026, 8);
      expect(service.closeMonthForClub).toHaveBeenCalledWith(1, 2026, 8);
    });

    it('leaves the closing month of an ecclesiastical year to the year-end closing', async () => {
      jest.setSystemTime(new Date('2027-01-01T06:00:00.000Z'));
      mockEcclesiasticalYears.findYearClosingInMonth.mockResolvedValue({
        year_id: 1,
        end_date: new Date('2026-12-31T00:00:00.000Z'),
      });

      await service.handleMonthlyClosing();

      expect(
        mockEcclesiasticalYears.findYearClosingInMonth,
      ).toHaveBeenCalledWith(2026, 12);
      expect(mockPrismaService.clubs.findMany).not.toHaveBeenCalled();
      expect(service.closeMonthForClub).not.toHaveBeenCalled();
    });

    it('should isolate errors per club and continue processing', async () => {
      mockPrismaService.clubs.findMany
        .mockResolvedValueOnce([
          { club_id: 1, name: 'Club Alpha' },
          { club_id: 2, name: 'Club Beta' },
          { club_id: 3, name: 'Club Gamma' },
        ])
        .mockResolvedValueOnce([]);

      jest
        .spyOn(service, 'closeMonthForClub')
        .mockResolvedValueOnce({ finance_period_closing_id: 1 } as any)
        .mockRejectedValueOnce(new Error('DB connection lost'))
        .mockResolvedValueOnce({ finance_period_closing_id: 3 } as any);

      await expect(service.handleMonthlyClosing()).resolves.not.toThrow();
      expect(service.closeMonthForClub).toHaveBeenCalledTimes(3);
    });
  });

  describe('rebuildCompletedClosings', () => {
    it('rebuilds each completed UTC month with the intended closing timestamp', async () => {
      mockPrismaService.ecclesiastical_years.findFirst.mockResolvedValue({
        start_date: new Date('2026-01-01T00:00:00.000Z'),
      });
      mockPrismaService.clubs.findMany.mockImplementation(
        async ({ skip }: { skip: number }) => {
          if (skip === 0) return [{ club_id: 1, name: 'ACV' }];
          return [];
        },
      );
      jest.spyOn(service, 'closeMonthForClub').mockResolvedValue({
        finance_period_closing_id: 1,
      });

      const result = await service.rebuildCompletedClosings(
        new Date('2026-09-19T21:00:00.000Z'),
      );

      expect(result).toEqual({
        months: 8,
        itemsProcessed: 8,
        rebuilt: 8,
      });
      expect(service.closeMonthForClub).toHaveBeenCalledTimes(8);
      expect(service.closeMonthForClub).toHaveBeenCalledWith(1, 2026, 8, null, {
        replace: true,
        closedAt: utcMonthClosedAt(2026, 8),
      });
    });
  });
});
