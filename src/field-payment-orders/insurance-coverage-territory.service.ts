import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  AppForbiddenException,
  AppNotFoundException,
} from '../common/errors/app.exception';
import { ErrorCode } from '../common/errors/error-codes';
import { localFieldsWhereForActor } from '../common/authorization/actor-territory-scope';
import {
  accentInsensitiveMatchSql,
  searchTokens,
} from '../common/search/accent-insensitive';
import { PrismaService } from '../prisma/prisma.service';
import type {
  InsuranceCoverageCounts,
  InsuranceCoveragePersonHit,
  InsuranceCoverageResponse,
  InsuranceCoverageYear,
} from './dto/insurance-coverage.dto';
import {
  type InsuranceCoverageScope,
  resolveInsuranceCoverageScope,
} from './insurance-coverage-scope';
import {
  type CoverageDb,
  type EcclesiasticalYearInfo,
  type FreeCoverage,
  type OverviewPerson,
  InsuranceCoverageService,
  countStatuses,
  emptyStatusCounts,
  formatUserName,
  yearLabel,
} from './insurance-coverage.service';
import type { OrderActor } from './order-actor';
import type { InsuranceConfigViewer } from '../insurance/insurance-config-scope';

const SEARCH_LIMIT = 20;
const USER_NAME_SELECT = {
  name: true,
  paternal_last_name: true,
  maternal_last_name: true,
} as const;

const isoDate = (value: Date) => value.toISOString().slice(0, 10);

const emptyCounts = (): InsuranceCoverageCounts => ({
  ...emptyStatusCounts(),
  free: 0,
});

function addCounts(
  target: InsuranceCoverageCounts,
  source: InsuranceCoverageCounts,
): void {
  target.total += source.total;
  target.covered += source.covered;
  target.uninsured += source.uninsured;
  target.in_order += source.in_order;
  target.in_review += source.in_review;
  target.proof_rejected += source.proof_rejected;
  target.free += source.free;
}

function yearView(year: EcclesiasticalYearInfo): InsuranceCoverageYear {
  return {
    ecclesiastical_year_id: year.year_id,
    label: yearLabel(year.start_date, year.end_date),
    start_date: isoDate(year.start_date),
    end_date: isoDate(year.end_date),
  };
}

type CycleRow = {
  insurance_cycle_config_id: number;
  local_field_id: number;
  club_type_id: number;
  unit_cost: Prisma.Decimal | number | string;
  purchase_deadline: Date;
};

/**
 * Read models of the insurance panel: coverage per club and per Local Field of
 * the actor's territory, one club in detail and the person search. Every
 * person status comes from `InsuranceCoverageService.classifySections` (the
 * classifier of the section overview), so the views cannot disagree.
 */
