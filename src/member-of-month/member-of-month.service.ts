import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  AppConflictException,
  AppNotFoundException,
  AppForbiddenException,
} from '../common/errors/app.exception';
import { ErrorCode } from '../common/errors/error-codes';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { ClubDataRecipientsService } from '../notifications/club-data-recipients.service';
import { AuthorizationContextService } from '../common/services/authorization-context.service';
import { CoordinationService } from '../coordination/coordination.service';
import { AchievementsService } from '../achievements/achievements.service';
import { getScoringWeekRangeForMonth } from '../common/clock/scoring-week';
import { ACHIEVEMENT_EVENTS } from '../achievements/events/achievement-events';
import { GlobalRole, ClubRole } from '../common/authorization/roles';
import {
  clubsWhereForActor,
  resolveActorTerritoryScope,
} from '../common/authorization/actor-territory-scope';
import { ECCLESIASTICAL_YEAR_TIMEZONE } from '../common/services/ecclesiastical-year.service';
import { currentMonthInTimeZone } from '../common/clock/previous-month';
import { loadOperatingSections } from '../reports/operating-sections';
import { findSectionReference } from '../common/reference-data/reference-data';
import { signMemberPhoto } from '../common/services/member-photo';
import { signingOncePerPhoto } from '../common/services/member-photo-signer';
import {
  FILE_STORAGE_SERVICE,
  type FileStorageService,
} from '../common/services/file-storage.service';

/**
 * Section leadership for Member of the month: the only club roles that may
 * trigger the manual evaluation and the ones told about the winners.
 */
const SECTION_DIRECTOR_ROLES: string[] = [
  ClubRole.DIRECTOR,
  ClubRole.DEPUTY_DIRECTOR,
];

const COORDINATOR_ROLES = new Set([
  GlobalRole.COORDINATOR,
  GlobalRole.ZONE_COORDINATOR,
  GlobalRole.GENERAL_COORDINATOR,
]);

export interface MemberResult {
  user_id: string;
  total_points: number;
}

export type MemberOfMonthEvaluationSource = 'auto' | 'manual' | 'year_end';

export interface RunEvaluationOptions {
  source: MemberOfMonthEvaluationSource;
  /** The person who asked for it (manual evaluations); null for the system. */
  evaluatedBy?: string | null;
}

@Injectable()
export class MemberOfMonthService {
  private readonly logger = new Logger(MemberOfMonthService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly notificationsService: NotificationsService,
    private readonly clubDataRecipients: ClubDataRecipientsService,
    private readonly authorizationContext: AuthorizationContextService,
    private readonly achievementsService: AchievementsService,
    private readonly coordinationService: CoordinationService,
    @Inject(FILE_STORAGE_SERVICE)
    private readonly fileStorage: FileStorageService,
  ) {}

  // ============================================================
  // Queries
  // ============================================================

  async getCurrentMemberOfMonth(clubId: number, sectionId: number) {
    await this.validateClubSection(clubId, sectionId);

    const { month, year } = currentMonthInTimeZone(
      new Date(),
      ECCLESIASTICAL_YEAR_TIMEZONE,
    );

    const entries = await this.prisma.member_of_month.findMany({
      where: { club_section_id: sectionId, month, year },
      include: {
        users: {
          select: {
            user_id: true,
            name: true,
            paternal_last_name: true,
            user_image: true,
          },
        },
      },
    });

    if (entries.length === 0) {
      return { month, year, members: null };
    }

    return {
      month,
      year,
      members: await Promise.all(
        entries.map(async (e) => ({
          user_id: e.user_id,
          name: `${e.users.name ?? ''} ${e.users.paternal_last_name ?? ''}`.trim(),
          photo_url: await signMemberPhoto(
            this.fileStorage,
            e.users.user_image,
          ),
          total_points: e.total_points,
        })),
      ),
    };
  }

