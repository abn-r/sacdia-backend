import { Injectable } from '@nestjs/common';
import { AppNotFoundException } from '../common/errors/app.exception';
import { ErrorCode } from '../common/errors/error-codes';
import { PrismaService } from '../prisma/prisma.service';
import { AuthorizationContextService } from '../common/services/authorization-context.service';
import { ActorScope } from '../common/authorization/actor-scope';
import { ecclesiasticalYearName } from '../common/services/ecclesiastical-year.service';
import {
  buildReportClubSectionWhere,
  resolveReportVisibilityScopeForActor,
} from '../reports/report-visibility-scope';
import {
  TERRITORY_SECTION_SELECT,
  type TerritorySectionRow,
} from '../reports/report-territory-scope';
import {
  loadMonthlyCutDay,
  monthlyCutAt,
} from '../reports/monthly-delivery-state';
import {
  CLASS_VALIDATION_CHAIN_STATUSES,
  MONTHLY_REPORT_CLOSED_UNDELIVERED,
  UNEVALUATED_FOLDER_STATUSES,
} from './year-end-closure.types';
import { readSteps } from './year-end-closure.service';
import {
  dayAfterYear,
  daysUntilYearEnd,
  ecclesiasticalToday,
  yearClosesAt,
  yearMonths,
} from './year-end-schedule';

type YearRow = {
  year_id: number;
  start_date: Date;
  end_date: Date;
  active: boolean;
};

type Totals = {
  enrollments: number;
  pending_review: number;
  folders_unevaluated: number;
  not_opened: number;
  late: number;
  investitures: number;
};

const SUBMITTED = 'submitted';

/**
 * "Year closing" screen (contract §5): state of the year, what the closing
 * will do inside the actor's territory, what is worth resolving first, and
 * the closing record once it ran. Read only.
 */
