import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  EcclesiasticalYearService,
  ecclesiasticalYearName,
  type EcclesiasticalYear,
} from '../common/services/ecclesiastical-year.service';
import {
  AppBadRequestException,
  AppNotFoundException,
} from '../common/errors/app.exception';
import { ErrorCode } from '../common/errors/error-codes';
import {
  PaginationDto,
  createPaginatedResult,
  type PaginatedResult,
} from '../common/dto/pagination.dto';
import type { ResolvedAuthorizationProfile } from '../common/services/authorization-context.service';
import {
  CAPABILITY_DEFINITIONS,
  buildCapabilityContext,
} from '../common/authorization/capabilities';
import { ActorScope } from '../common/authorization/actor-scope';
import { clubRoleReportSectionLimit } from '../common/authorization/periodic-reports-access';
import { ClubRole, GlobalRole } from '../common/authorization/roles';
import { ReportsDeliveryService } from '../reports/reports-delivery.service';
import {
  CLUB_LIST_INCLUDE,
  CLUB_LIST_SIGNAL_KEYS,
  type ClubListSignalCounts,
  type ClubListSignalFilter,
  type ClubListSignalKey,
  type ClubListSignalsMeta,
  type ClubListStep,
  type ClubSignals,
  type NextYearDirectorStatus,
  type SectionSignals,
  type SectionVacancy,
} from './club-list-signals.types';

/** Plan statuses that still hold the next year's director seat. */
const OPEN_PLAN_STATUSES = ['scheduled', 'activated', 'blocked'] as const;

const ASSIGNMENT_STATUS_ACTIVE = 'active';
const ASSIGNMENT_STATUS_INACTIVE = 'inactive';

/** What the assignments of the current year say about one section. */
export type SectionAssignmentFacts = {
  /** Distinct users with an active assignment (R5). */
  members: number;
  /** Lower-cased role names of the active assignments. */
  roles: string[];
  directorUserId: string | null;
  directorName: string;
  /** R1: people not enrolled this year (current-year base only). */
  toEnroll: number;
};

type SectionRow = {
  club_section_id: number;
  main_club_id: number | null;
  club_type_id: number | null;
  created_at: Date | null;
  clubs: { active: boolean } | null;
  club_types: { name: string } | null;
};

type ClubRow = { club_id: number; name: string };

type ClubEntry = {
  club: ClubRow;
  sections: { row: SectionRow; signals: SectionSignals }[];
  signals: ClubSignals;
  /** Per signal: how much of it the club carries (0 = not in that tab). */
  magnitude: Record<ClubListSignalKey, number>;
};

export interface ClubListSignalsParams {
  /** Clubs of the managed scope with the search/field/district/active filters. */
  where: Prisma.clubsWhereInput;
  /** Territory/coverage alone (no client filters): feeds the district options. */
  scopeWhere: Prisma.clubsWhereInput;
  /** Actor level: `covered` when the list came from the actor's coverage. */
  listScope: 'covered' | 'all';
  /**
   * Narrowing of each club's sections to those the actor covers (a
   * coordinator's sections). `null` means every section of a covered club.
   */
  sectionWhere: Prisma.club_sectionsWhereInput | null;
  resolved: ResolvedAuthorizationProfile | null;
  pagination: PaginationDto;
  signal: ClubListSignalFilter;
  now?: Date;
}

/** `reports.view_club_periodic`: independent of any data in the list. */
function canSeeClubReports(resolved: ResolvedAuthorizationProfile): boolean {
  return CAPABILITY_DEFINITIONS['reports.view_club_periodic'](
    buildCapabilityContext(resolved),
  );
}

function joinName(
  user: {
    name: string | null;
    paternal_last_name: string | null;
    maternal_last_name: string | null;
  } | null,
): string {
  return [user?.name, user?.paternal_last_name, user?.maternal_last_name]
    .filter(Boolean)
    .join(' ')
    .trim();
}

function rankOf(step: ClubListStep): number {
  const index = (CLUB_LIST_SIGNAL_KEYS as readonly string[]).indexOf(step);
  return index === -1 ? CLUB_LIST_SIGNAL_KEYS.length : index;
}

