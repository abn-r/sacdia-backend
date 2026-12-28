import { Inject, Injectable, Logger } from '@nestjs/common';
import 'multer';
import {
  AppBadRequestException,
  AppConflictException,
  AppForbiddenException,
  AppInternalServerErrorException,
  AppNotFoundException,
} from '../common/errors/app.exception';
import { ErrorCode } from '../common/errors/error-codes';
import { PrismaService } from '../prisma/prisma.service';
import { Prisma } from '@prisma/client';
import {
  CreateActivityDto,
  UpdateActivityDto,
  RecordAttendanceDto,
  ActivityFiltersDto,
  CreateActivitySeriesDto,
  ExtendActivitySeriesDto,
} from './dto';
import {
  PaginationDto,
  PaginatedResult,
  createPaginatedResult,
} from '../common/dto/pagination.dto';
import {
  FILE_STORAGE_SERVICE,
  StorageBucketAlias,
} from '../common/services/file-storage.service';
import type { FileStorageService } from '../common/services/file-storage.service';
import { NotificationsService } from '../notifications/notifications.service';
import { AchievementsService } from '../achievements/achievements.service';
import { EcclesiasticalYearService } from '../common/services/ecclesiastical-year.service';
import {
  ACTIVITY_SERIES_MAX_OCCURRENCES,
  addCalendarDays,
  addDuration,
  calendarDateInTimeZone,
  durationDays,
  expandActivitySeriesDates,
  isoDateFromDb,
  toUtcDate,
} from './activity-series-dates';
import {
  ACTIVITY_BOARD_ROLE_NAMES,
  activityVisibleToViewer,
  classIdsFromJson,
  parseActivityAudience,
  type ActivityAudience,
} from './activity-audience';
import {
  findPeriodAssignments,
  type PeriodDateRange,
} from '../common/authorization/periodic-report-people';
import {
  participatingSectionIds,
  sectionParticipationWhere,
  type ActivityParticipation,
} from '../reports/periodic-report-activities';
import {
  addDaysUtc,
  ecclesiasticalQuarterOf,
  ecclesiasticalQuarterPeriod,
  type ReportPeriod,
} from '../reports/periodic-report-period';
import {
  attendeesOfSections,
  buildClassIndex,
  membersBySection,
  sectionAttendanceFromAssignments,
  type ClassIndex,
  type SectionAttendance,
} from './activity-section-attendance';
import { isBeforeActivityDay } from './activity-attendance-day';

/** Columns of an activity that `section_attendance` reads. */
type SectionAttendanceActivity = {
  activity_date: Date | null;
  attendees: unknown;
  is_joint: boolean;
  audience: string | null;
  classes: unknown;
  club_section_id: number | null;
  activity_instances: ReadonlyArray<{ club_section_id: number | null }>;
};

/**
 * How the caller may see an activity. A linked device (a child's paired phone,
 * Phase 3b) gets the agenda WITHOUT any member list: no `attendees` (user ids),
 * no `rsvp` (user id -> intention) and no `attendee_profiles` (names, avatars).
 * Teens, guardians and adults keep the full payload.
 */
export interface ActivityViewOptions {
  withoutMemberLists?: boolean;
  /**
   * Adds `section_attendance` (opt-in, admin panel). The list needs a
   * `from`/`to` range; the detail uses the calendar quarter of the activity.
   */
  sectionAttendance?: boolean;
  /**
   * A coordinator read (`coordinatorSectionGrant`): only these sections. The
   * list keeps the activities in which one of them takes part (owner or
   * active instance) and `section_attendance` lists only them; the detail
   * narrows `section_attendance` the same way. Undefined: no narrowing.
   */
  coveredSectionIds?: readonly number[];
}

/** One session of an activity series (`GET activity-series/:id`). */
export interface ActivitySeriesSession {
  activity_id: number;
  /** YYYY-MM-DD. */
  activity_date: string;
  activity_time: string | null;
  active: boolean;
}

/** The activity payload minus every field that lists other members. */
export function withoutMemberLists<T extends object>(
  activity: T,
): Omit<T, 'attendees' | 'rsvp' | 'attendee_profiles'> {
  const rest = { ...activity } as Record<string, unknown>;
  delete rest.attendees;
  delete rest.rsvp;
  delete rest.attendee_profiles;
  return rest as Omit<T, 'attendees' | 'rsvp' | 'attendee_profiles'>;
}

/** `section_attendance` rows of the covered sections only (coordinator reads). */
export function onlyCoveredSections(
  rows: SectionAttendance[],
  covered: readonly number[] | undefined,
): SectionAttendance[] {
  if (!covered) return rows;
  return rows.filter((row) => covered.includes(row.club_section_id));
}

/**
 * `activity_date` bounds of the list's inclusive `from`/`to` (YYYY-MM-DD,
 * already validated): `gte` the first day, `lt` the day after the last.
 * Null without either end.
 */
function listDateBounds(
  from: string | undefined,
  to: string | undefined,
): { gte?: Date; lt?: Date } | null {
  if (from === undefined && to === undefined) return null;
  return {
    ...(from !== undefined && { gte: toUtcDate(from) }),
    ...(to !== undefined && { lt: toUtcDate(addCalendarDays(to, 1)) }),
  };
}

/** People of one section today (`section_members` of the list). */
export interface SectionMemberCount {
  club_section_id: number;
  members: number;
}

/** The list response: the page plus, with the include, `section_members`. */
export type ActivityListResult = PaginatedResult<any> & {
  section_members?: SectionMemberCount[];
};

/**
 * Active sections of the club the actor may see, in club order: only the
 * covered ones for a coordinator, only their own for a club-section actor,
 * every one otherwise (territory / club-wide readers and pastors).
 */
export function visibleActiveSectionIds(
  sections: ReadonlyArray<{ club_section_id: number; active: boolean }>,
  userSectionId: number | null,
  covered: readonly number[] | undefined,
): number[] {
  return sections
    .filter((section) => section.active)
    .map((section) => section.club_section_id)
    .filter((id) =>
      covered
        ? covered.includes(id)
        : userSectionId == null || id === userSectionId,
    );
}

/** One section of a roster member: role held there and current class. */
export interface AttendanceRosterSection {
  club_section_id: number;
  role_name: string | null;
  class_name: string | null;
}

/** A member of `GET activities/:id/attendance-roster`. */
export interface AttendanceRosterMember {
  user_id: string;
  name: string;
  user_image: string | null;
  rsvp: 'going' | 'not_going' | null;
  confirmed: boolean;
  /** Section of the assignment that wins the dedupe (newest start_date). */
  club_section_id: number;
  /** Every participating section the person belongs to, activity order. */
  club_section_ids: number[];
  sections: AttendanceRosterSection[];
}

function rosterSection(
  sectionId: number,
  assignment: {
    user_id: string;
    roles: { role_name: string } | null;
    club_sections: { club_type_id: number } | null;
  },
  classNames: ReadonlyMap<string, string>,
): AttendanceRosterSection {
  const clubTypeId = assignment.club_sections?.club_type_id;
  return {
    club_section_id: sectionId,
    role_name: assignment.roles?.role_name ?? null,
    class_name:
      clubTypeId === undefined
        ? null
        : (classNames.get(`${clubTypeId}:${assignment.user_id}`) ?? null),
  };
}

@Injectable()
export class ActivitiesService {
  private static readonly PRIVATE_ASSET_URL_TTL_SECONDS = 300;
  private readonly logger = new Logger(ActivitiesService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(FILE_STORAGE_SERVICE)
    private readonly fileStorage: FileStorageService,
    private readonly notificationsService: NotificationsService,
    private readonly achievementsService: AchievementsService,
    private readonly years: EcclesiasticalYearService,
  ) {}

  private readonly activityInclude = {
    activity_types: {
      select: { activity_type_id: true, code: true, name: true },
    },
    club_types: { select: { name: true } },
    users: {
      select: { name: true, paternal_last_name: true, user_image: true },
    },
    club_sections: {
      select: {
        club_section_id: true,
        main_club_id: true,
        club_types: { select: { name: true } },
        clubs: { select: { name: true } },
      },
    },
    activity_instances: {
      where: { active: true },
      orderBy: { activity_instance_id: 'asc' },
      select: {
        activity_instance_id: true,
        club_section_id: true,
        club_sections: {
          select: {
            club_section_id: true,
            main_club_id: true,
            club_types: { select: { name: true } },
          },
        },
      },
    },
    // Recurrence of the series the activity belongs to (exposed as `series`).
    activity_series: {
      select: {
        activity_series_id: true,
        kind: true,
        interval_days: true,
        weekdays: true,
        until_date: true,
      },
    },
  } as const;

  // ========================================
  // ACTIVIDADES
  // ========================================

