import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { ActorScope } from '../../common/authorization/actor-scope';
import {
  localFieldsWhereForActor,
  usersWhereForActor,
} from '../../common/authorization/actor-territory-scope';
import { MemberTerritoryScopeService } from '../../common/authorization/member-territory-scope.service';
import type { ResolvedAuthorizationProfile } from '../../common/services/authorization-context.service';
import {
  AppForbiddenException,
  AppNotFoundException,
} from '../../common/errors/app.exception';
import { ErrorCode } from '../../common/errors/error-codes';
import {
  foldAccents,
  searchTokens,
} from '../../common/search/accent-insensitive';
import type { CertificationEnrollmentStatus } from '../domain/certification-definition.types';
import {
  CLOSED_ENROLLMENT_STATUSES,
  ENROLLMENT_SITUATIONS,
  computeSituation,
  computeWaitingSince,
  maxDate,
  minDate,
  type EnrollmentSituation,
} from '../domain/certification-enrollment-situation';
import type {
  ListCertificationEnrollmentsDto,
  RequirementStatsQueryDto,
} from '../dto/list-certification-enrollments.dto';

export type EnrollmentScopeType =
  'ALL' | 'DIVISION' | 'UNION' | 'LOCAL_FIELD' | 'NONE';

export type EnrollmentScope = {
  type: EnrollmentScopeType;
  local_fields: { local_field_id: number; name: string }[];
};

/** Resolved reach of the actor: response `scope` plus the member predicate. */
type ResolvedScope = {
  scope: EnrollmentScope;
  /** `null` = nobody is visible (empty list, no error). `{}` = everybody. */
  usersWhere: Prisma.usersWhereInput | null;
  /** Canonical "effective club role" predicate for the actor's territory. */
  effectiveAssignment: Prisma.club_role_assignmentsWhereInput;
};

const ALL_STATUSES: CertificationEnrollmentStatus[] = [
  'ENROLLED',
  'IN_PROGRESS',
  'READY_FOR_CLOSEOUT',
  'SUBMITTED_FOR_FINAL_REVIEW',
  'CHANGES_REQUESTED',
  'APPROVED',
  'CERTIFIED',
  'WITHDRAWN',
  'EXPIRED',
];

type VersionSection = {
  section_id: number;
  module_id: number;
  name: string;
  required: boolean;
};

const SCOPE_TYPE: Record<string, EnrollmentScopeType> = {
  all: 'ALL',
  division: 'DIVISION',
  union: 'UNION',
  local_field: 'LOCAL_FIELD',
};