  async getMemberOfMonthHistory(
    clubId: number,
    sectionId: number,
    page: number = 1,
    limit: number = 12,
  ) {
    await this.validateClubSection(clubId, sectionId);

    // H5: clamp pagination params server-side
    const safePage = Math.max(1, page);
    const safeLimit = Math.min(Math.max(1, limit), 100);
    const skip = (safePage - 1) * safeLimit;

    // H7: paginate over distinct (year, month) periods, then fetch all rows for those periods
    const distinctPeriods = await this.prisma.$queryRaw<
      Array<{ year: number; month: number }>
    >`
      SELECT DISTINCT year, month
      FROM member_of_month
      WHERE club_section_id = ${sectionId}
      ORDER BY year DESC, month DESC
      LIMIT ${safeLimit} OFFSET ${skip}
    `;

    const totalResult = await this.prisma.$queryRaw<Array<{ count: bigint }>>`
      SELECT COUNT(DISTINCT (year, month)) AS count
      FROM member_of_month
      WHERE club_section_id = ${sectionId}
    `;

    const total = Number(totalResult[0]?.count ?? 0);

    if (distinctPeriods.length === 0) {
      return {
        data: [],
        pagination: { page: safePage, limit: safeLimit, total },
      };
    }

    // Fetch all entries for those specific periods using Prisma ORM (safe)
    const periodFilters = distinctPeriods.map((p) => ({
      club_section_id: sectionId,
      year: p.year,
      month: p.month,
    }));

    const entries = await this.prisma.member_of_month.findMany({
      where: {
        OR: periodFilters,
      },
      include: {
        users: {
          select: {
            user_id: true,
            name: true,
            paternal_last_name: true,
            user_image: true,
          },
        },
      },
      orderBy: [{ year: 'desc' }, { month: 'desc' }],
    });

    // Group entries by month/year in the same order as distinctPeriods
    const grouped = new Map<string, typeof entries>();
    for (const entry of entries) {
      const key = `${entry.year}-${entry.month}`;
      if (!grouped.has(key)) grouped.set(key, []);
      grouped.get(key)!.push(entry);
    }

    const signer = signingOncePerPhoto(this.fileStorage);
    const data = await Promise.all(
      distinctPeriods.map(async (period) => {
        const key = `${period.year}-${period.month}`;
        const group = grouped.get(key) ?? [];
        return {
          month: period.month,
          year: period.year,
          members: await Promise.all(
            group.map(async (e) => ({
              user_id: e.user_id,
              name: `${e.users.name ?? ''} ${e.users.paternal_last_name ?? ''}`.trim(),
              photo_url: await signMemberPhoto(signer, e.users.user_image),
              total_points: e.total_points,
            })),
          ),
        };
      }),
    );

    return {
      data,
      pagination: { page: safePage, limit: safeLimit, total },
    };
  }

