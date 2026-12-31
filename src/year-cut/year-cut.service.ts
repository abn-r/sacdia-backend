import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { I18nService } from 'nestjs-i18n';
import { PrismaService } from '../prisma/prisma.service';
import { EcclesiasticalYearService } from '../common/services/ecclesiastical-year.service';
import { AuthorizationContextService } from '../common/services/authorization-context.service';
import { AnnualMembershipPolicyService } from '../annual-membership/annual-membership-policy.service';
import { AnnualMembershipService } from '../annual-membership/annual-membership.service';
import { NextClassResolver } from '../classes/next-class.resolver';
import { AppException } from '../common/errors/app.exception';
import { ErrorCode } from '../common/errors/error-codes';
import { ClubRoleEligibilityService } from '../club-role-eligibility/club-role-eligibility.service';
import {
  isAssignmentActivationAllowed,
  lockActivationDependentsAscending,
} from '../membership-requests/assignment-activation-gate';
import { NotificationsService } from '../notifications/notifications.service';
import { closePendingInvestitureAuthorizations } from '../investiture-requests/investiture-year-close';
import { CriticalAuditWriterService } from '../audit-logs/critical-audit-writer.service';
import type {
  AuditJson,
  CriticalAuditEvent,
} from '../audit-logs/critical-audit-writer.service';
import { TemporalContextFactory } from '../common/clock/temporal-context.factory';
import { classifyLocalFieldTimezone } from '../common/validators/iana-timezone.validator';
import { ECCLESIASTICAL_YEAR_TIMEZONE } from '../common/services/ecclesiastical-year.service';
import { ClubRole, GlobalRole } from '../common/authorization/roles';
import { YEAR_END_REASONS } from '../year-end/year-end-closure.types';

const BOARD_ROLE_NAMES = [
  ClubRole.DIRECTOR,
  ClubRole.DEPUTY_DIRECTOR,
  ClubRole.SECRETARY,
  ClubRole.TREASURER,
  ClubRole.SECRETARY_TREASURER,
  // D6: a Guia Mayor counselor in AV/CQ returns to GM like the board roles.
  ClubRole.COUNSELOR,
] as const;

const AV_CQ_TYPE_NAMES = ['Aventureros', 'Conquistadores'] as const;

const EXPIRED_ASSIGNMENT_SELECT = {
  assignment_id: true,
  user_id: true,
  club_section_id: true,
  ecclesiastical_year_id: true,
  end_date: true,
  roles: { select: { role_name: true } },
  ecclesiastical_year: { select: { end_date: true } },
  club_sections: {
    select: {
      main_club_id: true,
      club_type_id: true,
      club_types: { select: { name: true } },
    },
  },
} as const;

type ExpiredAssignment = {
  assignment_id: string;
  user_id: string;
  club_section_id: number | null;
  ecclesiastical_year_id: number;
  end_date: Date | null;
  ecclesiastical_year: { end_date: Date };
  roles: { role_name: string } | null;
  club_sections: {
    main_club_id: number | null;
    club_type_id: number | null;
    club_types: { name: string } | null;
  } | null;
};

type SkippedDirectorPlan = {
  successionId: string;
  sectionId: number;
  code?: string;
};

type ActivatedDirectorPlan = {
  successionId: string;
  sectionId: number;
  successorUserId: string;
  outgoingUserId: string | null;
};

type ScheduledPlanRow = {
  succession_id: string;
  club_section_id: number;
  successor_user_id: string;
  outgoing_assignment_id?: string | null;
  outgoing_assignment?: { user_id: string } | null;
  target_ecclesiastical_year_id?: number;
  effective_date?: Date;
  version?: number;
  attempt_count?: number;
};

/** Per-club context for the durable audit events of a year cut. */
type CutAuditContext = {
  clubId: number;
  localFieldId: number;
  now: Date;
  temporal: NonNullable<CriticalAuditEvent['temporal']>;
};

const DIRECTOR_ALREADY_ACTIVE = 'DIRECTOR_ALREADY_ACTIVE';

type CurrentYear = {
  year_id: number;
  start_date: Date;
  end_date: Date;
};

type DbClient = Prisma.TransactionClient;

export interface YearCutSummary {
  ended: number;
  activated: number;
  returnedNotEnrolled: number;
  typeGraduatesEnrolled: number;
  usersInvalidated: number;
  investiturePendingClosed: number;
}

const EMPTY_SUMMARY: YearCutSummary = {
  ended: 0,
  activated: 0,
  returnedNotEnrolled: 0,
  typeGraduatesEnrolled: 0,
  usersInvalidated: 0,
  investiturePendingClosed: 0,
};