@Injectable()
export class YearEndOverviewService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly authorizationContext: AuthorizationContextService,
  ) {}

  async getOverview(userId: string, yearId?: number, now: Date = new Date()) {
    const year = await this.resolveYear(yearId, now);
    if (!year) {
      return {
        state: 'no_year' as const,
        year: null,
        closes_at: null,
        days_left: null,
        next_year: null,
        scope: { clubs: 0, local_fields: 0, unions: 0 },
        preview: null,
        breakdown: [],
        blockers: [],
        closure: null,
      };
    }

    const resolved =
      await this.authorizationContext.resolveUserAuthorization(userId);
    const actor = ActorScope.from(resolved);
    const tier = actor.territorialTier();
    const visibility = await resolveReportVisibilityScopeForActor(
      resolved,
      {},
      () => Promise.resolve([]),
    );
    const sections = await this.prisma.club_sections.findMany({
      where: buildReportClubSectionWhere(visibility, {
        main_club_id: { not: null },
      }),
      select: TERRITORY_SECTION_SELECT,
    });
    const sectionById = new Map(
      sections.map((section) => [section.club_section_id, section]),
    );
    const sectionIds = [...sectionById.keys()];

    const closure = await this.prisma.year_end_closures.findUnique({
      where: { year_id: year.year_id },
    });
    const closesAt = yearClosesAt(year);
    const state =
      closure?.status === 'completed'
        ? ('closed' as const)
        : closure || closesAt.getTime() <= now.getTime()
          ? ('closing' as const)
          : ('open' as const);

    const nextYear = await this.prisma.ecclesiastical_years.findFirst({
      where: {
        start_date: { lte: dayAfterYear(year) },
        end_date: { gte: dayAfterYear(year) },
      },
      select: { year_id: true, start_date: true, end_date: true },
    });

    const localFieldIds = [
      ...new Set(
        sections
          .map((section) => section.clubs?.local_field_id)
          .filter((id): id is number => typeof id === 'number'),
      ),
    ];
    const data = await this.collect(year, sectionIds, localFieldIds, now);
    const closingMonth = year.end_date.getUTCMonth() + 1;
    const closingCalendarYear = year.end_date.getUTCFullYear();

    const perSection = (sectionId: number): Totals =>
      data.bySection.get(sectionId) ?? emptyTotals();
    const breakdown = buildBreakdown(sections, perSection, tier);

    const preview = {
      enrollments: data.enrollments,
      active: data.active,
      pending_review: data.pendingReview,
      folders: data.folders,
      folders_unevaluated: data.foldersUnevaluated,
      close_month_reports: data.closeMonth,
      late_earlier: data.lateEarlier,
      annual_to_freeze: data.annualToFreeze,
      quarter_to_freeze: { quarter: 4, count: data.quarterToFreeze },
      finance_clubs: data.financeClubs,
      investitures: data.investitures,
      membership_requests: data.membershipRequests,
      class_validations: data.classValidations,
      insurance_proofs: data.insuranceProofs,
      successions: data.successions,
      closed_undelivered: data.closedUndelivered,
    };

    const blockers = (
      [
        {
          key: 'not_opened',
          count: data.closeMonth.not_opened,
          month: closingMonth,
        },
        { key: 'late', count: data.lateEarlier, month: null },
        {
          key: 'no_data',
          count: data.closeMonth.without_data,
          month: closingMonth,
        },
        { key: 'folders', count: data.foldersUnevaluated, month: null },
        { key: 'investitures', count: data.investitures, month: null },
        { key: 'enrollments', count: data.pendingReview, month: null },
      ] as const
    ).filter((blocker) => blocker.count > 0);

    const daysLeft = daysUntilYearEnd(year, now);
    return {
      state,
      year: {
        year_id: year.year_id,
        label: ecclesiasticalYearName(year),
        start_date: isoDate(year.start_date),
        end_date: isoDate(year.end_date),
        active: year.active,
      },
      closes_at: closesAt.toISOString(),
      days_left: Math.max(daysLeft, 0),
      next_year: nextYear
        ? {
            year_id: nextYear.year_id,
            label: ecclesiasticalYearName(nextYear),
            start_date: isoDate(nextYear.start_date),
          }
        : null,
      scope: {
        clubs: new Set(sections.map((section) => section.clubs?.club_id)).size,
        local_fields: new Set(
          sections.map((section) => section.clubs?.local_field_id),
        ).size,
        unions: new Set(
          sections.map((section) => section.clubs?.local_fields?.union_id),
        ).size,
      },
      preview,
      breakdown,
      blockers,
      closure: closure
        ? {
            started_at: closure.started_at.toISOString(),
            finished_at: closure.finished_at?.toISOString() ?? null,
            status: closure.status,
            actor_kind: closure.actor_kind,
            steps: readSteps(closure.steps).map((step) => ({
              key: step.key,
              status: step.status,
              attempts: step.attempts,
              counts: step.counts,
              failures: step.failures,
              finished_at: step.finished_at,
            })),
            next_year_activated_at:
              closure.next_year_activated_at?.toISOString() ?? null,
            late_left: {
              count: data.lateEarlier + data.closeMonth.not_opened,
              month: { year: closingCalendarYear, month: closingMonth },
            },
          }
        : null,
    };
  }

  /** "Previous closings": every closing, newest year first. */
  async listClosures() {
    const closures = await this.prisma.year_end_closures.findMany({
      select: {
        year_id: true,
        status: true,
        actor_kind: true,
        finished_at: true,
        totals: true,
        year: { select: { year_id: true, start_date: true, end_date: true } },
      },
    });
    const items = closures
      .sort(
        (left, right) =>
          right.year.end_date.getTime() - left.year.end_date.getTime(),
      )
      .map((closure) => {
        const totals = (closure.totals ?? {}) as Record<string, number>;
        return {
          year_id: closure.year_id,
          label: ecclesiasticalYearName(closure.year),
          closed_at: closure.finished_at?.toISOString() ?? null,
          actor_kind: closure.actor_kind,
          totals: {
            enrollments: totals.enrollments ?? 0,
            folders: totals.folders ?? 0,
            reports_delivered: totals.reports_delivered ?? 0,
            undelivered: totals.undelivered ?? 0,
          },
          status: closure.status,
        };
      });
    return { items };
  }

  private async resolveYear(
    yearId: number | undefined,
    now: Date,
  ): Promise<YearRow | null> {
    const select = {
      year_id: true,
      start_date: true,
      end_date: true,
      active: true,
    };
    if (yearId !== undefined) {
      const year = await this.prisma.ecclesiastical_years.findUnique({
        where: { year_id: yearId },
        select,
      });
      if (!year) {
        throw new AppNotFoundException(
          ErrorCode.YEAR_END_ECCLESIASTICAL_YEAR_NOT_FOUND,
        );
      }
      return year;
    }
    // A year that ended without a completed closing is the one on screen
    // until it closes; otherwise the year covering today.
    const ended = await this.prisma.ecclesiastical_years.findMany({
      where: { end_date: { lt: ecclesiasticalToday(now) }, active: true },
      orderBy: { end_date: 'asc' },
      select,
      take: 1,
    });
    if (ended.length > 0) return ended[0];
    const today = ecclesiasticalToday(now);
    const current = await this.prisma.ecclesiastical_years.findFirst({
      where: { start_date: { lte: today }, end_date: { gte: today } },
      orderBy: { start_date: 'desc' },
      select,
    });
    if (current) return current;
    return this.prisma.ecclesiastical_years.findFirst({
      where: { end_date: { lt: today } },
      orderBy: { end_date: 'desc' },
      select,
    });
  }

  private async collect(
    year: YearRow,
    sectionIds: number[],
    localFieldIds: number[],
    now: Date,
  ) {
    const bySection = new Map<number, Totals>();
    const bump = (sectionId: number, key: keyof Totals, by = 1) => {
      const row = bySection.get(sectionId) ?? emptyTotals();
      row[key] += by;
      bySection.set(sectionId, row);
    };
    const closing = {
      year: year.end_date.getUTCFullYear(),
      month: year.end_date.getUTCMonth() + 1,
    };
    const result = {
      bySection,
      enrollments: 0,
      active: 0,
      pendingReview: 0,
      folders: 0,
      foldersUnevaluated: 0,
      closeMonth: {
        with_data: 0,
        without_data: 0,
        not_opened: 0,
        generated: 0,
      },
      lateEarlier: 0,
      annualToFreeze: 0,
      quarterToFreeze: 0,
      financeClubs: 0,
      investitures: 0,
      membershipRequests: 0,
      classValidations: 0,
      insuranceProofs: 0,
      successions: 0,
      closedUndelivered: 0,
    };
    if (sectionIds.length === 0) return result;

    const enrollments = await this.prisma.club_enrollments.findMany({
      where: {
        ecclesiastical_year_id: year.year_id,
        club_section_id: { in: sectionIds },
      },
      select: { club_enrollment_id: true, club_section_id: true, status: true },
    });
    const sectionByEnrollment = new Map(
      enrollments.map((row) => [row.club_enrollment_id, row.club_section_id]),
    );
    result.enrollments = enrollments.length;
    for (const row of enrollments) {
      bump(row.club_section_id, 'enrollments');
      if (row.status === 'active') result.active += 1;
      if (row.status === 'pending_validation') {
        result.pendingReview += 1;
        bump(row.club_section_id, 'pending_review');
      }
    }
    const enrollmentIds = [...sectionByEnrollment.keys()];
    const activeIds = enrollments
      .filter((row) => row.status === 'active')
      .map((row) => row.club_enrollment_id);

    if (enrollmentIds.length > 0) {
      const folders = await this.prisma.annual_folders.findMany({
        where: { club_enrollment_id: { in: enrollmentIds } },
        select: { club_enrollment_id: true, status: true },
      });
      result.folders = folders.length;
      for (const folder of folders) {
        if (!UNEVALUATED_FOLDER_STATUSES.includes(folder.status)) continue;
        result.foldersUnevaluated += 1;
        bump(
          sectionByEnrollment.get(folder.club_enrollment_id)!,
          'folders_unevaluated',
        );
      }

      const months = yearMonths(year);
      const reports = await this.prisma.monthly_reports.findMany({
        where: {
          club_enrollment_id: { in: enrollmentIds },
          OR: months.map((period) => ({
            year: period.year,
            month: period.month,
          })),
        },
        select: {
          club_enrollment_id: true,
          year: true,
          month: true,
          status: true,
          manual_data: { select: { manual_data_id: true } },
        },
      });
      const reportByKey = new Map(
        reports.map((report) => [
          `${report.club_enrollment_id}:${report.year}:${report.month}`,
          report,
        ]),
      );
      result.closedUndelivered = reports.filter(
        (report) => report.status === MONTHLY_REPORT_CLOSED_UNDELIVERED,
      ).length;

      const cutDay = await loadMonthlyCutDay(this.prisma);
      for (const enrollmentId of activeIds) {
        const sectionId = sectionByEnrollment.get(enrollmentId)!;
        for (const period of months) {
          const report = reportByKey.get(
            `${enrollmentId}:${period.year}:${period.month}`,
          );
          const isClosing =
            period.year === closing.year && period.month === closing.month;
          if (isClosing) {
            if (!report) {
              result.closeMonth.not_opened += 1;
              bump(sectionId, 'not_opened');
            } else if (report.status === 'draft') {
              if (report.manual_data) result.closeMonth.with_data += 1;
              else result.closeMonth.without_data += 1;
            } else {
              result.closeMonth.generated += 1;
            }
            continue;
          }
          const cutAt = monthlyCutAt(period.year, period.month, cutDay);
          if (cutAt.getTime() > now.getTime()) continue;
          if (report?.status === SUBMITTED) continue;
          result.lateEarlier += 1;
          bump(sectionId, 'late');
        }
      }

      const classEnrollments = await this.prisma.enrollments.count({
        where: {
          ecclesiastical_year_id: year.year_id,
          record_kind: 'OPERATIONAL',
          investiture_status: { in: [...CLASS_VALIDATION_CHAIN_STATUSES] },
        },
      });
      result.classValidations = classEnrollments;
    }

    const activeSectionIds = [
      ...new Set(
        enrollments
          .filter((row) => row.status === 'active')
          .map((row) => row.club_section_id),
      ),
    ];
    if (activeSectionIds.length > 0) {
      const annualDone = await this.prisma.annual_reports.count({
        where: {
          ecclesiastical_year_id: year.year_id,
          club_section_id: { in: activeSectionIds },
          status: 'finalized',
        },
      });
      result.annualToFreeze = Math.max(activeSectionIds.length - annualDone, 0);
      const quarterDone = await this.prisma.quarterly_reports.count({
        where: {
          ecclesiastical_year_id: year.year_id,
          club_section_id: { in: activeSectionIds },
          quarter: 4,
          status: 'finalized',
        },
      });
      result.quarterToFreeze = Math.max(
        activeSectionIds.length - quarterDone,
        0,
      );
    }

    const clubIds = [
      ...new Set(
        (
          await this.prisma.club_sections.findMany({
            where: { club_section_id: { in: sectionIds } },
            select: { main_club_id: true },
          })
        )
          .map((section) => section.main_club_id)
          .filter((id): id is number => id !== null),
      ),
    ];
    if (clubIds.length > 0) {
      const activeClubs = await this.prisma.clubs.findMany({
        where: { club_id: { in: clubIds }, active: true },
        select: { club_id: true },
      });
      const closedClubs = await this.prisma.financePeriodClosing.findMany({
        where: {
          club_id: { in: activeClubs.map((club) => club.club_id) },
          year: closing.year,
          month: closing.month,
        },
        select: { club_id: true },
      });
      result.financeClubs = activeClubs.length - closedClubs.length;
    }

    const investitures =
      await this.prisma.investiture_authorization_people.findMany({
        where: {
          status: 'PENDING',
          request: {
            ecclesiastical_year_id: year.year_id,
            club_section_id: { in: sectionIds },
          },
        },
        select: { request: { select: { club_section_id: true } } },
      });
    result.investitures = investitures.length;
    for (const person of investitures) {
      bump(person.request.club_section_id, 'investitures');
    }

    result.membershipRequests = await this.prisma.club_role_assignments.count({
      where: {
        ecclesiastical_year_id: year.year_id,
        status: 'pending',
        club_section_id: { in: sectionIds },
      },
    });
    result.successions = await this.prisma.director_succession_plans.count({
      where: {
        target_ecclesiastical_year_id: year.year_id,
        status: { in: ['scheduled', 'blocked'] },
        club_section_id: { in: sectionIds },
      },
    });

    const cycles = await this.prisma.insurance_cycle_configs.findMany({
      where: { ecclesiastical_year_id: year.year_id },
      select: { insurance_cycle_config_id: true },
    });
    if (cycles.length > 0) {
      result.insuranceProofs = await this.prisma.field_payment_orders.count({
        where: {
          purpose: 'INSURANCE',
          status: 'PROOF_SUBMITTED',
          insurance_cycle_config_id: {
            in: cycles.map((cycle) => cycle.insurance_cycle_config_id),
          },
          local_field_id: { in: localFieldIds },
        },
      });
    }
    return result;
  }
}

