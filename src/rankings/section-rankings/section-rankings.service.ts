import { Injectable, Logger } from '@nestjs/common';
import { VISIBLE_DEPENDENT } from '../../guardianships/guardianship-queries';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import {
  AppForbiddenException,
  AppNotFoundException,
} from '../../common/errors/app.exception';
import { ErrorCode } from '../../common/errors/error-codes';
import { ResolvedAuthorizationProfile } from '../../common/services/authorization-context.service';
import {
  SectionRankingResponseDto,
  type SectionRankingCompositionDto,
  type SectionRankingListResponseDto,
  type SectionRankingSummaryDto,
} from './dto/section-ranking-response.dto';
import { MEMBER_AGG_WHERE } from './services/section-aggregation.service';
import { MemberRankingResponseDto } from '../member-rankings/dto/member-ranking-response.dto';
import {
  RANKING_CLUB_TERRITORY_SELECT,
  type RankingClubTerritory,
  clubInRankingTerritory,
  hasNationalRankingRead,
  rankingTerritoryClubWhere,
  resolveRankingTerritory,
} from '../ranking-territory-scope';

const SECTION_TERRITORY_PERMISSIONS = {
  division: 'section_rankings:read_division',
  union: 'section_rankings:read_union',
};

/** Accepted values of the `sort` query parameter. */
export const SECTION_RANKING_SORTS = {
  rank: 'rank',
  progress_asc: 'progress_asc',
} as const;

export type SectionRankingSort = keyof typeof SECTION_RANKING_SORTS;

interface ListParams {
  profile: ResolvedAuthorizationProfile;
  clubId?: number;
  yearId: number;
  page: number;
  limit: number;
  localFieldId?: number;
  unionId?: number;
  clubTypeId?: number;
  /** Default `rank`: the order the mobile app expects. */
  sort?: SectionRankingSort;
}

const ORDER_BY: Record<
  SectionRankingSort,
  Prisma.SectionRankingOrderByWithRelationInput[]
> = {
  rank: [{ rank_position: { sort: 'asc', nulls: 'last' } }],
  progress_asc: [
    { composite_score_pct: { sort: 'asc', nulls: 'last' } },
    { club_section_id: 'asc' },
  ],
};

const pctOrNull = (value: Prisma.Decimal | number | null): number | null =>
  value === null ? null : Number(value);

@Injectable()
export class SectionRankingsService {
  private readonly logger = new Logger(SectionRankingsService.name);

  constructor(private readonly prisma: PrismaService) {}

  // ========================================
  // LIST — paginated, RBAC scope-filtered
  // ========================================

  async list(params: ListParams): Promise<SectionRankingListResponseDto> {
    const safeLimit = Math.min(Math.max(params.limit, 1), 100); // clamp [1, 100]
    const safePage = Math.max(params.page, 1); // clamp >= 1
    const skip = (safePage - 1) * safeLimit;

    const scopeWhere = this.buildScopeWhere(params.profile, {
      yearId: params.yearId,
      clubId: params.clubId,
    });
    // The scope already sets `club`: filters are ANDed, never spread over it.
    const filters: Prisma.SectionRankingWhereInput[] = [
      ...(params.localFieldId !== undefined
        ? [{ club: { local_field_id: params.localFieldId } }]
        : []),
      ...(params.unionId !== undefined
        ? [{ club: { local_fields: { union_id: params.unionId } } }]
        : []),
      ...(params.clubTypeId !== undefined
        ? [{ club_section: { club_type_id: params.clubTypeId } }]
        : []),
    ];
    const where: Prisma.SectionRankingWhereInput =
      filters.length > 0 ? { AND: [scopeWhere, ...filters] } : scopeWhere;
    this.logger.log(
      `list: year=${params.yearId} page=${safePage} limit=${safeLimit}`,
    );

    const [rows, total, summary] = await Promise.all([
      this.prisma.sectionRanking.findMany({
        where,
        skip,
        take: safeLimit,
        orderBy: ORDER_BY[params.sort ?? 'rank'],
        include: {
          club_section: {
            select: {
              club_type_id: true,
              club_types: { select: { name: true } },
            },
          },
          club: {
            select: {
              name: true,
              local_field_id: true,
              local_fields: { select: { name: true } },
            },
          },
        },
      }),
      this.prisma.sectionRanking.count({ where }),
      this.summarize(where),
    ]);

    const composition = await this.compositionBySection(
      rows.map((r) => r.club_section_id),
      params.yearId,
    );

    return {
      data: rows.map((r) => {
        const dto = SectionRankingResponseDto.fromSectionRanking(r);
        dto.composition = composition.get(r.club_section_id) ?? null;
        return dto;
      }),
      total,
      page: safePage,
      limit: safeLimit,
      summary,
    };
  }