  async findByClub(
    clubId: number,
    filters?: ActivityFiltersDto,
    pagination?: PaginationDto,
    /**
     * When provided, results are scoped to activity_instances belonging to
     * this specific section (mirrors the check in PermissionsGuard.validateInstanceScope).
     * Pass `null` to skip section filtering (admin / club-manager bypass).
     */
    userSectionId?: number | null,
    viewerUserId?: string | null,
    view?: ActivityViewOptions,
  ): Promise<ActivityListResult> {
    // The member audience filter does not depend on the club row, so it
    // resolves in parallel with the club lookup instead of after it.
    const audienceFilterPromise =
      userSectionId != null && viewerUserId
        ? this.resolveActivityViewer(viewerUserId, userSectionId).then(
            (viewer) => this.audienceWhere(viewer, userSectionId),
          )
        : null;
    // Awaited below; a club 404 must not leave its rejection unhandled.
    audienceFilterPromise?.catch(() => undefined);

    const club = await this.prisma.clubs.findUnique({
      where: { club_id: clubId },
      select: {
        club_sections: {
          select: { club_section_id: true, club_type_id: true, active: true },
        },
      },
    });

    if (!club) {
      throw new AppNotFoundException(ErrorCode.ACTIVITY_CLUB_NOT_FOUND);
    }

    // `section_members` goes with `include=section_attendance`, never to a
    // linked device. It starts now so it runs alongside the page queries.
    const sectionMembersPromise =
      view?.sectionAttendance && !view.withoutMemberLists
        ? this.sectionMembersToday(
            visibleActiveSectionIds(
              club.club_sections,
              userSectionId ?? null,
              view.coveredSectionIds,
            ),
          )
        : null;
    sectionMembersPromise?.catch(() => undefined);
    const withSectionMembers = async (
      result: PaginatedResult<any>,
    ): Promise<ActivityListResult> =>
      sectionMembersPromise
        ? { ...result, section_members: await sectionMembersPromise }
        : result;

    // Build the activity_instances filter.
    // - Admin bypass (userSectionId === null): show all instances of the club.
    // - Regular member (userSectionId is a number): show only instances belonging
    //   to the user's active section (mirrors PermissionsGuard.validateInstanceScope).
    let instancesFilter: Prisma.activitiesWhereInput['activity_instances'];

    if (userSectionId == null) {
      // Admin or club-manager: filter by all sections of the club (optionally
      // narrowed by clubTypeId filter), preserving original broad behaviour.
      const sectionIds = club.club_sections
        .filter(
          (section) =>
            !filters?.clubTypeId || section.club_type_id === filters.clubTypeId,
        )
        .map((section) => section.club_section_id);

      if (sectionIds.length === 0) {
        return withSectionMembers(
          createPaginatedResult([], 0, pagination ?? new PaginationDto()),
        );
      }

      instancesFilter = {
        some: {
          active: true,
          club_section_id: { in: sectionIds },
        },
      };
    } else {
      // Regular member: only activities that have an active instance for their section.
      instancesFilter = {
        some: {
          active: true,
          club_section_id: userSectionId,
        },
      };
    }

    const where: Prisma.activitiesWhereInput = {
      activity_instances: instancesFilter,
      ...(filters?.active !== undefined && { active: filters.active }),
      ...(filters?.activityTypeId !== undefined && {
        activity_type_id: filters.activityTypeId,
      }),
      ...(filters?.seriesId !== undefined && {
        activity_series_id: filters.seriesId,
      }),
    };

    const dateBounds = listDateBounds(filters?.from, filters?.to);
    const and: Prisma.activitiesWhereInput[] = [];
    if (dateBounds) and.push({ activity_date: dateBounds });
    if (filters?.sectionId !== undefined) {
      and.push(sectionParticipationWhere(filters.sectionId));
    }
    const covered = view?.coveredSectionIds;
    if (covered) {
      if (covered.length === 0) {
        return withSectionMembers(
          createPaginatedResult([], 0, pagination ?? new PaginationDto()),
        );
      }
      and.push({ OR: covered.map((id) => sectionParticipationWhere(id)) });
    }

    if (audienceFilterPromise) {
      const audienceFilter = await audienceFilterPromise;
      if (audienceFilter) {
        and.push(audienceFilter);
      }
    }
    if (and.length > 0) where.AND = and;

    // A date range lists the period in calendar order; without one the
    // historical order (newest created first) stays for the mobile app.
    const orderBy:
      | Prisma.activitiesOrderByWithRelationInput
      | Prisma.activitiesOrderByWithRelationInput[] = dateBounds
      ? [
          { activity_date: 'asc' },
          { activity_time: 'asc' },
          { activity_id: 'asc' },
        ]
      : { created_at: 'desc' };

    const [data, total] = await Promise.all([
      this.prisma.activities.findMany({
        where,
        include: this.activityInclude,
        orderBy,
        skip: pagination?.skip ?? 0,
        take: pagination?.take ?? 20,
      }),
      this.prisma.activities.count({ where }),
    ]);

    // The controller only sets sectionAttendance with both ends present. A
    // linked device never gets it (it is derived from who attended).
    const sectionAttendance =
      view?.sectionAttendance &&
      !view.withoutMemberLists &&
      dateBounds?.gte &&
      dateBounds.lt
        ? await this.listSectionAttendance(data, {
            startDate: dateBounds.gte,
            endExclusiveDate: dateBounds.lt,
          })
        : null;

    const signedActivities = await Promise.all(
      data.map((activity) =>
        this.applySignedPrivateUrls(this.attachInstances(activity)),
      ),
    );
    const withAudience = await this.attachAudienceClasses(signedActivities);
    const withSections = sectionAttendance
      ? withAudience.map((activity) => ({
          ...activity,
          section_attendance: onlyCoveredSections(
            sectionAttendance.get(activity.activity_id as number) ?? [],
            covered,
          ),
        }))
      : withAudience;

    return withSectionMembers(
      createPaginatedResult(
        view?.withoutMemberLists
          ? withSections.map(withoutMemberLists)
          : withSections,
        total,
        pagination ?? new PaginationDto(),
      ),
    );
  }

  /**
   * Distinct people of each section with an assignment covering TODAY (civil
   * date in the project time zone), with the rule `expected` uses:
   * `findPeriodAssignments` over a one-day range, then `assignmentOverlaps`.
   * One query for every section; sections without people count 0.
   */
  private async sectionMembersToday(
    sectionIds: number[],
    now = new Date(),
  ): Promise<SectionMemberCount[]> {
    const startDate = toUtcDate(calendarDateInTimeZone(now));
    const today: PeriodDateRange = {
      startDate,
      endExclusiveDate: addDaysUtc(startDate, 1),
    };
    const assignments = await findPeriodAssignments(
      this.prisma,
      sectionIds,
      today,
    );
    const members = membersBySection(assignments, sectionIds, today);
    return sectionIds.map((sectionId) => ({
      club_section_id: sectionId,
      members: members.get(sectionId)?.size ?? 0,
    }));
  }

  /**
   * `section_attendance` of a list page with a FIXED number of queries,
   * whatever the page size: one `club_role_assignments` query for every
   * participating section of the page overlapping `[from, to]`
   * (`findPeriodAssignments`, the members rule of the periodic reports), plus
   * three (years, sections, enrollments) only when an activity of the page has
   * a `classes` audience. `present` uses each section's members of
   * `[from, to]`; `expected` is counted per activity date in memory, exactly
   * as the detail counts it.
   */
  private async listSectionAttendance(
    rows: ReadonlyArray<SectionAttendanceActivity & { activity_id: number }>,
    range: PeriodDateRange,
  ): Promise<Map<number, SectionAttendance[]>> {
    const sectionIds = [
      ...new Set(rows.flatMap((row) => participatingSectionIds(row))),
    ];
    const assignments = await findPeriodAssignments(
      this.prisma,
      sectionIds,
      range,
    );
    const classIndex = rows.some(
      (row) => parseActivityAudience(row.audience) === 'classes',
    )
      ? await this.loadClassIndex(range, sectionIds, assignments)
      : null;
    return new Map(
      rows.map((row) => [
        row.activity_id,
        sectionAttendanceFromAssignments(row, assignments, range, classIndex),
      ]),
    );
  }

  /**
   * `section_attendance` of one activity. The membership period that narrows
   * joint activities (`present`) is the ecclesiastical quarter containing
   * `activity_date` (the quarterly report's period). `expected` counts each
   * section's members on `activity_date` that the audience reaches (same
   * computation as the list). One assignments query, plus three for a
   * `classes` audience.
   */
  private async detailSectionAttendance(
    activity: SectionAttendanceActivity,
  ): Promise<SectionAttendance[]> {
    const sectionIds = participatingSectionIds(activity);
    const date = activity.activity_date;
    if (!date || sectionIds.length === 0) return [];

    const period = await this.reportQuarterOf(date);
    const assignments = await findPeriodAssignments(
      this.prisma,
      sectionIds,
      period,
    );
    const classIndex =
      parseActivityAudience(activity.audience) === 'classes'
        ? await this.loadClassIndex(
            { startDate: date, endExclusiveDate: addDaysUtc(date, 1) },
            sectionIds,
            assignments,
          )
        : null;
    return sectionAttendanceFromAssignments(
      activity,
      assignments,
      period,
      classIndex,
    );
  }

  /**
   * The quarterly report's period that contains `date` (a DATE column, UTC
   * midnight): the quarter of the ecclesiastical year covering it. Without a
   * year row the calendar quarter stands in.
   */
  private async reportQuarterOf(date: Date): Promise<ReportPeriod> {
    const year = await this.prisma.ecclesiastical_years.findFirst({
      where: { start_date: { lte: date }, end_date: { gte: date } },
      orderBy: { start_date: 'desc' },
      select: { start_date: true, end_date: true },
    });
    const quarter =
      year?.start_date && year.end_date
        ? ecclesiasticalQuarterOf(date, year)
        : null;
    if (year && quarter) return ecclesiasticalQuarterPeriod(year, quarter);
    return ecclesiasticalQuarterPeriod(
      { start_date: new Date(Date.UTC(date.getUTCFullYear(), 0, 1)) },
      Math.floor(date.getUTCMonth() / 3) + 1,
    );
  }

  /**
   * Classes of the assigned users, read like `resolveActivityViewer` reads
   * them (active OPERATIONAL enrollment, newest first) but for every
   * ecclesiastical year that overlaps `range`, in each section's club type.
   */
  private async loadClassIndex(
    range: PeriodDateRange,
    sectionIds: number[],
    assignments: ReadonlyArray<{ user_id: string }>,
  ): Promise<ClassIndex> {
    const userIds = [...new Set(assignments.map((row) => row.user_id))];
    const [years, sections] = await Promise.all([
      this.prisma.ecclesiastical_years.findMany({
        where: {
          start_date: { lt: range.endExclusiveDate },
          end_date: { gte: range.startDate },
        },
        select: { year_id: true, start_date: true, end_date: true },
      }),
      this.prisma.club_sections.findMany({
        where: { club_section_id: { in: sectionIds } },
        select: { club_section_id: true, club_type_id: true },
      }),
    ]);
    const clubTypeIds = [...new Set(sections.map((row) => row.club_type_id))];
    const enrollments =
      userIds.length === 0 || years.length === 0
        ? []
        : await this.prisma.enrollments.findMany({
            where: {
              user_id: { in: userIds },
              active: true,
              record_kind: 'OPERATIONAL',
              ecclesiastical_year_id: { in: years.map((row) => row.year_id) },
              classes: { club_type_id: { in: clubTypeIds } },
            },
            select: {
              user_id: true,
              class_id: true,
              ecclesiastical_year_id: true,
              classes: { select: { club_type_id: true } },
            },
            orderBy: { enrollment_date: 'desc' },
          });
    return buildClassIndex(
      years,
      sections,
      enrollments.map((row) => ({
        user_id: row.user_id,
        class_id: row.class_id,
        ecclesiastical_year_id: row.ecclesiastical_year_id,
        club_type_id: row.classes.club_type_id,
      })),
    );
  }

  async findOne(
    activityId: number,
    viewer?: { userId: string; sectionId: number } | null,
    view?: ActivityViewOptions,
  ) {
    const activity = await this.prisma.activities.findUnique({
      where: { activity_id: activityId },
      include: this.activityInclude,
    });

    if (!activity) {
      throw new AppNotFoundException(ErrorCode.ACTIVITY_NOT_FOUND);
    }

    if (viewer) {
      const access = await this.resolveActivityViewer(
        viewer.userId,
        viewer.sectionId,
      );
      if (!activityVisibleToViewer(activity, access)) {
        throw new AppNotFoundException(ErrorCode.ACTIVITY_NOT_FOUND);
      }
    }

    const [basePresented, sectionAttendance] = await Promise.all([
      this.presentActivity(activity),
      view?.sectionAttendance && !view.withoutMemberLists
        ? this.detailSectionAttendance(activity)
        : Promise.resolve(null),
    ]);
    const presented = sectionAttendance
      ? {
          ...basePresented,
          section_attendance: onlyCoveredSections(
            sectionAttendance,
            view?.coveredSectionIds,
          ),
        }
      : basePresented;
    if (view?.withoutMemberLists) {
      // A child's phone never receives who else is going (names, avatars or ids).
      return withoutMemberLists(presented);
    }
    return {
      ...presented,
      attendee_profiles: await this.loadAttendeeProfiles(
        await this.attendeeIdsForReader(
          activity,
          stringIdList(activity.attendees),
          view?.coveredSectionIds,
        ),
      ),
    };
  }