  async listForAdmin(
    userId: string,
    filters: {
      clubTypeId?: number;
      localFieldId?: number;
      clubId?: number;
      sectionId?: number;
      year?: number;
      month?: number;
      notified?: boolean;
      page?: number;
      limit?: number;
    },
  ) {
    const resolved =
      await this.authorizationContext.resolveUserAuthorization(userId);

    const globalRoles = new Set(
      resolved.authorization.grants.global_roles.map(
        (g: { role_name: string }) => g.role_name.toLowerCase(),
      ),
    );
    const isAdmin =
      globalRoles.has(GlobalRole.ADMIN) ||
      globalRoles.has(GlobalRole.ASSISTANT_ADMIN) ||
      globalRoles.has(GlobalRole.SUPER_ADMIN);
    const isCoordinator =
      !isAdmin && [...COORDINATOR_ROLES].some((role) => globalRoles.has(role));

    // Everyone but super-admin and coordinators lists inside their territory:
    // admin / assistant-admin their anchor; local field, union and division
    // roles their tier. A `local_field_id` / `club_id` filter only narrows it.
    let territoryClubsWhere: Prisma.clubsWhereInput | undefined;
    if (!globalRoles.has(GlobalRole.SUPER_ADMIN) && !isCoordinator) {
      const territory = resolveActorTerritoryScope(resolved);
      if (territory.level === 'open') {
        throw new AppForbiddenException(ErrorCode.ADMIN_USER_SCOPE_MISSING);
      }
      territoryClubsWhere = clubsWhereForActor(territory);
    }

    let coordinatorSectionIds: number[] | undefined;
    if (isCoordinator) {
      coordinatorSectionIds =
        await this.coordinationService.getEffectiveCoordinatorSectionIds(
          userId,
        );
      if (coordinatorSectionIds.length === 0) {
        throw new AppForbiddenException(ErrorCode.ADMIN_USER_SCOPE_MISSING);
      }
    }

    const scopedLocalFieldId: number | undefined = isCoordinator
      ? undefined
      : filters.localFieldId;

    const page = Math.max(1, filters.page ?? 1);
    const limit = Math.min(Math.max(1, filters.limit ?? 20), 100);
    const skip = (page - 1) * limit;

    if (coordinatorSectionIds) {
      const allowedSectionIds =
        filters.sectionId !== undefined
          ? coordinatorSectionIds.filter((id) => id === filters.sectionId)
          : coordinatorSectionIds;

      if (allowedSectionIds.length === 0) {
        return { total: 0, page, limit, items: [] };
      }

      const where: Prisma.member_of_monthWhereInput = {
        ...(filters.year !== undefined && { year: filters.year }),
        ...(filters.month !== undefined && { month: filters.month }),
        ...(filters.notified !== undefined && { notified: filters.notified }),
        club_section: {
          club_section_id: { in: allowedSectionIds },
          ...(filters.clubTypeId !== undefined && {
            club_type_id: filters.clubTypeId,
          }),
          clubs: {
            ...(filters.clubId !== undefined && { club_id: filters.clubId }),
          },
        },
      };

      return this.findAdminList(where, page, limit, skip);
    }

    const where: Prisma.member_of_monthWhereInput = {
      ...(filters.year !== undefined && { year: filters.year }),
      ...(filters.month !== undefined && { month: filters.month }),
      ...(filters.notified !== undefined && { notified: filters.notified }),
      club_section: {
        ...(filters.sectionId !== undefined && {
          club_section_id: filters.sectionId,
        }),
        ...(filters.clubTypeId !== undefined && {
          club_type_id: filters.clubTypeId,
        }),
        clubs: {
          ...(filters.clubId !== undefined && { club_id: filters.clubId }),
          ...(scopedLocalFieldId !== undefined && {
            local_field_id: scopedLocalFieldId,
          }),
          ...(territoryClubsWhere && { AND: [territoryClubsWhere] }),
        },
      },
    };

    return this.findAdminList(where, page, limit, skip);
  }

  private async findAdminList(
    where: Prisma.member_of_monthWhereInput,
    page: number,
    limit: number,
    skip: number,
  ) {
    const [total, rows] = await Promise.all([
      this.prisma.member_of_month.count({ where }),
      this.prisma.member_of_month.findMany({
        where,
        skip,
        take: limit,
        orderBy: [{ year: 'desc' }, { month: 'desc' }],
        include: {
          users: {
            select: {
              user_id: true,
              name: true,
              paternal_last_name: true,
              user_image: true,
            },
          },
          club_section: {
            include: {
              club_types: { select: { name: true } },
              clubs: {
                select: {
                  club_id: true,
                  name: true,
                  local_field_id: true,
                  local_fields: { select: { name: true } },
                },
              },
            },
          },
        },
      }),
    ]);

    const signer = signingOncePerPhoto(this.fileStorage);
    const items = await Promise.all(
      rows.map(async (r) => {
        const fullName =
          `${r.users.name ?? ''} ${r.users.paternal_last_name ?? ''}`.trim();
        return {
          member_of_month_id: r.member_of_month_id,
          user_id: r.user_id,
          user_name: fullName || null,
          user_image: await signMemberPhoto(signer, r.users.user_image),
          club_section_id: r.club_section_id,
          section_name: r.club_section.club_types?.name ?? null,
          club_type: r.club_section.club_types?.name ?? null,
          club_id: r.club_section.clubs?.club_id ?? null,
          club_name: r.club_section.clubs?.name ?? null,
          local_field: r.club_section.clubs?.local_fields?.name ?? null,
          local_field_id: r.club_section.clubs?.local_field_id ?? null,
          month: r.month,
          year: r.year,
          total_points: r.total_points,
          notified: r.notified,
          created_at: r.created_at,
        };
      }),
    );

    return { total, page, limit, items };
  }