/** Signals a section carries, most urgent first. */
export function pendingSignalsOf(section: SectionSignals): ClubListSignalKey[] {
  const pending: ClubListSignalKey[] = [];
  if (section.director === null) pending.push('no_director');
  if (
    section.next_year_director.status === 'none' ||
    section.next_year_director.status === 'blocked'
  ) {
    pending.push('no_director_next_year');
  }
  if (section.to_enroll > 0) pending.push('to_enroll');
  if (section.vacancies.length > 0) pending.push('vacancies');
  if (section.report?.state === 'late') pending.push('late_report');
  return pending;
}

/**
 * The cargos a section lacks among deputy director, secretary and treasurer
 * (R3). The secretary-treasurer covers both secretary and treasurer;
 * counselors have no minimum and the director is its own signal.
 */
export function vacanciesOf(roleNames: ReadonlySet<string>): SectionVacancy[] {
  const vacancies: SectionVacancy[] = [];
  if (!roleNames.has(ClubRole.DEPUTY_DIRECTOR))
    vacancies.push('deputy_director');
  const combined = roleNames.has(ClubRole.SECRETARY_TREASURER);
  if (!combined && !roleNames.has(ClubRole.SECRETARY))
    vacancies.push(ClubRole.SECRETARY);
  if (!combined && !roleNames.has(ClubRole.TREASURER))
    vacancies.push(ClubRole.TREASURER);
  return vacancies;
}

/**
 * Signals of the managed club list (`GET /clubs?scope=managed&include=signals`).
 * Every signal is one query over all the sections in scope, never one per club
 * or per section; the counts of the tabs cover the whole scope, not the page.
 */