@Injectable()
export class CertificationEnrollmentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly memberScope: MemberTerritoryScopeService,
  ) {}

  // ---------------------------------------------------------------------------
  // SCOPE
  // ---------------------------------------------------------------------------

  /**
   * Same reach as the `user` guard (`usersWhereForActor`), applied to the list:
   * a person belongs to a territory by their own row or by an effective club
   * role. `unconfigured` (and any non-territorial tier) sees nothing, no error.
   */
  private async resolveScope(
    profile: ResolvedAuthorizationProfile,
    localFieldId?: number,
  ): Promise<ResolvedScope> {
    const tier = ActorScope.from(profile).territorialTier();

    if (tier.level === 'unconfigured' || tier.level === 'open') {
      if (localFieldId !== undefined) {
        throw new AppForbiddenException(ErrorCode.GUARD_PERMISSION_DENIED);
      }
      return {
        scope: { type: 'NONE', local_fields: [] },
        usersWhere: null,
        effectiveAssignment: {},
      };
    }

    const localFields = await this.prisma.local_fields.findMany({
      where: localFieldsWhereForActor(tier),
      select: { local_field_id: true, name: true },
      orderBy: { name: 'asc' },
    });
    const scope: EnrollmentScope = {
      type: SCOPE_TYPE[tier.level],
      local_fields: localFields,
    };

    if (
      localFieldId !== undefined &&
      !localFields.some((f) => f.local_field_id === localFieldId)
    ) {
      throw new AppForbiddenException(ErrorCode.GUARD_PERMISSION_DENIED);
    }

    // Super-admin has no territorial cut (`{}`): like union/division, one
    // representative local field (the lowest id) sets the business date.
    const effectiveAssignment =
      tier.level === 'all'
        ? localFields.length > 0
          ? await this.memberScope.effectiveAssignmentForLocalField(
              Math.min(...localFields.map((f) => f.local_field_id)),
            )
          : {}
        : await this.memberScope.effectiveAssignmentForScope(tier);

    if (localFieldId !== undefined) {
      return {
        scope,
        usersWhere: await this.memberScope.memberInLocalFieldsWhere([
          localFieldId,
        ]),
        effectiveAssignment,
      };
    }

    return {
      scope,
      usersWhere: usersWhereForActor(tier, effectiveAssignment),
      effectiveAssignment,
    };
  }

  private async assertCertification(certificationId: number): Promise<void> {
    const certification = await this.prisma.certifications.findUnique({
      where: { certification_id: certificationId },
      select: { certification_id: true },
    });
    if (!certification) {
      throw new AppNotFoundException(ErrorCode.CERT_NOT_FOUND);
    }
  }

  // ---------------------------------------------------------------------------
  // B1. LIST
  // ---------------------------------------------------------------------------

  async list(
    certificationId: number,
    query: ListCertificationEnrollmentsDto,
    profile: ResolvedAuthorizationProfile,
  ) {
    await this.assertCertification(certificationId);

    const page = query.page ?? 1;
    const limit = query.limit ?? 500;
    const { scope, usersWhere, effectiveAssignment } = await this.resolveScope(
      profile,
      query.local_field_id,
    );

    const emptyCounts = () => ({
      total: 0,
      by_situation: Object.fromEntries(
        ENROLLMENT_SITUATIONS.map((s) => [s, 0]),
      ) as Record<EnrollmentSituation, number>,
      by_status: Object.fromEntries(ALL_STATUSES.map((s) => [s, 0])) as Record<
        CertificationEnrollmentStatus,
        number
      >,
    });
    const empty = {
      items: [],
      total: 0,
      page,
      limit,
      counts: emptyCounts(),
      scope,
    };
    if (usersWhere === null) return empty;

    // Active enrollment, or an inactive one that ended (withdrawn / expired).
    const candidates = await this.prisma.users_certifications.findMany({
      where: {
        certification_id: certificationId,
        OR: [{ active: true }, { status: { in: ['WITHDRAWN', 'EXPIRED'] } }],
        users: usersWhere,
      },
      select: {
        enrollment_id: true,
        user_id: true,
        certification_version_id: true,
        status: true,
        active: true,
        enrollment_date: true,
        submitted_at: true,
        approved_at: true,
        certified_at: true,
        expires_at: true,
        modified_at: true,
        users: {
          select: {
            name: true,
            paternal_last_name: true,
            maternal_last_name: true,
            local_field_id: true,
            local_fields: { select: { local_field_id: true, name: true } },
            club_role_assignments: {
              where: {
                ...effectiveAssignment,
                club_section_id: { not: null },
              },
              select: {
                club_sections: {
                  select: {
                    clubs: {
                      select: {
                        name: true,
                        local_field_id: true,
                        local_fields: {
                          select: { local_field_id: true, name: true },
                        },
                      },
                    },
                    club_types: { select: { name: true } },
                  },
                },
              },
              orderBy: [{ start_date: 'desc' }, { assignment_id: 'desc' }],
            },
          },
        },
      },
    });

    // One row per person: the active enrollment, else the latest ended one.
    const byUser = new Map<string, (typeof candidates)[number]>();
    for (const row of candidates) {
      const current = byUser.get(row.user_id);
      if (!current || this.prefers(row, current)) byUser.set(row.user_id, row);
    }
    // Search by name, club or section (accent- and case-insensitive; every
    // word must match somewhere). Done here because the whole scoped set is
    // already loaded and `counts` must follow it.
    const tokens = searchTokens(query.search).map((t) => t.toLowerCase());
    const chosen = [...byUser.values()].filter(
      (r) => tokens.length === 0 || this.matchesSearch(r.users, tokens),
    );
    if (chosen.length === 0) return empty;

    const enrollmentIds = chosen.map((r) => r.enrollment_id);
    const versionIds = [
      ...new Set(chosen.map((r) => r.certification_version_id)),
    ];

    // Aggregate loads for the whole set (no per-row queries).
    const [versions, modules, progressRows, eventRows] = await Promise.all([
      this.prisma.certification_versions.findMany({
        where: { certification_version_id: { in: versionIds } },
        select: { certification_version_id: true, version_number: true },
      }),
      this.prisma.certification_modules.findMany({
        where: { certification_version_id: { in: versionIds }, active: true },
        select: {
          module_id: true,
          certification_version_id: true,
          sort_order: true,
          certification_sections: {
            where: { active: true },
            select: {
              section_id: true,
              name: true,
              required: true,
              sort_order: true,
            },
          },
        },
      }),
      this.prisma.certification_section_progress.findMany({
        where: { enrollment_id: { in: enrollmentIds }, active: true },
        select: {
          enrollment_id: true,
          section_id: true,
          status: true,
          submitted_at: true,
          reviewed_at: true,
          modified_at: true,
        },
      }),
      this.prisma.certification_review_events.groupBy({
        by: ['enrollment_id', 'event_type', 'to_status'],
        where: { enrollment_id: { in: enrollmentIds } },
        _max: { created_at: true },
      }),
    ]);

    const versionNumber = new Map(
      versions.map((v) => [v.certification_version_id, v.version_number]),
    );
    const sectionsByVersion = this.indexVersionSections(modules);

    const progressByEnrollment = new Map<number, typeof progressRows>();
    for (const p of progressRows) {
      if (p.enrollment_id === null) continue;
      const list = progressByEnrollment.get(p.enrollment_id) ?? [];
      list.push(p);
      progressByEnrollment.set(p.enrollment_id, list);
    }
    const eventsByEnrollment = new Map<number, typeof eventRows>();
    for (const e of eventRows) {
      const list = eventsByEnrollment.get(e.enrollment_id) ?? [];
      list.push(e);
      eventsByEnrollment.set(e.enrollment_id, list);
    }

    const built = chosen.map((row) => {
      const sections =
        sectionsByVersion.get(row.certification_version_id) ?? [];
      const sectionById = new Map(sections.map((s) => [s.section_id, s]));
      const progress = (
        progressByEnrollment.get(row.enrollment_id) ?? []
      ).filter((p) => sectionById.has(p.section_id));
      const progressBySection = new Map(progress.map((p) => [p.section_id, p]));
      const events = eventsByEnrollment.get(row.enrollment_id) ?? [];

      // Summary: required requirements of the enrollment's version.
      const summary = {
        total: 0,
        approved: 0,
        submitted: 0,
        changes_requested: 0,
        draft: 0,
        not_started: 0,
      };
      for (const section of sections) {
        if (!section.required) continue;
        summary.total += 1;
        switch (progressBySection.get(section.section_id)?.status) {
          case 'APPROVED':
            summary.approved += 1;
            break;
          case 'SUBMITTED':
            summary.submitted += 1;
            break;
          case 'CHANGES_REQUESTED':
            summary.changes_requested += 1;
            break;
          case 'DRAFT':
            summary.draft += 1;
            break;
          default:
            summary.not_started += 1;
        }
      }

      const submitted = progress
        .filter((p) => p.status === 'SUBMITTED')
        .sort(
          (a, b) =>
            (a.submitted_at?.getTime() ?? 0) - (b.submitted_at?.getTime() ?? 0),
        );
      const changes = progress
        .filter((p) => p.status === 'CHANGES_REQUESTED')
        .sort(
          (a, b) =>
            (a.reviewed_at?.getTime() ?? 0) - (b.reviewed_at?.getTime() ?? 0),
        );

      const nextSection = sections.find((s) => {
        const status = progressBySection.get(s.section_id)?.status;
        return status !== 'APPROVED' && status !== 'SUBMITTED';
      });
      const nextProgress = nextSection
        ? progressBySection.get(nextSection.section_id)
        : undefined;

      const eventMax = (
        predicate: (e: (typeof events)[number]) => boolean,
      ): Date | null =>
        maxDate(...events.filter(predicate).map((e) => e._max.created_at));

      const lastActivityAt =
        maxDate(
          eventMax(() => true),
          ...progress.flatMap((p) => [
            p.modified_at,
            p.submitted_at,
            p.reviewed_at,
          ]),
          row.enrollment_date,
        ) ?? row.enrollment_date;
      const readyAt =
        eventMax((e) => e.to_status === 'READY_FOR_CLOSEOUT') ??
        row.modified_at;
      const closeoutReturnedAt =
        eventMax((e) => e.event_type === 'CLOSEOUT_CHANGES_REQUESTED') ??
        row.modified_at;
      const withdrawnAt = eventMax((e) => e.event_type === 'WITHDRAWN');

      const input = {
        status: row.status,
        lastActivityAt,
        submittedRequirements: submitted.length,
        changesRequestedRequirements: changes.length,
        oldestSubmittedAt: minDate(...submitted.map((p) => p.submitted_at)),
        oldestChangesReviewedAt: minDate(...changes.map((p) => p.reviewed_at)),
        enrollmentSubmittedAt: row.submitted_at,
        enrollmentApprovedAt: row.approved_at,
        readyAt,
        closeoutReturnedAt,
      };
      const situation = computeSituation(input);
      const waitingSince = computeWaitingSince(situation, input);

      const user = row.users;
      const place = this.resolvePlace(user, scope);
      const percent =
        summary.total > 0
          ? Math.round((summary.approved / summary.total) * 100)
          : 0;

      return {
        situation,
        waitingSince,
        lastActivityAt,
        sortName: this.sortName(user),
        item: {
          enrollment_id: row.enrollment_id,
          user_id: row.user_id,
          name: user.name,
          paternal_last_name: user.paternal_last_name ?? null,
          maternal_last_name: user.maternal_last_name ?? null,
          club_name: place.club_name,
          section_name: place.section_name,
          club_type: place.section_name,
          local_field: place.local_field,
          status: row.status,
          progress_percent: Math.min(100, Math.max(0, percent)),
          enrollment_date: row.enrollment_date.toISOString(),
          version_number:
            versionNumber.get(row.certification_version_id) ?? null,
          summary,
          submitted_requirements: submitted.map((p) => ({
            section_id: p.section_id,
            name: sectionById.get(p.section_id)!.name,
            submitted_at: p.submitted_at?.toISOString() ?? null,
          })),
          changes_requested_requirements: changes.map((p) => ({
            section_id: p.section_id,
            name: sectionById.get(p.section_id)!.name,
            reviewed_at: p.reviewed_at?.toISOString() ?? null,
          })),
          next_requirement: nextSection
            ? {
                section_id: nextSection.section_id,
                name: nextSection.name,
                status: nextProgress?.status ?? 'NOT_STARTED',
                draft_saved_at:
                  nextProgress?.status === 'DRAFT'
                    ? nextProgress.modified_at.toISOString()
                    : null,
              }
            : null,
          situation,
          waiting_since: waitingSince.toISOString(),
          last_activity_at: lastActivityAt.toISOString(),
          ready_at: readyAt.toISOString(),
          submitted_at: row.submitted_at?.toISOString() ?? null,
          approved_at: row.approved_at?.toISOString() ?? null,
          certified_at: row.certified_at?.toISOString() ?? null,
          expires_at: row.expires_at?.toISOString() ?? null,
          withdrawn_at: withdrawnAt?.toISOString() ?? null,
        },
      };
    });

    // Counts ignore the `situation` and `status` filters.
    const counts = emptyCounts();
    for (const b of built) {
      counts.total += 1;
      counts.by_situation[b.situation] += 1;
      counts.by_status[b.item.status] += 1;
    }

    const situationRank = new Map(
      ENROLLMENT_SITUATIONS.map((s, i) => [s, i] as const),
    );
    const filtered = built
      .filter(
        (b) =>
          (!query.situation || b.situation === query.situation) &&
          (!query.status || b.item.status === query.status),
      )
      .sort((a, b) => {
        const bySituation =
          situationRank.get(a.situation)! - situationRank.get(b.situation)!;
        if (bySituation !== 0) return bySituation;
        const byDate =
          a.situation === 'cerrado'
            ? b.lastActivityAt.getTime() - a.lastActivityAt.getTime()
            : a.waitingSince.getTime() - b.waitingSince.getTime();
        if (byDate !== 0) return byDate;
        return a.sortName.localeCompare(b.sortName, 'es');
      });

    const items = filtered
      .slice((page - 1) * limit, page * limit)
      .map((b) => b.item);

    return { items, total: filtered.length, page, limit, counts, scope };
  }

  // ---------------------------------------------------------------------------
  // B2. REQUIREMENT STATS
  // ---------------------------------------------------------------------------

  async requirementStats(
    certificationId: number,
    query: RequirementStatsQueryDto,
    profile: ResolvedAuthorizationProfile,
  ) {
    await this.assertCertification(certificationId);
    const { usersWhere } = await this.resolveScope(
      profile,
      query.local_field_id,
    );

    const version = await this.prisma.certification_versions.findFirst({
      where: {
        certification_id: certificationId,
        status: 'PUBLISHED',
        active: true,
      },
      orderBy: { version_number: 'desc' },
      select: { certification_version_id: true },
    });
    if (!version) {
      return { version_id: null, enrollments: 0, sections: [], modules: [] };
    }

    const [modules, enrollments] = await Promise.all([
      this.prisma.certification_modules.findMany({
        where: {
          certification_version_id: version.certification_version_id,
          active: true,
        },
        select: {
          module_id: true,
          certification_version_id: true,
          sort_order: true,
          certification_sections: {
            where: { active: true },
            select: {
              section_id: true,
              name: true,
              required: true,
              sort_order: true,
            },
          },
        },
      }),
      usersWhere === null
        ? Promise.resolve([] as { enrollment_id: number }[])
        : this.prisma.users_certifications.findMany({
            where: {
              certification_id: certificationId,
              certification_version_id: version.certification_version_id,
              active: true,
              status: { notIn: [...CLOSED_ENROLLMENT_STATUSES] },
              users: usersWhere,
            },
            select: { enrollment_id: true },
          }),
    ]);

    const sections =
      this.indexVersionSections(modules).get(
        version.certification_version_id,
      ) ?? [];
    const grouped =
      enrollments.length > 0
        ? await this.prisma.certification_section_progress.groupBy({
            by: ['section_id', 'status'],
            where: {
              enrollment_id: { in: enrollments.map((e) => e.enrollment_id) },
              active: true,
            },
            _count: { _all: true },
          })
        : [];
    // Per enrollment: which sections are APPROVED (to count complete modules).
    const approvedRows =
      enrollments.length > 0
        ? await this.prisma.certification_section_progress.findMany({
            where: {
              enrollment_id: { in: enrollments.map((e) => e.enrollment_id) },
              active: true,
              status: 'APPROVED',
            },
            select: { enrollment_id: true, section_id: true },
          })
        : [];
    const approvedByEnrollment = new Map<number, Set<number>>();
    for (const row of approvedRows) {
      if (row.enrollment_id === null) continue;
      const set = approvedByEnrollment.get(row.enrollment_id) ?? new Set();
      set.add(row.section_id);
      approvedByEnrollment.set(row.enrollment_id, set);
    }
    const moduleStats = [...modules]
      .sort((a, b) => a.sort_order - b.sort_order || a.module_id - b.module_id)
      .map((module) => {
        const required = module.certification_sections
          .filter((s) => s.required ?? true)
          .map((s) => s.section_id);
        const complete = enrollments.filter((e) => {
          const approved = approvedByEnrollment.get(e.enrollment_id);
          return required.every((id) => approved?.has(id));
        }).length;
        return { module_id: module.module_id, complete };
      });

    const counts = new Map<number, Record<string, number>>();
    for (const g of grouped) {
      const bySection = counts.get(g.section_id) ?? {};
      bySection[g.status] = g._count._all;
      counts.set(g.section_id, bySection);
    }

    return {
      version_id: version.certification_version_id,
      enrollments: enrollments.length,
      sections: sections.map((s) => {
        const c = counts.get(s.section_id) ?? {};
        const approved = c.APPROVED ?? 0;
        const submitted = c.SUBMITTED ?? 0;
        const changesRequested = c.CHANGES_REQUESTED ?? 0;
        const draft = c.DRAFT ?? 0;
        return {
          section_id: s.section_id,
          module_id: s.module_id,
          approved,
          submitted,
          changes_requested: changesRequested,
          draft,
          not_started: Math.max(
            0,
            enrollments.length -
              approved -
              submitted -
              changesRequested -
              draft,
          ),
        };
      }),
      modules: moduleStats,
    };
  }

  // ---------------------------------------------------------------------------
  // HELPERS
  // ---------------------------------------------------------------------------

  private matchesSearch(
    user: {
      name: string | null;
      paternal_last_name: string | null;
      maternal_last_name: string | null;
      club_role_assignments: {
        club_sections: {
          clubs: { name: string } | null;
          club_types: { name: string } | null;
        } | null;
      }[];
    },
    tokens: string[],
  ): boolean {
    const haystack = foldAccents(
      [
        user.name,
        user.paternal_last_name,
        user.maternal_last_name,
        ...user.club_role_assignments.flatMap((a) => [
          a.club_sections?.clubs?.name,
          a.club_sections?.club_types?.name,
        ]),
      ]
        .filter(Boolean)
        .join(' '),
    ).toLowerCase();
    return tokens.every((token) => haystack.includes(token));
  }

  /** Active beats ended; among equals the newest enrollment wins. */
  private prefers(
    candidate: {
      active: boolean;
      enrollment_date: Date;
      enrollment_id: number;
    },
    current: { active: boolean; enrollment_date: Date; enrollment_id: number },
  ): boolean {
    if (candidate.active !== current.active) return candidate.active;
    const byDate =
      candidate.enrollment_date.getTime() - current.enrollment_date.getTime();
    if (byDate !== 0) return byDate > 0;
    return candidate.enrollment_id > current.enrollment_id;
  }

  /** Sections of each version, ordered by module sort_order then section sort_order. */
  private indexVersionSections(
    modules: {
      module_id: number;
      certification_version_id: number;
      sort_order: number;
      certification_sections: {
        section_id: number;
        name: string;
        required: boolean | null;
        sort_order: number;
      }[];
    }[],
  ): Map<number, VersionSection[]> {
    const byVersion = new Map<number, VersionSection[]>();
    const ordered = [...modules].sort(
      (a, b) => a.sort_order - b.sort_order || a.module_id - b.module_id,
    );
    for (const module of ordered) {
      const list = byVersion.get(module.certification_version_id) ?? [];
      const sections = [...module.certification_sections].sort(
        (a, b) => a.sort_order - b.sort_order || a.section_id - b.section_id,
      );
      for (const section of sections) {
        list.push({
          section_id: section.section_id,
          module_id: module.module_id,
          name: section.name,
          required: section.required ?? true,
        });
      }
      byVersion.set(module.certification_version_id, list);
    }
    return byVersion;
  }

  /**
   * Club, section and local field of a person. Prefers the effective club
   * assignment inside the actor's scope; falls back to the person's own row.
   */
  private resolvePlace(
    user: {
      local_field_id: number | null;
      local_fields: { local_field_id: number; name: string } | null;
      club_role_assignments: {
        club_sections: {
          clubs: {
            name: string;
            local_field_id: number;
            local_fields: { local_field_id: number; name: string } | null;
          } | null;
          club_types: { name: string } | null;
        } | null;
      }[];
    },
    scope: EnrollmentScope,
  ) {
    const inScope = new Set(scope.local_fields.map((f) => f.local_field_id));
    const assignments = user.club_role_assignments;
    const picked =
      assignments.find(
        (a) =>
          a.club_sections?.clubs &&
          inScope.has(a.club_sections.clubs.local_field_id),
      ) ?? assignments[0];
    const club = picked?.club_sections?.clubs ?? null;
    const localField = club?.local_fields ?? user.local_fields ?? null;
    return {
      club_name: club?.name ?? null,
      section_name: picked?.club_sections?.club_types?.name ?? null,
      local_field: localField
        ? { local_field_id: localField.local_field_id, name: localField.name }
        : null,
    };
  }

  private sortName(user: {
    name: string | null;
    paternal_last_name: string | null;
    maternal_last_name: string | null;
  }): string {
    return [user.name, user.paternal_last_name, user.maternal_last_name]
      .filter(Boolean)
      .join(' ');
  }
}
