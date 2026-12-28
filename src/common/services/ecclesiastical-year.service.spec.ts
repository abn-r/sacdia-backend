import { Test, TestingModule } from '@nestjs/testing';
import {
  CURRENT_YEAR_CACHE_TTL_MS,
  EcclesiasticalYearService,
  ecclesiasticalYearName,
} from './ecclesiastical-year.service';
import { PrismaService } from '../../prisma/prisma.service';
import { ZonedBusinessTimeService } from '../clock/zoned-business-time.service';
import { ErrorCode } from '../errors/error-codes';
import { CLOCK } from '../clock/clock';

describe('EcclesiasticalYearService', () => {
  let service: EcclesiasticalYearService;
  let prisma: {
    ecclesiastical_years: { findMany: jest.Mock; findFirst: jest.Mock };
  };
  let zonedTime: { businessDate: jest.Mock };
  let mockClock: { now: jest.Mock };

  beforeEach(async () => {
    prisma = {
      ecclesiastical_years: { findMany: jest.fn(), findFirst: jest.fn() },
    };
    zonedTime = { businessDate: jest.fn() };
    mockClock = {
      now: jest.fn().mockReturnValue(new Date('2026-09-08T12:00:00.000Z')),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        EcclesiasticalYearService,
        { provide: PrismaService, useValue: prisma },
        { provide: ZonedBusinessTimeService, useValue: zonedTime },
        { provide: CLOCK, useValue: mockClock },
      ],
    }).compile();

    service = module.get<EcclesiasticalYearService>(EcclesiasticalYearService);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  describe('getNextYear', () => {
    const current = {
      year_id: 2026,
      start_date: new Date('2026-01-01'),
      end_date: new Date('2026-12-31'),
      active: true,
      modified_at: null,
    };

    it('returns the year with the earliest start strictly after current.end_date', async () => {
      const next = { ...current, year_id: 2027 };
      prisma.ecclesiastical_years.findFirst.mockResolvedValue(next);

      await expect(service.getNextYear(current)).resolves.toBe(next);
      expect(prisma.ecclesiastical_years.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { start_date: { gt: current.end_date } },
          orderBy: { start_date: 'asc' },
        }),
      );
    });

    it('throws CLUB_DIRECTOR_PLAN_YEAR_INVALID when there is no later year', async () => {
      prisma.ecclesiastical_years.findFirst.mockResolvedValue(null);

      await expect(service.getNextYear(current)).rejects.toMatchObject({
        code: ErrorCode.CLUB_DIRECTOR_PLAN_YEAR_INVALID,
      });
    });
  });

  it('returns the current ecclesiastical year when date is within range', async () => {
    const now = new Date('2026-04-15T12:00:00.000Z');
    zonedTime.businessDate.mockReturnValue('2026-04-15');
    prisma.ecclesiastical_years.findMany.mockResolvedValue([
      {
        year_id: 5,
        start_date: new Date('2026-01-01T00:00:00.000Z'),
        end_date: new Date('2026-12-31T00:00:00.000Z'),
        active: true,
        modified_at: new Date('2026-01-01T00:00:00.000Z'),
      },
    ]);

    const result = await service.getCurrentYear(now);

    expect(result.year_id).toBe(5);
    expect(zonedTime.businessDate).toHaveBeenCalledWith(
      now,
      'America/Mexico_City',
    );
    expect(prisma.ecclesiastical_years.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          start_date: { lte: new Date('2026-04-15') },
          end_date: { gte: new Date('2026-04-15') },
        }),
      }),
    );
  });

  it('A08/R08: uses America/Mexico_City so UTC midnight is still the previous local date', async () => {
    const nowJustAfterMidnightUtc = new Date('2026-01-01T05:30:00.000Z');
    zonedTime.businessDate.mockReturnValue('2025-12-31');
    prisma.ecclesiastical_years.findMany.mockResolvedValue([]);

    await expect(
      service.getCurrentYear(nowJustAfterMidnightUtc),
    ).rejects.toMatchObject({ code: ErrorCode.CLASS_ACTIVE_YEAR_NOT_FOUND });

    expect(zonedTime.businessDate).toHaveBeenCalledWith(
      nowJustAfterMidnightUtc,
      'America/Mexico_City',
    );
    expect(prisma.ecclesiastical_years.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          start_date: { lte: new Date('2025-12-31') },
          end_date: { gte: new Date('2025-12-31') },
        }),
      }),
    );
  });

  it('A09: throws CLASS_ACTIVE_YEAR_NOT_FOUND when no row covers the current date', async () => {
    zonedTime.businessDate.mockReturnValue('2026-07-01');
    prisma.ecclesiastical_years.findMany.mockResolvedValue([]);

    await expect(service.getCurrentYear()).rejects.toMatchObject({
      code: ErrorCode.CLASS_ACTIVE_YEAR_NOT_FOUND,
    });
  });

  it('uses clock.now() as the default instant when no argument is provided', async () => {
    const fixedNow = new Date('2026-09-08T12:00:00.000Z');
    mockClock.now.mockReturnValue(fixedNow);
    zonedTime.businessDate.mockReturnValue('2026-09-08');
    prisma.ecclesiastical_years.findMany.mockResolvedValue([]);

    await expect(service.getCurrentYear()).rejects.toMatchObject({
      code: ErrorCode.CLASS_ACTIVE_YEAR_NOT_FOUND,
    });

    expect(mockClock.now).toHaveBeenCalledTimes(1);
    const called = zonedTime.businessDate.mock.calls[0][0] as Date;
    expect(called).toBe(fixedNow);
  });

  it('R08: a year that starts in September is current when the local date is in range', async () => {
    const now = new Date('2025-09-15T18:00:00.000Z');
    zonedTime.businessDate.mockReturnValue('2025-09-15');
    prisma.ecclesiastical_years.findMany.mockResolvedValue([
      {
        year_id: 2025,
        start_date: new Date('2025-09-01T00:00:00.000Z'),
        end_date: new Date('2026-08-31T00:00:00.000Z'),
        active: false,
        modified_at: new Date('2025-08-01T00:00:00.000Z'),
      },
    ]);

    const result = await service.getCurrentYear(now);
    expect(result.year_id).toBe(2025);
    expect(prisma.ecclesiastical_years.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.not.objectContaining({ active: true }),
      }),
    );
  });

  it('A09: overlapping covering years throw ECCLESIASTICAL_YEAR_AMBIGUOUS', async () => {
    zonedTime.businessDate.mockReturnValue('2026-06-01');
    prisma.ecclesiastical_years.findMany.mockResolvedValue([
      {
        year_id: 2026,
        start_date: new Date('2026-01-01T00:00:00.000Z'),
        end_date: new Date('2026-12-31T00:00:00.000Z'),
        active: true,
        modified_at: null,
      },
      {
        year_id: 99,
        start_date: new Date('2026-06-01T00:00:00.000Z'),
        end_date: new Date('2026-12-31T00:00:00.000Z'),
        active: true,
        modified_at: null,
      },
    ]);

    await expect(service.getCurrentYear()).rejects.toMatchObject({
      code: ErrorCode.ECCLESIASTICAL_YEAR_AMBIGUOUS,
    });
  });

  describe('findCurrentYear', () => {
    const year = (id: number, start: string) => ({
      year_id: id,
      start_date: new Date(start),
      end_date: new Date('2026-12-31'),
      active: true,
      modified_at: null,
    });

    beforeEach(() => zonedTime.businessDate.mockReturnValue('2026-09-08'));

    it('returns the memoized current year', async () => {
      const current = year(9, '2026-01-01');
      prisma.ecclesiastical_years.findMany.mockResolvedValue([current]);

      await service.getCurrentYear();
      await expect(service.findCurrentYear()).resolves.toBe(current);
      expect(prisma.ecclesiastical_years.findMany).toHaveBeenCalledTimes(1);
    });

    it('is null when no year covers the date', async () => {
      prisma.ecclesiastical_years.findMany.mockResolvedValue([]);
      await expect(service.findCurrentYear()).resolves.toBeNull();
    });

    it('takes the year that starts last when two cover the date', async () => {
      const later = year(10, '2026-06-01');
      prisma.ecclesiastical_years.findMany.mockResolvedValue([
        year(9, '2026-01-01'),
        later,
      ]);
      prisma.ecclesiastical_years.findFirst.mockResolvedValue(later);

      await expect(service.findCurrentYear()).resolves.toBe(later);
      expect(prisma.ecclesiastical_years.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({ orderBy: { start_date: 'desc' } }),
      );
    });

    it('does not hide a database failure', async () => {
      prisma.ecclesiastical_years.findMany.mockRejectedValue(new Error('db'));
      await expect(service.findCurrentYear()).rejects.toThrow('db');
    });
  });

  describe('current year memo', () => {
    const year = {
      year_id: 5,
      start_date: new Date('2026-01-01T00:00:00.000Z'),
      end_date: new Date('2026-12-31T00:00:00.000Z'),
      active: true,
      modified_at: null,
    };

    afterEach(() => {
      jest.restoreAllMocks();
    });

    it('reuses the resolved year for the same business date', async () => {
      zonedTime.businessDate.mockReturnValue('2026-04-15');
      prisma.ecclesiastical_years.findMany.mockResolvedValue([year]);

      const [a, b] = await Promise.all([
        service.getCurrentYear(),
        service.getCurrentYear(),
      ]);
      const c = await service.getCurrentYear();

      expect(a).toBe(year);
      expect(b).toBe(year);
      expect(c).toBe(year);
      expect(prisma.ecclesiastical_years.findMany).toHaveBeenCalledTimes(1);
    });

    it('re-queries when the business date changes', async () => {
      prisma.ecclesiastical_years.findMany.mockResolvedValue([year]);
      zonedTime.businessDate.mockReturnValueOnce('2026-04-15');
      await service.getCurrentYear();
      zonedTime.businessDate.mockReturnValueOnce('2026-04-16');
      await service.getCurrentYear();

      expect(prisma.ecclesiastical_years.findMany).toHaveBeenCalledTimes(2);
    });

    it('re-queries after the TTL expires', async () => {
      const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(1_000_000);
      zonedTime.businessDate.mockReturnValue('2026-04-15');
      prisma.ecclesiastical_years.findMany.mockResolvedValue([year]);

      await service.getCurrentYear();
      nowSpy.mockReturnValue(1_000_000 + CURRENT_YEAR_CACHE_TTL_MS - 1);
      await service.getCurrentYear();
      expect(prisma.ecclesiastical_years.findMany).toHaveBeenCalledTimes(1);

      nowSpy.mockReturnValue(1_000_000 + CURRENT_YEAR_CACHE_TTL_MS);
      await service.getCurrentYear();
      expect(prisma.ecclesiastical_years.findMany).toHaveBeenCalledTimes(2);
    });

    it('does not memoize failures', async () => {
      zonedTime.businessDate.mockReturnValue('2026-04-15');
      prisma.ecclesiastical_years.findMany
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([year]);

      await expect(service.getCurrentYear()).rejects.toMatchObject({
        code: ErrorCode.CLASS_ACTIVE_YEAR_NOT_FOUND,
      });
      await expect(service.getCurrentYear()).resolves.toBe(year);
      expect(prisma.ecclesiastical_years.findMany).toHaveBeenCalledTimes(2);
    });

    it('re-queries after invalidateCurrentYearCache()', async () => {
      zonedTime.businessDate.mockReturnValue('2026-04-15');
      prisma.ecclesiastical_years.findMany.mockResolvedValue([year]);

      await service.getCurrentYear();
      service.invalidateCurrentYearCache();
      await service.getCurrentYear();

      expect(prisma.ecclesiastical_years.findMany).toHaveBeenCalledTimes(2);
    });
  });
});

describe('ecclesiasticalYearName', () => {
  it('labels a calendar year with its single year', () => {
    expect(
      ecclesiasticalYearName({
        start_date: new Date('2026-01-01'),
        end_date: new Date('2026-12-31'),
      }),
    ).toBe('2026');
  });

  it('labels a year spanning two calendar years as a range', () => {
    expect(
      ecclesiasticalYearName({
        start_date: new Date('2025-09-01'),
        end_date: new Date('2026-08-31'),
      }),
    ).toBe('2025-2026');
  });

  it('falls back to the start year when end_date is missing', () => {
    expect(ecclesiasticalYearName({ start_date: new Date('2026-01-01') })).toBe(
      '2026',
    );
  });
});
