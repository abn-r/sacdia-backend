import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  AppBadRequestException,
  AppConflictException,
  AppNotFoundException,
} from '../common/errors/app.exception';
import { ErrorCode } from '../common/errors/error-codes';
import {
  type CoverageDb,
  type EcclesiasticalYearInfo,
  InsuranceCoverageService,
  yearLabel,
} from '../field-payment-orders/insurance-coverage.service';
import { forgetReferenceData } from '../common/reference-data/reference-memory';
import { PrismaService } from '../prisma/prisma.service';
import type {
  InsuranceAnnualConfigView,
  UpsertInsuranceAnnualConfigDto,
} from './dto/insurance-annual-config.dto';
import type { InsuranceConfigActor } from './insurance-config.service';

const DEFAULT_TIMEZONE = 'America/Mexico_City';
const HIDDEN_PRODUCT_NAME = 'Seguro anual';
const HIDDEN_PRODUCT_MONTHS = 12;

const isoDate = (value: Date) => value.toISOString().slice(0, 10);

/**
 * "Seguro anual" of one Local Field: one price per club type plus one purchase
 * deadline for the current ecclesiastical year. The insurance product is an
 * implementation detail (one hidden GENERAL / FIXED_MONTHS product per Local
 * Field); products and cycles endpoints stay as they are.
 */