  // ============================================================
  // Evaluation
  // ============================================================

  async evaluateMemberOfMonth(
    clubId: number,
    sectionId: number,
    month: number,
    year: number,
    requestingUserId: string,
  ) {
    await this.validateClubSection(clubId, sectionId);
    // C6: Only directors of the section may trigger evaluation
    await this.assertIsDirector(requestingUserId, sectionId);
    // Same universe as the automatic evaluation (`findSectionsToEvaluate`):
    // a section that does not operate the month gets no evaluation row.
    const operating = await loadOperatingSections(
      this.prisma,
      [sectionId],
      [{ year, month }],
    );
    if (!operating.get(`${year}-${month}`)?.has(sectionId)) {
      throw new AppConflictException(ErrorCode.MOM_SECTION_NOT_OPERATING);
    }
    return this.runEvaluation(sectionId, month, year, {
      source: 'manual',
      evaluatedBy: requestingUserId,
    });
  }

  /**
   * Sections the automatic evaluation (monthly cron, year-end closing) still
   * owes a month: they operate it, the universe of the monthly delivery
   * (`loadOperatingSections`), and have no evaluation row for it yet. A
   * section that does not operate the month gets neither an evaluation nor a
   * row.
   */
  async findSectionsToEvaluate(
    year: number,
    month: number,
  ): Promise<{ club_section_id: number; club_type_name: string | null }[]> {
    const [sections, evaluated] = await Promise.all([
      this.prisma.club_sections.findMany({
        where: { main_club_id: { not: null }, clubs: { active: true } },
        select: {
          club_section_id: true,
          club_types: { select: { name: true } },
        },
        orderBy: { club_section_id: 'asc' },
      }),
      this.prisma.member_of_month_evaluations.findMany({
        where: { year, month },
        select: { club_section_id: true },
      }),
    ]);
    const done = new Set(evaluated.map((row) => row.club_section_id));
    const pending = sections.filter(
      (section) => !done.has(section.club_section_id),
    );
    if (pending.length === 0) return [];

    const operating = await loadOperatingSections(
      this.prisma,
      pending.map((section) => section.club_section_id),
      [{ year, month }],
    );
    const operatingIds = operating.get(`${year}-${month}`) ?? new Set<number>();
    return pending
      .filter((section) => operatingIds.has(section.club_section_id))
      .map((section) => ({
        club_section_id: section.club_section_id,
        club_type_name: section.club_types?.name ?? null,
      }));
  }

