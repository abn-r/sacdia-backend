import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import {
  AppBadRequestException,
  AppForbiddenException,
  AppNotFoundException,
} from '../../common/errors/app.exception';
import { ErrorCode } from '../../common/errors/error-codes';
import type { ResolvedAuthorizationProfile } from '../../common/services/authorization-context.service';
import {
  actorCanAccessHierarchyScope,
  resolveActorTerritoryScope,
  type ActorTerritoryScope,
} from '../../common/authorization/actor-territory-scope';
import type {
  AnnualRankingCloseToNextDto,
  AnnualRankingTerritorySummaryParentDto,
  AnnualRankingTerritorySummaryRowDto,
  AnnualRankingTierCounts,
} from './dto/annual-ranking-territory-summary-response.dto';
import {
  RankingTierCalculatorService,
  type RankingTierInput,
  type ResolvedRankingTier,
} from './services/ranking-tier-calculator.service';
import {
  leaderboardRowsWhere,
  progressPopulationWhere,
} from './annual-rankings.service';

/** Tier whose lower bound defines "Oro o superior" in supervision counts. */
const GOLD_TIER_SLUG = 'oro';
const CLOSE_TO_NEXT_LIMIT = 5;

/** Accepted values of the `scope` query parameter. */
export const TERRITORY_SUMMARY_SCOPES = { all: 'all' } as const;

export interface TerritorySummaryQuery {
  divisionId?: number;
  unionId?: number;
  localFieldId?: number;
  clubTypeId?: number;
  /** `all`: every division with its unions (super-admin only). */
  scope?: 'all';
  yearId?: number;
}

export interface TerritorySummaryResult {
  data: AnnualRankingTerritorySummaryRowDto[];
  parent: AnnualRankingTerritorySummaryParentDto;
}

interface LocalFieldRef {
  local_field_id: number;
  name: string;
  union_id: number;
}

/** A row (or the parent) and the active local fields it aggregates. */
interface Unit {
  id: number;
  name: string;
  localFieldIds: number[];
  children?: Unit[];
}

interface Plan {
  parent: Pick<AnnualRankingTerritorySummaryParentDto, 'level' | 'id' | 'name'>;
  rowLevel: AnnualRankingTerritorySummaryRowDto['level'];
  rows: Unit[];
  localFields: LocalFieldRef[];
}

interface FieldStats {
  clubIds: Set<number>;
  sectionsCount: number;
  configured: boolean;
  evaluatedCount: number;
  byTier: Map<string, number>;
  goldClubIds: Set<number>;
  oldestCalculatedAt: Date | null;
}

interface CloseCandidate {
  club_id: number;
  club_section_id: number;
  local_field_id: number;
  next_tier_slug: string;
  points_to_reach: number;
}

interface Computed {
  stats: Map<number, FieldStats>;
  /** Null when the year has no snapshot rows (unknown, not zero). */
  tierSlugs: string[] | null;
  goldCountable: boolean;
  filteredByType: boolean;
  closeToNext: AnnualRankingCloseToNextDto[];
}

/**
 * Annual progress per child territory for the supervision drill-down
 * (Todo -> Divisiones -> Uniones -> Campos Locales) plus a parent block with
 * totals. No live scoring: grouped reads of children, configs, the section
 * population, the evaluated enrollments and the nightly snapshots.
 */