@Injectable()
export class InsuranceCoverageTerritoryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly coverage: InsuranceCoverageService,
  ) {}

  // ── B1: territory aggregate ───────────────────────────────────────────────

  async getCoverage(
    actor: OrderActor,
    configViewer: InsuranceConfigViewer,
    requestedLocalFieldId?: number,
  ): Promise<InsuranceCoverageResponse> {
    const scope = resolveInsuranceCoverageScope(actor);
    const db: CoverageDb = this.prisma;
    const now = new Date();
    const [year, fields] = await Promise.all([
      this.coverage.getCurrentYear(db, now),
      this.territoryLocalFields(scope, requestedLocalFieldId),
    ]);
    const fieldIds = fields.map((field) => field.local_field_id);

    const viewer = {
      scope: scope.viewer,
      can_configure: configViewer.can_configure,
      config_local_field_id: configViewer.config_local_field_id,
      can_choose_config_field: configViewer.can_choose_config_field,
    };

    const clubs = fieldIds.length
      ? await db.clubs.findMany({
          where: {
            active: true,
            local_field_id: { in: fieldIds },
            club_sections: { some: { active: true } },
          },
          orderBy: { name: 'asc' },
          select: {
            club_id: true,
            name: true,
            local_field_id: true,
            churches: { select: { name: true } },
            club_sections: {
              where: { active: true },
              orderBy: { club_section_id: 'asc' },
              select: {
                club_section_id: true,
                club_type_id: true,
                club_types: { select: { name: true } },
              },
            },
          },
        })
      : [];

    const sectionClubs = new Map<number, number>();
    for (const club of clubs) {
      for (const section of club.club_sections) {
        sectionClubs.set(section.club_section_id, club.club_id);
      }
    }

    const [cycles, configs, classified, free] = await Promise.all([
      year && fieldIds.length
        ? this.findCycles(db, year.year_id, fieldIds, true)
        : Promise.resolve([] as CycleRow[]),
      fieldIds.length
        ? db.field_payment_order_configs.findMany({
            where: { local_field_id: { in: fieldIds }, active: true },
            select: { local_field_id: true },
          })
        : Promise.resolve([]),
      year && sectionClubs.size
        ? this.coverage.classifySections(db, [...sectionClubs.keys()], year, {
            now,
            detailed: false,
          })
        : Promise.resolve(new Map<number, OverviewPerson[]>()),
      year && sectionClubs.size
        ? this.coverage.getFreeCoveragesForSections(db, year, sectionClubs, {
            detailed: false,
          })
        : Promise.resolve(
            [] as Array<FreeCoverage & { club_section_id: number }>,
          ),
    ]);

    const lockedFieldIds = year
      ? await this.lockedLocalFieldIds(db, year.year_id, fieldIds)
      : new Set<number>();

    // First active cycle by id per (Local Field, club type), as getOverview.
    const cycleByFieldType = new Map<string, CycleRow>();
    for (const cycle of cycles) {
      const key = `${cycle.local_field_id}:${cycle.club_type_id}`;
      if (!cycleByFieldType.has(key)) {
        cycleByFieldType.set(key, cycle);
      }
    }
    const freeBySection = new Map<number, number>();
    for (const item of free) {
      freeBySection.set(
        item.club_section_id,
        (freeBySection.get(item.club_section_id) ?? 0) + 1,
      );
    }
    const instructionFields = new Set(configs.map((c) => c.local_field_id));

    const totals = emptyCounts();
    const clubViews: InsuranceCoverageResponse['clubs'] = [];
    const fieldCounts = new Map<number, InsuranceCoverageCounts>(
      fieldIds.map((id) => [id, emptyCounts()]),
    );
    const fieldClubs = new Map<number, number>();
    const fieldTypes = new Map<
      number,
      Map<number, { name: string; clubs: Set<number> }>
    >(fieldIds.map((id) => [id, new Map()]));

    for (const club of clubs) {
      const counts = emptyCounts();
      for (const section of club.club_sections) {
        const people = classified.get(section.club_section_id) ?? [];
        const sectionCounts: InsuranceCoverageCounts = {
          ...countStatuses(people),
          free: freeBySection.get(section.club_section_id) ?? 0,
        };
        addCounts(counts, sectionCounts);

        const types = fieldTypes.get(club.local_field_id);
        const type = types?.get(section.club_type_id) ?? {
          name: section.club_types?.name ?? '',
          clubs: new Set<number>(),
        };
        type.clubs.add(club.club_id);
        types?.set(section.club_type_id, type);
      }
      addCounts(totals, counts);
      const fieldTotal = fieldCounts.get(club.local_field_id);
      if (fieldTotal) {
        addCounts(fieldTotal, counts);
      }
      fieldClubs.set(
        club.local_field_id,
        (fieldClubs.get(club.local_field_id) ?? 0) + 1,
      );
      clubViews.push({
        club_id: club.club_id,
        name: club.name,
        church_name: club.churches?.name ?? null,
        local_field_id: club.local_field_id,
        sections: club.club_sections.map((section) => ({
          club_section_id: section.club_section_id,
          club_type_id: section.club_type_id,
          club_type_name: section.club_types?.name ?? '',
          has_price: cycleByFieldType.has(
            `${club.local_field_id}:${section.club_type_id}`,
          ),
        })),
        counts,
      });
    }

    const fieldViews: InsuranceCoverageResponse['local_fields'] = fields.map(
      (field) => {
        const id = field.local_field_id;
        const fieldCycles = cycles.filter(
          (cycle) => cycle.local_field_id === id,
        );
        const earliest = fieldCycles
          .map((cycle) => cycle.purchase_deadline)
          .sort((a, b) => a.getTime() - b.getTime())[0];
        const prices = [...(fieldTypes.get(id)?.entries() ?? [])]
          .sort(([a], [b]) => a - b)
          .map(([clubTypeId, type]) => {
            const cycle = cycleByFieldType.get(`${id}:${clubTypeId}`);
            return {
              club_type_id: clubTypeId,
              club_type_name: type.name,
              clubs_count: type.clubs.size,
              insurance_cycle_config_id:
                cycle?.insurance_cycle_config_id ?? null,
              unit_cost: cycle ? Number(cycle.unit_cost).toFixed(2) : null,
            };
          });
        return {
          local_field_id: id,
          name: field.name,
          clubs_count: fieldClubs.get(id) ?? 0,
          counts: fieldCounts.get(id) ?? emptyCounts(),
          prices: year ? prices : [],
          purchase_deadline: earliest ? isoDate(earliest) : null,
          deadline_locked: lockedFieldIds.has(id),
          has_payment_instructions: instructionFields.has(id),
        };
      },
    );

    return {
      viewer,
      year: year ? yearView(year) : null,
      totals,
      local_fields: fieldViews,
      clubs: clubViews,
    };
  }

  /** Active Local Fields of the territory (an inactive one counts as outside), narrowed to `requested` when given. */
  private async territoryLocalFields(
    scope: InsuranceCoverageScope,
    requested?: number,
  ) {
    const fields = await this.prisma.local_fields.findMany({
      where: {
        ...localFieldsWhereForActor(scope.territory),
        active: true,
        ...(requested !== undefined ? { local_field_id: requested } : {}),
      },
      orderBy: { name: 'asc' },
      select: { local_field_id: true, name: true },
    });
    if (requested !== undefined && fields.length === 0) {
      throw new AppForbiddenException(
        ErrorCode.INSURANCE_COVERAGE_SCOPE_FORBIDDEN,
      );
    }
    return fields;
  }

  /** Active cycles of the year, first by id (the one `getOverview` uses). */
  private async findCycles(
    db: CoverageDb,
    yearId: number,
    fieldIds: number[],
    activeOnly: boolean,
  ): Promise<CycleRow[]> {
    return db.insurance_cycle_configs.findMany({
      where: {
        ecclesiastical_year_id: yearId,
        local_field_id: { in: fieldIds },
        ...(activeOnly ? { active: true, product: { active: true } } : {}),
      },
      orderBy: { insurance_cycle_config_id: 'asc' },
      select: {
        insurance_cycle_config_id: true,
        local_field_id: true,
        club_type_id: true,
        unit_cost: true,
        purchase_deadline: true,
      },
    });
  }

  /** Local Fields with a CONFIRMED purchase on any cycle of the year. */
  private async lockedLocalFieldIds(
    db: CoverageDb,
    yearId: number,
    fieldIds: number[],
  ): Promise<Set<number>> {
    if (fieldIds.length === 0) {
      return new Set();
    }
    const rows = await db.insurance_purchases.findMany({
      where: {
        status: 'CONFIRMED',
        cycle_config: {
          ecclesiastical_year_id: yearId,
          local_field_id: { in: fieldIds },
        },
      },
      distinct: ['insurance_cycle_config_id'],
      select: { cycle_config: { select: { local_field_id: true } } },
    });
    return new Set(rows.map((row) => row.cycle_config.local_field_id));
  }

  // ── B2: one club ──────────────────────────────────────────────────────────

  async getClubOverview(actor: OrderActor, clubId: number) {
    // Same territory gate as B1 / B3: club roles ('open') never get here.
    const scope = resolveInsuranceCoverageScope(actor);
    const db: CoverageDb = this.prisma;
    const now = new Date();
    const [year, club] = await Promise.all([
      this.coverage.getCurrentYear(db, now),
      db.clubs.findUnique({
        where: { club_id: clubId },
        select: {
          club_id: true,
          name: true,
          local_field_id: true,
          churches: { select: { name: true } },
          local_fields: { select: { local_field_id: true, name: true } },
          club_sections: {
            where: { active: true },
            orderBy: { club_section_id: 'asc' },
            select: {
              club_section_id: true,
              club_type_id: true,
              club_types: { select: { name: true } },
            },
          },
        },
      }),
    ]);
    if (!club) {
      throw new AppNotFoundException(ErrorCode.CLUB_NOT_FOUND);
    }
    // The club's Local Field must be an active one inside the resolved
    // territory (the policy alone would let a reviewer open another field).
    const inTerritory = await db.local_fields.findFirst({
      where: {
        AND: [
          localFieldsWhereForActor(scope.territory),
          { local_field_id: club.local_field_id, active: true },
        ],
      },
      select: { local_field_id: true },
    });
    if (!inTerritory) {
      throw new AppForbiddenException(
        ErrorCode.INSURANCE_COVERAGE_SCOPE_FORBIDDEN,
      );
    }

    const sections = club.club_sections;
    const sectionClubs = new Map(
      sections.map((section) => [section.club_section_id, club.club_id]),
    );
    const sectionIds = [...sectionClubs.keys()];

    const [cycles, classified, free, reassignments] = year
      ? await Promise.all([
          this.findCycles(db, year.year_id, [club.local_field_id], true),
          this.coverage.classifySections(db, sectionIds, year, {
            now,
            detailed: true,
          }),
          this.coverage.getFreeCoveragesForSections(db, year, sectionClubs, {
            detailed: true,
          }),
          this.executedReassignments(db, year, sectionIds, sections),
        ])
      : [
          [] as CycleRow[],
          new Map<number, OverviewPerson[]>(),
          [] as Array<FreeCoverage & { club_section_id: number }>,
          [],
        ];

    const typeName = new Map(
      sections.map((section) => [
        section.club_section_id,
        section.club_types?.name ?? '',
      ]),
    );
    const freeBySection = new Map<number, number>();
    for (const item of free) {
      freeBySection.set(
        item.club_section_id,
        (freeBySection.get(item.club_section_id) ?? 0) + 1,
      );
    }
    const cycleByType = new Map<number, CycleRow>();
    for (const cycle of cycles) {
      if (!cycleByType.has(cycle.club_type_id)) {
        cycleByType.set(cycle.club_type_id, cycle);
      }
    }

    const counts = emptyCounts();
    const sectionViews = sections.map((section) => {
      const people = classified.get(section.club_section_id) ?? [];
      const sectionCounts: InsuranceCoverageCounts = {
        ...countStatuses(people),
        free: freeBySection.get(section.club_section_id) ?? 0,
      };
      addCounts(counts, sectionCounts);
      const cycle = cycleByType.get(section.club_type_id);
      return {
        club_section_id: section.club_section_id,
        club_type_id: section.club_type_id,
        club_type_name: section.club_types?.name ?? '',
        cycle: cycle
          ? {
              insurance_cycle_config_id: cycle.insurance_cycle_config_id,
              unit_cost: Number(cycle.unit_cost).toFixed(2),
              purchase_deadline: isoDate(cycle.purchase_deadline),
              currency: 'MXN' as const,
            }
          : null,
        counts: sectionCounts,
        people,
      };
    });

    return {
      club: {
        club_id: club.club_id,
        name: club.name,
        church_name: club.churches?.name ?? null,
        local_field: {
          local_field_id: club.local_fields.local_field_id,
          name: club.local_fields.name,
        },
      },
      year: year ? yearView(year) : null,
      counts,
      sections: await Promise.all(
        sectionViews.map(async (view) => ({
          ...view,
          people: await this.coverage.signPictures(view.people),
        })),
      ),
      free_coverages: free.map((item) => ({
        insurance_assignment_id: item.insurance_assignment_id,
        club_section_id: item.club_section_id,
        club_type_name: typeName.get(item.club_section_id) ?? '',
        holder: item.holder,
        valid_until: item.valid_until,
        order_id: item.order_id,
        order_folio: item.order_folio,
        left_at: item.left_at,
      })),
      reassignments,
    };
  }

  /**
   * Executed (APPROVED) reassignments whose coverage belongs to the current
   * ecclesiastical year, newest first. The request row has no club / section /
   * year columns (nor a Prisma relation), so it is joined through
   * assignment -> slot -> `current_section_id` and the purchase cycle year.
   */
  private async executedReassignments(
    db: CoverageDb,
    year: EcclesiasticalYearInfo,
    sectionIds: number[],
    sections: Array<{
      club_section_id: number;
      club_types: { name: string } | null;
    }>,
  ) {
    if (sectionIds.length === 0) {
      return [];
    }
    const assignments = await db.insurance_assignments.findMany({
      where: {
        coverage_slot: {
          current_section_id: { in: sectionIds },
          purchase: { cycle_config: { ecclesiastical_year_id: year.year_id } },
        },
      },
      select: {
        insurance_assignment_id: true,
        coverage_slot: { select: { current_section_id: true } },
      },
    });
    if (assignments.length === 0) {
      return [];
    }
    const sectionByAssignment = new Map(
      assignments.map((row) => [
        row.insurance_assignment_id,
        row.coverage_slot.current_section_id,
      ]),
    );
    const requests = await db.insurance_reassignment_requests.findMany({
      where: {
        status: 'APPROVED',
        insurance_assignment_id: { in: [...sectionByAssignment.keys()] },
      },
      orderBy: [{ reviewed_at: 'desc' }, { created_at: 'desc' }],
    });
    if (requests.length === 0) {
      return [];
    }
    const userIds = [
      ...new Set(
        requests.flatMap((request) =>
          [
            request.from_user_id,
            request.to_user_id,
            request.reviewed_by_id,
          ].filter((id): id is string => typeof id === 'string'),
        ),
      ),
    ];
    const users = await db.users.findMany({
      where: { user_id: { in: userIds } },
      select: { user_id: true, ...USER_NAME_SELECT },
    });
    const nameById = new Map(
      users.map((user) => [user.user_id, formatUserName(user)]),
    );
    const typeName = new Map(
      sections.map((section) => [
        section.club_section_id,
        section.club_types?.name ?? '',
      ]),
    );

    return requests.map((request) => {
      const sectionId = sectionByAssignment.get(
        request.insurance_assignment_id,
      ) as number;
      const performedAt = request.reviewed_at ?? request.created_at;
      return {
        insurance_reassignment_request_id:
          request.insurance_reassignment_request_id,
        club_section_id: sectionId,
        club_type_name: typeName.get(sectionId) ?? '',
        from_user_name: nameById.get(request.from_user_id) ?? '',
        to_user_name: nameById.get(request.to_user_id) ?? '',
        reason: request.reason ?? null,
        performed_by_name: request.reviewed_by_id
          ? (nameById.get(request.reviewed_by_id) ?? null)
          : null,
        performed_at: performedAt.toISOString(),
      };
    });
  }

  // ── B3: person search ─────────────────────────────────────────────────────

  async searchPeople(
    actor: OrderActor,
    search: string,
    requestedLocalFieldId?: number,
  ): Promise<InsuranceCoveragePersonHit[]> {
    const scope = resolveInsuranceCoverageScope(actor);
    const db: CoverageDb = this.prisma;
    const now = new Date();
    const [year] = await Promise.all([
      this.coverage.getCurrentYear(db, now),
      // Validates a narrowing Local Field against the territory (403 outside).
      requestedLocalFieldId !== undefined
        ? this.territoryLocalFields(scope, requestedLocalFieldId)
        : Promise.resolve([]),
    ]);
    const tokens = searchTokens(search);
    if (!year || tokens.length === 0) {
      return [];
    }

    const territorySql = this.territorySql(scope, requestedLocalFieldId);
    const matches = await this.prisma.$queryRaw<
      Array<{ user_id: string; club_section_id: number }>
    >(
      Prisma.sql`
        SELECT hit.user_id, hit.club_section_id
        FROM (
          SELECT DISTINCT ON (u.user_id)
            u.user_id,
            cra.club_section_id,
            u.name,
            u.paternal_last_name,
            u.maternal_last_name
          FROM club_role_assignments cra
          JOIN users u ON u.user_id = cra.user_id
          JOIN club_sections cs ON cs.club_section_id = cra.club_section_id
          JOIN clubs c ON c.club_id = cs.main_club_id
          JOIN local_fields lf ON lf.local_field_id = c.local_field_id
          JOIN unions un ON un.union_id = lf.union_id
          WHERE cra.active = TRUE
            AND cra.status = 'active'
            AND cra.ecclesiastical_year_id = ${year.year_id}
            AND cs.active = TRUE
            AND c.active = TRUE
            AND lf.active = TRUE
            AND ${territorySql}
            AND ${accentInsensitiveMatchSql(
              ['u.name', 'u.paternal_last_name', 'u.maternal_last_name'],
              tokens,
            )}
          ORDER BY u.user_id, cra.club_section_id
        ) hit
        ORDER BY hit.name, hit.paternal_last_name, hit.maternal_last_name
        LIMIT ${SEARCH_LIMIT}`,
    );
    if (matches.length === 0) {
      return [];
    }

    const sectionIds = [
      ...new Set(matches.map((match) => Number(match.club_section_id))),
    ];
    const userIds = matches.map((match) => match.user_id);
    const [people, sections] = await Promise.all([
      this.coverage.getSectionsPeople(db, sectionIds, year, { userIds }),
      db.club_sections.findMany({
        where: { club_section_id: { in: sectionIds } },
        select: {
          club_section_id: true,
          club_types: { select: { name: true } },
          clubs: { select: { club_id: true, name: true } },
        },
      }),
    ]);
    const classified = await this.coverage.classifyPeople(db, people, year, {
      now,
      detailed: true,
    });
    const sectionById = new Map(
      sections.map((section) => [section.club_section_id, section]),
    );

    const hits: InsuranceCoveragePersonHit[] = [];
    for (const match of matches) {
      const sectionId = Number(match.club_section_id);
      const section = sectionById.get(sectionId);
      const person = classified
        .get(sectionId)
        ?.find((candidate) => candidate.user_id === match.user_id);
      if (!person || !section?.clubs) {
        continue;
      }
      hits.push({
        user_id: person.user_id,
        name: person.name,
        picture: person.picture,
        role_label: person.role_label,
        is_staff: person.is_staff,
        status: person.status,
        club: { club_id: section.clubs.club_id, name: section.clubs.name },
        section: {
          club_section_id: sectionId,
          club_type_name: section.club_types?.name ?? '',
        },
      });
    }
    return this.coverage.signPictures(hits);
  }

  private territorySql(
    scope: InsuranceCoverageScope,
    requestedLocalFieldId?: number,
  ): Prisma.Sql {
    const territory = scope.territory;
    const clauses: Prisma.Sql[] = [];
    if (territory.level === 'local_field') {
      clauses.push(Prisma.sql`c.local_field_id = ${territory.localFieldId}`);
    } else if (territory.level === 'union') {
      clauses.push(Prisma.sql`lf.union_id = ${territory.unionId}`);
    } else if (territory.level === 'division') {
      clauses.push(Prisma.sql`un.division_id = ${territory.divisionId}`);
    }
    if (requestedLocalFieldId !== undefined) {
      clauses.push(Prisma.sql`c.local_field_id = ${requestedLocalFieldId}`);
    }
    return clauses.length ? Prisma.join(clauses, ' AND ') : Prisma.sql`TRUE`;
  }
}
