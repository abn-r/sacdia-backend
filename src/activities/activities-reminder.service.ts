import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { ClubDataRecipientsService } from '../notifications/club-data-recipients.service';
import {
  ACTIVITY_BOARD_ROLE_NAMES,
  classIdsFromJson,
  parseActivityAudience,
} from './activity-audience';
import { minutesUntilActivity } from './activity-reminder-time';
import {
  addCalendarDays,
  calendarDateInTimeZone,
  toUtcDate,
} from './activity-series-dates';
import { DistributedLockService } from '../common/services/distributed-lock.service';
import { CronRunLogger } from '../common/services/cron-run-logger.service';

@Injectable()
export class ActivitiesReminderService {
  private readonly logger = new Logger(ActivitiesReminderService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly notificationsService: NotificationsService,
    private readonly clubDataRecipients: ClubDataRecipientsService,
    private readonly lockService: DistributedLockService,
    private readonly cronLogger: CronRunLogger,
  ) {}

  /**
   * Runs every 15 minutes.
   * Finds activities whose reminder has not been sent yet and that start
   * within the configured reminder window from now, in the time zone of the
   * club's local field. Sends a push notification to all section members and
   * marks the activity as reminder_sent = true.
   */
  @Cron('*/15 * * * *', { name: 'activities-reminder', timeZone: 'UTC' })
  async handleActivityReminders(): Promise<void> {
    const acquired = await this.lockService.tryAcquire(
      'cron:activities-reminder',
      14 * 60 * 1000, // 14 min — slightly less than the 15-min interval
    );
    if (!acquired) {
      this.logger.debug(
        'Another instance is handling activity reminders — skipping',
      );
      await this.cronLogger.trackSkipped(
        'activities-reminder',
        'lock_not_acquired',
      );
      return;
    }

    this.logger.debug('Activity reminder cron triggered');

    try {
      await this.cronLogger.track('activities-reminder', async () => {
        // 1. Read reminder minutes from system_config (default: 60)
        const config = await this.prisma.system_config.findUnique({
          where: { config_key: 'activity_reminder_minutes_before' },
        });

        const reminderMinutes = config ? parseInt(config.config_value, 10) : 60;

        const effectiveMinutes =
          isNaN(reminderMinutes) || reminderMinutes < 0 ? 60 : reminderMinutes;

        // 2. The local day can be the one before or after the UTC day
        const now = new Date();
        const utcToday = now.toISOString().slice(0, 10);

        // 3. Query activities: active, reminder not sent, date around today
        const candidates = await this.prisma.activities.findMany({
          where: {
            active: true,
            reminder_sent: false,
            activity_date: {
              gte: toUtcDate(addCalendarDays(utcToday, -1)),
              lte: toUtcDate(addCalendarDays(utcToday, 1)),
            },
            club_section_id: { not: null },
          },
          select: {
            activity_id: true,
            name: true,
            activity_date: true,
            activity_time: true,
            club_section_id: true,
            audience: true,
            classes: true,
            club_sections: {
              select: {
                clubs: {
                  select: { local_fields: { select: { timezone: true } } },
                },
              },
            },
          },
        });

        if (candidates.length === 0) {
          this.logger.debug('No candidate activities for reminder');
          return { itemsProcessed: 0 };
        }

        // 4. Keep the ones that start within the window and have not started
        const toNotify = candidates.filter((activity) => {
          if (!activity.activity_date) return false;
          const minutes = minutesUntilActivity(
            activity.activity_date,
            activity.activity_time,
            activity.club_sections?.clubs?.local_fields?.timezone,
            now,
          );
          return minutes > 0 && minutes <= effectiveMinutes;
        });

        if (toNotify.length === 0) {
          this.logger.debug(
            `No activities within the ${effectiveMinutes}-minute reminder window`,
          );
          return { itemsProcessed: 0 };
        }

        this.logger.log(
          `Sending reminders for ${toNotify.length} activity(ies) (window: ${effectiveMinutes} min)`,
        );

        let sentCount = 0;

        for (const activity of toNotify) {
          try {
            const sectionId = activity.club_section_id;
            if (sectionId == null) continue;

            const payload = {
              title: 'Tu actividad está por comenzar',
              body: `${activity.name} empieza a las ${activity.activity_time}`,
              data: {
                type: 'activity',
                entity_id: String(activity.activity_id),
                action: 'reminder',
              },
            };
            const audience = parseActivityAudience(activity.audience);
            if (audience === 'board') {
              await this.notificationsService.sendToSectionRole(
                sectionId,
                [...ACTIVITY_BOARD_ROLE_NAMES],
                payload.title,
                payload.body,
                payload.data,
                'activities:reminder',
              );
            } else if (audience === 'classes') {
              await this.sendClassReminder(
                sectionId,
                classIdsFromJson(activity.classes),
                payload,
              );
            } else {
              await this.notificationsService.sendToClubMembers(
                sectionId,
                payload,
                'system',
                'activities:reminder',
              );
            }

            // 6. Mark reminder as sent
            await this.prisma.activities.update({
              where: { activity_id: activity.activity_id },
              data: { reminder_sent: true },
            });

            sentCount++;
            this.logger.log(
              `Reminder sent for activity ${activity.activity_id} "${activity.name}" at ${activity.activity_time}`,
            );
          } catch (error) {
            const message =
              error instanceof Error ? error.message : String(error);
            this.logger.error(
              `Failed to process reminder for activity ${activity.activity_id}: ${message}`,
            );
          }
        }

        this.logger.log(`Activity reminders complete: ${sentCount} sent`);
        return { itemsProcessed: sentCount };
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(`Fatal error in activity reminder cron: ${message}`);
    } finally {
      await this.lockService.release('cron:activities-reminder');
    }
  }

  private async sendClassReminder(
    sectionId: number,
    classIds: number[],
    payload: {
      title: string;
      body: string;
      data: Record<string, string>;
    },
  ) {
    if (classIds.length === 0) return;

    const today = toUtcDate(calendarDateInTimeZone(new Date()));
    const year = await this.prisma.ecclesiastical_years.findFirst({
      where: {
        start_date: { lte: today },
        end_date: { gte: today },
      },
      select: { year_id: true },
    });
    if (!year) return;

    const members = await this.prisma.club_role_assignments.findMany({
      where: {
        club_section_id: sectionId,
        active: true,
        status: 'active',
        ecclesiastical_year_id: year.year_id,
      },
      select: { user_id: true },
    });
    const memberIds = [...new Set(members.map((row) => row.user_id))];
    if (memberIds.length === 0) return;

    const enrolled = await this.prisma.enrollments.findMany({
      where: {
        user_id: { in: memberIds },
        class_id: { in: classIds },
        active: true,
        record_kind: 'OPERATIONAL',
        ecclesiastical_year_id: year.year_id,
      },
      select: { user_id: true },
    });
    const recipients = new Set(enrolled.map((row) => row.user_id));
    const board = await this.prisma.club_role_assignments.findMany({
      where: {
        club_section_id: sectionId,
        active: true,
        status: 'active',
        ecclesiastical_year_id: year.year_id,
        user_id: { in: memberIds },
        roles: { role_name: { in: [...ACTIVITY_BOARD_ROLE_NAMES] } },
      },
      select: { user_id: true },
    });
    for (const row of board) recipients.add(row.user_id);

    // The reminder names a club activity: a teen without a verified guardian or
    // an unknown-age account gets none (FP3-03).
    const reachable = await this.clubDataRecipients.filterClubDataRecipients([
      ...recipients,
    ]);

    await Promise.all(
      reachable.map((userId) =>
        this.notificationsService.sendToUser(
          {
            userId,
            title: payload.title,
            body: payload.body,
            data: payload.data,
          },
          'system',
          'activities:reminder',
        ),
      ),
    );
  }
}