  /**
   * Attendee ids a reader may see. A coordinator (`covered` defined) only
   * gets the attendees of the sections they cover, attributed like
   * `section_attendance.present` (members of the quarter of `activity_date`,
   * the same period `detailSectionAttendance` uses). One assignments query,
   * only when there is something to narrow. Undefined: every id, untouched.
   */
  private async attendeeIdsForReader(
    activity: ActivityParticipation & {
      activity_date: Date | null;
      is_joint: boolean;
    },
    attendeeIds: string[],
    covered: readonly number[] | undefined,
  ): Promise<string[]> {
    if (!covered) return attendeeIds;
    const sectionIds = participatingSectionIds(activity).filter((id) =>
      covered.includes(id),
    );
    const date = activity.activity_date;
    if (attendeeIds.length === 0 || sectionIds.length === 0) return [];
    if (!activity.is_joint) return attendeeIds;
    if (!date) return [];

    const period = await this.reportQuarterOf(date);
    const assignments = await findPeriodAssignments(
      this.prisma,
      sectionIds,
      period,
    );
    return attendeesOfSections(
      activity,
      attendeeIds,
      sectionIds,
      assignments,
      period,
    );
  }

  /**
   * Resolves display data (name + signed avatar) for attendee user ids,
   * preserving the order of `userIds`. Unknown ids are dropped.
   */
  private async loadAttendeeProfiles(userIds: string[]) {
    if (userIds.length === 0) return [];

    const users = await this.prisma.users.findMany({
      where: { user_id: { in: userIds } },
      select: {
        user_id: true,
        name: true,
        paternal_last_name: true,
        maternal_last_name: true,
        user_image: true,
      },
    });
    const byId = new Map(users.map((user) => [user.user_id, user]));

    return Promise.all(
      userIds
        .map((id) => byId.get(id))
        .filter((user): user is (typeof users)[number] => Boolean(user))
        .map(async (user) => ({
          ...user,
          user_image:
            typeof user.user_image === 'string'
              ? await this.resolvePrivateAssetUrl(
                  StorageBucketAlias.USER_PROFILES,
                  user.user_image,
                )
              : user.user_image,
        })),
    );
  }

  private async presentActivity(activity: any) {
    const signed = await this.applySignedPrivateUrls(
      this.attachInstances(activity),
    );
    const [withAudience] = await this.attachAudienceClasses([signed]);
    return withAudience;
  }

  async create(clubId: number, dto: CreateActivityDto, createdBy: string) {
    const isJoint = Boolean(
      dto.club_section_ids && dto.club_section_ids.length >= 2,
    );

    if (isJoint) {
      return this.createJointActivity(clubId, dto, createdBy);
    }

    // Single-section activity (existing path)
    if (!dto.club_section_id) {
      throw new AppBadRequestException(ErrorCode.ACTIVITY_SECTION_ID_REQUIRED);
    }

    const section = await this.resolveAndValidateSectionRecord(
      clubId,
      dto.club_section_id,
    );
    const clubTypeId = dto.club_type_id ?? section.club_type_id;
    const audience = await this.resolveActivityAudience(
      dto.audience,
      dto.classes,
      [section.club_section_id],
    );

    const created = await this.prisma.activities.create({
      data: {
        name: dto.name,
        description: dto.description,
        club_type_id: clubTypeId,
        lat: dto.lat,
        long: dto.long,
        activity_time: dto.activity_time || '09:00',
        activity_date: new Date(dto.activity_date),
        activity_end_date: dto.activity_end_date
          ? new Date(dto.activity_end_date)
          : null,
        activity_place: dto.activity_place,
        image: dto.image ?? '',
        platform: dto.platform || 0,
        activity_type_id: dto.activity_type_id,
        link_meet: dto.link_meet,
        additional_data: dto.additional_data,
        audience: audience.audience,
        classes: audience.classes,
        created_by: createdBy,
        club_section_id: section.club_section_id,
        is_joint: false,
        active: true,
        created_at: new Date(),
        modified_at: new Date(),
        activity_instances: {
          create: [
            {
              club_section_id: section.club_section_id,
              active: true,
              created_at: new Date(),
              modified_at: new Date(),
            },
          ],
        },
      },
      include: this.activityInclude,
    });

    // Fire-and-forget: notify section members about the new activity
    this.sendActivityCreatedNotification(created, section.club_section_id);

    // Fire-and-forget: realtime cache invalidation for section peers
    this.emitRealtimeInvalidation(
      section.club_section_id,
      created.activity_id,
      'CREATED',
      createdBy,
    );

    return this.presentActivity(created);
  }

  private async createJointActivity(
    clubId: number,
    dto: CreateActivityDto,
    createdBy: string,
  ) {
    // W4: Reject duplicate section IDs early
    const rawSectionIds = dto.club_section_ids!;
    const uniqueSectionIds = [...new Set(rawSectionIds)];
    if (uniqueSectionIds.length !== rawSectionIds.length) {
      throw new AppBadRequestException(
        ErrorCode.ACTIVITY_SECTION_DUPLICATE_IDS,
      );
    }

    // W1: Ensure the creator's own section is always present in the instances list
    if (
      dto.club_section_id &&
      !uniqueSectionIds.includes(dto.club_section_id)
    ) {
      uniqueSectionIds.push(dto.club_section_id);
    }

    const sections = await this.resolveAndValidateMultipleSections(
      clubId,
      uniqueSectionIds,
    );

    // W1: Use dto.club_section_id as the primary/owner section.
    // Fall back to the first validated section only if club_section_id was not provided.
    const primarySectionRecord = dto.club_section_id
      ? sections.find((s) => s.club_section_id === dto.club_section_id)
      : sections[0];

    if (!primarySectionRecord) {
      throw new AppBadRequestException(
        ErrorCode.ACTIVITY_SECTION_OWNER_NOT_IN_LIST,
      );
    }

    // W2: If club_type_id is explicitly provided, verify it matches the owner section
    if (
      dto.club_type_id &&
      dto.club_type_id !== primarySectionRecord.club_type_id
    ) {
      throw new AppBadRequestException(
        ErrorCode.ACTIVITY_SECTION_CLUB_TYPE_MISMATCH,
      );
    }

    const clubTypeId = dto.club_type_id ?? primarySectionRecord.club_type_id;
    const audience = await this.resolveActivityAudience(
      dto.audience,
      dto.classes,
      sections.map((row) => row.club_section_id),
    );

    const now = new Date();

    const created = await this.prisma.activities.create({
      data: {
        name: dto.name,
        description: dto.description,
        club_type_id: clubTypeId,
        lat: dto.lat,
        long: dto.long,
        activity_time: dto.activity_time || '09:00',
        activity_date: new Date(dto.activity_date),
        activity_end_date: dto.activity_end_date
          ? new Date(dto.activity_end_date)
          : null,
        activity_place: dto.activity_place,
        image: dto.image ?? '',
        platform: dto.platform || 0,
        activity_type_id: dto.activity_type_id,
        link_meet: dto.link_meet,
        additional_data: dto.additional_data,
        audience: audience.audience,
        classes: audience.classes,
        created_by: createdBy,
        club_section_id: primarySectionRecord.club_section_id,
        is_joint: true,
        active: true,
        created_at: now,
        modified_at: now,
        activity_instances: {
          create: sections.map((section) => ({
            club_section_id: section.club_section_id,
            active: true,
            created_at: now,
            modified_at: now,
          })),
        },
      },
      include: this.activityInclude,
    });

    // Fire-and-forget: notify ALL participating sections
    for (const section of sections) {
      this.sendActivityCreatedNotification(
        created,
        section.club_section_id,
        true,
      );
      // Realtime cache invalidation per participating section
      this.emitRealtimeInvalidation(
        section.club_section_id,
        created.activity_id,
        'CREATED',
        createdBy,
      );
    }

    return this.presentActivity(created);
  }

  /**
   * Fire-and-forget realtime cache invalidation.
   * Enqueues a silent FCM push so active section peers can refresh their
   * local activity cache without the actor triggering their own refresh.
   *
   * sectionId may be null for activities not yet assigned to a section;
   * in that case the call is silently skipped.
   */
  private emitRealtimeInvalidation(
    sectionId: number | null | undefined,
    entityId: number,
    action: 'CREATED' | 'UPDATED' | 'DELETED',
    actorId?: string,
  ): void {
    if (!sectionId) return;

    this.notificationsService
      .sendSilentToSection({
        sectionId,
        resource: 'activities',
        action,
        entityId,
        actorId: actorId ?? 'system',
        timestamp: new Date().toISOString(),
      })
      .catch((err: Error) =>
        this.logger.error(
          `emitRealtimeInvalidation failed (section=${sectionId}, entity=${entityId}, action=${action}): ${err.message}`,
        ),
      );
  }

  private sendActivityCreatedNotification(
    activity: any,
    sectionId: number,
    isJoint = false,
  ): void {
    // activity_date is a calendar date (@db.Date) that Prisma returns at UTC
    // midnight: format it in UTC so a negative-offset server zone does not
    // show the day before.
    const dateLabel = activity.activity_date
      ? ` - ${activity.activity_date.toLocaleDateString('es-MX', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })}`
      : '';
    const title = isJoint
      ? 'Actividad conjunta confirmada'
      : 'Nueva actividad para tu club';
    this.notificationsService
      .sendToClubMembers(
        sectionId,
        {
          title,
          body: `${activity.name}${dateLabel}`,
          data: {
            type: 'activity',
            entity_id: String(activity.activity_id),
            action: 'created',
          },
        },
        'system',
        'activities:created',
      )
      .catch((err: Error) =>
        this.logger.warn(
          `Failed to send activity-created notification (activity=${activity.activity_id}, section=${sectionId}): ${err.message}`,
        ),
      );
  }

