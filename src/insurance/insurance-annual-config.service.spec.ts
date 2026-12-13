import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { ErrorCode } from '../common/errors/error-codes';
import { UpsertInsuranceAnnualConfigDto } from './dto/insurance-annual-config.dto';
import { InsuranceAnnualConfigService } from './insurance-annual-config.service';

const YEAR = {
  year_id: 5,
  start_date: new Date('2026-01-01T00:00:00.000Z'),
  end_date: new Date('2026-12-31T00:00:00.000Z'),
};
const actor = { userId: 'user-1', localFieldId: 7 };
const d = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

describe('InsuranceAnnualConfigService', () => {
  let prisma: any;
  let coverage: any;
  let service: InsuranceAnnualConfigService;
  let cycles: any[];

  beforeEach(() => {
    cycles = [];
    prisma = {
      local_fields: {
        findUnique: jest
          .fn()
          .mockResolvedValue({ local_field_id: 7, name: 'Campo Siete' }),
      },
      club_sections: {
        findMany: jest.fn().mockResolvedValue([
          {
            club_type_id: 1,
            main_club_id: 1,
            club_types: { name: 'Aventureros' },
          },
          {
            club_type_id: 1,
            main_club_id: 2,
            club_types: { name: 'Aventureros' },
          },
          {
            club_type_id: 2,
            main_club_id: 1,
            club_types: { name: 'Conquistadores' },
          },
        ]),
      },
      field_payment_order_configs: {
        findFirst: jest
          .fn()
          .mockResolvedValue({ field_payment_order_config_id: 1 }),
      },
      club_types: {
        findMany: jest
          .fn()
          .mockImplementation(({ where }: any) =>
            Promise.resolve(
              where.club_type_id.in.map((id: number) => ({ club_type_id: id })),
            ),
          ),
      },
      insurance_cycle_configs: {
        findMany: jest.fn().mockImplementation(() => Promise.resolve(cycles)),
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({}),
        update: jest.fn().mockResolvedValue({}),
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
      insurance_products: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({ insurance_product_id: 70 }),
      },
      insurance_purchases: {
        findMany: jest.fn().mockResolvedValue([]),
        groupBy: jest.fn().mockResolvedValue([]),
      },
    };
    prisma.$transaction = jest
      .fn()
      .mockImplementation((fn: (tx: unknown) => unknown) => fn(prisma));
    coverage = { getCurrentYear: jest.fn().mockResolvedValue(YEAR) };
    service = new InsuranceAnnualConfigService(prisma, coverage);
  });

  const cycleRow = (over: Record<string, unknown> = {}) => ({
    insurance_cycle_config_id: 100,
    club_type_id: 1,
    unit_cost: 120,
    purchase_deadline: d('2026-03-31'),
    timezone: 'America/Tijuana',
    active: true,
    product: { active: true },
    ...over,
  });

  describe('GET', () => {
    it('shape: field, year, deadline, lock, timezone, club types with price and paid people, instructions', async () => {
      cycles = [
        cycleRow(),
        cycleRow({
          insurance_cycle_config_id: 101,
          club_type_id: 2,
          unit_cost: 200,
          purchase_deadline: d('2026-05-01'),
        }),
      ];
      prisma.insurance_purchases.findMany.mockResolvedValue([
        { insurance_cycle_config_id: 101 },
      ]);
      prisma.insurance_purchases.groupBy.mockResolvedValue([
        { insurance_cycle_config_id: 101, _sum: { quantity: 12 } },
      ]);

      const result = await service.getConfig(7);

      expect(result).toEqual({
        local_field: { local_field_id: 7, name: 'Campo Siete' },
        year: {
          ecclesiastical_year_id: 5,
          label: '2026',
          start_date: '2026-01-01',
          end_date: '2026-12-31',
        },
        purchase_deadline: '2026-03-31',
        deadline_locked: true,
        timezone: 'America/Tijuana',
        club_types: [
          {
            club_type_id: 1,
            club_type_name: 'Aventureros',
            clubs_count: 2,
            insurance_cycle_config_id: 100,
            unit_cost: '120.00',
            paid_people_count: 0,
          },
          {
            club_type_id: 2,
            club_type_name: 'Conquistadores',
            clubs_count: 1,
            insurance_cycle_config_id: 101,
            unit_cost: '200.00',
            paid_people_count: 12,
          },
        ],
        has_payment_instructions: true,
        multiple_products: false,
      });
    });

    it('defaults: no cycles -> null price, default timezone, not locked', async () => {
      prisma.field_payment_order_configs.findFirst.mockResolvedValue(null);
      const result = await service.getConfig(7);
      expect(result.timezone).toBe('America/Mexico_City');
      expect(result.purchase_deadline).toBeNull();
      expect(result.deadline_locked).toBe(false);
      expect(result.has_payment_instructions).toBe(false);
      expect(result.club_types[0]).toMatchObject({
        insurance_cycle_config_id: null,
        unit_cost: null,
        paid_people_count: 0,
      });
    });

    it('flags multiple_products when two active cycles share (year, club type); the first by id counts', async () => {
      cycles = [
        cycleRow({ insurance_cycle_config_id: 100, unit_cost: 120 }),
        cycleRow({ insurance_cycle_config_id: 150, unit_cost: 999 }),
        // inactive duplicates do not count
        cycleRow({
          insurance_cycle_config_id: 160,
          club_type_id: 2,
          active: false,
        }),
        cycleRow({
          insurance_cycle_config_id: 161,
          club_type_id: 2,
          product: { active: false },
        }),
      ];
      const result = await service.getConfig(7);
      expect(result.multiple_products).toBe(true);
      expect(result.club_types[0]).toMatchObject({
        insurance_cycle_config_id: 100,
        unit_cost: '120.00',
      });
      expect(result.club_types[1].insurance_cycle_config_id).toBeNull();
    });

    it('year null: no cycles queried', async () => {
      coverage.getCurrentYear.mockResolvedValue(null);
      const result = await service.getConfig(7);
      expect(result.year).toBeNull();
      expect(prisma.insurance_cycle_configs.findMany).not.toHaveBeenCalled();
    });
  });

  describe('PUT', () => {
    const body = {
      purchase_deadline: '2026-06-30',
      prices: [
        { club_type_id: 1, unit_cost: 100 },
        { club_type_id: 2, unit_cost: 150.5 },
      ],
    } as any;

    it('creates the hidden product when none exists and creates the cycles in one transaction', async () => {
      await service.upsertConfig(body, actor);

      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
      expect(prisma.insurance_products.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          local_field_id: 7,
          name: 'Seguro anual',
          coverage_scope: 'GENERAL',
          validity_mode: 'FIXED_MONTHS',
          default_duration_months: 12,
          active: true,
        }),
        select: { insurance_product_id: true },
      });
      expect(prisma.insurance_cycle_configs.create).toHaveBeenCalledTimes(2);
      expect(
        prisma.insurance_cycle_configs.create.mock.calls[0][0].data,
      ).toMatchObject({
        insurance_product_id: 70,
        local_field_id: 7,
        ecclesiastical_year_id: 5,
        club_type_id: 1,
        unit_cost: 100,
        purchase_deadline: d('2026-06-30'),
        timezone: 'America/Mexico_City',
        active: true,
      });
      expect(prisma.insurance_cycle_configs.updateMany).toHaveBeenCalledWith({
        where: {
          local_field_id: 7,
          ecclesiastical_year_id: 5,
          purchase_deadline: { not: d('2026-06-30') },
        },
        data: { purchase_deadline: d('2026-06-30'), modified_by_id: 'user-1' },
      });
    });

    it('reuses the lowest-id active GENERAL/FIXED_MONTHS product and upserts existing cycles', async () => {
      prisma.insurance_products.findFirst.mockResolvedValue({
        insurance_product_id: 55,
      });
      prisma.insurance_cycle_configs.findFirst.mockImplementation(
        ({ where }: any) =>
          Promise.resolve(
            where.club_type_id === 1
              ? { insurance_cycle_config_id: 100 }
              : null,
          ),
      );
      cycles = [cycleRow({ timezone: 'America/Tijuana' })];

      await service.upsertConfig(body, actor);

      expect(prisma.insurance_products.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            local_field_id: 7,
            active: true,
            coverage_scope: 'GENERAL',
            validity_mode: 'FIXED_MONTHS',
          },
          orderBy: { insurance_product_id: 'asc' },
        }),
      );
      expect(prisma.insurance_products.create).not.toHaveBeenCalled();
      expect(prisma.insurance_cycle_configs.update).toHaveBeenCalledWith({
        where: { insurance_cycle_config_id: 100 },
        data: expect.objectContaining({
          unit_cost: 100,
          purchase_deadline: d('2026-06-30'),
          active: true,
          modified_by_id: 'user-1',
        }),
      });
      // new cycle inherits the timezone of the existing ones
      expect(
        prisma.insurance_cycle_configs.create.mock.calls[0][0].data,
      ).toMatchObject({
        club_type_id: 2,
        insurance_product_id: 55,
        timezone: 'America/Tijuana',
      });
    });

    it('deadline locked by a confirmed purchase and different date -> 409, nothing written', async () => {
      cycles = [cycleRow({ purchase_deadline: d('2026-03-31') })];
      prisma.insurance_purchases.findMany.mockResolvedValue([
        { insurance_cycle_config_id: 100 },
      ]);

      await expect(service.upsertConfig(body, actor)).rejects.toMatchObject({
        code: ErrorCode.INSURANCE_CYCLE_DEADLINE_LOCKED,
      });
      expect(prisma.insurance_products.create).not.toHaveBeenCalled();
      expect(prisma.insurance_cycle_configs.create).not.toHaveBeenCalled();
      expect(prisma.insurance_cycle_configs.update).not.toHaveBeenCalled();
      expect(prisma.insurance_cycle_configs.updateMany).not.toHaveBeenCalled();
    });

    it('locked field accepts the same deadline (price-only change)', async () => {
      cycles = [cycleRow({ purchase_deadline: d('2026-06-30') })];
      prisma.insurance_purchases.findMany.mockResolvedValue([
        { insurance_cycle_config_id: 100 },
      ]);
      await expect(service.upsertConfig(body, actor)).resolves.toBeDefined();
      expect(prisma.insurance_cycle_configs.create).toHaveBeenCalled();
    });

    it('no current year -> 409 INSURANCE_ANNUAL_CONFIG_NO_YEAR, nothing written', async () => {
      coverage.getCurrentYear.mockResolvedValue(null);
      await expect(service.upsertConfig(body, actor)).rejects.toMatchObject({
        code: ErrorCode.INSURANCE_ANNUAL_CONFIG_NO_YEAR,
      });
      expect(prisma.insurance_products.create).not.toHaveBeenCalled();
    });

    it('deadline outside the year or malformed -> 400, unknown club type -> 404', async () => {
      await expect(
        service.upsertConfig(
          { ...body, purchase_deadline: '2027-01-01' },
          actor,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.INSURANCE_CYCLE_DEADLINE_OUTSIDE_YEAR,
      });
      await expect(
        service.upsertConfig(
          { ...body, purchase_deadline: '2026-06-30T10:00:00Z' },
          actor,
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.INSURANCE_CYCLE_DEADLINE_INVALID,
      });
      prisma.club_types.findMany.mockResolvedValue([{ club_type_id: 1 }]);
      await expect(service.upsertConfig(body, actor)).rejects.toMatchObject({
        code: ErrorCode.CLUB_TYPE_NOT_FOUND,
      });
      expect(prisma.insurance_cycle_configs.create).not.toHaveBeenCalled();
    });

    it('an empty prices list only moves the deadline', async () => {
      cycles = [cycleRow()];
      await service.upsertConfig(
        { purchase_deadline: '2026-06-30', prices: [] },
        actor,
      );
      expect(prisma.insurance_products.create).toHaveBeenCalled();
      expect(prisma.insurance_cycle_configs.create).not.toHaveBeenCalled();
      expect(prisma.insurance_cycle_configs.updateMany).toHaveBeenCalled();
    });
  });

  describe('UpsertInsuranceAnnualConfigDto', () => {
    const check = (payload: unknown) =>
      validate(plainToInstance(UpsertInsuranceAnnualConfigDto, payload));

    it('accepts a valid body', async () => {
      expect(
        await check({
          purchase_deadline: '2026-06-30',
          prices: [{ club_type_id: 1, unit_cost: 99.99 }],
        }),
      ).toHaveLength(0);
    });

    it('rejects cost < 0.01, 3 decimals, duplicated club types and a bad date', async () => {
      const prices = (list: unknown[]) => ({
        purchase_deadline: '2026-06-30',
        prices: list,
      });
      expect(
        await check(prices([{ club_type_id: 1, unit_cost: 0 }])),
      ).not.toHaveLength(0);
      expect(
        await check(prices([{ club_type_id: 1, unit_cost: 1.234 }])),
      ).not.toHaveLength(0);
      expect(
        await check(
          prices([
            { club_type_id: 1, unit_cost: 5 },
            { club_type_id: 1, unit_cost: 6 },
          ]),
        ),
      ).not.toHaveLength(0);
      expect(
        await check({ purchase_deadline: 'mañana', prices: [] }),
      ).not.toHaveLength(0);
      expect(await check({ prices: [] })).not.toHaveLength(0);
    });
  });
});
