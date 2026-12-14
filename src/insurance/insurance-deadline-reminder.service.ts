import { Injectable, Logger, Optional } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { DistributedLockService } from '../common/services/distributed-lock.service';
import { CronRunLogger } from '../common/services/cron-run-logger.service';
import { manualTriggerPayload } from '../common/services/cron-run-context';
import { ClubRole, GlobalRole } from '../common/authorization/roles';
import { isIanaTimezone } from '../common/validators/iana-timezone.validator';
import { spanishMonthName } from '../common/utils/spanish-months';
import {
  BACKGROUND_JOBS_QUEUE,
  BackgroundJobName,
  InsuranceDeadlineReminderPayload,
} from '../background-jobs/background-jobs.types';
import {
  EcclesiasticalYearInfo,
  InsuranceCoverageService,
} from '../field-payment-orders/insurance-coverage.service';

export const INSURANCE_DEADLINE_REMINDER_CRON_KEY =
  'insurance-deadline-reminder';
export const INSURANCE_DEADLINE_SUMMARY_SOURCE = 'insurance:deadline_summary';
export const INSURANCE_DEADLINE_DEFAULT_TIME_ZONE = 'America/Mexico_City';
/** Local hour (in the cycle's time zone) at which every moment is sent. */
export const INSURANCE_DEADLINE_LOCAL_HOUR = 10;

export const INSURANCE_DEADLINE_SECTION_ROLES = [
  ClubRole.DIRECTOR,
  ClubRole.SECRETARY,
  ClubRole.TREASURER,
  ClubRole.SECRETARY_TREASURER,
] as const;
export const INSURANCE_DEADLINE_SUMMARY_ROLES = [
  GlobalRole.DIRECTOR_LF,
  GlobalRole.ASSISTANT_LF,
] as const;

export type InsuranceDeadlineMoment = 'd30' | 'd7' | 'd0' | 'after';

/** Days from the purchase deadline to the local date of each moment. */
const MOMENT_OFFSET_DAYS: Record<InsuranceDeadlineMoment, number> = {
  d30: -30,
  d7: -7,
  d0: 0,
  after: 1,
};

export const INSURANCE_DEADLINE_TITLES: Record<
  InsuranceDeadlineMoment,
  string
> = {
  d30: 'Seguros: faltan 30 días',
  d7: 'Seguros: faltan 7 días',
  d0: 'Seguros: hoy vence el plazo',
  after: 'Seguros: venció el plazo',
};
export const INSURANCE_DEADLINE_SUMMARY_TITLE =
  'Seguros del campo: faltan 7 días';

/** Idempotency window: every moment falls after `deadline - 40 days`. */
const IDEMPOTENCY_LOOKBACK_DAYS = 40;
const SECTION_BATCH_SIZE = 500;
const DAY_MS = 86_400_000;

export function insuranceDeadlineReminderSource(
  moment: InsuranceDeadlineMoment,
): string {
  return `insurance:deadline_reminder:${moment}`;
}

/** The cycle's time zone when it is a valid IANA zone, Mexico City otherwise. */
export function resolveCycleTimeZone(timeZone: string | null | undefined) {
  return isIanaTimezone(timeZone)
    ? timeZone
    : INSURANCE_DEADLINE_DEFAULT_TIME_ZONE;
}

/** Local calendar date (as a UTC-midnight Date) and 0-23 hour of `now` in `timeZone`. */
export function localDateAndHour(
  now: Date,
  timeZone: string,
): { date: Date; hour: number } {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    hourCycle: 'h23',
  }).formatToParts(now);
  const pick = (type: string) =>
    Number(parts.find((part) => part.type === type)?.value);
  return {
    date: new Date(Date.UTC(pick('year'), pick('month') - 1, pick('day'))),
    hour: pick('hour'),
  };
}

/**
 * Moment a cycle hits at `now`, or null. Only the 10:00 local hour counts, so
 * the hourly cron sends each moment once per cycle time zone.
 */