  async update(activityId: number, dto: UpdateActivityDto, actorId?: string) {
    // Fetch the current record with its owner section so we can derive the club
    const existing = await this.prisma.activities.findUnique({
      where: { activity_id: activityId },
      select: {
        activity_id: true,
        club_section_id: true,
        is_joint: true,
        club_sections: {
          select: { main_club_id: true },
        },
      },
    });

    if (!existing) {
      throw new AppNotFoundException(ErrorCode.ACTIVITY_NOT_FOUND);
    }

    // -----------------------------------------------------------------------
    // Branch A: caller explicitly converts back to non-joint (is_joint: false)
    // -----------------------------------------------------------------------
    if (dto.is_joint === false && !dto.club_section_ids) {
      const result = await this.convertToSingleSection(
        activityId,
        existing,
        dto,
      );
      this.emitRealtimeInvalidation(
        existing.club_section_id,
        activityId,
        'UPDATED',
        actorId,
      );
      return result;
    }

    // -----------------------------------------------------------------------
    // Branch B: caller provides new section list — replace instances atomically
    // -----------------------------------------------------------------------
    if (dto.club_section_ids && dto.club_section_ids.length >= 2) {
      const result = await this.updateJointSections(activityId, existing, dto);
      this.emitRealtimeInvalidation(
        existing.club_section_id,
        activityId,
        'UPDATED',
        actorId,
      );
      return result;
    }

    // -----------------------------------------------------------------------
    // Branch C: plain field update — no instance changes
    // -----------------------------------------------------------------------
    const updateData: any = {
      modified_at: new Date(),
    };

    if (dto.name !== undefined) updateData.name = dto.name;
    if (dto.description !== undefined) updateData.description = dto.description;
    if (dto.lat !== undefined) updateData.lat = dto.lat;
    if (dto.long !== undefined) updateData.long = dto.long;
    if (dto.activity_time !== undefined) {
      updateData.activity_time = dto.activity_time;
      // Reset reminder so cron re-evaluates with the new time
      updateData.reminder_sent = false;
    }
    // The DTO rejects null/'' so the date can change but never be cleared.
    if (dto.activity_date) {
      updateData.activity_date = new Date(dto.activity_date);
      // Reset reminder so cron re-evaluates with the new date
      updateData.reminder_sent = false;
    }
    if (dto.activity_end_date !== undefined)
      updateData.activity_end_date = dto.activity_end_date
        ? new Date(dto.activity_end_date)
        : null;
    if (dto.activity_place !== undefined)
      updateData.activity_place = dto.activity_place;
    if (dto.image !== undefined) updateData.image = dto.image;
    if (dto.platform !== undefined) updateData.platform = dto.platform;
    if (dto.activity_type_id !== undefined)
      updateData.activity_type_id = dto.activity_type_id;
    if (dto.link_meet !== undefined) updateData.link_meet = dto.link_meet;
    const audienceSectionIds =
      dto.audience !== undefined
        ? await this.activeSectionIds(activityId, existing.club_section_id)
        : [];
    await this.applyAudienceUpdate(updateData, dto, audienceSectionIds);

    const updated = await this.prisma.activities.update({
      where: { activity_id: activityId },
      data: updateData,
      include: this.activityInclude,
    });

    const result = await this.presentActivity(updated);
    this.emitRealtimeInvalidation(
      existing.club_section_id,
      activityId,
      'UPDATED',
      actorId,
    );
    return result;
  }

  /**
   * Replaces participating sections for a joint activity.
   * Uses a Prisma transaction to soft-delete existing active instances and
   * create the new ones, then updates the activity's is_joint flag.
   * The unique constraint (activity_id, club_section_id) is avoided because
   * we soft-delete (active=false) before inserting new rows — but old
   * inactive rows keep their unique slot. To handle that, we upsert instead:
   * reactivate a pre-existing inactive instance or create a fresh one.
   */
  private async updateJointSections(
    activityId: number,
    existing: {
      club_section_id: number | null;
      is_joint: boolean;
      club_sections: { main_club_id: number | null } | null;
    },
    dto: UpdateActivityDto,
  ) {
    const clubId = existing.club_sections?.main_club_id;

    if (!clubId) {
      throw new AppBadRequestException(ErrorCode.ACTIVITY_NO_OWNER_SECTION);
    }

    // Deduplicate
    const rawIds = dto.club_section_ids!;
    const uniqueSectionIds = [...new Set(rawIds)];
    if (uniqueSectionIds.length !== rawIds.length) {
      throw new AppBadRequestException(
        ErrorCode.ACTIVITY_SECTION_DUPLICATE_IDS,
      );
    }

    // Validate all sections belong to the same club
    await this.resolveAndValidateMultipleSections(clubId, uniqueSectionIds);

    const now = new Date();

    // Build scalar update fields (same fields as Branch C but filtered)
    const scalarUpdateData: any = { modified_at: now, is_joint: true };
    if (dto.name !== undefined) scalarUpdateData.name = dto.name;
    if (dto.description !== undefined)
      scalarUpdateData.description = dto.description;
    if (dto.lat !== undefined) scalarUpdateData.lat = dto.lat;
    if (dto.long !== undefined) scalarUpdateData.long = dto.long;
    if (dto.activity_time !== undefined) {
      scalarUpdateData.activity_time = dto.activity_time;
      scalarUpdateData.reminder_sent = false;
    }
    // The DTO rejects null/'' so the date can change but never be cleared.
    if (dto.activity_date) {
      scalarUpdateData.activity_date = new Date(dto.activity_date);
      scalarUpdateData.reminder_sent = false;
    }
    if (dto.activity_end_date !== undefined)
      scalarUpdateData.activity_end_date = dto.activity_end_date
        ? new Date(dto.activity_end_date)
        : null;
    if (dto.activity_place !== undefined)
      scalarUpdateData.activity_place = dto.activity_place;
    if (dto.image !== undefined) scalarUpdateData.image = dto.image;
    if (dto.platform !== undefined) scalarUpdateData.platform = dto.platform;
    if (dto.activity_type_id !== undefined)
      scalarUpdateData.activity_type_id = dto.activity_type_id;
    if (dto.link_meet !== undefined) scalarUpdateData.link_meet = dto.link_meet;
    await this.applyAudienceUpdate(scalarUpdateData, dto, uniqueSectionIds);

    await this.prisma.$transaction([
      // 1. Soft-delete all currently active instances for this activity
      this.prisma.activity_instances.updateMany({
        where: { activity_id: activityId, active: true },
        data: { active: false, modified_at: now },
      }),
      // 2. Update the activity's scalar fields
      this.prisma.activities.update({
        where: { activity_id: activityId },
        data: scalarUpdateData,
      }),
    ]);

    // 3. Upsert each new instance in parallel — reactivate existing or create fresh.
    await Promise.all(
      uniqueSectionIds.map((sectionId) =>
        this.prisma.activity_instances.upsert({
          where: {
            activity_id_club_section_id: {
              activity_id: activityId,
              club_section_id: sectionId,
            },
          },
          update: { active: true, modified_at: now },
          create: {
            activity_id: activityId,
            club_section_id: sectionId,
            active: true,
            created_at: now,
            modified_at: now,
          },
        }),
      ),
    );

    const updated = await this.prisma.activities.findUnique({
      where: { activity_id: activityId },
      include: this.activityInclude,
    });

    return this.presentActivity(updated);
  }

  /**
   * Converts a joint activity back to a single-section activity.
   * Deactivates all instances except the owner's, sets is_joint=false.
   */
  private async convertToSingleSection(
    activityId: number,
    existing: {
      club_section_id: number | null;
      is_joint: boolean;
      club_sections: { main_club_id: number | null } | null;
    },
    dto: UpdateActivityDto,
  ) {
    const ownerSectionId = existing.club_section_id;

    if (!ownerSectionId) {
      throw new AppBadRequestException(ErrorCode.ACTIVITY_NO_OWNER_SECTION);
    }

    const now = new Date();

    const scalarUpdateData: any = { modified_at: now, is_joint: false };
    if (dto.name !== undefined) scalarUpdateData.name = dto.name;
    if (dto.description !== undefined)
      scalarUpdateData.description = dto.description;
    if (dto.lat !== undefined) scalarUpdateData.lat = dto.lat;
    if (dto.long !== undefined) scalarUpdateData.long = dto.long;
    if (dto.activity_time !== undefined) {
      scalarUpdateData.activity_time = dto.activity_time;
      scalarUpdateData.reminder_sent = false;
    }
    // The DTO rejects null/'' so the date can change but never be cleared.
    if (dto.activity_date) {
      scalarUpdateData.activity_date = new Date(dto.activity_date);
      scalarUpdateData.reminder_sent = false;
    }
    if (dto.activity_end_date !== undefined)
      scalarUpdateData.activity_end_date = dto.activity_end_date
        ? new Date(dto.activity_end_date)
        : null;
    if (dto.activity_place !== undefined)
      scalarUpdateData.activity_place = dto.activity_place;
    if (dto.image !== undefined) scalarUpdateData.image = dto.image;
    if (dto.platform !== undefined) scalarUpdateData.platform = dto.platform;
    if (dto.activity_type_id !== undefined)
      scalarUpdateData.activity_type_id = dto.activity_type_id;
    if (dto.link_meet !== undefined) scalarUpdateData.link_meet = dto.link_meet;
    await this.applyAudienceUpdate(scalarUpdateData, dto, [ownerSectionId]);

    await this.prisma.$transaction([
      // Deactivate all instances except the owner's
      this.prisma.activity_instances.updateMany({
        where: {
          activity_id: activityId,
          active: true,
          NOT: { club_section_id: ownerSectionId },
        },
        data: { active: false, modified_at: now },
      }),
      // Ensure the owner's instance is active
      this.prisma.activity_instances.updateMany({
        where: { activity_id: activityId, club_section_id: ownerSectionId },
        data: { active: true, modified_at: now },
      }),
      // Update the activity record
      this.prisma.activities.update({
        where: { activity_id: activityId },
        data: scalarUpdateData,
      }),
    ]);

    const updated = await this.prisma.activities.findUnique({
      where: { activity_id: activityId },
      include: this.activityInclude,
    });

    return this.presentActivity(updated);
  }

  async remove(activityId: number, actorId?: string) {
    const existing = await this.prisma.activities.findUnique({
      where: { activity_id: activityId },
      select: { activity_id: true, club_section_id: true, active: true },
    });

    if (!existing) {
      throw new AppNotFoundException(ErrorCode.ACTIVITY_NOT_FOUND);
    }

    const deleted = await this.prisma.activities.update({
      where: { activity_id: activityId },
      data: {
        active: false,
        modified_at: new Date(),
      },
    });

    this.emitRealtimeInvalidation(
      existing.club_section_id,
      activityId,
      'DELETED',
      actorId,
    );

    return deleted;
  }

  // ========================================
  // ASISTENCIA
  // ========================================

  private async assertAttendanceDayReached(
    activity: Parameters<ActivitiesService['sectionIdsFromActivity']>[0] & {
      activity_date: Date | null;
    },
  ): Promise<void> {
    if (!activity.activity_date) return;
    const section = await this.prisma.club_sections.findFirst({
      where: { club_section_id: { in: this.sectionIdsFromActivity(activity) } },
      select: {
        clubs: { select: { local_fields: { select: { timezone: true } } } },
      },
    });
    if (
      isBeforeActivityDay(
        activity.activity_date,
        section?.clubs?.local_fields?.timezone,
        new Date(),
      )
    ) {
      throw new AppConflictException(ErrorCode.ACTIVITY_ATTENDANCE_NOT_OPEN);
    }
  }

  async recordAttendance(activityId: number, dto: RecordAttendanceDto) {
    const activity = await this.findOne(activityId);

    const attendees = dto.user_ids;
    const previous = stringIdList(activity.attendees);

    // Only new marks wait for the day: an earlier list can still be corrected.
    if (attendees.some((userId) => !previous.includes(userId))) {
      await this.assertAttendanceDayReached(activity);
    }

    if (activity.platform === 1 && attendees.length > 0) {
      await this.assertUsersAreSectionMembers(
        this.sectionIdsFromActivity(activity),
        attendees,
      );
    }

    const updated = await this.prisma.activities.update({
      where: { activity_id: activityId },
      data: {
        attendees: attendees,
        modified_at: new Date(),
      },
    });

    const alreadyConfirmed = new Set(previous);
    for (const userId of attendees) {
      if (alreadyConfirmed.has(userId)) continue;
      try {
        await this.achievementsService.emitEvent({
          userId,
          eventType: 'activity.attended',
          payload: {
            activity_id: activityId,
            activity_type:
              activity.activity_types?.code ?? activity.activity_type_id,
            club_id: activity.club_sections?.main_club_id ?? null,
          },
        });
      } catch (error) {
        this.logger.warn(
          `Failed to emit achievement event: ${(error as Error).message}`,
        );
      }
    }

    return updated;
  }