function emptyTotals(): Totals {
  return {
    enrollments: 0,
    pending_review: 0,
    folders_unevaluated: 0,
    not_opened: 0,
    late: 0,
    investitures: 0,
  };
}

function addTotals(target: Totals, source: Totals): void {
  for (const key of Object.keys(target) as (keyof Totals)[]) {
    target[key] += source[key];
  }
}

function buildBreakdown(
  sections: TerritorySectionRow[],
  perSection: (sectionId: number) => Totals,
  tier: ReturnType<ActorScope['territorialTier']>,
) {
  const anchorUnionId =
    'unionId' in tier && typeof tier.unionId === 'number' ? tier.unionId : null;
  const unions = new Map<
    number,
    {
      union: { id: number; name: string };
      totals: Totals;
      fields: Map<number, { id: number; name: string; totals: Totals }>;
    }
  >();
  for (const section of sections) {
    const field = section.clubs?.local_fields;
    const union = field?.unions;
    if (!field || !union) continue;
    const unionNode = unions.get(union.union_id) ?? {
      union: { id: union.union_id, name: union.name },
      totals: emptyTotals(),
      fields: new Map(),
    };
    const fieldNode = unionNode.fields.get(field.local_field_id) ?? {
      id: field.local_field_id,
      name: field.name,
      totals: emptyTotals(),
    };
    const totals = perSection(section.club_section_id);
    addTotals(fieldNode.totals, totals);
    addTotals(unionNode.totals, totals);
    unionNode.fields.set(field.local_field_id, fieldNode);
    unions.set(union.union_id, unionNode);
  }
  return [...unions.values()]
    .sort((left, right) => left.union.name.localeCompare(right.union.name))
    .map((node) => ({
      union: node.union,
      is_actor_anchor: anchorUnionId === node.union.id,
      totals: node.totals,
      local_fields: [...node.fields.values()].sort((left, right) =>
        left.name.localeCompare(right.name),
      ),
    }));
}

function isoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}