@Injectable()
export class ClubListSignalsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ecclesiasticalYear: EcclesiasticalYearService,
    private readonly reportsDelivery: ReportsDeliveryService,
  ) {}

  async list(
    params: ClubListSignalsParams,
  ): Promise<PaginatedResult<any> & { meta: ClubListSignalsMeta }> {
    const now = params.now ?? new Date();
    const { pagination, signal } = params;

    const [clubs, currentYear, districtRows, fieldRows] = await Promise.all([
      this.prisma.clubs.findMany({
        where: params.where,
        select: { club_id: true, name: true },
        orderBy: { name: 'asc' },
      }),
      this.resolveCurrentYear(),
      this.prisma.districts.findMany({
        where: { clubs: { some: params.scopeWhere } },
        select: { districlub_type_id: true, name: true },
        orderBy: { name: 'asc' },
      }),
      this.prisma.local_fields.findMany({
        where: { clubs: { some: params.scopeWhere } },
        select: { local_field_id: true, name: true },
        orderBy: { name: 'asc' },
      }),
    ]);
    // The next year needs only the current one: it runs beside the sections.
    const [nextYear, sections] = await Promise.all([
      currentYear ? this.resolveNextYear(currentYear) : null,
      clubs.length === 0
        ? Promise.resolve([] as SectionRow[])
        : this.prisma.club_sections.findMany({
            where: {
              active: true,
              main_club_id: { in: clubs.map((c) => c.club_id) },
              ...(params.sectionWhere ? { AND: [params.sectionWhere] } : {}),
            },
            select: {
              club_section_id: true,
              main_club_id: true,
              club_type_id: true,
              created_at: true,
              club_types: { select: { name: true } },
              clubs: { select: { active: true } },
            },
            orderBy: [{ club_type_id: 'asc' }, { club_section_id: 'asc' }],
          }),
    ]);

    const sectionSignals = await this.loadSectionSignals({
      sections,
      currentYear,
      nextYear,
      resolved: params.resolved,
      now,
    });

    const sectionsByClub = new Map<number, SectionRow[]>();
    for (const section of sections) {
      if (section.main_club_id === null) continue;
      const list = sectionsByClub.get(section.main_club_id) ?? [];
      list.push(section);
      sectionsByClub.set(section.main_club_id, list);
    }

    const entries = clubs.map((club) =>
      this.buildClubEntry(
        club,
        (sectionsByClub.get(club.club_id) ?? []).map((row) => ({
          row,
          signals: sectionSignals.signals.get(row.club_section_id)!,
        })),
        currentYear !== null,
      ),
    );

    const counts = {} as ClubListSignalCounts;
    counts.all = entries.length;
    counts.needs_action = entries.filter(
      (e) => e.signals.step !== 'ready',
    ).length;
    for (const key of CLUB_LIST_SIGNAL_KEYS) {
      counts[key] = entries.filter((e) => e.magnitude[key] > 0).length;
    }

    const visible = this.filterAndSort(entries, signal);
    const pageEntries = visible.slice(
      pagination.skip,
      pagination.skip + pagination.take,
    );

    const pageClubs =
      pageEntries.length === 0
        ? []
        : await this.prisma.clubs.findMany({
            where: { club_id: { in: pageEntries.map((e) => e.club.club_id) } },
            include: {
              ...CLUB_LIST_INCLUDE,
              // A section-scoped actor (coordinator) gets only the sections it
              // covers, the ones the signals were computed for.
              club_sections: {
                ...CLUB_LIST_INCLUDE.club_sections,
                ...(params.sectionWhere ? { where: params.sectionWhere } : {}),
              },
            },
          });
    const clubById = new Map(pageClubs.map((c) => [c.club_id, c]));

    const data = pageEntries.flatMap((entry) => {
      const club = clubById.get(entry.club.club_id);
      if (!club) return [];
      const bySection = new Map(
        entry.sections.map((s) => [s.row.club_section_id, s.signals]),
      );
      return [
        {
          ...club,
          signals: entry.signals,
          sections_scope: params.listScope,
          club_sections: club.club_sections.map((section) => {
            const signals = bySection.get(section.club_section_id);
            return signals ? { ...section, signals } : section;
          }),
        },
      ];
    });

    const result = createPaginatedResult(data, visible.length, pagination);
    const meta: ClubListSignalsMeta = {
      sections_scope: params.listScope,
      signal_counts: counts,
      scope_totals: {
        clubs: entries.length,
        sections: sections.length,
        members: entries.reduce((sum, e) => sum + e.signals.members, 0),
      },
      local_fields: fieldRows.map((f) => ({
        local_field_id: f.local_field_id,
        name: f.name,
      })),
      districts: districtRows.map((d) => ({
        district_id: d.districlub_type_id,
        name: d.name,
      })),
      current_year: this.yearRef(currentYear),
      next_year: this.yearRef(nextYear),
      reports_visible:
        params.resolved !== null && canSeeClubReports(params.resolved),
      report_month: sectionSignals.reportMonth,
      finding: {
        sections_no_director_next_year: entries.reduce(
          (sum, e) => sum + e.magnitude.no_director_next_year,
          0,
        ),
        to_enroll_people: entries.reduce(
          (sum, e) => sum + e.magnitude.to_enroll,
          0,
        ),
      },
    };
    return { ...result, meta: { ...result.meta, ...meta } };
  }

  // ----------------------------------------------------------------------
  // Years
  // ----------------------------------------------------------------------

  private async resolveCurrentYear(): Promise<EcclesiasticalYear | null> {
    try {
      return await this.ecclesiasticalYear.getCurrentYear();
    } catch (err) {
      if (
        err instanceof AppNotFoundException &&
        err.code === ErrorCode.CLASS_ACTIVE_YEAR_NOT_FOUND
      ) {
        return null;
      }
      throw err;
    }
  }

  private async resolveNextYear(
    current: EcclesiasticalYear,
  ): Promise<EcclesiasticalYear | null> {
    try {
      return await this.ecclesiasticalYear.getNextYear(current);
    } catch (err) {
      if (
        err instanceof AppBadRequestException &&
        err.code === ErrorCode.CLUB_DIRECTOR_PLAN_YEAR_INVALID
      ) {
        return null;
      }
      throw err;
    }
  }

  private yearRef(
    year: EcclesiasticalYear | null,
  ): { id: number; label: string } | null {
    return year
      ? { id: year.year_id, label: ecclesiasticalYearName(year) }
      : null;
  }

  // ----------------------------------------------------------------------
  // Signals per section (one batch query per source)
  // ----------------------------------------------------------------------

  private async loadSectionSignals(input: {
    sections: SectionRow[];
    currentYear: EcclesiasticalYear | null;
    nextYear: EcclesiasticalYear | null;
    resolved: ResolvedAuthorizationProfile | null;
    now: Date;
  }): Promise<{
    signals: Map<number, SectionSignals>;
    reportMonth: { year: number; month: number } | null;
  }> {
    const { sections, currentYear, nextYear, now } = input;
    const sectionIds = sections.map((s) => s.club_section_id);
    const signals = new Map<number, SectionSignals>();
    if (sectionIds.length === 0) return { signals, reportMonth: null };

    const [facts, plans, reports] = await Promise.all([
      currentYear
        ? this.loadAssignmentFacts(sectionIds, currentYear.year_id)
        : Promise.resolve(new Map<number, SectionAssignmentFacts>()),
      currentYear && nextYear
        ? this.prisma.director_succession_plans.findMany({
            where: {
              club_section_id: { in: sectionIds },
              target_ecclesiastical_year_id: nextYear.year_id,
              status: { in: [...OPEN_PLAN_STATUSES] },
            },
            select: {
              club_section_id: true,
              status: true,
              successor_user_id: true,
              successor: {
                select: {
                  name: true,
                  paternal_last_name: true,
                  maternal_last_name: true,
                },
              },
            },
          })
        : Promise.resolve([]),
      this.loadReports(sections, input.resolved, now, currentYear),
    ]);

    // A plan that holds the seat wins over a blocked one for the same section.
    const planBySection = new Map<
      number,
      { status: NextYearDirectorStatus; user_id: string; name: string }
    >();
    for (const plan of plans) {
      const existing = planBySection.get(plan.club_section_id);
      if (existing && existing.status !== 'blocked') continue;
      planBySection.set(plan.club_section_id, {
        status: plan.status as NextYearDirectorStatus,
        user_id: plan.successor_user_id,
        name: joinName(plan.successor),
      });
    }

    for (const sectionId of sectionIds) {
      const entry = facts.get(sectionId);
      const plan = planBySection.get(sectionId);
      let nextYearDirector: SectionSignals['next_year_director'];
      if (!nextYear || !currentYear) {
        nextYearDirector = { status: 'unavailable' };
      } else if (plan) {
        nextYearDirector = {
          status: plan.status,
          user_id: plan.user_id,
          name: plan.name,
        };
      } else {
        nextYearDirector = { status: 'none' };
      }

      const report = reports.bySection.get(sectionId);
      signals.set(sectionId, {
        members: entry?.members ?? 0,
        director: entry?.directorUserId
          ? {
              user_id: entry.directorUserId,
              name: entry.directorName,
            }
          : null,
        next_year_director: nextYearDirector,
        // R1: the CURRENT year, the base of `listNotEnrolled`. Historical and
        // type-jump candidates of `listContinuations` are not counted here.
        to_enroll: entry?.toEnroll ?? 0,
        vacancies: currentYear ? vacanciesOf(new Set(entry?.roles ?? [])) : [],
        report:
          report && reports.month
            ? {
                year: reports.month.year,
                month: reports.month.month,
                state: report.state,
                days_late: report.state === 'late' ? report.days_late : null,
              }
            : null,
      });
    }

    return { signals, reportMonth: reports.month };
  }

  /**
   * One aggregated query: a row per section instead of every assignment of
   * the scope (about 15 000 rows at union scale), so only a handful of
   * numbers cross the wire.
   *
   * Rows are the `club_role_assignments` of the current year with
   * `active = true` and status `active` or `inactive`, minus the frozen or
   * purged dependents: `VISIBLE_DEPENDENT` (guardianship-queries.ts) is
   * `dependent_profile: { is: { frozen_at: null, purged_at: null } }`, and the
   * old Prisma filter was `dependent_profile is null OR VISIBLE_DEPENDENT`.
   * The LEFT JOIN on `dependent_profiles` (one row per user, PK user_id)
   * with `dp.user_id IS NULL OR (frozen_at IS NULL AND purged_at IS NULL)` is
   * the same condition.
   *
   * Per section: distinct active users (R5 members), lower-cased active role
   * names (cargo coverage), the director (smallest user_id, so it does not
   * depend on row order) and the people to enroll (R1): inactive members
   * with an active `member` role who are not active members of the section
   * nor its director. Every value is a bound parameter.
   */
  private async loadAssignmentFacts(
    sectionIds: number[],
    yearId: number,
  ): Promise<Map<number, SectionAssignmentFacts>> {
    const rows = await this.prisma.$queryRaw<
      {
        club_section_id: number;
        members: number;
        roles: string[] | null;
        director_user_id: string | null;
        director_name: string | null;
        to_enroll: number;
      }[]
    >(Prisma.sql`
      WITH base AS (
        SELECT cra.club_section_id,
               cra.user_id,
               cra.status,
               lower(r.role_name) AS role_name,
               r.active AS role_active
          FROM club_role_assignments cra
          JOIN roles r ON r.role_id = cra.role_id
          LEFT JOIN dependent_profiles dp ON dp.user_id = cra.user_id
         WHERE cra.club_section_id IN (${Prisma.join(sectionIds)})
           AND cra.ecclesiastical_year_id = ${yearId}
           AND cra.active = true
           AND cra.status IN (${ASSIGNMENT_STATUS_ACTIVE}, ${ASSIGNMENT_STATUS_INACTIVE})
           AND (dp.user_id IS NULL OR (dp.frozen_at IS NULL AND dp.purged_at IS NULL))
      ),
      agg AS (
        SELECT club_section_id,
               COUNT(DISTINCT user_id) FILTER (WHERE status = ${ASSIGNMENT_STATUS_ACTIVE})::int AS members,
               array_agg(DISTINCT role_name) FILTER (WHERE status = ${ASSIGNMENT_STATUS_ACTIVE}) AS roles,
               MIN(user_id::text) FILTER (
                 WHERE status = ${ASSIGNMENT_STATUS_ACTIVE} AND role_name = ${ClubRole.DIRECTOR}
               ) AS director_user_id
          FROM base
         GROUP BY club_section_id
      ),
      enroll AS (
        SELECT b.club_section_id,
               COUNT(DISTINCT b.user_id)::int AS to_enroll
          FROM base b
         WHERE b.status = ${ASSIGNMENT_STATUS_INACTIVE}
           AND b.role_name = ${ClubRole.MEMBER}
           AND b.role_active = true
           AND NOT EXISTS (
             SELECT 1
               FROM club_role_assignments a
               JOIN roles ar ON ar.role_id = a.role_id
              WHERE a.club_section_id = b.club_section_id
                AND a.user_id = b.user_id
                AND a.ecclesiastical_year_id = ${yearId}
                AND a.status = ${ASSIGNMENT_STATUS_ACTIVE}
                AND ar.role_name IN (${ClubRole.MEMBER}, ${ClubRole.DIRECTOR})
           )
         GROUP BY b.club_section_id
      )
      SELECT agg.club_section_id,
             agg.members,
             agg.roles,
             agg.director_user_id,
             trim(concat_ws(' ', NULLIF(du.name, ''), NULLIF(du.paternal_last_name, ''), NULLIF(du.maternal_last_name, ''))) AS director_name,
             COALESCE(enroll.to_enroll, 0)::int AS to_enroll
        FROM agg
        LEFT JOIN enroll ON enroll.club_section_id = agg.club_section_id
        LEFT JOIN users du ON du.user_id = agg.director_user_id::uuid
    `);

    const facts = new Map<number, SectionAssignmentFacts>();
    for (const row of rows) {
      facts.set(Number(row.club_section_id), {
        members: Number(row.members),
        roles: row.roles ?? [],
        directorUserId: row.director_user_id,
        directorName: row.director_name ?? '',
        toEnroll: Number(row.to_enroll),
      });
    }
    return facts;
  }

  /**
   * The report signal exists only for actors who see club periodic reports
   * (`reports.view_club_periodic`: reports:read with a territory or a club
   * section of their own, and the district pastor). A coordinator without
   * either gets none: no `report`, no late_report.
   */
  private async loadReports(
    sections: SectionRow[],
    resolved: ResolvedAuthorizationProfile | null,
    now: Date,
    currentYear: EcclesiasticalYear | null,
  ) {
    const empty = {
      month: null as { year: number; month: number } | null,
      bySection: new Map<
        number,
        { state: SectionSignalsReportState; days_late: number }
      >(),
    };
    if (!resolved || !canSeeClubReports(resolved)) return empty;

    // A club-role actor reads only the reports of its own sections; the
    // pastor and the territorial roles are not limited (club report routes).
    const isPastor = ActorScope.from(resolved).hasAnyRole([GlobalRole.PASTOR]);
    const limit = isPastor ? undefined : clubRoleReportSectionLimit(resolved);
    // The delivery screens list only sections of active clubs.
    const reportable = sections.filter(
      (s) =>
        s.clubs?.active === true &&
        (limit === undefined || limit.includes(s.club_section_id)),
    );

    return this.reportsDelivery.loadLatestCutMonthStates(
      reportable.map((s) => ({
        club_section_id: s.club_section_id,
        created_at: s.created_at,
      })),
      now,
      currentYear ?? undefined,
    );
  }

  // ----------------------------------------------------------------------
  // Club step, filter and order
  // ----------------------------------------------------------------------

  private buildClubEntry(
    club: ClubRow,
    sections: ClubEntry['sections'],
    computed: boolean,
  ): ClubEntry {
    const magnitude = Object.fromEntries(
      CLUB_LIST_SIGNAL_KEYS.map((key) => [key, 0]),
    ) as Record<ClubListSignalKey, number>;
    let members = 0;
    let total = 0;
    let step: ClubListStep = 'ready';
    let stepSection: SectionRow | null = null;

    for (const { row, signals } of sections) {
      members += signals.members;
      // Without a current year nothing is known about the sections, so none
      // is reported as lacking a director or anything else.
      const pending = computed ? pendingSignalsOf(signals) : [];
      total += pending.length;
      if (pending.includes('no_director')) magnitude.no_director += 1;
      if (pending.includes('no_director_next_year')) {
        magnitude.no_director_next_year += 1;
      }
      magnitude.to_enroll += computed ? signals.to_enroll : 0;
      magnitude.vacancies += computed ? signals.vacancies.length : 0;
      if (computed && signals.report?.state === 'late') {
        magnitude.late_report = Math.max(
          magnitude.late_report,
          signals.report?.days_late ?? 0,
          1,
        );
      }
      // The first pending signal is the section's most urgent one.
      const worst = pending[0];
      if (worst && rankOf(worst) < rankOf(step)) {
        step = worst;
        stepSection = row;
      }
    }

    return {
      club,
      sections,
      magnitude,
      signals: {
        step,
        step_section: stepSection
          ? {
              club_section_id: stepSection.club_section_id,
              club_type_name: stepSection.club_types?.name ?? null,
            }
          : null,
        more: Math.max(total - 1, 0),
        members,
      },
    };
  }

  /**
   * `all` and `needs_action`: clubs with something pending first, by step
   * urgency, then the ready ones; name order breaks ties (the query order).
   * A signal tab: clubs carrying more of that signal first (sections without
   * a director, people to enroll, cargos lacking, days late).
   */
  private filterAndSort(
    entries: ClubEntry[],
    signal: ClubListSignalFilter,
  ): ClubEntry[] {
    const indexed = entries.map((entry, index) => ({ entry, index }));
    if (signal === 'all' || signal === 'needs_action') {
      return indexed
        .filter(({ entry }) =>
          signal === 'all' ? true : entry.signals.step !== 'ready',
        )
        .sort(
          (a, b) =>
            rankOf(a.entry.signals.step) - rankOf(b.entry.signals.step) ||
            a.index - b.index,
        )
        .map(({ entry }) => entry);
    }
    return indexed
      .filter(({ entry }) => entry.magnitude[signal] > 0)
      .sort(
        (a, b) =>
          b.entry.magnitude[signal] - a.entry.magnitude[signal] ||
          a.index - b.index,
      )
      .map(({ entry }) => entry);
  }
}

type SectionSignalsReportState = NonNullable<SectionSignals['report']>['state'];