/**
 * Ecclesiastical year cut: end expired club cargos, activate scheduled director
 * plans, and leave returning people as not-enrolled via AnnualMembershipPolicy.
 *
 * Does not activate leftover CRA `designated`. Type graduates (AV→CQ / CQ→GM)
 * are enrolled on the destination before R04 not-enrolled rows are written.
 * An ending AV/CQ administrative role returns to the club's active Guías
 * Mayores section as member inactive. Investiture and a prior GM assignment
 * are not required. A disabled GM section does not invent that link.
 */
@Injectable()
export class YearCutService {
  private readonly logger = new Logger(YearCutService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly ecclesiasticalYear: EcclesiasticalYearService,
    private readonly authorizationContext: AuthorizationContextService,
    private readonly annualMembershipPolicy: AnnualMembershipPolicyService,
    private readonly nextClassResolver: NextClassResolver,
    private readonly annualMembership: AnnualMembershipService,
    private readonly roleEligibility: ClubRoleEligibilityService,
    private readonly notifications: NotificationsService,
    private readonly i18n: I18nService,
    private readonly criticalAudit: CriticalAuditWriterService,
    private readonly temporalContexts: TemporalContextFactory,
  ) {}

  async applyCut(now?: Date): Promise<YearCutSummary> {
    const currentYear = await this.ecclesiasticalYear.getCurrentYear(now);
    const avCqTypeIds = await this.loadAvCqTypeIds();
    const clubIds = await this.collectClubIds(currentYear);
    const swept = await this.sweepEndedInvestiturePending(currentYear);

    if (clubIds.length === 0) {
      if (swept === 0) {
        this.logger.log(
          'YearCut: nothing to process — already applied or no data.',
        );
      } else {
        this.logger.log(
          `YearCut: closed ${swept} investiture authorizations of ended years.`,
        );
      }
      return { ...EMPTY_SUMMARY, investiturePendingClosed: swept };
    }

    const totals: YearCutSummary = { ...EMPTY_SUMMARY };
    const allAffected = new Set<string>();

    for (const clubId of clubIds) {
      const part = await this.cutClub(clubId, currentYear, avCqTypeIds, now);
      totals.ended += part.ended;
      totals.activated += part.activated;
      totals.returnedNotEnrolled += part.returnedNotEnrolled;
      totals.typeGraduatesEnrolled += part.typeGraduatesEnrolled;
      totals.investiturePendingClosed += part.investiturePendingClosed;
      for (const userId of part.affectedUserIds) {
        allAffected.add(userId);
      }
      await this.invalidateQuietly(part.affectedUserIds);
    }
    totals.investiturePendingClosed += swept;

    totals.usersInvalidated = allAffected.size;

    this.logger.log(
      `YearCut complete (year ${currentYear.year_id}): ` +
        `ended=${totals.ended}, activated=${totals.activated}, ` +
        `returnedNotEnrolled=${totals.returnedNotEnrolled}, ` +
        `typeGraduatesEnrolled=${totals.typeGraduatesEnrolled}, ` +
        `investiturePendingClosed=${totals.investiturePendingClosed}, ` +
        `usersInvalidated=${totals.usersInvalidated}`,
    );

    return totals;
  }

  private async loadAvCqTypeIds(): Promise<Set<number>> {
    const clubTypes = await this.prisma.club_types.findMany({
      where: { name: { in: [...AV_CQ_TYPE_NAMES] } },
      select: { club_type_id: true, name: true },
    });
    return new Set((clubTypes ?? []).map((type) => type.club_type_id));
  }

  private expiredWhere(currentYear: CurrentYear, clubId?: number) {
    return {
      status: 'active' as const,
      ecclesiastical_year: {
        end_date: { lt: currentYear.start_date },
      },
      ...(clubId != null ? { club_sections: { main_club_id: clubId } } : {}),
    };
  }