  /** Counts and one average over the filtered sections; never a list. */
  private async summarize(
    where: Prisma.SectionRankingWhereInput,
  ): Promise<SectionRankingSummaryDto> {
    const countWhere = (
      score: Prisma.SectionRankingWhereInput['composite_score_pct'],
    ) =>
      this.prisma.sectionRanking.count({
        where: { AND: [where, { composite_score_pct: score }] },
      });

    const [avg, atLeast70, from50To69, below50, withoutScore] =
      await Promise.all([
        this.prisma.sectionRanking.aggregate({
          where,
          _avg: { composite_score_pct: true },
        }),
        countWhere({ gte: 70 }),
        countWhere({ gte: 50, lt: 70 }),
        countWhere({ lt: 50 }),
        countWhere(null),
      ]);

    return {
      avg_pct: pctOrNull(avg._avg.composite_score_pct),
      at_least_70: atLeast70,
      from_50_to_69: from50To69,
      below_50: below50,
      without_score: withoutScore,
    };
  }

  /**
   * Per section of the page, the average component percentages of the same
   * members its composite averages (MEMBER_AGG_WHERE). One grouped query.
   */
  private async compositionBySection(
    sectionIds: number[],
    yearId: number,
  ): Promise<Map<number, SectionRankingCompositionDto>> {
    const result = new Map<number, SectionRankingCompositionDto>();
    if (sectionIds.length === 0) return result;

    const groups = await this.prisma.enrollmentRanking.groupBy({
      by: ['club_section_id'],
      where: {
        club_section_id: { in: sectionIds },
        ecclesiastical_year_id: yearId,
        ...MEMBER_AGG_WHERE,
      },
      _avg: {
        class_score_pct: true,
        investiture_score_pct: true,
        camporee_score_pct: true,
      },
    });

    for (const group of groups) {
      if (group.club_section_id === null) continue;
      result.set(group.club_section_id, {
        class_pct: pctOrNull(group._avg.class_score_pct),
        investiture_pct: pctOrNull(group._avg.investiture_score_pct),
        camporee_pct: pctOrNull(group._avg.camporee_score_pct),
      });
    }
    return result;
  }

  // ========================================
  // GET MEMBERS — drill-down into a section
  // ========================================

  async getMembers(
    sectionId: number,
    yearId: number,
    profile: ResolvedAuthorizationProfile,
  ): Promise<MemberRankingResponseDto[]> {
    // 1. Load the section to validate scope
    const section = await this.prisma.club_sections.findUnique({
      where: { club_section_id: sectionId },
      include: {
        clubs: { select: RANKING_CLUB_TERRITORY_SELECT },
      },
    });

    if (!section) {
      throw new AppNotFoundException(ErrorCode.MEMBER_RANKING_NOT_FOUND);
    }

    if (!section.clubs) {
      this.logger.warn({
        msg: '[section-rankings] orphan section',
        sectionId,
        ecclesiastical_year_id: yearId,
      });
      throw new AppNotFoundException(ErrorCode.MEMBER_RANKING_NOT_FOUND);
    }

    // 2. Validate caller can see this section's club
    this.validateSectionScope(profile, {
      club_section_id: sectionId,
      club_id: section.clubs.club_id,
      club: section.clubs,
    });

    // 3. Fetch enrollment rankings for this section, ordered by rank_position ASC NULLS LAST
    const rows = await this.prisma.enrollmentRanking.findMany({
      where: {
        club_section_id: sectionId,
        ecclesiastical_year_id: yearId,
        // Frozen and purged dependents are not listed (no profile = stays).
        user: { OR: [{ dependent_profile: { is: null } }, VISIBLE_DEPENDENT] },
      },
      orderBy: [{ rank_position: { sort: 'asc', nulls: 'last' } }],
      include: {
        user: { select: { name: true } },
        club_section: { select: { club_types: { select: { name: true } } } },
        awarded_category: true,
      },
    });

    return rows.map((r) => MemberRankingResponseDto.fromEnrollmentRanking(r));
  }

  // ========================================
  // PRIVATE HELPERS
  // ========================================