  async getMyRsvp(activityId: number, userId: string) {
    const activity = await this.loadRsvpActivity(activityId);
    this.assertVirtualActivity(activity.platform);
    const eligible = await this.isActiveSectionMember(
      userId,
      this.sectionIdsFromActivity(activity),
    );
    const status = parseRsvpMap(activity.rsvp)[userId] ?? null;
    return {
      activity_id: activityId,
      status: eligible ? status : null,
      eligible,
    };
  }

  async setRsvp(
    activityId: number,
    userId: string,
    status: 'going' | 'not_going',
  ) {
    const activity = await this.loadRsvpActivity(activityId);
    this.assertVirtualActivity(activity.platform);
    const member = await this.isActiveSectionMember(
      userId,
      this.sectionIdsFromActivity(activity),
    );
    if (!member) {
      throw new AppForbiddenException(ErrorCode.ACTIVITY_RSVP_NOT_MEMBER);
    }

    await this.prisma.$executeRawUnsafe(
      `UPDATE activities
       SET rsvp = COALESCE(rsvp, '{}'::jsonb) || jsonb_build_object($1::text, $2::text),
           modified_at = NOW()
       WHERE activity_id = $3::int`,
      userId,
      status,
      activityId,
    );

    return { activity_id: activityId, status };
  }

  async getAttendanceRoster(activityId: number) {
    // Any platform: in-person activities use the roster to mark attendance
    // by hand. RSVP is only collected for virtual activities, so it stays null.
    const activity = await this.loadRsvpActivity(activityId);
    const sectionIds = this.sectionIdsFromActivity(activity);
    const yearId = await this.currentEcclesiasticalYearId();
    if (!yearId || sectionIds.length === 0) {
      return { activity_id: activityId, members: [] };
    }

    const assignments = await this.prisma.club_role_assignments.findMany({
      where: {
        club_section_id: { in: sectionIds },
        active: true,
        status: 'active',
        ecclesiastical_year_id: yearId,
      },
      select: {
        user_id: true,
        club_section_id: true,
        roles: { select: { role_name: true } },
        club_sections: { select: { club_type_id: true } },
        users: {
          select: {
            user_id: true,
            name: true,
            paternal_last_name: true,
            maternal_last_name: true,
            user_image: true,
          },
        },
      },
      orderBy: { start_date: 'desc' },
    });

    const confirmed = new Set(stringIdList(activity.attendees));
    const intentions = parseRsvpMap(activity.rsvp);
    const classNames = await this.currentClassNames(
      yearId,
      [...new Set(assignments.map((row) => row.user_id))],
      [
        ...new Set(
          assignments.flatMap((row) =>
            row.club_sections ? [row.club_sections.club_type_id] : [],
          ),
        ),
      ],
    );
    const byUser = new Map<string, AttendanceRosterMember>();

    for (const assignment of assignments) {
      const sectionId = assignment.club_section_id;
      const existing = byUser.get(assignment.user_id);
      if (existing) {
        // The first (newest) assignment already won the dedupe; later ones
        // only add the other sections the person belongs to.
        if (
          sectionId != null &&
          !existing.club_section_ids.includes(sectionId)
        ) {
          existing.club_section_ids.push(sectionId);
          existing.sections.push(
            rosterSection(sectionId, assignment, classNames),
          );
        }
        continue;
      }
      const user = assignment.users;
      byUser.set(assignment.user_id, {
        user_id: assignment.user_id,
        name: personName(user),
        user_image: user.user_image,
        rsvp: intentions[assignment.user_id] ?? null,
        confirmed: confirmed.has(assignment.user_id),
        // Always set: the query filters club_section_id IN the activity sections.
        club_section_id: sectionId as number,
        club_section_ids: sectionId != null ? [sectionId] : [],
        sections:
          sectionId != null
            ? [rosterSection(sectionId, assignment, classNames)]
            : [],
      });
    }
    for (const member of byUser.values()) {
      const order = (id: number) => sectionIds.indexOf(id);
      member.club_section_ids.sort((a, b) => order(a) - order(b));
      member.sections.sort(
        (a, b) => order(a.club_section_id) - order(b.club_section_id),
      );
    }

    const members = [...byUser.values()].sort((left, right) => {
      const byIntention = rsvpRank(left.rsvp) - rsvpRank(right.rsvp);
      if (byIntention !== 0) return byIntention;
      return left.name.localeCompare(right.name, 'es');
    });

    const signedMembers = await Promise.all(
      members.map(async (member) => ({
        ...member,
        user_image:
          typeof member.user_image === 'string'
            ? await this.resolvePrivateAssetUrl(
                StorageBucketAlias.USER_PROFILES,
                member.user_image,
              )
            : member.user_image,
      })),
    );

    return { activity_id: activityId, members: signedMembers };
  }

  /**
   * Name of each user's current class per club type: active OPERATIONAL
   * enrollment of the ecclesiastical year, newest first (one query). Key:
   * `${club_type_id}:${user_id}`.
   */
  private async currentClassNames(
    yearId: number,
    userIds: string[],
    clubTypeIds: number[],
  ): Promise<Map<string, string>> {
    if (userIds.length === 0 || clubTypeIds.length === 0) return new Map();
    const rows = await this.prisma.enrollments.findMany({
      where: {
        user_id: { in: userIds },
        active: true,
        record_kind: 'OPERATIONAL',
        ecclesiastical_year_id: yearId,
        classes: { club_type_id: { in: clubTypeIds } },
      },
      select: {
        user_id: true,
        classes: { select: { name: true, club_type_id: true } },
      },
      orderBy: { enrollment_date: 'desc' },
    });
    const names = new Map<string, string>();
    for (const row of rows) {
      const key = `${row.classes.club_type_id}:${row.user_id}`;
      if (!names.has(key)) names.set(key, row.classes.name);
    }
    return names;
  }

  private assertVirtualActivity(platform: number) {
    if (platform !== 1) {
      throw new AppBadRequestException(ErrorCode.ACTIVITY_RSVP_NOT_VIRTUAL);
    }
  }

  private async loadRsvpActivity(activityId: number) {
    const activity = await this.prisma.activities.findUnique({
      where: { activity_id: activityId },
      select: {
        activity_id: true,
        platform: true,
        club_section_id: true,
        attendees: true,
        rsvp: true,
        activity_instances: {
          where: { active: true },
          select: { club_section_id: true },
        },
      },
    });
    if (!activity) {
      throw new AppNotFoundException(ErrorCode.ACTIVITY_NOT_FOUND);
    }
    return activity;
  }

  private sectionIdsFromActivity(activity: {
    club_section_id?: number | null;
    activity_instances?: { club_section_id: number | null }[];
    instances?: { section_id?: number | null }[];
  }): number[] {
    const ids = new Set<number>();
    if (activity.club_section_id) ids.add(activity.club_section_id);
    for (const row of activity.activity_instances ?? []) {
      if (row.club_section_id) ids.add(row.club_section_id);
    }
    for (const row of activity.instances ?? []) {
      if (row.section_id) ids.add(row.section_id);
    }
    return [...ids];
  }

  private async currentEcclesiasticalYearId(): Promise<number | null> {
    return (await this.years.findCurrentYear())?.year_id ?? null;
  }

  private async audienceWhere(
    viewer: { isBoard: boolean; classId: number | null },
    sectionId: number,
  ): Promise<Prisma.activitiesWhereInput | null> {
    if (viewer.isBoard) return null;
    const or: Prisma.activitiesWhereInput[] = [{ audience: 'all' }];
    if (viewer.classId != null) {
      // `classes` is a json (not jsonb) column, so Prisma's array_contains
      // compiles to `@>` and Postgres rejects it. Match with a jsonb cast, only
      // over the section's own activities (the list keeps no others).
      const rows = await this.prisma.$queryRaw<{ activity_id: number }[]>`
        SELECT a.activity_id
        FROM activity_instances i
        JOIN activities a ON a.activity_id = i.activity_id
        WHERE i.club_section_id = ${sectionId}
          AND i.active
          AND a.audience = 'classes'
          AND jsonb_typeof(a.classes::jsonb) = 'array'
          AND a.classes::jsonb @> ${JSON.stringify([viewer.classId])}::jsonb
      `;
      or.push({
        audience: 'classes',
        activity_id: { in: rows.map((row) => row.activity_id) },
      });
    }
    return { OR: or };
  }

  private async resolveActivityViewer(userId: string, sectionId: number) {
    const yearId = await this.currentEcclesiasticalYearId();
    if (!yearId) return { isBoard: false, classId: null as number | null };

    const [board, enrollment] = await Promise.all([
      this.prisma.club_role_assignments.findFirst({
        where: {
          user_id: userId,
          club_section_id: sectionId,
          active: true,
          status: 'active',
          ecclesiastical_year_id: yearId,
          roles: { role_name: { in: [...ACTIVITY_BOARD_ROLE_NAMES] } },
        },
        select: { assignment_id: true },
      }),
      this.prisma.enrollments.findFirst({
        where: {
          user_id: userId,
          active: true,
          record_kind: 'OPERATIONAL',
          ecclesiastical_year_id: yearId,
          // A class of the section's club type.
          classes: {
            club_types: {
              club_sections: { some: { club_section_id: sectionId } },
            },
          },
        },
        select: { class_id: true },
        orderBy: { enrollment_date: 'desc' },
      }),
    ]);

    return {
      isBoard: Boolean(board),
      classId: enrollment?.class_id ?? null,
    };
  }

  /**
   * Writes audience/classes for an update. When `audience` is sent it is
   * validated like on create (classes must belong to the sections' club
   * types). Without `audience`, a bare `classes` list keeps the legacy
   * pass-through behaviour.
   */
  private async applyAudienceUpdate(
    target: Record<string, unknown>,
    dto: UpdateActivityDto,
    sectionIds: number[],
  ) {
    if (dto.audience !== undefined) {
      const resolved = await this.resolveActivityAudience(
        dto.audience,
        dto.classes,
        sectionIds,
      );
      target.audience = resolved.audience;
      target.classes = resolved.classes;
      return;
    }
    if (dto.classes !== undefined) {
      target.classes = dto.classes;
    }
  }

  private async activeSectionIds(
    activityId: number,
    ownerSectionId: number | null,
  ): Promise<number[]> {
    const rows = await this.prisma.activity_instances.findMany({
      where: { activity_id: activityId, active: true },
      select: { club_section_id: true },
    });
    const ids = rows
      .map((row) => row.club_section_id)
      .filter((id): id is number => id !== null);
    if (ids.length === 0 && ownerSectionId) ids.push(ownerSectionId);
    return [...new Set(ids)];
  }