  private async collectClubIds(currentYear: CurrentYear): Promise<number[]> {
    const clubIds = new Set<number>();

    const expired = await this.prisma.club_role_assignments.findMany({
      where: this.expiredWhere(currentYear),
      select: {
        club_sections: { select: { main_club_id: true } },
      },
    });
    for (const row of expired) {
      const clubId = row.club_sections?.main_club_id;
      if (clubId != null) clubIds.add(clubId);
    }

    const plans = await this.prisma.director_succession_plans.findMany({
      where: {
        status: 'scheduled',
        target_ecclesiastical_year_id: currentYear.year_id,
        effective_date: { lte: currentYear.start_date },
      },
      select: {
        club_section: { select: { main_club_id: true } },
      },
    });
    for (const plan of plans) {
      const clubId = plan.club_section?.main_club_id;
      if (clubId != null) clubIds.add(clubId);
    }

    const pending = await this.prisma.club_year_transitions.findMany({
      where: {
        ecclesiastical_year_id: currentYear.year_id,
        status: { not: 'completed' },
      },
      select: { club_id: true },
    });
    for (const row of pending) {
      clubIds.add(row.club_id);
    }

    const endedYears = await this.prisma.ecclesiastical_years.findMany({
      where: { end_date: { lt: currentYear.start_date } },
      select: { year_id: true },
    });
    if (endedYears.length > 0) {
      const pendingInvestiture =
        await this.prisma.investiture_authorization_people.findMany({
          where: {
            status: 'PENDING',
            request: {
              ecclesiastical_year_id: {
                in: endedYears.map((year) => year.year_id),
              },
            },
          },
          select: {
            request: { select: { club_section_id: true } },
          },
        });
      const sectionIds = [
        ...new Set(
          pendingInvestiture.map((person) => person.request.club_section_id),
        ),
      ];
      if (sectionIds.length > 0) {
        const sections = await this.prisma.club_sections.findMany({
          where: { club_section_id: { in: sectionIds } },
          select: { main_club_id: true },
        });
        for (const section of sections) {
          if (section.main_club_id != null) {
            clubIds.add(section.main_club_id);
          }
        }
      }
    }

    return [...clubIds].sort((a, b) => a - b);
  }

  private async sweepEndedInvestiturePending(
    currentYear: CurrentYear,
  ): Promise<number> {
    return this.prisma.$transaction(async (tx) => {
      const endedYears = await tx.ecclesiastical_years.findMany({
        where: { end_date: { lt: currentYear.start_date } },
        select: { year_id: true },
        orderBy: { year_id: 'asc' },
      });
      const yearIds = endedYears.map((year) => year.year_id);
      if (yearIds.length === 0) {
        return 0;
      }
      return closePendingInvestitureAuthorizations(
        tx,
        { ecclesiastical_year_id: { in: yearIds } },
        yearIds,
      );
    });
  }