  /**
   * Core evaluation algorithm. Can be called by the cron job or the manual endpoint.
   * Idempotent: deletes existing rows for the section/month/year before inserting new ones.
   * A re-run (manual run, retry) keeps `notified` for winners who were already
   * congratulated for that month and only notifies the new ones.
   * Every run, with or without winners, upserts the section's row in
   * `member_of_month_evaluations` in the same transaction.
   */
  async runEvaluation(
    sectionId: number,
    month: number,
    year: number,
    options: RunEvaluationOptions = { source: 'auto' },
  ): Promise<{
    winners: MemberResult[];
    section_id: number;
    month: number;
    year: number;
  }> {
    // 1. Scoring weeks whose Saturday falls in the given calendar month
    const weekRange = getScoringWeekRangeForMonth(year, month);

    // 2. Aggregate points per user for that section and week range.
    // Prefer unit-specific weekly_records over unit_id NULL via DISTINCT ON
    // (avoids correlated NOT EXISTS). Filter uses idx_weekly_records_user_year_week.
    const scores = await this.prisma.$queryRaw<MemberResult[]>`
      WITH scoped_members AS (
        -- Scoring participants: active members + captain + secretary,
        -- never the counselors (advisor / substitute advisor).
        SELECT DISTINCT p.user_id, u.unit_id
        FROM (
          SELECT um.user_id, um.unit_id FROM unit_members um WHERE um.active = true
          UNION
          SELECT cu.captain_id, cu.unit_id FROM units cu WHERE cu.captain_id IS NOT NULL
          UNION
          SELECT su.secretary_id, su.unit_id FROM units su WHERE su.secretary_id IS NOT NULL
        ) p
        JOIN units u ON p.unit_id = u.unit_id
          AND u.club_section_id = ${sectionId}
          AND u.active = true
        WHERE p.user_id IS DISTINCT FROM u.advisor_id
          AND p.user_id IS DISTINCT FROM u.substitute_advisor_id
      ),
      preferred_records AS (
        SELECT DISTINCT ON (sm.user_id, sm.unit_id, wr.week)
          sm.user_id,
          wr.record_id
        FROM scoped_members sm
        JOIN weekly_records wr
          ON wr.user_id = sm.user_id
         AND wr.year = ${year}
         AND wr.week >= ${weekRange.startWeek}
         AND wr.week <= ${weekRange.endWeek}
         AND wr.active = true
         AND (wr.unit_id = sm.unit_id OR wr.unit_id IS NULL)
        ORDER BY sm.user_id, sm.unit_id, wr.week, (wr.unit_id IS NOT NULL) DESC, wr.record_id
      )
      SELECT
        pr.user_id,
        COALESCE(SUM(wrs.points), 0)::int AS total_points
      FROM preferred_records pr
      LEFT JOIN weekly_record_scores wrs ON wrs.record_id = pr.record_id
      GROUP BY pr.user_id
      HAVING COALESCE(SUM(wrs.points), 0) > 0
    `;

    if (!scores || scores.length === 0) {
      this.logger.log(
        `No scores found for section ${sectionId}, month ${month}/${year}`,
      );
      await this.prisma.$transaction(async (tx) => {
        await tx.member_of_month.deleteMany({
          where: { club_section_id: sectionId, month, year },
        });
        await this.recordEvaluation(
          tx,
          sectionId,
          year,
          month,
          options,
          0,
          null,
        );
      });
      return { winners: [], section_id: sectionId, month, year };
    }

    // 3. Find max points and all tied winners
    const maxPoints = Math.max(...scores.map((s) => Number(s.total_points)));
    const winners = scores.filter((s) => Number(s.total_points) === maxPoints);

    // 4. Delete + Insert in a transaction (idempotency). Winners already
    // notified for this month keep notified=true, so a re-run does not
    // congratulate them (and their directors) a second time.
    const alreadyNotified = await this.prisma.$transaction(async (tx) => {
      const previous = await tx.member_of_month.findMany({
        where: { club_section_id: sectionId, month, year, notified: true },
        select: { user_id: true },
      });
      const notifiedBefore = new Set(previous.map((row) => row.user_id));

      await tx.member_of_month.deleteMany({
        where: { club_section_id: sectionId, month, year },
      });

      await tx.member_of_month.createMany({
        data: winners.map((w) => ({
          club_section_id: sectionId,
          user_id: w.user_id,
          month,
          year,
          total_points: Number(w.total_points),
          notified: notifiedBefore.has(w.user_id),
        })),
      });

      await this.recordEvaluation(
        tx,
        sectionId,
        year,
        month,
        options,
        winners.length,
        maxPoints,
      );

      return notifiedBefore;
    });

    // 5. Emit achievement event for each winner — fire-and-forget, never blocks.
    // The event is keyed by section + month + user: threshold/collection handlers
    // count every achievement_event_log row, so without a key a re-run (manual
    // run, second tick) would add one more row per winner and inflate
    // "N times member of the month" progress. With the key, the event log row
    // and the queue job are created once and a re-run is a no-op.
    for (const winner of winners) {
      try {
        await this.achievementsService.emitEvent({
          userId: winner.user_id,
          eventType: ACHIEVEMENT_EVENTS.MEMBER_OF_MONTH,
          idempotencyKey: `member-of-month:${sectionId}:${year}-${month}:${winner.user_id}`,
          payload: {
            section_id: sectionId,
            month,
            year,
            total_points: Number(winner.total_points),
          },
        });
      } catch (err) {
        this.logger.warn(
          `Failed to emit ${ACHIEVEMENT_EVENTS.MEMBER_OF_MONTH} for user ${winner.user_id}: ${(err as Error).message}`,
        );
      }
    }

    // 6. Send notifications (non-blocking). Nothing to say when every winner
    // was already notified for this month (same result on a re-run).
    if (winners.some((w) => !alreadyNotified.has(w.user_id))) {
      this.sendMemberOfMonthNotifications(
        sectionId,
        winners,
        month,
        year,
        alreadyNotified,
      ).catch((err) => {
        this.logger.warn(
          `Failed to send member-of-month notifications: ${err.message}`,
        );
      });
    }

    return { winners, section_id: sectionId, month, year };
  }