export function insuranceDeadlineMoment(
  now: Date,
  purchaseDeadline: Date,
  timeZone: string,
): InsuranceDeadlineMoment | null {
  const local = localDateAndHour(now, timeZone);
  if (local.hour !== INSURANCE_DEADLINE_LOCAL_HOUR) {
    return null;
  }
  const deadline = Date.UTC(
    purchaseDeadline.getUTCFullYear(),
    purchaseDeadline.getUTCMonth(),
    purchaseDeadline.getUTCDate(),
  );
  const offset = Math.round((local.date.getTime() - deadline) / DAY_MS);
  const match = (
    Object.entries(MOMENT_OFFSET_DAYS) as Array<
      [InsuranceDeadlineMoment, number]
    >
  ).find(([, days]) => days === offset);
  return match ? match[0] : null;
}

/** "31 de marzo" for a `@db.Date` deadline (UTC midnight). */
function deadlineLabel(deadline: Date): string {
  return `${deadline.getUTCDate()} de ${spanishMonthName(deadline.getUTCMonth() + 1)}`;
}

const members = (n: number) =>
  n === 1 ? '1 miembro sin seguro' : `${n} miembros sin seguro`;

export function buildSectionReminderBody(input: {
  moment: InsuranceDeadlineMoment;
  clubName: string;
  clubTypeName: string;
  uninsured: number;
  freeCoverages: number;
  deadline: Date;
}): string {
  const head = `${input.clubName} · ${input.clubTypeName} tiene ${members(input.uninsured)}.`;
  switch (input.moment) {
    case 'd30':
      return `${head} Fecha límite: ${deadlineLabel(input.deadline)}.`;
    case 'd7': {
      const free =
        input.freeCoverages === 1
          ? ' Hay 1 cobertura libre para reasignar.'
          : input.freeCoverages > 1
            ? ` Hay ${input.freeCoverages} coberturas libres para reasignar.`
            : '';
      return `${head} Fecha límite: ${deadlineLabel(input.deadline)}.${free}`;
    }
    case 'd0':
      return `${head} Desde mañana, las compras serán extraordinarias.`;
    case 'after':
      return `${head} Las compras ahora son extraordinarias.`;
  }
}

export function buildLocalFieldSummaryBody(input: {
  sections: number;
  uninsured: number;
  deadline: Date;
}): string {
  const sections =
    input.sections === 1
      ? '1 sección de tu Campo Local tiene'
      : `${input.sections} secciones de tu Campo Local tienen`;
  return `${sections} ${members(input.uninsured)}. Fecha límite: ${deadlineLabel(input.deadline)}.`;
}

interface DueCycle {
  insurance_cycle_config_id: number;
  local_field_id: number;
  club_type_id: number;
  purchase_deadline: Date;
  moment: InsuranceDeadlineMoment;
}

interface LocalFieldSummary {
  sections: number;
  uninsured: number;
  deadline: Date;
}

/**
 * Insurance purchase-deadline reminders. The cron runs every hour (UTC); each
 * active cycle of the current ecclesiastical year is checked at 10:00 in its
 * own time zone for four moments: 30 and 7 days before the deadline, the
 * deadline day and the day after. Every active section of the cycle's Local
 * Field and club type with uninsured members (people with an order in process
 * are not counted) tells its director, secretary, treasurer and
 * secretary-treasurer. At d7 the director-lf / assistant-lf of the Local Field
 * also get one summary.
 *
 * Like the finance reminder, the cron enqueues a BullMQ job (one per UTC hour,
 * retries + backoff) and falls back to running inline when Redis is not
 * available. The job carries the tick instant, so a retry evaluates the same
 * hour. Idempotency: a section (or LF user) that already has a log of the same
 * source since `deadline - 40 days` is skipped. User preferences (reminders
 * category) are applied by NotificationsService.
 */