  private async cutClub(
    clubId: number,
    currentYear: CurrentYear,
    avCqTypeIds: Set<number>,
    now?: Date,
  ): Promise<
    Omit<YearCutSummary, 'usersInvalidated'> & { affectedUserIds: string[] }
  > {
    const skippedPlans: SkippedDirectorPlan[] = [];
    const activatedPlans: ActivatedDirectorPlan[] = [];
    const auditContext = await this.resolveCutAuditContext(clubId, now);
    const result = await this.prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(${clubId}, ${currentYear.year_id})`;
        const investiturePendingClosed = await this.closeEndedInvestiture(
          tx,
          clubId,
          currentYear,
        );

        const existing = await tx.club_year_transitions.findUnique({
          where: {
            club_id_ecclesiastical_year_id: {
              club_id: clubId,
              ecclesiastical_year_id: currentYear.year_id,
            },
          },
          select: { transition_id: true, status: true },
        });

        if (existing?.status === 'completed') {
          return {
            ended: 0,
            activated: 0,
            returnedNotEnrolled: 0,
            typeGraduatesEnrolled: 0,
            affectedUserIds: [] as string[],
            investiturePendingClosed,
          };
        }

        await tx.club_year_transitions.upsert({
          where: {
            club_id_ecclesiastical_year_id: {
              club_id: clubId,
              ecclesiastical_year_id: currentYear.year_id,
            },
          },
          create: {
            club_id: clubId,
            ecclesiastical_year_id: currentYear.year_id,
            status: 'in_progress',
          },
          update: {
            status: 'in_progress',
          },
        });

        const expired = (await tx.club_role_assignments.findMany({
          where: this.expiredWhere(currentYear, clubId),
          select: EXPIRED_ASSIGNMENT_SELECT,
        })) as ExpiredAssignment[];

        const plans = await tx.director_succession_plans.findMany({
          where: {
            status: 'scheduled',
            target_ecclesiastical_year_id: currentYear.year_id,
            effective_date: { lte: currentYear.start_date },
            club_section: { main_club_id: clubId },
          },
          select: {
            succession_id: true,
            club_section_id: true,
            successor_user_id: true,
            outgoing_assignment_id: true,
            outgoing_assignment: { select: { user_id: true } },
            target_ecclesiastical_year_id: true,
            effective_date: true,
            version: true,
            attempt_count: true,
          },
        });

        // Every gate call below (plan activation, type jumps) may lock a
        // dependent. Take all of those locks now, ascending by user_id and
        // before the first write, so this transaction can never wait on a
        // lock out of order against account deletion (detachGuardian) or any
        // other multi-dependent path; the gate calls then re-enter them.
        await lockActivationDependentsAscending(tx, [
          ...plans.map((plan) => plan.successor_user_id),
          ...expired.map((row) => row.user_id),
        ]);

        let ended = 0;
        if (expired.length > 0) {
          ended = await this.closeAssignmentsAtOutgoingEnd(tx, expired);
        }

        const counselors = await tx.class_counselor_assignments.findMany({
          where: {
            active: true,
            club_sections: { main_club_id: clubId },
            ecclesiastical_year: {
              end_date: { lt: currentYear.start_date },
            },
          },
          select: {
            assignment_id: true,
            end_date: true,
            ecclesiastical_year: { select: { end_date: true } },
          },
        });
        await this.closeCounselorsAtOutgoingEnd(tx, counselors);

        const affectedUserIds = new Set<string>(
          expired.map((row) => row.user_id),
        );
        const activated = await this.activateScheduledPlans(
          tx,
          clubId,
          currentYear,
          plans,
          affectedUserIds,
          skippedPlans,
          activatedPlans,
          auditContext,
        );

        const jumpedUserIds = await this.applyTypeGraduates(
          tx,
          currentYear,
          avCqTypeIds,
          expired,
        );
        for (const userId of jumpedUserIds) {
          affectedUserIds.add(userId);
        }

        const returnedNotEnrolled = await this.applyNotEnrolled(
          tx,
          clubId,
          currentYear,
          avCqTypeIds,
          expired,
          jumpedUserIds,
        );

        await tx.club_year_transitions.update({
          where: {
            club_id_ecclesiastical_year_id: {
              club_id: clubId,
              ecclesiastical_year_id: currentYear.year_id,
            },
          },
          data: {
            status: 'completed',
            completed_at: new Date(),
          },
        });

        return {
          ended,
          activated,
          returnedNotEnrolled,
          typeGraduatesEnrolled: jumpedUserIds.size,
          affectedUserIds: Array.from(affectedUserIds),
          investiturePendingClosed,
        };
      },
      { timeout: 60_000 },
    );

    // Only after the club transaction committed: a rolled-back cut must not
    // announce skipped plans. Never throws.
    await this.notifySkippedDirectorPlans(clubId, skippedPlans);
    await this.notifyActivatedDirectorPlans(clubId, activatedPlans);

    return result;
  }

  /**
   * Club + local-field business date for the durable audit events. An unusable
   * local-field timezone falls back to the institutional one.
   */
  private async resolveCutAuditContext(
    clubId: number,
    now?: Date,
  ): Promise<CutAuditContext> {
    const club = await this.prisma.clubs.findUnique({
      where: { club_id: clubId },
      select: {
        local_field_id: true,
        local_fields: { select: { timezone: true } },
      },
    });
    const classified = classifyLocalFieldTimezone(club?.local_fields?.timezone);
    const localFieldId = club?.local_field_id ?? 0;
    const context = this.temporalContexts.forLocalField(
      {
        local_field_id: localFieldId,
        timezone: classified.ok
          ? classified.value
          : ECCLESIASTICAL_YEAR_TIMEZONE,
      },
      now,
    );
    return {
      clubId,
      localFieldId,
      now: context.now,
      temporal: {
        businessDate: context.businessDate,
        businessTimezone: context.businessTimeZone,
      },
    };
  }

  private planAuditSnapshot(
    plan: ScheduledPlanRow,
    status: string,
    extra: AuditJson = {},
  ): AuditJson {
    return {
      succession_id: plan.succession_id,
      club_section_id: plan.club_section_id,
      successor_user_id: plan.successor_user_id,
      target_ecclesiastical_year_id: plan.target_ecclesiastical_year_id ?? null,
      effective_date: plan.effective_date?.toISOString() ?? null,
      outgoing_assignment_id: plan.outgoing_assignment_id ?? null,
      version: plan.version ?? null,
      status,
      ...extra,
    };
  }

  /**
   * Durable audit row for a plan the cut activated or skipped. The actor is
   * the system (`kind: 'system'`, `userId: null`). The key carries the attempt
   * number, so a replay of the same attempt is idempotent.
   */
  private async writePlanAudit(
    tx: DbClient,
    ctx: CutAuditContext,
    currentYear: CurrentYear,
    plan: ScheduledPlanRow,
    outcome:
      | { kind: 'activated'; assignmentId: string }
      | { kind: 'skipped'; code: string },
  ): Promise<void> {
    const attempt = (plan.attempt_count ?? 0) + 1;
    const activated = outcome.kind === 'activated';
    await this.criticalAudit.write(tx, {
      entityType: 'director_succession_plan',
      entityId: plan.succession_id,
      action: activated
        ? 'DIRECTOR_SUCCESSION_ACTIVATED'
        : 'DIRECTOR_SUCCESSION_SKIPPED',
      eventKey: `director-succession:${outcome.kind}:${plan.succession_id}:attempt-${attempt}`,
      actor: {
        kind: 'system',
        userId: null,
        roleName: null,
        scope: { job: 'year-cut', ecclesiastical_year_id: currentYear.year_id },
      },
      target: {
        userId: plan.successor_user_id,
        scope: {
          club_section_id: plan.club_section_id,
          club_id: ctx.clubId,
          local_field_id: ctx.localFieldId,
        },
      },
      before: this.planAuditSnapshot(plan, 'scheduled'),
      after: activated
        ? this.planAuditSnapshot(plan, 'activated', {
            activated_assignment_id: outcome.assignmentId,
            attempt_count: attempt,
          })
        : this.planAuditSnapshot(plan, 'scheduled', {
            block_code: outcome.code,
            attempt_count: attempt,
          }),
      clubId: ctx.clubId,
      summary: activated
        ? `Plan de sucesión de director activado en la sección ${plan.club_section_id}`
        : `Plan de sucesión de director omitido en la sección ${plan.club_section_id} (${outcome.code})`,
      effectiveAt: ctx.now,
      temporal: ctx.temporal,
      correlationId: `year-cut:${currentYear.year_id}:club-${ctx.clubId}`,
      result: activated ? 'succeeded' : 'blocked',
    });
  }

  /** Records a skipped attempt: counters + block code; the plan stays scheduled. */
  private async skipPlan(
    tx: DbClient,
    ctx: CutAuditContext,
    currentYear: CurrentYear,
    plan: ScheduledPlanRow,
    code: string,
    skipped: SkippedDirectorPlan[],
  ): Promise<void> {
    await tx.director_succession_plans.update({
      where: { succession_id: plan.succession_id },
      data: {
        attempt_count: { increment: 1 },
        last_attempt_at: ctx.now,
        block_code: code,
      },
    });
    await this.writePlanAudit(tx, ctx, currentYear, plan, {
      kind: 'skipped',
      code,
    });
    skipped.push({
      successionId: plan.succession_id,
      sectionId: plan.club_section_id,
      code,
    });
  }

  /**
   * Fire-and-forget notice to the new director and (when there was one) the
   * outgoing director. Any failure is logged and swallowed.
   */
  private async notifyActivatedDirectorPlans(
    clubId: number,
    activated: ActivatedDirectorPlan[],
  ): Promise<void> {
    if (activated.length === 0) {
      return;
    }

    try {
      const club = await this.prisma.clubs.findUnique({
        where: { club_id: clubId },
        select: { name: true },
      });
      const clubName = club?.name ?? String(clubId);
      const source = 'system:year_cut_director_plan_activated';

      for (const plan of activated) {
        const args = { club: clubName, sectionId: plan.sectionId };
        const data = {
          type: 'director_plan_activated',
          clubId: String(clubId),
          clubSectionId: String(plan.sectionId),
          successionId: plan.successionId,
        };
        await this.notifications.sendToUser(
          {
            userId: plan.successorUserId,
            title: this.i18n.translate(
              'notifications.notifications.year_cut.director_plan_activated_title',
              { lang: 'es' },
            ),
            body: this.i18n.translate(
              'notifications.notifications.year_cut.director_plan_activated_body',
              { lang: 'es', args },
            ),
            data,
          },
          'system',
          source,
        );
        if (
          plan.outgoingUserId &&
          plan.outgoingUserId !== plan.successorUserId
        ) {
          await this.notifications.sendToUser(
            {
              userId: plan.outgoingUserId,
              title: this.i18n.translate(
                'notifications.notifications.year_cut.director_plan_activated_outgoing_title',
                { lang: 'es' },
              ),
              body: this.i18n.translate(
                'notifications.notifications.year_cut.director_plan_activated_outgoing_body',
                { lang: 'es', args },
              ),
              data: { ...data, type: 'director_plan_outgoing' },
            },
            'system',
            source,
          );
        }
      }
    } catch (error: unknown) {
      this.logger.warn(
        `YearCut: failed to notify activated director plans for club ${clubId}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /**
   * Fire-and-forget alert for director succession plans skipped because the
   * successor is not eligible: the section starts the year without a director.
   * Targets admins and the local field's director-lf / assistant-lf. Any
   * failure is logged and swallowed so the year-cut batch continues.
   */
  private async notifySkippedDirectorPlans(
    clubId: number,
    skipped: SkippedDirectorPlan[],
  ): Promise<void> {
    if (skipped.length === 0) {
      return;
    }

    try {
      const club = await this.prisma.clubs.findUnique({
        where: { club_id: clubId },
        select: { name: true, local_field_id: true },
      });
      const clubName = club?.name ?? String(clubId);
      const title = this.i18n.translate(
        'notifications.notifications.year_cut.director_plan_skipped_title',
        { lang: 'es' },
      );

      for (const plan of skipped) {
        const body = this.i18n.translate(
          'notifications.notifications.year_cut.director_plan_skipped_body',
          {
            lang: 'es',
            args: {
              club: clubName,
              sectionId: plan.sectionId,
              code: plan.code ?? 'unknown',
            },
          },
        );
        const data = {
          type: 'director_plan_skipped',
          clubId: String(clubId),
          clubSectionId: String(plan.sectionId),
          successionId: plan.successionId,
        };
        const source = 'admin:year_cut_director_plan_skipped';

        await this.notifications.sendToGlobalRole(
          [GlobalRole.SUPER_ADMIN, GlobalRole.ADMIN],
          title,
          body,
          data,
          undefined,
          source,
        );
        if (club?.local_field_id) {
          await this.notifications.sendToGlobalRole(
            [GlobalRole.DIRECTOR_LF, GlobalRole.ASSISTANT_LF],
            title,
            body,
            data,
            club.local_field_id,
            source,
          );
        }
      }
    } catch (error: unknown) {
      this.logger.warn(
        `YearCut: failed to notify skipped director plans for club ${clubId}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  private async closeEndedInvestiture(
    tx: DbClient,
    clubId: number,
    currentYear: CurrentYear,
  ): Promise<number> {
    const endedYears = await tx.ecclesiastical_years.findMany({
      where: { end_date: { lt: currentYear.start_date } },
      select: { year_id: true },
    });
    const sections = await tx.club_sections.findMany({
      where: { main_club_id: clubId },
      select: { club_section_id: true },
    });
    if (endedYears.length === 0 || sections.length === 0) {
      return 0;
    }
    const yearIds = endedYears
      .map((year) => year.year_id)
      .sort((left, right) => left - right);
    return closePendingInvestitureAuthorizations(
      tx,
      {
        ecclesiastical_year_id: { in: yearIds },
        club_section_id: {
          in: sections.map((section) => section.club_section_id),
        },
      },
      yearIds,
    );
  }

  private outgoingCloseDate(row: {
    end_date: Date | null;
    ecclesiastical_year: { end_date: Date };
  }): Date {
    const outgoingEnd = row.ecclesiastical_year.end_date;
    if (row.end_date && row.end_date < outgoingEnd) {
      return row.end_date;
    }
    return outgoingEnd;
  }

  private groupIdsByCloseDate<
    T extends {
      assignment_id: string;
      end_date: Date | null;
      ecclesiastical_year: { end_date: Date };
    },
  >(rows: T[]): Map<number, string[]> {
    const groups = new Map<number, string[]>();
    for (const row of rows) {
      const key = this.outgoingCloseDate(row).getTime();
      const ids = groups.get(key);
      if (ids) {
        ids.push(row.assignment_id);
      } else {
        groups.set(key, [row.assignment_id]);
      }
    }
    return groups;
  }

  private async closeAssignmentsAtOutgoingEnd(
    tx: DbClient,
    expired: ExpiredAssignment[],
  ): Promise<number> {
    let ended = 0;
    for (const [time, ids] of this.groupIdsByCloseDate(expired)) {
      const result = await tx.club_role_assignments.updateMany({
        where: {
          assignment_id: { in: ids },
          status: 'active',
        },
        data: {
          active: false,
          status: 'ended',
          end_date: new Date(time),
          modified_at: new Date(),
        },
      });
      ended += result.count;
    }
    return ended;
  }

  private async closeCounselorsAtOutgoingEnd(
    tx: DbClient,
    counselors: Array<{
      assignment_id: string;
      end_date: Date | null;
      ecclesiastical_year: { end_date: Date };
    }>,
  ): Promise<void> {
    if (counselors.length === 0) {
      return;
    }
    for (const [time, ids] of this.groupIdsByCloseDate(counselors)) {
      await tx.class_counselor_assignments.updateMany({
        where: { assignment_id: { in: ids } },
        data: {
          active: false,
          end_date: new Date(time),
          modified_at: new Date(),
        },
      });
    }
  }

  private async activateScheduledPlans(
    tx: DbClient,
    clubId: number,
    currentYear: CurrentYear,
    plans: ScheduledPlanRow[],
    affectedUserIds: Set<string>,
    skipped: SkippedDirectorPlan[],
    activatedPlans: ActivatedDirectorPlan[],
    ctx: CutAuditContext,
  ): Promise<number> {
    if (plans.length === 0) {
      return 0;
    }

    const directorRole = await tx.roles.findFirst({
      where: {
        role_name: ClubRole.DIRECTOR,
        role_category: 'CLUB',
        active: true,
      },
      select: { role_id: true },
    });

    if (!directorRole) {
      this.logger.error(
        `YearCut: director role missing — cannot activate plans for club ${clubId}`,
      );
      return 0;
    }

    let activated = 0;

    for (const plan of plans) {
      const existingActive = await tx.club_role_assignments.findFirst({
        where: {
          club_section_id: plan.club_section_id,
          ecclesiastical_year_id: currentYear.year_id,
          role_id: directorRole.role_id,
          status: 'active',
        },
        select: { assignment_id: true },
      });

      if (existingActive) {
        this.logger.warn(
          `YearCut: section ${plan.club_section_id} already has an active director for year ${currentYear.year_id} — skipping plan ${plan.succession_id}`,
        );
        await this.skipPlan(
          tx,
          ctx,
          currentYear,
          plan,
          DIRECTOR_ALREADY_ACTIVE,
          skipped,
        );
        continue;
      }

      const eligibility = await this.roleEligibility.evaluateAssignment({
        userId: plan.successor_user_id,
        roleName: ClubRole.DIRECTOR,
        clubSectionId: plan.club_section_id,
        db: tx,
      });
      if (!eligibility.allowed) {
        this.logger.warn(
          `YearCut: successor ${plan.successor_user_id} is not eligible for director in section ${plan.club_section_id} (${eligibility.violation?.code}) — skipping plan ${plan.succession_id}`,
        );
        await this.skipPlan(
          tx,
          ctx,
          currentYear,
          plan,
          eligibility.violation?.code ?? 'UNKNOWN',
          skipped,
        );
        continue;
      }

      // A dependent successor needs verified guardian consent; the cut goes on.
      if (!(await isAssignmentActivationAllowed(tx, plan.successor_user_id))) {
        this.logger.warn(
          `YearCut: successor ${plan.successor_user_id} of section ${plan.club_section_id} has no verified guardian consent (${ErrorCode.MR_CONSENT_NOT_VERIFIED}) — skipping plan ${plan.succession_id}`,
        );
        await this.skipPlan(
          tx,
          ctx,
          currentYear,
          plan,
          ErrorCode.MR_CONSENT_NOT_VERIFIED,
          skipped,
        );
        continue;
      }

      const created = await tx.club_role_assignments.create({
        data: {
          user_id: plan.successor_user_id,
          role_id: directorRole.role_id,
          club_section_id: plan.club_section_id,
          ecclesiastical_year_id: currentYear.year_id,
          start_date: currentYear.start_date,
          status: 'active',
          active: true,
        },
        select: { assignment_id: true },
      });

      await tx.director_succession_plans.update({
        where: { succession_id: plan.succession_id },
        data: {
          status: 'activated',
          activated_assignment_id: created.assignment_id,
          activated_at: ctx.now,
          block_code: null,
          attempt_count: { increment: 1 },
          last_attempt_at: ctx.now,
        },
      });
      await this.writePlanAudit(tx, ctx, currentYear, plan, {
        kind: 'activated',
        assignmentId: created.assignment_id,
      });
      activatedPlans.push({
        successionId: plan.succession_id,
        sectionId: plan.club_section_id,
        successorUserId: plan.successor_user_id,
        outgoingUserId: plan.outgoing_assignment?.user_id ?? null,
      });

      affectedUserIds.add(plan.successor_user_id);
      activated += 1;
    }

    return activated;
  }

  private async applyTypeGraduates(
    tx: DbClient,
    currentYear: CurrentYear,
    avCqTypeIds: Set<number>,
    expired: ExpiredAssignment[],
  ): Promise<Set<string>> {
    const jumped = new Set<string>();
    const seen = new Set<string>();

    for (const assignment of expired) {
      if (assignment.club_section_id == null) continue;
      const roleName = assignment.roles?.role_name?.toLowerCase() ?? '';
      const isBoard = (BOARD_ROLE_NAMES as readonly string[]).includes(
        roleName,
      );
      if (
        isBoard &&
        this.isAvCqSection(assignment.club_sections, avCqTypeIds)
      ) {
        continue;
      }

      const key = `${assignment.user_id}:${assignment.club_section_id}`;
      if (seen.has(key)) continue;
      seen.add(key);

      const decision = await this.nextClassResolver.resolve(
        assignment.user_id,
        assignment.club_section_id,
        currentYear.year_id,
      );
      if (
        decision.kind !== 'next_class' ||
        decision.crossed_type !== true ||
        decision.club_section_id === assignment.club_section_id
      ) {
        continue;
      }

      const outcome = await this.annualMembership.writeTypeJumpEnrollment(tx, {
        userId: assignment.user_id,
        destSectionId: decision.club_section_id,
        year: currentYear,
      });
      if (outcome === 'enrolled') {
        jumped.add(assignment.user_id);
      }
    }

    return jumped;
  }

  private async applyNotEnrolled(
    tx: DbClient,
    clubId: number,
    currentYear: CurrentYear,
    avCqTypeIds: Set<number>,
    expired: ExpiredAssignment[],
    jumpedUserIds: Set<string> = new Set(),
  ): Promise<number> {
    const previouslyEnded = (await tx.club_role_assignments.findMany({
      where: {
        status: 'ended',
        club_sections: { main_club_id: clubId },
        OR: [
          { end_date: currentYear.start_date },
          {
            ecclesiastical_year: {
              end_date: { lt: currentYear.start_date },
            },
          },
        ],
        // A person left not enrolled all year is not carried again: the
        // year-end closing ended that row.
        AND: [
          {
            OR: [
              { rejection_reason: null },
              { rejection_reason: { not: YEAR_END_REASONS.notEnrolled } },
            ],
          },
        ],
      },
      select: EXPIRED_ASSIGNMENT_SELECT,
    })) as ExpiredAssignment[];

    const sources = new Map<string, ExpiredAssignment>();
    for (const row of [...expired, ...previouslyEnded]) {
      sources.set(row.assignment_id, row);
    }

    const processed = new Set<string>();
    let returnedNotEnrolled = 0;

    for (const assignment of sources.values()) {
      if (assignment.club_section_id == null) continue;
      if (jumpedUserIds.has(assignment.user_id)) continue;

      const destSectionId = await this.resolveNotEnrolledSection(
        tx,
        assignment,
        avCqTypeIds,
      );
      if (destSectionId == null) continue;

      const key = `${assignment.user_id}:${destSectionId}`;
      if (processed.has(key)) continue;
      processed.add(key);

      try {
        const result = await this.annualMembershipPolicy.ensureNotEnrolled(
          tx,
          assignment.user_id,
          destSectionId,
          currentYear,
        );
        if (result.created) {
          returnedNotEnrolled += 1;
        }
      } catch (error) {
        if (
          error instanceof AppException &&
          error.code === ErrorCode.ANNUAL_MEMBERSHIP_BASE_UNRESOLVED
        ) {
          this.logger.warn(
            `YearCut: unresolved annual base for user ${assignment.user_id} in club ${clubId}`,
          );
          continue;
        }
        throw error;
      }
    }

    return returnedNotEnrolled;
  }

  private async resolveNotEnrolledSection(
    tx: DbClient,
    assignment: ExpiredAssignment,
    avCqTypeIds: Set<number>,
  ): Promise<number | null> {
    const roleName = assignment.roles?.role_name?.toLowerCase() ?? '';
    const isBoard = (BOARD_ROLE_NAMES as readonly string[]).includes(roleName);
    const isAvCq = this.isAvCqSection(assignment.club_sections, avCqTypeIds);

    if (isBoard && isAvCq) {
      const sourceClubId = assignment.club_sections?.main_club_id;
      if (sourceClubId == null || assignment.club_section_id == null) {
        return null;
      }

      try {
        const base = await this.annualMembershipPolicy.resolveBase(
          tx,
          assignment.user_id,
          {
            sourceClubId,
            sourceSectionId: assignment.club_section_id,
          },
        );
        return base.baseSectionId;
      } catch (error) {
        if (
          error instanceof AppException &&
          error.code === ErrorCode.ANNUAL_MEMBERSHIP_BASE_UNRESOLVED
        ) {
          this.logger.warn(
            `YearCut: unresolved GM return base for user ${assignment.user_id}`,
          );
          return null;
        }
        throw error;
      }
    }

    return assignment.club_section_id;
  }

  private isAvCqSection(
    section: ExpiredAssignment['club_sections'],
    avCqTypeIds: Set<number>,
  ): boolean {
    const typeName = section?.club_types?.name;
    if (typeName) {
      return (AV_CQ_TYPE_NAMES as readonly string[]).includes(typeName);
    }
    return (
      section?.club_type_id != null && avCqTypeIds.has(section.club_type_id)
    );
  }

  private async invalidateQuietly(userIds: string[]): Promise<void> {
    for (const userId of userIds) {
      try {
        await this.authorizationContext.invalidateUserAuthorizationCache(
          userId,
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        this.logger.warn(
          `YearCut: cache invalidation failed for ${userId}: ${message}`,
        );
      }
    }
  }
}
