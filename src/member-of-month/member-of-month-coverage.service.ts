import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuthorizationContextService } from '../common/services/authorization-context.service';
import { CoordinationService } from '../coordination/coordination.service';
import {
  ECCLESIASTICAL_YEAR_TIMEZONE,
  EcclesiasticalYearService,
} from '../common/services/ecclesiastical-year.service';
import {
  AppForbiddenException,
  AppNotFoundException,
} from '../common/errors/app.exception';
import { ErrorCode } from '../common/errors/error-codes';
import { resolveReportVisibilityScopeForActor } from '../reports/report-visibility-scope';
import { startOfDayInTimeZone } from '../reports/periodic-report-period';
import { currentMonthInTimeZone } from '../common/clock/previous-month';
import { loadOperatingSections } from '../reports/operating-sections';
import {
  clubTypeSlug,
  parseScopeParam,
  resolveReportTerritoryScope,
  territoryChildRef,
  TERRITORY_SECTION_SELECT,
  type TerritoryChildLevel,
  type ResolvedTerritoryScope,
} from '../reports/report-territory-scope';
import { signMemberPhoto } from '../common/services/member-photo';
import { signingOncePerPhoto } from '../common/services/member-photo-signer';
import {
  FILE_STORAGE_SERVICE,
  type FileStorageService,
} from '../common/services/file-storage.service';

/** The cron runs at 00:05 of the 1st; the year-end closing at 00:00 of E + 1. */
const CRON_OFFSET_MS = 5 * 60 * 1000;

export type MomKind = 'winner' | 'tie' | 'none' | 'pending' | 'not_evaluated';

export interface MomCounts {
  sections: number;
  evaluated: number;
  winner: number;
  tie: number;
  none: number;
  unnotified: number;
  pending: number;
  not_evaluated: number;
}

type MomPeriod = {
  year: number;
  month: number;
  evaluated: boolean;
  evaluates_at: Date;
  evaluated_at: Date | null;
  at_year_close: boolean;
};

type SectionRow = Prisma.club_sectionsGetPayload<{
  select: typeof TERRITORY_SECTION_SELECT;
}>;

type WinnerRow = {
  club_section_id: number;
  year: number;
  month: number;
  user_id: string;
  total_points: number;
  notified: boolean;
  users: {
    name: string | null;
    paternal_last_name: string | null;
    user_image: string | null;
  };
};

type EvaluationRow = {
  club_section_id: number;
  year: number;
  month: number;
  evaluated_at: Date;
  source: string;
  winners_count: number;
  top_points: number | null;
  evaluator: { name: string | null; paternal_last_name: string | null } | null;
};

const ATTENTION_ORDER: Record<string, number> = {
  not_evaluated: 0,
  none: 1,
  unnotified: 2,
};

function emptyCounts(): MomCounts {
  return {
    sections: 0,
    evaluated: 0,
    winner: 0,
    tie: 0,
    none: 0,
    unnotified: 0,
    pending: 0,
    not_evaluated: 0,
  };
}

function fullName(user: {
  name: string | null;
  paternal_last_name: string | null;
}): string {
  return `${user.name ?? ''} ${user.paternal_last_name ?? ''}`.trim();
}

function monthKey(year: number, month: number): string {
  return `${year}-${month}`;
}

interface SectionState {
  section: SectionRow;
  kind: MomKind;
  points: number | null;
  /** null when the section has no winner to notify. */
  notified: boolean | null;
  winners: {
    user_id: string;
    name: string;
    image: string | null;
    points: number;
    notified: boolean;
  }[];
  evaluation: {
    evaluated_at: Date;
    source: string;
    evaluated_by_name: string | null;
  } | null;
}