  private async resolveActivityAudience(
    audience: string | undefined,
    classIds: number[] | undefined,
    sectionIds: number[],
  ): Promise<{
    audience: ActivityAudience;
    classes: Prisma.InputJsonValue | typeof Prisma.JsonNull;
  }> {
    const scope = parseActivityAudience(audience);
    if (
      audience !== undefined &&
      audience !== 'all' &&
      audience !== 'board' &&
      audience !== 'classes'
    ) {
      throw new AppBadRequestException(ErrorCode.ACTIVITY_AUDIENCE_INVALID);
    }
    if (scope !== 'classes') {
      return { audience: scope, classes: Prisma.JsonNull };
    }

    const ids = [
      ...new Set((classIds ?? []).filter((id) => Number.isInteger(id))),
    ];
    if (ids.length === 0) {
      throw new AppBadRequestException(
        ErrorCode.ACTIVITY_AUDIENCE_CLASSES_REQUIRED,
      );
    }

    const sections = await this.prisma.club_sections.findMany({
      where: { club_section_id: { in: sectionIds } },
      select: { club_type_id: true },
    });
    const clubTypeIds = [...new Set(sections.map((row) => row.club_type_id))];
    const found = await this.prisma.classes.findMany({
      where: {
        class_id: { in: ids },
        active: true,
        club_type_id: { in: clubTypeIds },
      },
      select: { class_id: true },
    });
    if (found.length !== ids.length) {
      throw new AppBadRequestException(
        ErrorCode.ACTIVITY_AUDIENCE_CLASS_INVALID,
      );
    }

    return { audience: 'classes', classes: ids };
  }

  private async isActiveSectionMember(
    userId: string,
    sectionIds: number[],
  ): Promise<boolean> {
    if (sectionIds.length === 0) return false;
    const yearId = await this.currentEcclesiasticalYearId();
    if (!yearId) return false;
    const assignment = await this.prisma.club_role_assignments.findFirst({
      where: {
        user_id: userId,
        club_section_id: { in: sectionIds },
        active: true,
        status: 'active',
        ecclesiastical_year_id: yearId,
      },
      select: { assignment_id: true },
    });
    return Boolean(assignment);
  }

  private async assertUsersAreSectionMembers(
    sectionIds: number[],
    userIds: string[],
  ) {
    const yearId = await this.currentEcclesiasticalYearId();
    if (!yearId || sectionIds.length === 0) {
      throw new AppBadRequestException(
        ErrorCode.ACTIVITY_ATTENDANCE_OUTSIDE_SECTION,
      );
    }
    const rows = await this.prisma.club_role_assignments.findMany({
      where: {
        user_id: { in: userIds },
        club_section_id: { in: sectionIds },
        active: true,
        status: 'active',
        ecclesiastical_year_id: yearId,
      },
      select: { user_id: true },
    });
    const found = new Set(rows.map((row) => row.user_id));
    if (userIds.some((id) => !found.has(id))) {
      throw new AppBadRequestException(
        ErrorCode.ACTIVITY_ATTENDANCE_OUTSIDE_SECTION,
      );
    }
  }

  async getAttendance(
    activityId: number,
    coveredSectionIds?: readonly number[],
  ) {
    const activity = await this.prisma.activities.findUnique({
      where: { activity_id: activityId },
      select: {
        activity_id: true,
        name: true,
        attendees: true,
        // Only read to narrow a coordinator's view of a joint activity.
        is_joint: true,
        activity_date: true,
        club_section_id: true,
        activity_instances: {
          where: { active: true },
          select: { club_section_id: true },
        },
      },
    });

    if (!activity) {
      throw new AppNotFoundException(ErrorCode.ACTIVITY_NOT_FOUND);
    }

    const attendeeIds = await this.attendeeIdsForReader(
      activity,
      (activity.attendees as string[]) || [],
      coveredSectionIds,
    );

    if (attendeeIds.length === 0) {
      return { activity_id: activityId, attendees: [] };
    }

    const signedAttendees = await this.loadAttendeeProfiles(attendeeIds);

    return {
      activity_id: activityId,
      activity_name: activity.name,
      total_attendees: signedAttendees.length,
      attendees: signedAttendees,
    };
  }

  private async attachAudienceClasses<
    T extends { audience?: string | null; classes?: unknown },
  >(
    activities: T[],
  ): Promise<
    Array<
      T & {
        audience: ActivityAudience;
        audience_classes: Array<{
          class_id: number;
          name: string;
          asset_code: string | null;
          club_type_id: number;
        }>;
      }
    >
  > {
    const ids = new Set<number>();
    for (const activity of activities) {
      if (parseActivityAudience(activity.audience) !== 'classes') continue;
      for (const id of classIdsFromJson(activity.classes)) ids.add(id);
    }

    const found =
      ids.size === 0
        ? []
        : await this.prisma.classes.findMany({
            where: { class_id: { in: [...ids] } },
            select: {
              class_id: true,
              name: true,
              asset_code: true,
              club_type_id: true,
            },
          });
    const byId = new Map(found.map((row) => [row.class_id, row]));

    return activities.map((activity) => {
      const audience = parseActivityAudience(activity.audience);
      const audienceClasses =
        audience === 'classes'
          ? classIdsFromJson(activity.classes)
              .map((id) => byId.get(id))
              .filter((row): row is NonNullable<typeof row> => row != null)
          : [];
      return { ...activity, audience, audience_classes: audienceClasses };
    });
  }

  private attachInstances(activity: any) {
    const instances = (activity.activity_instances ?? [])
      .map((instance: any) => {
        if (instance.club_sections) {
          return {
            section_id: instance.club_sections.club_section_id,
            club_id: instance.club_sections.main_club_id,
            club_type_name: instance.club_sections.club_types?.name ?? null,
          };
        }

        return null;
      })
      .filter((instance: any) => Boolean(instance));

    const {
      activity_instances: _ignored,
      activity_series: seriesRow,
      ...rest
    } = activity;

    return {
      ...rest,
      // Recurrence of the activity's series; null for a one-off activity.
      series: seriesRow
        ? {
            activity_series_id: seriesRow.activity_series_id as number,
            kind: seriesRow.kind as string,
            interval_days: (seriesRow.interval_days as number | null) ?? null,
            weekdays: (seriesRow.weekdays as number[] | undefined) ?? [],
            until_date: isoDateFromDb(seriesRow.until_date as Date),
          }
        : null,
      // Flat club of the owner section (the activities table has no club_id).
      club_id: (rest.club_sections?.main_club_id as number | null) ?? null,
      club_name: (rest.club_sections?.clubs?.name as string | null) ?? null,
      instances,
    };
  }

  private async applySignedPrivateUrls(activity: any) {
    const [signedActivityImage, signedUserImage] = await Promise.all([
      typeof activity?.image === 'string'
        ? this.resolvePrivateAssetUrl(
            StorageBucketAlias.ACTIVITIES_IMAGES,
            activity.image,
          )
        : Promise.resolve(activity?.image),
      typeof activity?.users?.user_image === 'string'
        ? this.resolvePrivateAssetUrl(
            StorageBucketAlias.USER_PROFILES,
            activity.users.user_image,
          )
        : Promise.resolve(activity?.users?.user_image),
    ]);

    return {
      ...activity,
      image: signedActivityImage,
      users: activity?.users
        ? {
            ...activity.users,
            user_image: signedUserImage,
          }
        : activity?.users,
    };
  }

  private async resolvePrivateAssetUrl(
    bucketAlias: StorageBucketAlias,
    value: string | null | undefined,
  ): Promise<string | null> {
    if (!value) return null;

    try {
      return await this.fileStorage.getSignedDownloadUrl(bucketAlias, value, {
        expiresInSeconds: ActivitiesService.PRIVATE_ASSET_URL_TTL_SECONDS,
      });
    } catch (error) {
      this.logger.warn(
        `Failed to generate signed URL for ${bucketAlias}. Returning original value.`,
        error,
      );
      return value;
    }
  }

  async uploadImage(activityId: number, file: Express.Multer.File) {
    // Validate mime type
    const allowedMimeTypes = ['image/jpeg', 'image/png', 'image/webp'];
    if (!allowedMimeTypes.includes(file.mimetype)) {
      throw new AppBadRequestException(ErrorCode.ACTIVITY_IMAGE_INVALID_FORMAT);
    }

    // Validate size (max 5MB)
    const maxSize = 5 * 1024 * 1024;
    if (file.size > maxSize) {
      throw new AppBadRequestException(ErrorCode.ACTIVITY_IMAGE_TOO_LARGE, {
        max_mb: '5',
      });
    }

    const activity = await this.prisma.activities.findUnique({
      where: { activity_id: activityId },
      select: { activity_id: true, image: true },
    });

    if (!activity) {
      throw new AppNotFoundException(ErrorCode.ACTIVITY_NOT_FOUND);
    }

    const extension = file.mimetype.split('/')[1];
    const fileName = `activities/${activityId}/image-${Date.now()}.${extension}`;

    let uploaded: { key: string; url: string };

    try {
      uploaded = await this.fileStorage.upload(
        StorageBucketAlias.ACTIVITIES_IMAGES,
        fileName,
        file.buffer,
        { contentType: file.mimetype, overwrite: true },
      );
    } catch (error) {
      this.logger.error('R2 upload error:', error);
      throw new AppInternalServerErrorException(
        ErrorCode.ACTIVITY_IMAGE_UPLOAD_FAILED,
      );
    }

    try {
      await this.prisma.activities.update({
        where: { activity_id: activityId },
        data: { image: uploaded.url, modified_at: new Date() },
      });
    } catch (error) {
      this.logger.error('Database update failed after upload:', error);
      await this.fileStorage.deleteMany(StorageBucketAlias.ACTIVITIES_IMAGES, [
        uploaded.key,
      ]);
      throw new AppInternalServerErrorException(
        ErrorCode.ACTIVITY_IMAGE_UPDATE_FAILED,
      );
    }

    // Delete previous image if it existed and is different
    if (
      activity.image &&
      typeof activity.image === 'string' &&
      activity.image !== uploaded.url
    ) {
      const oldKey = this.fileStorage.extractKeyFromPublicUrl(
        StorageBucketAlias.ACTIVITIES_IMAGES,
        activity.image,
      );
      if (oldKey && oldKey !== uploaded.key) {
        await this.fileStorage
          .deleteMany(StorageBucketAlias.ACTIVITIES_IMAGES, [oldKey])
          .catch((err) =>
            this.logger.warn('Failed to delete old activity image:', err),
          );
      }
    }

    this.logger.log(`Activity image uploaded for activity: ${activityId}`);

    const signedUrl = await this.resolvePrivateAssetUrl(
      StorageBucketAlias.ACTIVITIES_IMAGES,
      uploaded.url,
    );

    return {
      status: 'success',
      data: { url: signedUrl },
      message: 'Imagen de actividad actualizada exitosamente',
    };
  }

  async previewActivitySeries(
    clubId: number,
    dto: CreateActivitySeriesDto,
    now = new Date(),
  ) {
    const plan = await this.planActivitySeries(clubId, dto, now);
    return {
      count: plan.dates.length,
      dates: plan.dates,
      until: plan.until,
      ecclesiastical_year: {
        year_id: plan.year.year_id,
        start_date: isoDateFromDb(plan.year.start_date),
        end_date: isoDateFromDb(plan.year.end_date),
      },
    };
  }