@Injectable()
export class InsuranceDeadlineReminderService {
  private readonly logger = new Logger(InsuranceDeadlineReminderService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly notificationsService: NotificationsService,
    private readonly coverage: InsuranceCoverageService,
    private readonly lockService: DistributedLockService,
    private readonly cronLogger: CronRunLogger,
    @Optional()
    @InjectQueue(BACKGROUND_JOBS_QUEUE)
    private readonly queue: Queue | null,
  ) {}

  @Cron('0 * * * *', {
    name: INSURANCE_DEADLINE_REMINDER_CRON_KEY,
    timeZone: 'UTC',
  })
  async handleDeadlineReminders(): Promise<void> {
    const now = new Date();
    const hour = now.toISOString().slice(0, 13);

    if (this.queue) {
      const jobData: InsuranceDeadlineReminderPayload = {
        triggeredAt: now.toISOString(),
        ...manualTriggerPayload(),
      };
      await this.queue.add(
        BackgroundJobName.INSURANCE_DEADLINE_REMINDER,
        jobData,
        {
          // Same job id for the hour: a double fire of the cron is one job.
          jobId: `insurance-deadline-reminder-${hour}`,
          attempts: 3,
          backoff: { type: 'exponential', delay: 60_000 },
          removeOnComplete: { age: 7 * 86_400 },
          removeOnFail: { age: 30 * 86_400 },
        },
      );
      this.logger.log(`insurance-deadline-reminder job enqueued for ${hour}`);
      return;
    }

    this.logger.warn(
      `BullMQ queue unavailable — running insurance deadline reminders for ${hour} directly (no retry)`,
    );
    const lockKey = `cron:${INSURANCE_DEADLINE_REMINDER_CRON_KEY}`;
    const acquired = await this.lockService.tryAcquire(lockKey, 55 * 60 * 1000);
    if (!acquired) {
      await this.cronLogger.trackSkipped(
        INSURANCE_DEADLINE_REMINDER_CRON_KEY,
        'lock_not_acquired',
      );
      return;
    }
    try {
      await this.runDeadlineReminders(now);
    } catch (error) {
      this.logger.error(
        `Fatal error in insurance deadline reminders cron: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      await this.lockService.release(lockKey);
    }
  }

  /** Runs the reminders due at `at`. Called by the BullMQ processor and by the inline fallback. */
  async runDeadlineReminders(at: Date): Promise<{ itemsProcessed: number }> {
    return this.cronLogger.track(
      INSURANCE_DEADLINE_REMINDER_CRON_KEY,
      async () => {
        const year = await this.coverage.getCurrentYear(this.prisma, at);
        if (!year) {
          return { itemsProcessed: 0 };
        }

        const dueCycles = await this.findDueCycles(year.year_id, at);
        if (dueCycles.length === 0) {
          return { itemsProcessed: 0 };
        }

        const summaries = new Map<number, LocalFieldSummary>();
        let sent = 0;
        for (const cycle of dueCycles) {
          sent += await this.remindCycleSections(cycle, year, summaries);
        }
        sent += await this.sendLocalFieldSummaries(summaries, year.year_id);

        this.logger.log(
          `Insurance deadline reminders ${at.toISOString()}: ${dueCycles.length} cycles due, ${sent} notifications sent`,
        );
        return { itemsProcessed: sent };
      },
    );
  }

  /**
   * Active cycles of the year that hit a moment at `at`. Like the section
   * overview, only the first active cycle by id of each (Local Field, club
   * type) with an active product counts.
   */
  private async findDueCycles(yearId: number, at: Date): Promise<DueCycle[]> {
    const cycles = await this.prisma.insurance_cycle_configs.findMany({
      where: {
        ecclesiastical_year_id: yearId,
        active: true,
        product: { active: true },
      },
      orderBy: { insurance_cycle_config_id: 'asc' },
      select: {
        insurance_cycle_config_id: true,
        local_field_id: true,
        club_type_id: true,
        purchase_deadline: true,
        timezone: true,
      },
    });

    const seen = new Set<string>();
    const due: DueCycle[] = [];
    for (const cycle of cycles) {
      const key = `${cycle.local_field_id}:${cycle.club_type_id}`;
      if (seen.has(key)) continue;
      seen.add(key);

      const moment = insuranceDeadlineMoment(
        at,
        cycle.purchase_deadline,
        resolveCycleTimeZone(cycle.timezone),
      );
      if (moment) {
        due.push({
          insurance_cycle_config_id: cycle.insurance_cycle_config_id,
          local_field_id: cycle.local_field_id,
          club_type_id: cycle.club_type_id,
          purchase_deadline: cycle.purchase_deadline,
          moment,
        });
      }
    }
    return due;
  }

  private async remindCycleSections(
    cycle: DueCycle,
    year: EcclesiasticalYearInfo,
    summaries: Map<number, LocalFieldSummary>,
  ): Promise<number> {
    const sections = await this.prisma.club_sections.findMany({
      where: {
        active: true,
        main_club_id: { not: null },
        club_type_id: cycle.club_type_id,
        clubs: { is: { active: true, local_field_id: cycle.local_field_id } },
      },
      select: {
        club_section_id: true,
        main_club_id: true,
        clubs: { select: { name: true } },
        club_types: { select: { name: true } },
      },
      orderBy: { club_section_id: 'asc' },
    });

    const source = insuranceDeadlineReminderSource(cycle.moment);
    const title = INSURANCE_DEADLINE_TITLES[cycle.moment];
    const since = this.idempotencyStart(cycle.purchase_deadline);
    let sent = 0;

    for (let i = 0; i < sections.length; i += SECTION_BATCH_SIZE) {
      const batch = sections.slice(i, i + SECTION_BATCH_SIZE);
      const ids = batch.map((s) => s.club_section_id);

      const [uninsuredBySection, freeBySection, alreadyNotified] =
        await Promise.all([
          this.uninsuredBySection(ids, year),
          cycle.moment === 'd7'
            ? this.freeCoveragesBySection(batch, year)
            : Promise.resolve(new Map<number, number>()),
          this.alreadyNotified(source, 'section_role', ids.map(String), since),
        ]);

      for (const section of batch) {
        const id = section.club_section_id;
        const uninsured = uninsuredBySection.get(id) ?? 0;
        if (uninsured === 0) continue;

        if (cycle.moment === 'd7') {
          this.addToSummary(summaries, cycle, uninsured);
        }
        if (alreadyNotified.has(String(id))) continue;

        await this.notificationsService.sendToSectionRole(
          id,
          [...INSURANCE_DEADLINE_SECTION_ROLES],
          title,
          buildSectionReminderBody({
            moment: cycle.moment,
            clubName: section.clubs?.name ?? '',
            clubTypeName: section.club_types?.name ?? '',
            uninsured,
            freeCoverages: freeBySection.get(id) ?? 0,
            deadline: cycle.purchase_deadline,
          }),
          {
            type: 'insurance_deadline_reminder',
            club_section_id: String(id),
            year: String(year.year_id),
            moment: cycle.moment,
          },
          source,
        );
        sent++;
      }
    }
    return sent;
  }

  private addToSummary(
    summaries: Map<number, LocalFieldSummary>,
    cycle: DueCycle,
    uninsured: number,
  ): void {
    const current = summaries.get(cycle.local_field_id);
    if (!current) {
      summaries.set(cycle.local_field_id, {
        sections: 1,
        uninsured,
        deadline: cycle.purchase_deadline,
      });
      return;
    }
    current.sections += 1;
    current.uninsured += uninsured;
    if (cycle.purchase_deadline < current.deadline) {
      current.deadline = cycle.purchase_deadline;
    }
  }

  /** One d7 summary per director-lf / assistant-lf of each Local Field. */
  private async sendLocalFieldSummaries(
    summaries: Map<number, LocalFieldSummary>,
    yearId: number,
  ): Promise<number> {
    if (summaries.size === 0) {
      return 0;
    }
    // Global LF roles are scoped by the user's own Local Field.
    const rows = await this.prisma.users_roles.findMany({
      where: {
        active: true,
        roles: {
          role_name: { in: [...INSURANCE_DEADLINE_SUMMARY_ROLES] },
          role_category: 'GLOBAL',
          active: true,
        },
        users: { local_field_id: { in: [...summaries.keys()] }, active: true },
      },
      select: { users: { select: { user_id: true, local_field_id: true } } },
    });

    const usersByField = new Map<number, Set<string>>();
    for (const row of rows) {
      const fieldId = row.users.local_field_id;
      if (fieldId == null) continue;
      const users = usersByField.get(fieldId) ?? new Set<string>();
      users.add(row.users.user_id);
      usersByField.set(fieldId, users);
    }

    let sent = 0;
    for (const [fieldId, summary] of summaries) {
      const userIds = [...(usersByField.get(fieldId) ?? [])];
      if (userIds.length === 0) continue;

      const alreadyNotified = await this.alreadyNotified(
        INSURANCE_DEADLINE_SUMMARY_SOURCE,
        'user',
        userIds,
        this.idempotencyStart(summary.deadline),
      );
      const body = buildLocalFieldSummaryBody(summary);
      for (const userId of userIds) {
        if (alreadyNotified.has(userId)) continue;
        await this.notificationsService.notifySafe(
          userId,
          INSURANCE_DEADLINE_SUMMARY_TITLE,
          body,
          {
            type: 'insurance_deadline_summary',
            local_field_id: String(fieldId),
            year: String(yearId),
          },
          INSURANCE_DEADLINE_SUMMARY_SOURCE,
        );
        sent++;
      }
    }
    return sent;
  }

  /**
   * Uninsured people per section, from the classifier behind the section
   * overview (`counts.uninsured`): people with a live order (in order, in
   * review, proof rejected) are in process, not uninsured.
   */
  private async uninsuredBySection(
    sectionIds: number[],
    year: EcclesiasticalYearInfo,
  ): Promise<Map<number, number>> {
    const classified = await this.coverage.classifySections(
      this.prisma,
      sectionIds,
      year,
      { detailed: false },
    );
    const result = new Map<number, number>();
    for (const [sectionId, people] of classified) {
      result.set(
        sectionId,
        people.filter((person) => person.status === 'uninsured').length,
      );
    }
    return result;
  }

  /** Free coverages per section, as `free_coverages_count` of the overview. */
  private async freeCoveragesBySection(
    sections: Array<{ club_section_id: number; main_club_id: number | null }>,
    year: EcclesiasticalYearInfo,
  ): Promise<Map<number, number>> {
    const sectionClubs = new Map<number, number>();
    for (const section of sections) {
      if (section.main_club_id != null) {
        sectionClubs.set(section.club_section_id, section.main_club_id);
      }
    }
    const free = await this.coverage.getFreeCoveragesForSections(
      this.prisma,
      year,
      sectionClubs,
      { detailed: false },
    );
    const result = new Map<number, number>();
    for (const item of free) {
      result.set(
        item.club_section_id,
        (result.get(item.club_section_id) ?? 0) + 1,
      );
    }
    return result;
  }

  private idempotencyStart(deadline: Date): Date {
    return new Date(deadline.getTime() - IDEMPOTENCY_LOOKBACK_DAYS * DAY_MS);
  }

  /** Targets that already have a log of `source` since `since`. */
  private async alreadyNotified(
    source: string,
    targetType: 'section_role' | 'user',
    targetIds: string[],
    since: Date,
  ): Promise<Set<string>> {
    const rows = await this.prisma.notification_logs.findMany({
      where: {
        source,
        target_type: targetType,
        target_id: { in: targetIds },
        created_at: { gte: since },
      },
      select: { target_id: true },
      distinct: ['target_id'],
    });
    return new Set(
      rows.map((row) => row.target_id).filter((id): id is string => !!id),
    );
  }
}