@Injectable()
export class MemberOfMonthCoverageService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly authorizationContext: AuthorizationContextService,
    private readonly coordinationService: CoordinationService,
    private readonly ecclesiasticalYears: EcclesiasticalYearService,
    @Inject(FILE_STORAGE_SERVICE)
    private readonly fileStorage: FileStorageService,
  ) {}

  async getCoverage(
    userId: string,
    query: {
      year: number;
      month: number;
      scope?: string;
      club_type_id?: number;
    },
    now: Date = new Date(),
  ) {
    const scope = await this.resolveScope(userId, query.scope);
    const period = await this.resolvePeriod(query.year, query.month, now);
    const states = await this.loadStates(scope, period, query.club_type_id);

    period.evaluated_at = states.reduce<Date | null>(
      (latest, s) =>
        s.evaluation && (!latest || s.evaluation.evaluated_at > latest)
          ? s.evaluation.evaluated_at
          : latest,
      null,
    );

    const totals = this.count(states);
    const children = this.groupChildren(states, scope.childLevel);

    return {
      period,
      scope: {
        level: scope.level,
        id: scope.id,
        name: scope.name,
        path: scope.path,
        club_count: new Set(states.map((s) => s.section.clubs?.club_id)).size,
        section_count: states.length,
      },
      totals,
      children,
    };
  }

  async listSections(
    userId: string,
    query: {
      year: number;
      month: number;
      scope?: string;
      club_type_id?: number;
      view?: 'all' | 'attention';
      page?: number;
      limit?: number;
    },
    now: Date = new Date(),
  ) {
    const scope = await this.resolveScope(userId, query.scope);
    const period = await this.resolvePeriod(query.year, query.month, now);
    let states = await this.loadStates(scope, period, query.club_type_id);

    const byName = (a: SectionState, b: SectionState) =>
      (a.section.clubs?.local_fields?.name ?? '').localeCompare(
        b.section.clubs?.local_fields?.name ?? '',
        'es',
      ) ||
      (a.section.clubs?.name ?? '').localeCompare(
        b.section.clubs?.name ?? '',
        'es',
      ) ||
      (a.section.club_types?.name ?? '').localeCompare(
        b.section.club_types?.name ?? '',
        'es',
      );

    if (query.view === 'attention') {
      const reason = (s: SectionState): string | null => {
        if (s.kind === 'not_evaluated' || s.kind === 'none') return s.kind;
        if (s.notified === false) return 'unnotified';
        return null;
      };
      states = states
        .filter((s) => reason(s) !== null)
        .sort(
          (a, b) =>
            ATTENTION_ORDER[reason(a)!] - ATTENTION_ORDER[reason(b)!] ||
            byName(a, b),
        );
    } else {
      states = states.sort(byName);
    }

    const page = query.page ?? 1;
    const limit = Math.min(query.limit ?? 25, 100);
    const signer = signingOncePerPhoto(this.fileStorage);
    const items = await Promise.all(
      states.slice((page - 1) * limit, page * limit).map(async (s) => ({
        ...this.toRow(s),
        winners: await this.signWinners(s.winners, signer),
      })),
    );

    return { total: states.length, page, limit, items };
  }

  async getSectionHistory(
    userId: string,
    sectionId: number,
    limit: number = 12,
    now: Date = new Date(),
  ) {
    const scope = await this.resolveScope(userId);
    const section = await this.prisma.club_sections.findFirst({
      where: { club_section_id: sectionId, main_club_id: { not: null } },
      select: TERRITORY_SECTION_SELECT,
    });
    if (!section) {
      throw new AppNotFoundException(ErrorCode.MOM_SECTION_NOT_FOUND);
    }
    const visible = await this.prisma.club_sections.count({
      where: { AND: [scope.sectionWhere, { club_section_id: sectionId }] },
    });
    if (visible === 0) {
      throw new AppForbiddenException(ErrorCode.REPORTS_SCOPE_FORBIDDEN);
    }

    // Latest month first, back from the current month (its pending state
    // included) to the month the section was created.
    const current = currentMonthInTimeZone(now, ECCLESIASTICAL_YEAR_TIMEZONE);
    const createdKey =
      section.created_at.getUTCFullYear() * 12 +
      section.created_at.getUTCMonth();
    const months: { year: number; month: number }[] = [];
    let index = current.year * 12 + (current.month - 1);
    while (months.length < limit && index >= createdKey) {
      months.push({ year: Math.floor(index / 12), month: (index % 12) + 1 });
      index -= 1;
    }
    if (months.length === 0) return { items: [] };

    const [winners, evaluations, operating] = await Promise.all([
      this.loadWinners([sectionId], months),
      this.loadEvaluations([sectionId], months),
      loadOperatingSections(this.prisma, [sectionId], months),
    ]);

    const items: {
      year: number;
      month: number;
      kind: MomKind;
      points: number | null;
      winners: SectionState['winners'];
      notified: boolean | null;
      evaluation: SectionState['evaluation'];
    }[] = [];
    for (const m of months) {
      const key = monthKey(m.year, m.month);
      const monthWinners = winners.get(key)?.get(sectionId) ?? [];
      // A month the section did not operate is not part of its history.
      if (!operating.get(key)?.has(sectionId) && monthWinners.length === 0) {
        continue;
      }
      const period = await this.resolvePeriod(m.year, m.month, now);
      const state = this.stateOf(
        section,
        period,
        monthWinners,
        evaluations.get(key)?.get(sectionId),
      );
      items.push({
        year: m.year,
        month: m.month,
        kind: state.kind,
        points: state.points,
        winners: state.winners,
        notified: state.notified,
        evaluation: state.evaluation,
      });
    }
    const signer = signingOncePerPhoto(this.fileStorage);
    return {
      items: await Promise.all(
        items.map(async (item) => ({
          ...item,
          winners: await this.signWinners(item.winners, signer),
        })),
      ),
    };
  }

  // ============================================================
  // Internals
  // ============================================================

  private signWinners(
    winners: SectionState['winners'],
    signer: ReturnType<typeof signingOncePerPhoto>,
  ): Promise<SectionState['winners']> {
    return Promise.all(
      winners.map(async (winner) => ({
        ...winner,
        image: await signMemberPhoto(signer, winner.image),
      })),
    );
  }

  private async resolveScope(
    userId: string,
    rawScope?: string,
  ): Promise<ResolvedTerritoryScope> {
    const resolved =
      await this.authorizationContext.resolveUserAuthorization(userId);
    const base = await resolveReportVisibilityScopeForActor(resolved, {}, () =>
      this.coordinationService.getEffectiveCoordinatorSectionIds(userId),
    );
    return resolveReportTerritoryScope(
      this.prisma,
      base,
      parseScopeParam(rawScope),
    );
  }

  private async resolvePeriod(
    year: number,
    month: number,
    now: Date,
  ): Promise<MomPeriod> {
    const closingYear = await this.ecclesiasticalYears.findYearClosingInMonth(
      year,
      month,
    );
    const next =
      month === 12 ? { y: year + 1, m: 1 } : { y: year, m: month + 1 };
    const dayAfter = startOfDayInTimeZone(
      next.y,
      next.m,
      1,
      ECCLESIASTICAL_YEAR_TIMEZONE,
    );
    const evaluatesAt = closingYear
      ? dayAfter
      : new Date(dayAfter.getTime() + CRON_OFFSET_MS);
    return {
      year,
      month,
      evaluated: now.getTime() >= evaluatesAt.getTime(),
      evaluates_at: evaluatesAt,
      evaluated_at: null,
      at_year_close: closingYear !== null,
    };
  }

  private async loadStates(
    scope: ResolvedTerritoryScope,
    period: MomPeriod,
    clubTypeId?: number,
  ): Promise<SectionState[]> {
    const sections = await this.prisma.club_sections.findMany({
      where: {
        AND: [
          scope.sectionWhere,
          {
            main_club_id: { not: null },
            clubs: { active: true },
            ...(clubTypeId !== undefined && { club_type_id: clubTypeId }),
          },
        ],
      },
      select: TERRITORY_SECTION_SELECT,
    });
    if (sections.length === 0) return [];

    const ids = sections.map((s) => s.club_section_id);
    const months = [{ year: period.year, month: period.month }];
    const [winners, evaluations, operating] = await Promise.all([
      this.loadWinners(ids, months),
      this.loadEvaluations(ids, months),
      loadOperatingSections(this.prisma, ids, months),
    ]);
    const key = monthKey(period.year, period.month);
    const operatingIds = operating.get(key) ?? new Set<number>();
    const winnersBySection = winners.get(key);

    // The universe of the monthly delivery: sections that owe the month's
    // report. A section outside it still shows up when it has winners.
    return sections
      .filter(
        (section) =>
          operatingIds.has(section.club_section_id) ||
          winnersBySection?.has(section.club_section_id),
      )
      .map((section) =>
        this.stateOf(
          section,
          period,
          winners.get(key)?.get(section.club_section_id) ?? [],
          evaluations.get(key)?.get(section.club_section_id),
        ),
      );
  }

  private async loadWinners(
    sectionIds: number[],
    months: { year: number; month: number }[],
  ): Promise<Map<string, Map<number, WinnerRow[]>>> {
    const rows: WinnerRow[] = await this.prisma.member_of_month.findMany({
      where: {
        club_section_id: { in: sectionIds },
        OR: months.map((m) => ({ year: m.year, month: m.month })),
      },
      select: {
        club_section_id: true,
        year: true,
        month: true,
        user_id: true,
        total_points: true,
        notified: true,
        users: {
          select: { name: true, paternal_last_name: true, user_image: true },
        },
      },
    });
    const byMonth = new Map<string, Map<number, WinnerRow[]>>();
    for (const row of rows) {
      const key = monthKey(row.year, row.month);
      const bySection = byMonth.get(key) ?? new Map<number, WinnerRow[]>();
      bySection.set(row.club_section_id, [
        ...(bySection.get(row.club_section_id) ?? []),
        row,
      ]);
      byMonth.set(key, bySection);
    }
    return byMonth;
  }

  private async loadEvaluations(
    sectionIds: number[],
    months: { year: number; month: number }[],
  ): Promise<Map<string, Map<number, EvaluationRow>>> {
    const rows: EvaluationRow[] =
      await this.prisma.member_of_month_evaluations.findMany({
        where: {
          club_section_id: { in: sectionIds },
          OR: months.map((m) => ({ year: m.year, month: m.month })),
        },
        select: {
          club_section_id: true,
          year: true,
          month: true,
          evaluated_at: true,
          source: true,
          winners_count: true,
          top_points: true,
          evaluator: { select: { name: true, paternal_last_name: true } },
        },
      });
    const byMonth = new Map<string, Map<number, EvaluationRow>>();
    for (const row of rows) {
      const key = monthKey(row.year, row.month);
      const bySection = byMonth.get(key) ?? new Map<number, EvaluationRow>();
      bySection.set(row.club_section_id, row);
      byMonth.set(key, bySection);
    }
    return byMonth;
  }

  private stateOf(
    section: SectionRow,
    period: MomPeriod,
    winnerRows: WinnerRow[],
    evaluation: EvaluationRow | undefined,
  ): SectionState {
    const winners = winnerRows
      .map((w) => ({
        user_id: w.user_id,
        name: fullName(w.users),
        image: w.users.user_image ?? null,
        points: w.total_points,
        notified: w.notified,
      }))
      .sort(
        (a, b) => b.points - a.points || a.name.localeCompare(b.name, 'es'),
      );

    // Winners are proof of an evaluation, also in the months before the
    // evaluations table. Without winners only an evaluation row tells "no
    // points" apart from "never evaluated": a month already due without one
    // is not_evaluated, never inferred as none.
    let kind: MomKind;
    if (winners.length > 1) kind = 'tie';
    else if (winners.length === 1) kind = 'winner';
    else if (evaluation) kind = 'none';
    else if (!period.evaluated) kind = 'pending';
    else kind = 'not_evaluated';

    return {
      section,
      kind,
      points: winners[0]?.points ?? evaluation?.top_points ?? null,
      notified: winners.length > 0 ? winners.every((w) => w.notified) : null,
      winners,
      evaluation: evaluation
        ? {
            evaluated_at: evaluation.evaluated_at,
            source: evaluation.source,
            evaluated_by_name: evaluation.evaluator
              ? fullName(evaluation.evaluator) || null
              : null,
          }
        : null,
    };
  }

  private count(states: SectionState[]): MomCounts {
    const counts = emptyCounts();
    for (const s of states) {
      counts.sections += 1;
      counts[s.kind] += 1;
      if (s.kind === 'winner' || s.kind === 'tie' || s.kind === 'none') {
        counts.evaluated += 1;
      }
      if (s.notified === false) counts.unnotified += 1;
    }
    return counts;
  }

  private groupChildren(states: SectionState[], level: TerritoryChildLevel) {
    const groups = new Map<
      number,
      { id: number; name: string; states: SectionState[] }
    >();
    for (const s of states) {
      const ref = territoryChildRef(s.section, level);
      if (!ref) continue;
      const group = groups.get(ref.id) ?? { ...ref, states: [] };
      group.states.push(s);
      groups.set(ref.id, group);
    }
    return [...groups.values()]
      .sort((a, b) => a.name.localeCompare(b.name, 'es'))
      .map((group) => ({
        level,
        id: group.id,
        name: group.name,
        club_count: new Set(group.states.map((s) => s.section.clubs?.club_id))
          .size,
        section_count: group.states.length,
        counts: this.count(group.states),
      }));
  }

  private toRow(s: SectionState) {
    const club = s.section.clubs;
    return {
      club_section_id: s.section.club_section_id,
      club: club ? { club_id: club.club_id, name: club.name } : null,
      club_type: s.section.club_types
        ? {
            club_type_id: s.section.club_types.club_type_id,
            slug: clubTypeSlug(s.section.club_types.name),
            name: s.section.club_types.name,
          }
        : null,
      local_field: club?.local_fields
        ? { id: club.local_fields.local_field_id, name: club.local_fields.name }
        : null,
      kind: s.kind,
      points: s.points,
      notified: s.notified,
      winners: s.winners,
      evaluation: s.evaluation,
    };
  }
}