  async createActivitySeries(
    clubId: number,
    dto: CreateActivitySeriesDto,
    createdBy: string,
    now = new Date(),
  ) {
    const plan = await this.planActivitySeries(clubId, dto, now);
    const audience = await this.resolveActivityAudience(
      dto.audience,
      dto.classes,
      plan.sectionIds,
    );
    const createdAt = now;

    const result = await this.prisma.$transaction(
      async (tx) => {
        const series = await tx.activity_series.create({
          data: {
            club_id: clubId,
            ecclesiastical_year_id: plan.year.year_id,
            created_by: createdBy,
            name: dto.name,
            description: dto.description,
            club_type_id: plan.clubTypeId,
            club_section_id: plan.ownerSectionId,
            is_joint: plan.isJoint,
            lat: dto.lat,
            long: dto.long,
            activity_time: dto.activity_time || '09:00',
            duration_days: plan.durationDays,
            activity_place: dto.activity_place,
            image: dto.image ?? '',
            platform: dto.platform || 0,
            activity_type_id: dto.activity_type_id,
            link_meet: dto.link_meet,
            additional_data: dto.additional_data,
            audience: audience.audience,
            classes: audience.classes,
            first_date: toUtcDate(plan.dates[0]),
            kind: dto.recurrence.kind,
            interval_days:
              dto.recurrence.kind === 'interval'
                ? dto.recurrence.interval_days
                : null,
            weekdays:
              dto.recurrence.kind === 'weekly' ? dto.recurrence.weekdays : [],
            until_date: toUtcDate(plan.until),
            active: true,
            created_at: createdAt,
            modified_at: createdAt,
          },
        });

        await tx.activity_series_sections.createMany({
          data: plan.sectionIds.map((club_section_id) => ({
            activity_series_id: series.activity_series_id,
            club_section_id,
          })),
        });

        const activityIds = await this.insertSeriesOccurrences(tx, {
          dates: plan.dates,
          durationDays: plan.durationDays,
          sectionIds: plan.sectionIds,
          seriesId: series.activity_series_id,
          createdBy,
          createdAt,
          name: dto.name,
          description: dto.description,
          clubTypeId: plan.clubTypeId,
          lat: dto.lat,
          long: dto.long,
          activityTime: dto.activity_time || '09:00',
          activityPlace: dto.activity_place,
          image: dto.image ?? '',
          platform: dto.platform || 0,
          activityTypeId: dto.activity_type_id,
          linkMeet: dto.link_meet,
          additionalData: dto.additional_data,
          audience: audience.audience,
          classes: audience.classes,
          ownerSectionId: plan.ownerSectionId,
          isJoint: plan.isJoint,
        });

        return { series, activityIds };
      },
      { timeout: 30_000, maxWait: 10_000 },
    );

    for (const sectionId of plan.sectionIds) {
      this.sendSeriesCreatedNotification(
        dto.name,
        result.activityIds.length,
        sectionId,
        plan.isJoint,
        result.series.activity_series_id,
      );
      this.emitRealtimeInvalidation(
        sectionId,
        result.series.activity_series_id,
        'CREATED',
        createdBy,
      );
    }

    return {
      series: this.serializeSeries(result.series),
      created_count: result.activityIds.length,
      activity_ids: result.activityIds,
    };
  }

  async findActivitySeries(seriesId: number, now = new Date()) {
    const series = await this.prisma.activity_series.findUnique({
      where: { activity_series_id: seriesId },
      include: {
        activity_series_sections: {
          select: { club_section_id: true },
        },
      },
    });

    if (!series) {
      throw new AppNotFoundException(ErrorCode.ACTIVITY_SERIES_NOT_FOUND);
    }

    const today = calendarDateInTimeZone(now);
    const activities = await this.prisma.activities.findMany({
      where: { activity_series_id: seriesId },
      select: {
        activity_id: true,
        active: true,
        activity_date: true,
        activity_time: true,
      },
      orderBy: [{ activity_date: 'asc' }, { activity_id: 'asc' }],
    });

    const total = activities.length;
    const active = activities.filter((row) => row.active).length;
    const upcoming = activities.filter((row) => {
      if (!row.active || !row.activity_date) return false;
      return isoDateFromDb(row.activity_date) >= today;
    }).length;
    const past = activities.filter((row) => {
      if (!row.activity_date) return false;
      return isoDateFromDb(row.activity_date) < today;
    }).length;

    return {
      ...this.serializeSeries(series),
      club_section_ids: series.activity_series_sections.map(
        (row) => row.club_section_id,
      ),
      counts: { total, active, upcoming, past },
      // Every session, cancelled (inactive) ones included, in date order.
      sessions: activities.flatMap((row): ActivitySeriesSession[] =>
        row.activity_date
          ? [
              {
                activity_id: row.activity_id,
                activity_date: isoDateFromDb(row.activity_date),
                activity_time: row.activity_time ?? null,
                active: row.active,
              },
            ]
          : [],
      ),
    };
  }

  async cancelFutureActivitySeries(
    seriesId: number,
    actorId?: string,
    now = new Date(),
  ) {
    const series = await this.requireActivitySeries(seriesId);
    const today = toUtcDate(calendarDateInTimeZone(now));

    const result = await this.prisma.activities.updateMany({
      where: {
        activity_series_id: seriesId,
        active: true,
        activity_date: { gte: today },
      },
      data: { active: false, modified_at: now },
    });

    for (const sectionId of await this.seriesSectionIds(series)) {
      this.emitRealtimeInvalidation(
        sectionId,
        series.activity_series_id,
        'UPDATED',
        actorId,
      );
    }

    return { canceled_count: result.count };
  }

  async extendActivitySeries(
    seriesId: number,
    dto: ExtendActivitySeriesDto,
    createdBy: string,
    now = new Date(),
  ) {
    const series = await this.requireActivitySeries(seriesId);
    const newUntil = dto.until.slice(0, 10);
    const currentUntil = isoDateFromDb(series.until_date);
    if (newUntil < currentUntil) {
      throw new AppBadRequestException(
        ErrorCode.ACTIVITY_SERIES_EXTEND_UNTIL_REGRESSION,
      );
    }

    const year = await this.prisma.ecclesiastical_years.findUnique({
      where: { year_id: series.ecclesiastical_year_id },
      select: { year_id: true, start_date: true, end_date: true },
    });
    if (!year) {
      throw new AppBadRequestException(
        ErrorCode.ACTIVITY_SERIES_OUTSIDE_ECCLESIASTICAL_YEAR,
      );
    }
    const yearEnd = isoDateFromDb(year.end_date);
    if (newUntil > yearEnd) {
      throw new AppBadRequestException(
        ErrorCode.ACTIVITY_SERIES_OUTSIDE_ECCLESIASTICAL_YEAR,
      );
    }

    const firstDate = isoDateFromDb(series.first_date);
    const allDates = this.assertSeriesSize(
      expandActivitySeriesDates({
        start: firstDate,
        until: newUntil,
        rule: {
          kind: series.kind as 'interval' | 'weekly',
          intervalDays: series.interval_days,
          weekdays: series.weekdays,
        },
      }),
    );

    const existing = await this.prisma.activities.findMany({
      where: { activity_series_id: seriesId },
      select: { activity_date: true },
    });
    const existingDates = new Set(
      existing
        .map((row) => row.activity_date)
        .filter((value): value is Date => Boolean(value))
        .map((value) => isoDateFromDb(value)),
    );
    const datesToCreate = allDates.filter((date) => !existingDates.has(date));
    const sectionIds = await this.seriesSectionIds(series);
    const createdAt = now;

    const activityIds = await this.prisma.$transaction(
      async (tx) => {
        const ids = await this.insertSeriesOccurrences(tx, {
          dates: datesToCreate,
          durationDays: series.duration_days,
          sectionIds,
          seriesId: series.activity_series_id,
          createdBy,
          createdAt,
          name: series.name,
          description: series.description,
          clubTypeId: series.club_type_id,
          lat: series.lat,
          long: series.long,
          activityTime: series.activity_time,
          activityPlace: series.activity_place,
          image: series.image,
          platform: series.platform,
          activityTypeId: series.activity_type_id,
          linkMeet: series.link_meet,
          additionalData: series.additional_data,
          audience: parseActivityAudience(series.audience),
          classes: (series.classes as Prisma.InputJsonValue) ?? Prisma.JsonNull,
          ownerSectionId: series.club_section_id,
          isJoint: series.is_joint,
        });

        await tx.activity_series.update({
          where: { activity_series_id: seriesId },
          data: { until_date: toUtcDate(newUntil), modified_at: createdAt },
        });

        return ids;
      },
      { timeout: 30_000, maxWait: 10_000 },
    );

    if (activityIds.length > 0) {
      for (const sectionId of sectionIds) {
        this.sendSeriesCreatedNotification(
          series.name,
          activityIds.length,
          sectionId,
          series.is_joint,
          series.activity_series_id,
        );
        this.emitRealtimeInvalidation(
          sectionId,
          series.activity_series_id,
          'CREATED',
          createdBy,
        );
      }
    }

    return { created_count: activityIds.length, activity_ids: activityIds };
  }

  private async planActivitySeries(
    clubId: number,
    dto: CreateActivitySeriesDto,
    now: Date,
  ) {
    if (!dto.activity_date) {
      throw new AppBadRequestException(ErrorCode.ACTIVITY_SERIES_INVALID_RULE);
    }

    const start = dto.activity_date.slice(0, 10);
    const today = calendarDateInTimeZone(now);
    if (start < today) {
      throw new AppBadRequestException(ErrorCode.ACTIVITY_SERIES_DATE_IN_PAST);
    }

    const rule = this.normalizeRecurrence(dto.recurrence);
    const year = await this.prisma.ecclesiastical_years.findFirst({
      where: {
        start_date: { lte: toUtcDate(today) },
        end_date: { gte: toUtcDate(today) },
      },
      select: { year_id: true, start_date: true, end_date: true },
    });
    if (!year) {
      throw new AppBadRequestException(
        ErrorCode.ACTIVITY_SERIES_OUTSIDE_ECCLESIASTICAL_YEAR,
      );
    }

    const yearStart = isoDateFromDb(year.start_date);
    const yearEnd = isoDateFromDb(year.end_date);
    if (start < yearStart || start > yearEnd) {
      throw new AppBadRequestException(
        ErrorCode.ACTIVITY_SERIES_OUTSIDE_ECCLESIASTICAL_YEAR,
      );
    }

    const until = (dto.recurrence.until ?? yearEnd).slice(0, 10);
    if (until < start) {
      throw new AppBadRequestException(
        ErrorCode.ACTIVITY_SERIES_UNTIL_BEFORE_START,
      );
    }
    if (until > yearEnd || until < yearStart) {
      throw new AppBadRequestException(
        ErrorCode.ACTIVITY_SERIES_OUTSIDE_ECCLESIASTICAL_YEAR,
      );
    }

    const dates = this.assertSeriesSize(
      expandActivitySeriesDates({ start, until, rule }),
    );
    if (dates.length === 0) {
      throw new AppBadRequestException(ErrorCode.ACTIVITY_SERIES_EMPTY);
    }

    const duration = durationDays(start, dto.activity_end_date?.slice(0, 10));
    const isJoint = Boolean(
      dto.club_section_ids && dto.club_section_ids.length >= 2,
    );

    if (isJoint) {
      const rawSectionIds = dto.club_section_ids!;
      const uniqueSectionIds = [...new Set(rawSectionIds)];
      if (uniqueSectionIds.length !== rawSectionIds.length) {
        throw new AppBadRequestException(
          ErrorCode.ACTIVITY_SECTION_DUPLICATE_IDS,
        );
      }
      if (
        dto.club_section_id &&
        !uniqueSectionIds.includes(dto.club_section_id)
      ) {
        uniqueSectionIds.push(dto.club_section_id);
      }
      const sections = await this.resolveAndValidateMultipleSections(
        clubId,
        uniqueSectionIds,
      );
      const owner =
        (dto.club_section_id
          ? sections.find((row) => row.club_section_id === dto.club_section_id)
          : sections[0]) ?? sections[0];
      if (dto.club_type_id && dto.club_type_id !== owner.club_type_id) {
        throw new AppBadRequestException(
          ErrorCode.ACTIVITY_SECTION_CLUB_TYPE_MISMATCH,
        );
      }
      return {
        dates,
        until,
        year,
        durationDays: duration,
        isJoint: true,
        ownerSectionId: owner.club_section_id,
        clubTypeId: dto.club_type_id ?? owner.club_type_id,
        sectionIds: sections.map((row) => row.club_section_id),
      };
    }

    if (!dto.club_section_id) {
      throw new AppBadRequestException(ErrorCode.ACTIVITY_SECTION_ID_REQUIRED);
    }
    const section = await this.resolveAndValidateSectionRecord(
      clubId,
      dto.club_section_id,
    );
    return {
      dates,
      until,
      year,
      durationDays: duration,
      isJoint: false,
      ownerSectionId: section.club_section_id,
      clubTypeId: dto.club_type_id ?? section.club_type_id,
      sectionIds: [section.club_section_id],
    };
  }