@Injectable()
export class InsuranceAnnualConfigService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly coverage: InsuranceCoverageService,
  ) {}

  async getConfig(localFieldId: number): Promise<InsuranceAnnualConfigView> {
    return this.read(this.prisma, localFieldId);
  }

  async upsertConfig(
    dto: UpsertInsuranceAnnualConfigDto,
    actor: InsuranceConfigActor,
  ): Promise<InsuranceAnnualConfigView> {
    try {
      await this.prisma.$transaction(async (tx) => {
        await this.write(tx, dto, actor);
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new AppConflictException(
          ErrorCode.INSURANCE_CYCLE_CONFIG_DUPLICATE,
        );
      }
      throw error;
    }
    forgetReferenceData(this.prisma, 'settings');
    return this.read(this.prisma, actor.localFieldId);
  }

  // ── Write ─────────────────────────────────────────────────────────────────

  private async write(
    tx: Prisma.TransactionClient,
    dto: UpsertInsuranceAnnualConfigDto,
    actor: InsuranceConfigActor,
  ): Promise<void> {
    const localFieldId = actor.localFieldId;
    const year = await this.coverage.getCurrentYear(tx);
    if (!year) {
      throw new AppConflictException(ErrorCode.INSURANCE_ANNUAL_CONFIG_NO_YEAR);
    }

    const deadline = this.parseDeadline(dto.purchase_deadline, year);

    const clubTypeIds = dto.prices.map((price) => price.club_type_id);
    if (clubTypeIds.length > 0) {
      const found = await tx.club_types.findMany({
        where: { club_type_id: { in: clubTypeIds } },
        select: { club_type_id: true },
      });
      if (found.length !== clubTypeIds.length) {
        throw new AppNotFoundException(ErrorCode.CLUB_TYPE_NOT_FOUND);
      }
    }

    const cycles = await tx.insurance_cycle_configs.findMany({
      where: {
        local_field_id: localFieldId,
        ecclesiastical_year_id: year.year_id,
      },
      orderBy: { insurance_cycle_config_id: 'asc' },
      select: {
        insurance_cycle_config_id: true,
        purchase_deadline: true,
        timezone: true,
      },
    });

    // Same lock as PATCH /insurance/cycles: a cycle with a CONFIRMED purchase
    // keeps its deadline. Checked before any write.
    const lockedIds = await this.confirmedCycleIds(tx, cycles);
    const deadlineIso = isoDate(deadline);
    const conflicting = cycles.some(
      (cycle) =>
        lockedIds.has(cycle.insurance_cycle_config_id) &&
        isoDate(cycle.purchase_deadline) !== deadlineIso,
    );
    if (conflicting) {
      throw new AppConflictException(ErrorCode.INSURANCE_CYCLE_DEADLINE_LOCKED);
    }

    const timezone = cycles[0]?.timezone ?? DEFAULT_TIMEZONE;
    const product = await this.ensureProduct(tx, actor);

    for (const price of dto.prices) {
      const existing = await tx.insurance_cycle_configs.findFirst({
        where: {
          insurance_product_id: product.insurance_product_id,
          local_field_id: localFieldId,
          ecclesiastical_year_id: year.year_id,
          club_type_id: price.club_type_id,
        },
        select: { insurance_cycle_config_id: true },
      });
      if (existing) {
        await tx.insurance_cycle_configs.update({
          where: {
            insurance_cycle_config_id: existing.insurance_cycle_config_id,
          },
          data: {
            unit_cost: price.unit_cost,
            purchase_deadline: deadline,
            active: true,
            modified_by_id: actor.userId,
          },
        });
      } else {
        await tx.insurance_cycle_configs.create({
          data: {
            insurance_product_id: product.insurance_product_id,
            local_field_id: localFieldId,
            ecclesiastical_year_id: year.year_id,
            club_type_id: price.club_type_id,
            unit_cost: price.unit_cost,
            purchase_deadline: deadline,
            timezone,
            active: true,
            created_by_id: actor.userId,
            modified_by_id: actor.userId,
          },
        });
      }
    }

    // One deadline for every cycle of the Local Field and year.
    await tx.insurance_cycle_configs.updateMany({
      where: {
        local_field_id: localFieldId,
        ecclesiastical_year_id: year.year_id,
        purchase_deadline: { not: deadline },
      },
      data: { purchase_deadline: deadline, modified_by_id: actor.userId },
    });
  }

  /** The Local Field's active GENERAL / FIXED_MONTHS product (lowest id), created when missing. */
  private async ensureProduct(
    tx: Prisma.TransactionClient,
    actor: InsuranceConfigActor,
  ) {
    const existing = await tx.insurance_products.findFirst({
      where: {
        local_field_id: actor.localFieldId,
        active: true,
        coverage_scope: 'GENERAL',
        validity_mode: 'FIXED_MONTHS',
      },
      orderBy: { insurance_product_id: 'asc' },
      select: { insurance_product_id: true },
    });
    if (existing) {
      return existing;
    }
    return tx.insurance_products.create({
      data: {
        local_field_id: actor.localFieldId,
        name: HIDDEN_PRODUCT_NAME,
        coverage_scope: 'GENERAL',
        validity_mode: 'FIXED_MONTHS',
        default_duration_months: HIDDEN_PRODUCT_MONTHS,
        active: true,
        created_by_id: actor.userId,
        modified_by_id: actor.userId,
      },
      select: { insurance_product_id: true },
    });
  }

  private parseDeadline(value: string, year: EcclesiasticalYearInfo): Date {
    const parsed = new Date(`${value}T00:00:00.000Z`);
    if (Number.isNaN(parsed.getTime()) || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
      throw new AppBadRequestException(
        ErrorCode.INSURANCE_CYCLE_DEADLINE_INVALID,
      );
    }
    if (
      parsed.getTime() < year.start_date.getTime() ||
      parsed.getTime() > year.end_date.getTime()
    ) {
      throw new AppBadRequestException(
        ErrorCode.INSURANCE_CYCLE_DEADLINE_OUTSIDE_YEAR,
      );
    }
    return parsed;
  }

  private async confirmedCycleIds(
    db: CoverageDb,
    cycles: Array<{ insurance_cycle_config_id: number }>,
  ): Promise<Set<number>> {
    if (cycles.length === 0) {
      return new Set();
    }
    const rows = await db.insurance_purchases.findMany({
      where: {
        status: 'CONFIRMED',
        insurance_cycle_config_id: {
          in: cycles.map((cycle) => cycle.insurance_cycle_config_id),
        },
      },
      distinct: ['insurance_cycle_config_id'],
      select: { insurance_cycle_config_id: true },
    });
    return new Set(rows.map((row) => row.insurance_cycle_config_id));
  }

  // ── Read ──────────────────────────────────────────────────────────────────

  private async read(
    db: CoverageDb,
    localFieldId: number,
  ): Promise<InsuranceAnnualConfigView> {
    const [field, year] = await Promise.all([
      db.local_fields.findUnique({
        where: { local_field_id: localFieldId },
        select: { local_field_id: true, name: true },
      }),
      this.coverage.getCurrentYear(db),
    ]);
    if (!field) {
      throw new AppNotFoundException(ErrorCode.ADMIN_LOCAL_FIELD_NOT_FOUND);
    }

    const [sections, instructions, cycles] = await Promise.all([
      db.club_sections.findMany({
        where: {
          active: true,
          clubs: { active: true, local_field_id: localFieldId },
        },
        select: {
          club_type_id: true,
          main_club_id: true,
          club_types: { select: { name: true } },
        },
      }),
      db.field_payment_order_configs.findFirst({
        where: { local_field_id: localFieldId, active: true },
        select: { field_payment_order_config_id: true },
      }),
      year
        ? db.insurance_cycle_configs.findMany({
            where: {
              local_field_id: localFieldId,
              ecclesiastical_year_id: year.year_id,
            },
            orderBy: { insurance_cycle_config_id: 'asc' },
            select: {
              insurance_cycle_config_id: true,
              club_type_id: true,
              unit_cost: true,
              purchase_deadline: true,
              timezone: true,
              active: true,
              product: { select: { active: true } },
            },
          })
        : Promise.resolve([]),
    ]);

    const activeCycles = cycles.filter(
      (cycle) => cycle.active && cycle.product.active,
    );
    const cycleByType = new Map<number, (typeof activeCycles)[number]>();
    let multipleProducts = false;
    for (const cycle of activeCycles) {
      if (cycleByType.has(cycle.club_type_id)) {
        multipleProducts = true;
      } else {
        cycleByType.set(cycle.club_type_id, cycle);
      }
    }

    const [lockedIds, paid] = await Promise.all([
      this.confirmedCycleIds(db, cycles),
      cycleByType.size
        ? db.insurance_purchases.groupBy({
            by: ['insurance_cycle_config_id'],
            where: {
              status: 'CONFIRMED',
              insurance_cycle_config_id: {
                in: [...cycleByType.values()].map(
                  (cycle) => cycle.insurance_cycle_config_id,
                ),
              },
            },
            _sum: { quantity: true },
          })
        : Promise.resolve([]),
    ]);
    const paidByCycle = new Map<number, number>();
    for (const row of paid as Array<{
      insurance_cycle_config_id: number;
      _sum: { quantity: number | null };
    }>) {
      paidByCycle.set(row.insurance_cycle_config_id, row._sum.quantity ?? 0);
    }

    const types = new Map<number, { name: string; clubs: Set<number> }>();
    for (const section of sections) {
      const entry = types.get(section.club_type_id) ?? {
        name: section.club_types?.name ?? '',
        clubs: new Set<number>(),
      };
      if (section.main_club_id !== null) {
        entry.clubs.add(section.main_club_id);
      }
      types.set(section.club_type_id, entry);
    }

    const earliest = activeCycles
      .map((cycle) => cycle.purchase_deadline)
      .sort((a, b) => a.getTime() - b.getTime())[0];

    return {
      local_field: {
        local_field_id: field.local_field_id,
        name: field.name,
      },
      year: year
        ? {
            ecclesiastical_year_id: year.year_id,
            label: yearLabel(year.start_date, year.end_date),
            start_date: isoDate(year.start_date),
            end_date: isoDate(year.end_date),
          }
        : null,
      purchase_deadline: earliest ? isoDate(earliest) : null,
      deadline_locked: cycles.some((cycle) =>
        lockedIds.has(cycle.insurance_cycle_config_id),
      ),
      timezone: cycles[0]?.timezone ?? DEFAULT_TIMEZONE,
      club_types: [...types.entries()]
        .sort(([a], [b]) => a - b)
        .map(([clubTypeId, type]) => {
          const cycle = cycleByType.get(clubTypeId);
          return {
            club_type_id: clubTypeId,
            club_type_name: type.name,
            clubs_count: type.clubs.size,
            insurance_cycle_config_id: cycle?.insurance_cycle_config_id ?? null,
            unit_cost: cycle ? Number(cycle.unit_cost).toFixed(2) : null,
            paid_people_count: cycle
              ? (paidByCycle.get(cycle.insurance_cycle_config_id) ?? 0)
              : 0,
          };
        }),
      has_payment_instructions: instructions !== null,
      multiple_products: multipleProducts,
    };
  }
}