@Injectable()
export class AnnualRankingTerritorySummaryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tierCalculator: RankingTierCalculatorService,
  ) {}

  async getSummary(
    query: TerritorySummaryQuery,
    profile?: ResolvedAuthorizationProfile,
  ): Promise<TerritorySummaryResult> {
    const scope = resolveActorTerritoryScope(profile);

    if (query.scope === 'all') {
      if (
        query.divisionId !== undefined ||
        query.unionId !== undefined ||
        query.localFieldId !== undefined
      ) {
        throw new AppBadRequestException(
          ErrorCode.ANNUAL_RANKING_SCOPE_INVALID,
        );
      }
      if (scope.level !== 'all') {
        throw new AppForbiddenException(ErrorCode.GUARD_PERMISSION_DENIED);
      }
      const yearId = await this.resolveYearId(query.yearId);
      return this.compute(await this.planAll(), yearId, query.clubTypeId);
    }

    if (query.localFieldId !== undefined) {
      if (query.divisionId !== undefined || query.unionId !== undefined) {
        throw new AppBadRequestException(
          ErrorCode.ANNUAL_RANKING_SCOPE_INVALID,
        );
      }
      const plan = await this.planLocalField(scope, query.localFieldId);
      const yearId = await this.resolveYearId(query.yearId);
      return this.compute(plan, yearId, query.clubTypeId);
    }

    // Without union_id the parent is the actor's own unit: a division actor
    // gets its unions, a union actor its local fields. The route never takes
    // a division_id (no tenant binding exists for divisions), so a division
    // is always the caller's own.
    let { divisionId, unionId } = query;
    if (divisionId === undefined && unionId === undefined) {
      if (scope.level === 'division') divisionId = scope.divisionId;
      else if (scope.level === 'union') unionId = scope.unionId;
    }
    if ((divisionId === undefined) === (unionId === undefined)) {
      if (scope.level === 'unconfigured') {
        throw new AppForbiddenException(ErrorCode.ADMIN_USER_SCOPE_MISSING);
      }
      if (scope.level === 'local_field') {
        throw new AppForbiddenException(ErrorCode.GUARD_PERMISSION_DENIED);
      }
      throw new AppBadRequestException(ErrorCode.ANNUAL_RANKING_SCOPE_INVALID);
    }

    await this.assertInScope(scope, divisionId, unionId);

    const yearId = await this.resolveYearId(query.yearId);
    const plan =
      divisionId !== undefined
        ? await this.planDivision(divisionId)
        : await this.planUnion(unionId as number);
    return this.compute(plan, yearId, query.clubTypeId);
  }

  private async assertInScope(
    scope: ActorTerritoryScope,
    divisionId: number | undefined,
    unionId: number | undefined,
  ): Promise<void> {
    if (scope.level === 'all' || scope.level === 'open') return;
    if (scope.level === 'unconfigured') {
      throw new AppForbiddenException(ErrorCode.ADMIN_USER_SCOPE_MISSING);
    }
    // A local-field actor has no child level to drill into.
    if (scope.level === 'local_field') {
      throw new AppForbiddenException(ErrorCode.GUARD_PERMISSION_DENIED);
    }

    if (divisionId !== undefined) {
      if (scope.level !== 'division' || scope.divisionId !== divisionId) {
        throw new AppForbiddenException(ErrorCode.GUARD_PERMISSION_DENIED);
      }
      return;
    }

    if (scope.level === 'union') {
      if (scope.unionId !== unionId) {
        throw new AppForbiddenException(ErrorCode.GUARD_PERMISSION_DENIED);
      }
      return;
    }

    const union = await this.prisma.unions.findUnique({
      where: { union_id: unionId as number },
      select: { division_id: true },
    });
    if (!union || union.division_id !== scope.divisionId) {
      throw new AppForbiddenException(ErrorCode.GUARD_PERMISSION_DENIED);
    }
  }

  private async resolveYearId(yearId: number | undefined): Promise<number> {
    const select = { year_id: true } as const;
    const year =
      yearId !== undefined
        ? await this.prisma.ecclesiastical_years.findUnique({
            where: { year_id: yearId },
            select,
          })
        : await this.prisma.ecclesiastical_years.findFirst({
            where: { active: true },
            orderBy: { start_date: 'desc' },
            select,
          });

    if (!year) throw new AppNotFoundException(ErrorCode.RECORD_NOT_FOUND);
    return year.year_id;
  }

  // ---------------------------------------------------------------------
  // Plans: which local fields feed each row and the parent
  // ---------------------------------------------------------------------

  private async planAll(): Promise<Plan> {
    const divisions = await this.prisma.divisions.findMany({
      where: { active: true },
      select: { division_id: true, name: true },
      orderBy: { name: 'asc' },
    });
    const unions = await this.prisma.unions.findMany({
      where: {
        division_id: { in: divisions.map((d) => d.division_id) },
        active: true,
      },
      select: { union_id: true, name: true, division_id: true },
      orderBy: { name: 'asc' },
    });
    const localFields = await this.findActiveLocalFields(
      unions.map((u) => u.union_id),
    );
    const fieldsOfUnion = this.groupFieldsByUnion(localFields);

    const rows = divisions.map((division) => {
      const children = unions
        .filter((u) => u.division_id === division.division_id)
        .map((u) => ({
          id: u.union_id,
          name: u.name,
          localFieldIds: fieldsOfUnion.get(u.union_id) ?? [],
        }));
      return {
        id: division.division_id,
        name: division.name,
        localFieldIds: children.flatMap((c) => c.localFieldIds),
        children,
      };
    });

    return {
      parent: { level: 'all', id: null, name: '' },
      rowLevel: 'division',
      rows,
      localFields,
    };
  }

  private async planDivision(divisionId: number): Promise<Plan> {
    const [division, unions] = await Promise.all([
      this.prisma.divisions.findUnique({
        where: { division_id: divisionId },
        select: { name: true },
      }),
      this.prisma.unions.findMany({
        where: { division_id: divisionId, active: true },
        select: { union_id: true, name: true },
        orderBy: { name: 'asc' },
      }),
    ]);
    const localFields = await this.findActiveLocalFields(
      unions.map((u) => u.union_id),
    );
    const fieldsOfUnion = this.groupFieldsByUnion(localFields);

    return {
      parent: { level: 'division', id: divisionId, name: division?.name ?? '' },
      rowLevel: 'union',
      rows: unions.map((u) => ({
        id: u.union_id,
        name: u.name,
        localFieldIds: fieldsOfUnion.get(u.union_id) ?? [],
      })),
      localFields,
    };
  }

  private async planUnion(unionId: number): Promise<Plan> {
    const [union, localFields] = await Promise.all([
      this.prisma.unions.findUnique({
        where: { union_id: unionId },
        select: { name: true },
      }),
      this.prisma.local_fields.findMany({
        where: { union_id: unionId, active: true },
        select: { local_field_id: true, name: true, union_id: true },
        orderBy: { name: 'asc' },
      }),
    ]);

    return {
      parent: { level: 'union', id: unionId, name: union?.name ?? '' },
      rowLevel: 'local_field',
      rows: localFields.map((lf) => ({
        id: lf.local_field_id,
        name: lf.name,
        localFieldIds: [lf.local_field_id],
      })),
      localFields,
    };
  }

  /** One local field: no child rows, only the parent block. */
  private async planLocalField(
    scope: ActorTerritoryScope,
    localFieldId: number,
  ): Promise<Plan> {
    if (scope.level === 'unconfigured') {
      throw new AppForbiddenException(ErrorCode.ADMIN_USER_SCOPE_MISSING);
    }
    const localField = await this.prisma.local_fields.findUnique({
      where: { local_field_id: localFieldId },
      select: {
        local_field_id: true,
        name: true,
        union_id: true,
        unions: { select: { division_id: true } },
      },
    });
    if (
      !localField ||
      !actorCanAccessHierarchyScope(scope, {
        local_field_id: localField.local_field_id,
        union_id: localField.union_id,
        division_id: localField.unions?.division_id ?? null,
      })
    ) {
      throw new AppForbiddenException(ErrorCode.GUARD_PERMISSION_DENIED);
    }

    return {
      parent: {
        level: 'local_field',
        id: localField.local_field_id,
        name: localField.name,
      },
      rowLevel: 'local_field',
      rows: [],
      localFields: [
        {
          local_field_id: localField.local_field_id,
          name: localField.name,
          union_id: localField.union_id,
        },
      ],
    };
  }

  private findActiveLocalFields(unionIds: number[]): Promise<LocalFieldRef[]> {
    return this.prisma.local_fields.findMany({
      where: { union_id: { in: unionIds }, active: true },
      select: { local_field_id: true, name: true, union_id: true },
      orderBy: { name: 'asc' },
    });
  }

  private groupFieldsByUnion(localFields: LocalFieldRef[]) {
    const byUnion = new Map<number, number[]>();
    for (const lf of localFields) {
      const list = byUnion.get(lf.union_id) ?? [];
      list.push(lf.local_field_id);
      byUnion.set(lf.union_id, list);
    }
    return byUnion;
  }

  // ---------------------------------------------------------------------
  // Metrics
  // ---------------------------------------------------------------------

  private async compute(
    plan: Plan,
    yearId: number,
    clubTypeId: number | undefined,
  ): Promise<TerritorySummaryResult> {
    const computed = await this.computeFieldStats(
      plan.localFields,
      yearId,
      clubTypeId,
    );

    const toRow = (
      unit: Unit,
      level: AnnualRankingTerritorySummaryRowDto['level'],
    ): AnnualRankingTerritorySummaryRowDto => {
      const metrics = this.aggregate(unit.localFieldIds, computed);
      return {
        id: unit.id,
        name: unit.name,
        clubs_count: metrics.clubsCount,
        configured: metrics.configured_fields_count > 0,
        gold_or_better_count: metrics.goldOrBetter,
        progress_calculated_at: metrics.progress_calculated_at,
        fields_count: metrics.fields_count,
        configured_fields_count: metrics.configured_fields_count,
        sections_count: metrics.sections_count,
        evaluated_count: metrics.evaluated_count,
        without_evaluated_folder_count: metrics.without_evaluated_folder_count,
        by_tier: metrics.by_tier,
        level,
        ...(unit.children
          ? { children: unit.children.map((c) => toRow(c, 'union')) }
          : {}),
      };
    };

    const parentMetrics = this.aggregate(
      plan.localFields.map((lf) => lf.local_field_id),
      computed,
    );

    return {
      data: plan.rows.map((row) => toRow(row, plan.rowLevel)),
      parent: {
        ...plan.parent,
        fields_count: parentMetrics.fields_count,
        configured_fields_count: parentMetrics.configured_fields_count,
        sections_count: parentMetrics.sections_count,
        evaluated_count: parentMetrics.evaluated_count,
        without_evaluated_folder_count:
          parentMetrics.without_evaluated_folder_count,
        by_tier: parentMetrics.by_tier,
        progress_calculated_at: parentMetrics.progress_calculated_at,
        close_to_next: computed.closeToNext,
      },
    };
  }

  private aggregate(localFieldIds: number[], computed: Computed) {
    let clubsCount = 0;
    let sectionsCount = 0;
    let configuredFields = 0;
    let evaluated = 0;
    let gold = 0;
    let oldest: Date | null = null;
    const byTier = new Map<string, number>();

    for (const id of localFieldIds) {
      const stats = computed.stats.get(id);
      if (!stats) continue;
      // A club belongs to one local field: per-field sets never overlap.
      clubsCount += stats.clubIds.size;
      sectionsCount += stats.sectionsCount;
      if (stats.configured) configuredFields += 1;
      evaluated += stats.evaluatedCount;
      gold += stats.goldClubIds.size;
      if (
        stats.oldestCalculatedAt &&
        (!oldest || stats.oldestCalculatedAt < oldest)
      ) {
        oldest = stats.oldestCalculatedAt;
      }
      for (const [slug, count] of stats.byTier) {
        byTier.set(slug, (byTier.get(slug) ?? 0) + count);
      }
    }

    const sections = computed.filteredByType ? sectionsCount : clubsCount;
    let tierCounts: AnnualRankingTierCounts | null = null;
    if (computed.tierSlugs) {
      tierCounts = { none: byTier.get('none') ?? 0 };
      for (const slug of computed.tierSlugs) {
        tierCounts[slug] = byTier.get(slug) ?? 0;
      }
    }

    return {
      clubsCount,
      goldOrBetter: computed.goldCountable ? gold : null,
      fields_count: localFieldIds.length,
      configured_fields_count: configuredFields,
      sections_count: sections,
      evaluated_count: evaluated,
      without_evaluated_folder_count: Math.max(0, sections - evaluated),
      by_tier: tierCounts,
      progress_calculated_at: oldest?.toISOString() ?? null,
    };
  }

  private async computeFieldStats(
    localFields: LocalFieldRef[],
    yearId: number,
    clubTypeId: number | undefined,
  ): Promise<Computed> {
    const stats = new Map<number, FieldStats>(
      localFields.map((lf) => [
        lf.local_field_id,
        {
          clubIds: new Set(),
          sectionsCount: 0,
          configured: false,
          evaluatedCount: 0,
          byTier: new Map(),
          goldClubIds: new Set(),
          oldestCalculatedAt: null,
        },
      ]),
    );
    const filteredByType = clubTypeId !== undefined;
    if (localFields.length === 0) {
      return {
        stats,
        tierSlugs: null,
        goldCountable: false,
        filteredByType,
        closeToNext: [],
      };
    }

    const localFieldIds = localFields.map((lf) => lf.local_field_id);
    const unionOfLocalField = new Map(
      localFields.map((lf) => [lf.local_field_id, lf.union_id]),
    );
    const unionIds = [...new Set(unionOfLocalField.values())];
    const typeFilter = filteredByType ? { club_type_id: clubTypeId } : {};

    const [configs, sections, evaluated, anySnapshot, snapshots, tierRows] =
      await Promise.all([
        this.prisma.annual_ranking_configs.findMany({
          where: {
            active: true,
            ecclesiastical_year_id: yearId,
            ...typeFilter,
            OR: [
              { local_field_id: { in: localFieldIds } },
              { union_id: { in: unionIds }, local_field_id: null },
            ],
          },
          select: { union_id: true, local_field_id: true },
        }),
        this.prisma.club_sections.findMany({
          where: progressPopulationWhere({ localFieldIds, clubTypeId }),
          select: {
            clubs: { select: { club_id: true, local_field_id: true } },
          },
        }),
        this.prisma.club_annual_rankings.findMany({
          where: leaderboardRowsWhere({ yearId, clubTypeId, localFieldIds }),
          select: {
            club_enrollment_id: true,
            hierarchy_context: { select: { local_field_id: true } },
            club_enrollment: {
              select: {
                club_section: {
                  select: { clubs: { select: { local_field_id: true } } },
                },
              },
            },
          },
        }),
        this.prisma.annual_ranking_progress_snapshots.findFirst({
          where: { ecclesiastical_year_id: yearId },
          select: { club_enrollment_id: true },
        }),
        this.prisma.annual_ranking_progress_snapshots.findMany({
          where: {
            ecclesiastical_year_id: yearId,
            local_field_id: { in: localFieldIds },
            ...typeFilter,
          },
          select: {
            club_enrollment_id: true,
            club_section_id: true,
            club_id: true,
            local_field_id: true,
            current_points: true,
            max_points: true,
            calculated_at: true,
          },
        }),
        this.prisma.ranking_tiers.findMany({
          where: { active: true },
          orderBy: [{ sort_order: 'asc' }],
        }),
      ]);

    // A union-level config is inherited by every local field of that union.
    for (const config of configs) {
      const configured =
        config.local_field_id !== null
          ? [config.local_field_id]
          : localFieldIds.filter(
              (id) => unionOfLocalField.get(id) === config.union_id,
            );
      for (const id of configured) {
        const field = stats.get(id);
        if (field) field.configured = true;
      }
    }

    for (const { clubs } of sections) {
      if (!clubs) continue;
      const field = stats.get(clubs.local_field_id);
      if (!field) continue;
      field.clubIds.add(clubs.club_id);
      field.sectionsCount += 1;
    }

    const evaluatedIds = new Set<string>();
    for (const row of evaluated) {
      const fieldId =
        row.hierarchy_context?.local_field_id ??
        row.club_enrollment?.club_section?.clubs?.local_field_id;
      const field = fieldId != null ? stats.get(fieldId) : undefined;
      if (!field) continue;
      field.evaluatedCount += 1;
      evaluatedIds.add(row.club_enrollment_id);
    }

    const tiers: RankingTierInput[] = tierRows.map((row) => ({
      name: row.name,
      slug: row.slug,
      bandPercentage: Number(row.band_percentage),
      order: row.sort_order,
    }));
    const hasSnapshots = anySnapshot !== null;
    const goldCountable =
      hasSnapshots && tiers.some((t) => t.slug === GOLD_TIER_SLUG);

    const goldFromPointsByMax = new Map<number, number | null>();
    const resolvedByPoints = new Map<string, ResolvedRankingTier>();
    const closeCandidates: CloseCandidate[] = [];

    for (const snapshot of snapshots) {
      const field = stats.get(snapshot.local_field_id);
      if (!field) continue;

      if (
        !field.oldestCalculatedAt ||
        snapshot.calculated_at < field.oldestCalculatedAt
      ) {
        field.oldestCalculatedAt = snapshot.calculated_at;
      }

      const usable = snapshot.max_points > 0 && tiers.length > 0;

      if (goldCountable && snapshot.max_points > 0) {
        let goldFrom = goldFromPointsByMax.get(snapshot.max_points);
        if (goldFrom === undefined) {
          goldFrom =
            this.tierCalculator
              .deriveRanges({ maxPoints: snapshot.max_points, tiers })
              .find((range) => range.slug === GOLD_TIER_SLUG)?.fromPoints ??
            null;
          goldFromPointsByMax.set(snapshot.max_points, goldFrom);
        }
        if (goldFrom !== null && snapshot.current_points >= goldFrom) {
          field.goldClubIds.add(snapshot.club_id);
        }
      }

      if (!evaluatedIds.has(snapshot.club_enrollment_id)) continue;

      const resolved = usable
        ? this.resolveCached(resolvedByPoints, snapshot, tiers)
        : null;
      const slug = resolved?.currentTier?.slug ?? 'none';
      field.byTier.set(slug, (field.byTier.get(slug) ?? 0) + 1);

      if (resolved?.nextTier && resolved.pointsToNextTier !== null) {
        closeCandidates.push({
          club_id: snapshot.club_id,
          club_section_id: snapshot.club_section_id,
          local_field_id: snapshot.local_field_id,
          next_tier_slug: resolved.nextTier.slug,
          points_to_reach: resolved.pointsToNextTier,
        });
      }
    }

    return {
      stats,
      tierSlugs: hasSnapshots ? tiers.map((t) => t.slug) : null,
      goldCountable,
      filteredByType,
      closeToNext: await this.closeToNext(closeCandidates, localFields),
    };
  }

  /** Tier bands depend only on max_points; cache per (max, current) pair. */
  private resolveCached(
    cache: Map<string, ResolvedRankingTier>,
    snapshot: { current_points: number; max_points: number },
    tiers: RankingTierInput[],
  ): ResolvedRankingTier {
    const key = `${snapshot.max_points}:${snapshot.current_points}`;
    let resolved = cache.get(key);
    if (!resolved) {
      resolved = this.tierCalculator.resolveTier({
        currentPoints: snapshot.current_points,
        maxPoints: snapshot.max_points,
        tiers,
      });
      cache.set(key, resolved);
    }
    return resolved;
  }

  private async closeToNext(
    candidates: CloseCandidate[],
    localFields: LocalFieldRef[],
  ): Promise<AnnualRankingCloseToNextDto[]> {
    const top = candidates
      .sort(
        (a, b) =>
          a.points_to_reach - b.points_to_reach ||
          a.club_section_id - b.club_section_id,
      )
      .slice(0, CLOSE_TO_NEXT_LIMIT);
    if (top.length === 0) return [];

    const clubs = await this.prisma.clubs.findMany({
      where: { club_id: { in: [...new Set(top.map((c) => c.club_id))] } },
      select: { club_id: true, name: true },
    });
    const clubName = new Map(clubs.map((c) => [c.club_id, c.name]));
    const fieldName = new Map(
      localFields.map((lf) => [lf.local_field_id, lf.name]),
    );

    return top.map((c) => ({
      club_id: c.club_id,
      club_name: clubName.get(c.club_id) ?? '',
      club_section_id: c.club_section_id,
      local_field_id: c.local_field_id,
      local_field_name: fieldName.get(c.local_field_id) ?? '',
      next_tier_slug: c.next_tier_slug,
      points_to_reach: c.points_to_reach,
    }));
  }
}