  /**
   * Maps caller RBAC permissions (from ResolvedAuthorizationProfile) to a
   * Prisma WHERE clause for the section_rankings table.
   *
   * Permission tiers (highest wins — no read_self for sections):
   *   section_rankings:read_global   → no restriction
   *   section_rankings:read_division → clubs in caller's division
   *   section_rankings:read_union    → clubs in caller's union
   *   section_rankings:read_lf       → clubs in caller's local field(s)
   *   section_rankings:read_club     → caller's club(s) only
   *   Else                           → throw MEMBER_RANKING_SCOPE_DENIED
   */
  private buildScopeWhere(
    profile: ResolvedAuthorizationProfile,
    filters: { yearId: number; clubId?: number },
  ): Prisma.SectionRankingWhereInput {
    const { yearId, clubId } = filters;
    const perms = profile.authorization.effective.permissions;

    const yearFilter: Prisma.SectionRankingWhereInput = {
      ecclesiastical_year_id: yearId,
    };

    // Global access — no restriction
    if (hasNationalRankingRead(profile, 'section_rankings:read_global')) {
      return {
        ...yearFilter,
        ...(clubId !== undefined ? { club_id: clubId } : {}),
      };
    }

    // Division / union access — restrict to clubs in caller's territory
    const territory = resolveRankingTerritory(
      profile,
      SECTION_TERRITORY_PERMISSIONS,
    );
    if (territory) {
      const clubWhere = rankingTerritoryClubWhere(territory);
      if (!clubWhere) return { ecclesiastical_year_id: -1 };
      return {
        ...yearFilter,
        club: clubWhere,
        ...(clubId !== undefined ? { club_id: clubId } : {}),
      };
    }

    // Local-field access — restrict to clubs in caller's local fields
    if (perms.includes('section_rankings:read_lf')) {
      const globalLfId =
        profile.authorization.effective.scope.global.local_field?.id;
      const assignmentLfIds = profile.authorization.grants.club_assignments
        .map((g) => g.scope.local_field?.id)
        .filter((id): id is number => typeof id === 'number');

      const lfIds = Array.from(
        new Set([
          ...(typeof globalLfId === 'number' ? [globalLfId] : []),
          ...assignmentLfIds,
        ]),
      );

      if (lfIds.length === 0) {
        // Explicit deny: caller has read_lf perm but no LF assigned
        return { ecclesiastical_year_id: -1 };
      }

      return {
        ...yearFilter,
        club: { local_field_id: { in: lfIds } },
        ...(clubId !== undefined ? { club_id: clubId } : {}),
      };
    }

    // Club access — restrict to caller's clubs
    if (perms.includes('section_rankings:read_club')) {
      const clubIds = profile.authorization.grants.club_assignments.map(
        (g) => g.club.club_id,
      );

      const effectiveClubIds =
        clubId !== undefined
          ? [clubId].filter((id) => clubIds.includes(id))
          : clubIds;

      if (effectiveClubIds.length === 0) {
        // Requested club not in caller's scope — guarantee zero matches.
        return { ecclesiastical_year_id: -1 };
      }

      return {
        ...yearFilter,
        club_id: { in: effectiveClubIds },
      };
    }

    // No valid section_rankings permission — deny
    throw new AppForbiddenException(ErrorCode.MEMBER_RANKING_SCOPE_DENIED);
  }

  /**
   * Validates that the caller has scope access to see the given section
   * (for the getMembers drill-down endpoint).
   * Throws AppForbiddenException(MEMBER_RANKING_SCOPE_DENIED) on deny.
   */
  private validateSectionScope(
    profile: ResolvedAuthorizationProfile,
    section: {
      club_section_id: number;
      club_id: number;
      club: RankingClubTerritory;
    },
  ): void {
    const perms = profile.authorization.effective.permissions;

    if (hasNationalRankingRead(profile, 'section_rankings:read_global')) return;

    const territory = resolveRankingTerritory(
      profile,
      SECTION_TERRITORY_PERMISSIONS,
    );
    if (territory) {
      if (clubInRankingTerritory(territory, section.club)) return;
      throw new AppForbiddenException(ErrorCode.MEMBER_RANKING_SCOPE_DENIED);
    }

    if (perms.includes('section_rankings:read_lf')) {
      const rowLfId = section.club?.local_field_id ?? null;

      const globalLfId =
        profile.authorization.effective.scope.global.local_field?.id;
      const assignmentLfIds = profile.authorization.grants.club_assignments
        .map((g) => g.scope.local_field?.id)
        .filter((id): id is number => typeof id === 'number');

      const callerLfIds = new Set([
        ...(typeof globalLfId === 'number' ? [globalLfId] : []),
        ...assignmentLfIds,
      ]);

      if (rowLfId !== null && callerLfIds.has(rowLfId)) return;
      throw new AppForbiddenException(ErrorCode.MEMBER_RANKING_SCOPE_DENIED);
    }

    if (perms.includes('section_rankings:read_club')) {
      const clubIds = profile.authorization.grants.club_assignments.map(
        (g) => g.club.club_id,
      );
      if (clubIds.includes(section.club_id)) return;
      throw new AppForbiddenException(ErrorCode.MEMBER_RANKING_SCOPE_DENIED);
    }

    // No valid section_rankings permission — deny
    throw new AppForbiddenException(ErrorCode.MEMBER_RANKING_SCOPE_DENIED);
  }
}