  private normalizeRecurrence(
    recurrence: CreateActivitySeriesDto['recurrence'],
  ) {
    if (recurrence.kind === 'interval') {
      const intervalDays = recurrence.interval_days;
      if (
        !intervalDays ||
        (recurrence.weekdays && recurrence.weekdays.length > 0)
      ) {
        throw new AppBadRequestException(
          ErrorCode.ACTIVITY_SERIES_INVALID_RULE,
        );
      }
      return { kind: 'interval' as const, intervalDays };
    }

    const weekdays = recurrence.weekdays ?? [];
    if (weekdays.length !== 1 || recurrence.interval_days != null) {
      throw new AppBadRequestException(ErrorCode.ACTIVITY_SERIES_INVALID_RULE);
    }
    return { kind: 'weekly' as const, weekdays };
  }

  private assertSeriesSize(dates: string[]): string[] {
    if (dates.length > ACTIVITY_SERIES_MAX_OCCURRENCES) {
      throw new AppBadRequestException(ErrorCode.ACTIVITY_SERIES_TOO_MANY);
    }
    return dates;
  }

  private async insertSeriesOccurrences(
    tx: Prisma.TransactionClient,
    params: {
      dates: string[];
      durationDays: number;
      sectionIds: number[];
      seriesId: number;
      createdBy: string;
      createdAt: Date;
      name: string;
      description?: string | null;
      clubTypeId: number;
      lat: number;
      long: number;
      activityTime: string;
      activityPlace: string;
      image: string;
      platform: number;
      activityTypeId: number;
      linkMeet?: string | null;
      additionalData?: string | null;
      audience: ActivityAudience;
      classes: Prisma.InputJsonValue | typeof Prisma.JsonNull;
      ownerSectionId: number | null;
      isJoint: boolean;
    },
  ): Promise<number[]> {
    if (params.dates.length === 0) {
      return [];
    }

    const created = await tx.activities.createManyAndReturn({
      data: params.dates.map((date) => ({
        name: params.name,
        description: params.description,
        club_type_id: params.clubTypeId,
        lat: params.lat,
        long: params.long,
        activity_time: params.activityTime,
        activity_date: toUtcDate(date),
        activity_end_date: toUtcDate(addDuration(date, params.durationDays)),
        activity_place: params.activityPlace,
        image: params.image,
        platform: params.platform,
        activity_type_id: params.activityTypeId,
        link_meet: params.linkMeet,
        additional_data: params.additionalData,
        audience: params.audience,
        classes: params.classes,
        created_by: params.createdBy,
        club_section_id: params.ownerSectionId,
        is_joint: params.isJoint,
        active: true,
        activity_series_id: params.seriesId,
        created_at: params.createdAt,
        modified_at: params.createdAt,
      })),
      select: { activity_id: true },
    });

    await tx.activity_instances.createMany({
      data: created.flatMap((row) =>
        params.sectionIds.map((club_section_id) => ({
          activity_id: row.activity_id,
          club_section_id,
          active: true,
          created_at: params.createdAt,
          modified_at: params.createdAt,
        })),
      ),
    });

    return created.map((row) => row.activity_id);
  }

  private async requireActivitySeries(seriesId: number) {
    const series = await this.prisma.activity_series.findUnique({
      where: { activity_series_id: seriesId },
      include: {
        activity_series_sections: { select: { club_section_id: true } },
      },
    });
    if (!series) {
      throw new AppNotFoundException(ErrorCode.ACTIVITY_SERIES_NOT_FOUND);
    }
    return series;
  }

  private async seriesSectionIds(series: {
    club_section_id: number | null;
    activity_series_sections?: Array<{ club_section_id: number }>;
  }): Promise<number[]> {
    const fromJoin =
      series.activity_series_sections?.map((row) => row.club_section_id) ?? [];
    if (fromJoin.length > 0) {
      return fromJoin;
    }
    return series.club_section_id ? [series.club_section_id] : [];
  }

  private serializeSeries(series: {
    activity_series_id: number;
    club_id: number;
    ecclesiastical_year_id: number;
    name: string;
    description: string | null;
    club_type_id: number;
    club_section_id: number | null;
    is_joint: boolean;
    activity_time: string;
    duration_days: number;
    activity_place: string;
    platform: number;
    activity_type_id: number;
    first_date: Date;
    kind: string;
    interval_days: number | null;
    weekdays: number[];
    until_date: Date;
    active: boolean;
  }) {
    return {
      activity_series_id: series.activity_series_id,
      club_id: series.club_id,
      ecclesiastical_year_id: series.ecclesiastical_year_id,
      name: series.name,
      description: series.description,
      club_type_id: series.club_type_id,
      club_section_id: series.club_section_id,
      is_joint: series.is_joint,
      activity_time: series.activity_time,
      duration_days: series.duration_days,
      activity_place: series.activity_place,
      platform: series.platform,
      activity_type_id: series.activity_type_id,
      first_date: isoDateFromDb(series.first_date),
      kind: series.kind,
      interval_days: series.interval_days,
      weekdays: series.weekdays,
      until_date: isoDateFromDb(series.until_date),
      active: series.active,
    };
  }

  private sendSeriesCreatedNotification(
    name: string,
    count: number,
    sectionId: number,
    isJoint: boolean,
    seriesId: number,
  ): void {
    const title = isJoint
      ? 'Serie conjunta programada'
      : 'Serie de actividades programada';
    this.notificationsService
      .sendToClubMembers(
        sectionId,
        {
          title,
          body: `${count} sesiones: ${name}`,
          data: {
            type: 'activity_series',
            entity_id: String(seriesId),
            action: 'created',
          },
        },
        'system',
        'activities:created',
      )
      .catch((err: Error) =>
        this.logger.warn(
          `Failed to send series-created notification (series=${seriesId}, section=${sectionId}): ${err.message}`,
        ),
      );
  }

  /**
   * Validates a single section belongs to the given club and returns the full record.
   */
  private async resolveAndValidateSectionRecord(
    clubId: number,
    clubSectionId: number,
  ): Promise<{
    club_section_id: number;
    main_club_id: number;
    club_type_id: number;
  }> {
    const clubExists = await this.prisma.clubs.findUnique({
      where: { club_id: clubId },
      select: { club_id: true },
    });

    if (!clubExists) {
      throw new AppNotFoundException(ErrorCode.ACTIVITY_CLUB_NOT_FOUND);
    }

    const section = await this.prisma.club_sections.findUnique({
      where: { club_section_id: clubSectionId },
      select: { club_section_id: true, main_club_id: true, club_type_id: true },
    });

    if (!section) {
      throw new AppBadRequestException(ErrorCode.ACTIVITY_SECTION_NOT_FOUND);
    }

    if (section.main_club_id !== clubId) {
      throw new AppBadRequestException(ErrorCode.ACTIVITY_SECTION_WRONG_CLUB);
    }

    return section as {
      club_section_id: number;
      main_club_id: number;
      club_type_id: number;
    };
  }

  /**
   * Validates that all provided section IDs belong to the same club and returns their records.
   * Used for joint activities where multiple sections participate.
   */
  private async resolveAndValidateMultipleSections(
    clubId: number,
    sectionIds: number[],
  ): Promise<
    Array<{
      club_section_id: number;
      main_club_id: number;
      club_type_id: number;
    }>
  > {
    const clubExists = await this.prisma.clubs.findUnique({
      where: { club_id: clubId },
      select: { club_id: true },
    });

    if (!clubExists) {
      throw new AppNotFoundException(ErrorCode.ACTIVITY_CLUB_NOT_FOUND);
    }

    const sections = await this.prisma.club_sections.findMany({
      where: { club_section_id: { in: sectionIds } },
      select: { club_section_id: true, main_club_id: true, club_type_id: true },
    });

    // Verify all requested sections were found
    if (sections.length !== sectionIds.length) {
      throw new AppBadRequestException(ErrorCode.ACTIVITY_SECTION_NOT_FOUND);
    }

    // Verify all sections belong to the given club
    const wrongSections = sections.filter((s) => s.main_club_id !== clubId);
    if (wrongSections.length > 0) {
      throw new AppBadRequestException(ErrorCode.ACTIVITY_SECTION_WRONG_CLUB);
    }

    // Preserve the original order from the request
    const sectionMap = new Map(sections.map((s) => [s.club_section_id, s]));
    return sectionIds.map((id) => sectionMap.get(id)!) as Array<{
      club_section_id: number;
      main_club_id: number;
      club_type_id: number;
    }>;
  }
}

function stringIdList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string');
}

function parseRsvpMap(value: unknown): Record<string, 'going' | 'not_going'> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const parsed: Record<string, 'going' | 'not_going'> = {};
  for (const [userId, status] of Object.entries(
    value as Record<string, unknown>,
  )) {
    if (status === 'going' || status === 'not_going') {
      parsed[userId] = status;
    }
  }
  return parsed;
}

function personName(user: {
  name: string | null;
  paternal_last_name: string | null;
  maternal_last_name: string | null;
}): string {
  return [user.name, user.paternal_last_name, user.maternal_last_name]
    .filter((part) => typeof part === 'string' && part.trim().length > 0)
    .join(' ');
}

function rsvpRank(status: 'going' | 'not_going' | null): number {
  if (status === 'going') return 0;
  if (status == null) return 1;
  return 2;
}