  private async recordEvaluation(
    tx: Prisma.TransactionClient,
    sectionId: number,
    year: number,
    month: number,
    options: RunEvaluationOptions,
    winnersCount: number,
    topPoints: number | null,
  ): Promise<void> {
    const data = {
      evaluated_at: new Date(),
      source: options.source,
      evaluated_by: options.evaluatedBy ?? null,
      winners_count: winnersCount,
      top_points: topPoints,
    };
    await tx.member_of_month_evaluations.upsert({
      where: {
        club_section_id_year_month: {
          club_section_id: sectionId,
          year,
          month,
        },
      },
      create: { club_section_id: sectionId, year, month, ...data },
      update: data,
    });
  }

  // ============================================================
  // Notifications
  // ============================================================

  private async sendMemberOfMonthNotifications(
    sectionId: number,
    winners: MemberResult[],
    month: number,
    year: number,
    alreadyNotified: ReadonlySet<string> = new Set(),
  ) {
    // Fetch section + club info for notification messages
    const section = await this.prisma.club_sections.findUnique({
      where: { club_section_id: sectionId },
      include: {
        clubs: { select: { club_id: true, name: true } },
        club_types: { select: { name: true } },
      },
    });

    if (!section) return;

    const sectionName = section.club_types?.name ?? 'Sección';
    const clubName = section.clubs?.name ?? 'Club';
    const clubId = section.clubs?.club_id;

    // The congratulation names the club and the section: a teen without a
    // verified guardian or an unknown-age account gets none (FP3-03).
    const reachableWinners = new Set(
      await this.clubDataRecipients.filterClubDataRecipients(
        winners.map((w) => w.user_id),
      ),
    );

    for (const winner of winners) {
      if (!reachableWinners.has(winner.user_id)) continue;
      if (alreadyNotified.has(winner.user_id)) continue;
      try {
        // Notify the elected member
        await this.notificationsService.notifySafe(
          winner.user_id,
          '¡Reconocimiento del mes!',
          `Tu constancia destacó en ${sectionName} de ${clubName}. ¡Fuiste elegido miembro del mes!`,
          {
            type: 'member_of_month',
            club_id: String(clubId ?? ''),
            section_id: String(sectionId),
            month: String(month),
            year: String(year),
          },
          'units:member_of_month',
        );

        // Mark as notified
        await this.prisma.member_of_month.updateMany({
          where: {
            club_section_id: sectionId,
            user_id: winner.user_id,
            month,
            year,
          },
          data: { notified: true },
        });
      } catch (err: unknown) {
        this.logger.warn(
          `Failed to notify winner ${winner.user_id}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    // Notify club directors
    if (clubId) {
      const winnerNames = await this.getWinnerNameList(
        winners.map((w) => w.user_id),
      );
      const pointsLabel = winners[0]
        ? ` con ${winners[0].total_points} puntos`
        : '';
      const directorBody = this.formatDirectorNotificationBody(
        winnerNames,
        sectionName,
        pointsLabel,
      );

      // Get all director role assignments for this section
      const directorAssignments =
        await this.prisma.club_role_assignments.findMany({
          where: {
            club_section_id: sectionId,
            active: true,
            status: 'active',
            roles: {
              role_name: {
                in: SECTION_DIRECTOR_ROLES,
              },
            },
          },
          select: { user_id: true },
        });

      const directorIds =
        await this.clubDataRecipients.filterClubDataRecipients(
          directorAssignments.map((a) => a.user_id),
        );

      for (const directorId of directorIds) {
        try {
          await this.notificationsService.notifySafe(
            directorId,
            '¡Reconocimiento del mes!',
            directorBody,
            {
              type: 'member_of_month_director',
              club_id: String(clubId),
              section_id: String(sectionId),
              month: String(month),
              year: String(year),
            },
            'units:member_of_month_director',
          );
        } catch (err: unknown) {
          this.logger.warn(
            `Failed to notify director ${directorId}: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
    }
  }

  private formatDirectorNotificationBody(
    names: string[],
    sectionName: string,
    pointsLabel: string,
  ): string {
    if (names.length <= 1) {
      const who = names[0] ?? 'Un miembro';
      return `${who} destacó en ${sectionName}${pointsLabel}`;
    }

    return [
      `${names.length} miembros destacaron en ${sectionName}${pointsLabel}.`,
      '',
      ...names,
    ].join('\n');
  }

  private async getWinnerNameList(userIds: string[]): Promise<string[]> {
    const users = await this.prisma.users.findMany({
      where: { user_id: { in: userIds } },
      select: { name: true, paternal_last_name: true },
    });

    return users
      .map((u) => `${u.name ?? ''} ${u.paternal_last_name ?? ''}`.trim())
      .filter((name) => name.length > 0);
  }

  // ============================================================
  // Validation helpers
  // ============================================================

  /**
   * C6: Ensures the requesting user holds a director-level role in the given section.
   * Throws ForbiddenException if no matching active assignment is found.
   */
  private async assertIsDirector(
    userId: string,
    sectionId: number,
  ): Promise<void> {
    const directorAssignment =
      await this.prisma.club_role_assignments.findFirst({
        where: {
          user_id: userId,
          club_section_id: sectionId,
          active: true,
          status: 'active',
          roles: {
            role_name: { in: SECTION_DIRECTOR_ROLES },
          },
        },
        select: { assignment_id: true },
      });

    if (!directorAssignment) {
      throw new AppForbiddenException(ErrorCode.MOM_FORBIDDEN);
    }
  }

  private async validateClubSection(
    clubId: number,
    sectionId: number,
  ): Promise<void> {
    const section = await findSectionReference(this.prisma, sectionId);

    if (!section) {
      throw new AppNotFoundException(ErrorCode.MOM_SECTION_NOT_FOUND);
    }

    if (section.main_club_id !== clubId) {
      throw new AppNotFoundException(ErrorCode.MOM_SECTION_NOT_FOUND);
    }
  }
}
