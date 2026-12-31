import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import {
  AppBadRequestException,
  AppNotFoundException,
} from '../../common/errors/app.exception';
import { ErrorCode } from '../../common/errors/error-codes';
import { escapeLikeWildcards } from '../../common/utils/escape-like';
import {
  getCategoryForSource,
  isMandatorySource,
} from '../notification-source-map.constants';
import {
  type CategoryRow,
  NotificationCategorySettingsService,
} from '../notification-category-settings.service';
import {
  NotificationAudienceService,
  type NotificationViewer,
  personName,
  SYSTEM_NODE_NAME,
  WITH_APP_WHERE,
} from '../audience/notification-audience.service';
import {
  ancestorPaths,
  isAtOrBelow,
  isManualSource,
  levelOfPath,
  type NodeLevel,
  parseDestPath,
} from './destination-path';
import { ScopedUsersSqlService } from './scoped-users.sql';
import {
  effectiveChildKeySql,
  firstLiveClubByUser,
  usersInClubNamedWhere,
} from '../../common/authorization/notification-audience-scope';

/** Calendar day of a notification (same zone as reports and scoring weeks). */
export const NOTIFICATION_DAY_TIME_ZONE = 'America/Mexico_City';
const DAY = Prisma.sql`((l.created_at AT TIME ZONE 'America/Mexico_City')::date)`;
/**
 * Same rule as `isManualSource`. The first literal is kept as is so the partial
 * indexes `WHERE source LIKE 'admin:%'` match.
 */
const MANUAL = Prisma.sql`(l.source LIKE 'admin:%' AND NOT starts_with(l.source, 'admin:year_'))`;
const AUTO = Prisma.sql`(l.source IS NULL OR l.source NOT LIKE 'admin:%' OR starts_with(l.source, 'admin:year_'))`;

export const DEST_KINDS = [
  'user',
  'territory_role',
  'all',
  'club_section',
] as const;
export type DestKind = (typeof DEST_KINDS)[number];

const BODY_PREVIEW = 160;
const TOP_TERRITORIES = 6;
/** Key of an automatic group whose logs carry no source. */
export const UNKNOWN_SOURCE = 'unknown';

/**
 * Real sources have 2+ segments and may hold `-` or digits
 * (`club-enrollments:reviewed`, `insurance:deadline_reminder:d30`), so the
 * pattern is wider than `^[a-z_]+:[a-z_]+$`. `admin:*` is never automatic.
 */
const AUTO_SOURCE_PATTERN = /^[a-z_-]+(:[a-z0-9_-]+)+$/;

export function isValidAutoSource(source: string): boolean {
  if (source === UNKNOWN_SOURCE) return true;
  return (
    source.length <= 100 &&
    AUTO_SOURCE_PATTERN.test(source) &&
    !isManualSource(source)
  );
}

export type Dest = {
  kind: DestKind;
  level: string;
  path: string | null;
  name: string;
  context: string | null;
  audience: string | null;
  club_type: { id: number; name: string } | null;
  /** Recipient of a one-person send, so the panel can duplicate it. */
  user_id: string | null;
};

export type ManualSendRow = {
  kind: 'manual';
  log_id: number;
  created_at: string;
  title: string;
  body_preview: string;
  source: string;
  dest: Dest;
  sent_by: { user_id: string; name: string } | null;
  people: number;
  read: number;
  unread: number;
  queued: number;
};

export type AutoGroupRow = {
  kind: 'auto';
  group_key: string;
  source: string;
  category: string | null;
  title: string;
  sends: number;
  people: number;
  read: number;
  unread: number;
  last_at: string;
};

export type SendRow = ManualSendRow | AutoGroupRow;

export type TerritoryReads = {
  level: string;
  id: number | null;
  name: string;
  people: number;
  read: number;
};

export type SendsQuery = {
  origin?: 'manual' | 'auto' | 'all';
  dest?: DestKind;
  days?: number;
  q?: string;
  before?: string;
  day_count?: number;
};

type ManualLogRow = {
  log_id: number;
  created_at: Date;
  title: string;
  body: string;
  source: string;
  target_type: string;
  target_id: string | null;
  sent_by: string | null;
  dest_level: string | null;
  dest_path: string | null;
  audience: string | null;
  dest_club_type_id: number | null;
  recipient_count: number | null;
  day: string;
};

/** Today's calendar day in the notification zone, `YYYY-MM-DD`. */
export function businessToday(now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: NOTIFICATION_DAY_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

export function addDays(day: string, delta: number): string {
  const date = new Date(`${day}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + delta);
  return date.toISOString().slice(0, 10);
}

export function destKindOf(targetType: string): DestKind {
  return (DEST_KINDS as readonly string[]).includes(targetType)
    ? (targetType as DestKind)
    : 'all';
}

/**
 * A manual send is visible to the sender, to super-admin, and to viewers whose
 * root is the destination, an ancestor of it, or below it (§3.2). Rows
 * without a path: super-admin and the sender only.
 */
export function isManualSendVisible(
  viewer: Pick<NotificationViewer, 'isSuperAdmin' | 'userId' | 'rootPath'>,
  log: { sent_by: string | null; dest_path: string | null },
): boolean {
  if (viewer.isSuperAdmin || log.sent_by === viewer.userId) return true;
  if (!log.dest_path) return false;
  return (
    isAtOrBelow(log.dest_path, viewer.rootPath) ||
    ancestorPaths(viewer.rootPath).includes(log.dest_path)
  );
}

/** Raw-SQL twin of {@link isManualSendVisible} over the alias `l`. */
export function manualVisibilitySql(
  viewer: Pick<NotificationViewer, 'isSuperAdmin' | 'userId' | 'rootPath'>,
): Prisma.Sql {
  if (viewer.isSuperAdmin) return Prisma.sql`TRUE`;
  const root = viewer.rootPath;
  const ancestors = ancestorPaths(root);
  const below = `${escapeLikeWildcards(root)}/%`;
  return Prisma.sql`(l.sent_by = ${viewer.userId}::uuid
    OR l.dest_path = ${root}
    OR l.dest_path LIKE ${below}
    ${ancestors.length > 0 ? Prisma.sql`OR l.dest_path IN (${Prisma.join(ancestors)})` : Prisma.empty})`;
}

/**
 * Picks the page of days: the `dayCount` most recent days with data, plus one
 * extra row that tells whether more exist. `next_before` is the last returned
 * day: as the exclusive `before` of the next request it resumes exactly at
 * the first day not returned.
 */
export function pageDays(
  daysDesc: string[],
  dayCount: number,
): { days: string[]; nextBefore: string | null } {
  const days = daysDesc.slice(0, dayCount);
  const hasMore = daysDesc.length > dayCount;
  return {
    days,
    nextBefore: hasMore && days.length > 0 ? days[days.length - 1] : null,
  };
}

/**
 * Read side of «Envíos» (Notifications V2 §3.3). People and read figures count
 * deliveries (one per person and send) of recipients inside the viewer's
 * territory (S7).
 */
@Injectable()
export class NotificationHistoryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly scopedUsers: ScopedUsersSqlService,
    private readonly audience: NotificationAudienceService,
    private readonly categorySettings: NotificationCategorySettingsService,
  ) {}

  // ---------------------------------------------------------------------------
  // GET /admin/notifications/sends
  // ---------------------------------------------------------------------------

  async listSends(viewer: NotificationViewer, query: SendsQuery) {
    const origin = query.origin ?? 'manual';
    const daysWindow = query.days ?? 30;
    const dayCount = query.day_count ?? 12;
    const today = businessToday();
    const before = query.before ?? addDays(today, 1);
    const since = daysWindow > 0 ? addDays(today, -(daysWindow - 1)) : null;
    const scoped = await this.scopedUsers.predicate(viewer.scope, 'u');

    const pattern = query.q ? `%${escapeLikeWildcards(query.q)}%` : null;
    const qSql = pattern
      ? Prisma.sql`AND (l.title ILIKE ${pattern} OR l.body ILIKE ${pattern})`
      : Prisma.empty;
    const manualSql = Prisma.sql`(${MANUAL} AND ${manualVisibilitySql(viewer)}
      ${query.dest ? Prisma.sql`AND l.target_type = ${query.dest}` : Prisma.empty})`;
    // `dest` filters manual rows only: with it, automatic rows never match.
    const autoSql = query.dest
      ? Prisma.sql`FALSE`
      : Prisma.sql`(${AUTO} AND EXISTS (
          SELECT 1 FROM notification_deliveries sd
          JOIN users u ON u.user_id = sd.user_id
          WHERE sd.log_id = l.log_id AND ${scoped}))`;
    const originSql =
      origin === 'manual'
        ? manualSql
        : origin === 'auto'
          ? autoSql
          : Prisma.sql`(${manualSql} OR ${autoSql})`;
    const windowSql = Prisma.sql`${DAY} < ${before}::date
      ${since ? Prisma.sql`AND ${DAY} >= ${since}::date` : Prisma.empty}`;

    const dayRows = await this.prisma.$queryRaw<Array<{ day: string }>>(
      Prisma.sql`
        SELECT DISTINCT ${DAY}::text AS day
        FROM notification_logs l
        WHERE ${originSql} AND ${windowSql} ${qSql}
        ORDER BY day DESC
        LIMIT ${dayCount + 1}`,
    );
    const { days, nextBefore } = pageDays(
      dayRows.map((row) => String(row.day)),
      dayCount,
    );

    let remainingDays = 0;
    if (nextBefore) {
      const [row] = await this.prisma.$queryRaw<Array<{ count: number }>>(
        Prisma.sql`
          SELECT COUNT(DISTINCT ${DAY})::int AS count
          FROM notification_logs l
          WHERE ${originSql} AND ${windowSql} ${qSql}
            AND ${DAY} < ${nextBefore}::date`,
      );
      remainingDays = Number(row?.count ?? 0);
    }

    const viewerBlock = this.viewerBlock(viewer);
    if (days.length === 0) {
      return {
        days: [],
        next_before: null,
        remaining_days: 0,
        viewer: viewerBlock,
      };
    }

    const minDay = days[days.length - 1];
    const maxDay = days[0];
    const rangeSql = Prisma.sql`${DAY} BETWEEN ${minDay}::date AND ${maxDay}::date`;

    const manualRows =
      origin === 'auto'
        ? []
        : await this.prisma.$queryRaw<ManualLogRow[]>(Prisma.sql`
            SELECT l.log_id, l.created_at, l.title, LEFT(l.body, ${BODY_PREVIEW}) AS body,
                   l.source, l.target_type, l.target_id, l.sent_by, l.dest_level,
                   l.dest_path, l.audience, l.dest_club_type_id, l.recipient_count,
                   ${DAY}::text AS day
            FROM notification_logs l
            WHERE ${manualSql} AND ${rangeSql} ${qSql}
            ORDER BY l.created_at DESC`);

    const autoRows =
      origin === 'manual' || query.dest
        ? []
        : await this.autoGroups(rangeSql, qSql, scoped);

    const manualItems = await this.toManualRows(manualRows, scoped);
    const byDay = new Map<string, SendRow[]>(days.map((day) => [day, []]));
    manualItems.forEach((item, index) => {
      byDay.get(manualRows[index].day)?.push(item);
    });
    for (const group of autoRows) {
      byDay.get(group.day)?.push(group.row);
    }

    const sortKey = (row: SendRow) =>
      row.kind === 'manual' ? row.created_at : row.last_at;
    return {
      days: days.map((day) => ({
        day,
        items: (byDay.get(day) ?? []).sort((a, b) =>
          sortKey(b).localeCompare(sortKey(a)),
        ),
      })),
      next_before: nextBefore,
      remaining_days: remainingDays,
      viewer: viewerBlock,
    };
  }

  private viewerBlock(viewer: NotificationViewer) {
    return {
      tier: viewer.scope.level,
      territory: viewer.territory,
      can_send: viewer.canSend,
    };
  }

  private async autoGroups(
    rangeSql: Prisma.Sql,
    qSql: Prisma.Sql,
    scoped: Prisma.Sql,
  ): Promise<Array<{ day: string; row: AutoGroupRow }>> {
    const rows = await this.prisma.$queryRaw<
      Array<{
        day: string;
        source: string;
        sends: number;
        people: number;
        unread: number;
        last_at: Date;
        title: string;
      }>
    >(Prisma.sql`
      SELECT ${DAY}::text AS day,
             COALESCE(l.source, ${UNKNOWN_SOURCE}) AS source,
             COUNT(DISTINCT l.log_id)::int AS sends,
             COUNT(DISTINCT d.user_id)::int AS people,
             (COUNT(DISTINCT d.user_id) FILTER (WHERE d.read_at IS NULL))::int AS unread,
             MAX(l.created_at) AS last_at,
             (ARRAY_AGG(l.title ORDER BY l.created_at DESC))[1] AS title
      FROM notification_logs l
      JOIN notification_deliveries d ON d.log_id = l.log_id
      JOIN users u ON u.user_id = d.user_id
      WHERE ${AUTO} AND ${rangeSql} ${qSql} AND ${scoped}
      GROUP BY 1, 2`);

    return rows
      .filter((row) => Number(row.people) > 0)
      .map((row) => {
        const people = Number(row.people);
        const unread = Number(row.unread);
        return {
          day: String(row.day),
          row: {
            kind: 'auto' as const,
            group_key: `${row.day}|${row.source}`,
            source: row.source,
            category: getCategoryForSource(row.source) ?? null,
            title: row.title,
            sends: Number(row.sends),
            people,
            read: people - unread,
            unread,
            last_at: new Date(row.last_at).toISOString(),
          },
        };
      });
  }

  /** Counts for the page's manual rows only, plus names in one query per level. */
  private async toManualRows(
    rows: ManualLogRow[],
    scoped: Prisma.Sql,
  ): Promise<ManualSendRow[]> {
    if (rows.length === 0) return [];
    const ids = rows.map((row) => row.log_id);
    const counts = await this.prisma.$queryRaw<
      Array<{ log_id: number; people: number; read: number; delivered: number }>
    >(Prisma.sql`
      SELECT d.log_id,
             (COUNT(*) FILTER (WHERE ${scoped}))::int AS people,
             (COUNT(d.read_at) FILTER (WHERE ${scoped}))::int AS read,
             COUNT(*)::int AS delivered
      FROM notification_deliveries d
      JOIN users u ON u.user_id = d.user_id
      WHERE d.log_id = ANY(${ids}::int[])
      GROUP BY d.log_id`);
    const countMap = new Map(counts.map((row) => [Number(row.log_id), row]));
    const dests = await this.describeDestinations(rows);
    const senders = await this.userNames(
      rows.map((row) => row.sent_by).filter(isString),
    );

    return rows.map((row, index) => {
      const count = countMap.get(row.log_id);
      const people = Number(count?.people ?? 0);
      const read = Number(count?.read ?? 0);
      return {
        kind: 'manual' as const,
        log_id: row.log_id,
        created_at: new Date(row.created_at).toISOString(),
        title: row.title,
        body_preview: row.body,
        source: row.source,
        dest: dests[index],
        sent_by: row.sent_by
          ? { user_id: row.sent_by, name: senders.get(row.sent_by) ?? '' }
          : null,
        people,
        read,
        unread: people - read,
        queued: Math.max(
          (row.recipient_count ?? 0) - Number(count?.delivered ?? 0),
          0,
        ),
      };
    });
  }

  /** Destination of each row; names resolved with one query per level. */
  async describeDestinations(
    rows: Array<
      Pick<
        ManualLogRow,
        | 'target_type'
        | 'target_id'
        | 'dest_level'
        | 'dest_path'
        | 'audience'
        | 'dest_club_type_id'
      >
    >,
  ): Promise<Dest[]> {
    const ids: Record<Exclude<NodeLevel, 'system'>, Set<number>> = {
      division: new Set(),
      union: new Set(),
      local_field: new Set(),
      club: new Set(),
      club_section: new Set(),
    };
    const userIds = new Set<string>();
    const clubTypeIds = new Set<number>();
    for (const row of rows) {
      for (const segment of parseDestPath(row.dest_path)) {
        ids[segment.level].add(segment.id);
      }
      if (destKindOf(row.target_type) === 'user' && row.target_id) {
        userIds.add(row.target_id);
      }
      if (typeof row.dest_club_type_id === 'number') {
        clubTypeIds.add(row.dest_club_type_id);
      }
    }

    const names = await this.nodeNames(ids);
    const people = await this.userNames(
      [...userIds].filter((id) => /^[0-9a-f-]{36}$/i.test(id)),
    );
    const clubTypes = clubTypeIds.size
      ? await this.prisma.club_types.findMany({
          where: { club_type_id: { in: [...clubTypeIds] } },
          select: { club_type_id: true, name: true },
        })
      : [];
    const typeNames = new Map(clubTypes.map((t) => [t.club_type_id, t.name]));

    const nodeName = (level: string, id: number) =>
      names.get(`${level}:${id}`) ?? '';
    return rows.map((row) => {
      const kind = destKindOf(row.target_type);
      const segments = parseDestPath(row.dest_path);
      const last = segments[segments.length - 1];
      const parent = segments[segments.length - 2];
      const level =
        row.dest_level ??
        (kind === 'user'
          ? 'user'
          : kind === 'club_section'
            ? 'club_section'
            : row.dest_path
              ? levelOfPath(row.dest_path)
              : 'system');
      let name: string;
      let context: string | null;
      if (kind === 'user') {
        name = row.target_id ? (people.get(row.target_id) ?? '') : '';
        context = last ? nodeName(last.level, last.id) : null;
      } else {
        name = last
          ? nodeName(last.level, last.id)
          : row.dest_path === '/'
            ? SYSTEM_NODE_NAME
            : '';
        context = parent ? nodeName(parent.level, parent.id) : null;
      }
      return {
        kind,
        level,
        path: row.dest_path,
        name,
        context,
        audience: row.audience,
        club_type:
          typeof row.dest_club_type_id === 'number'
            ? {
                id: row.dest_club_type_id,
                name: typeNames.get(row.dest_club_type_id) ?? '',
              }
            : null,
        user_id: kind === 'user' ? (row.target_id ?? null) : null,
      };
    });
  }

  private async nodeNames(
    ids: Record<Exclude<NodeLevel, 'system'>, Set<number>>,
  ): Promise<Map<string, string>> {
    const map = new Map<string, string>();
    const list = (set: Set<number>) => [...set];
    const [divisions, unions, localFields, clubs, sections] = await Promise.all(
      [
        ids.division.size
          ? this.prisma.divisions.findMany({
              where: { division_id: { in: list(ids.division) } },
              select: { division_id: true, name: true },
            })
          : [],
        ids.union.size
          ? this.prisma.unions.findMany({
              where: { union_id: { in: list(ids.union) } },
              select: { union_id: true, name: true },
            })
          : [],
        ids.local_field.size
          ? this.prisma.local_fields.findMany({
              where: { local_field_id: { in: list(ids.local_field) } },
              select: { local_field_id: true, name: true },
            })
          : [],
        ids.club.size
          ? this.prisma.clubs.findMany({
              where: { club_id: { in: list(ids.club) } },
              select: { club_id: true, name: true },
            })
          : [],
        ids.club_section.size
          ? this.prisma.club_sections.findMany({
              where: { club_section_id: { in: list(ids.club_section) } },
              select: {
                club_section_id: true,
                club_types: { select: { name: true } },
                clubs: { select: { name: true } },
              },
            })
          : [],
      ],
    );
    divisions.forEach((r) => map.set(`division:${r.division_id}`, r.name));
    unions.forEach((r) => map.set(`union:${r.union_id}`, r.name));
    localFields.forEach((r) =>
      map.set(`local_field:${r.local_field_id}`, r.name),
    );
    clubs.forEach((r) => map.set(`club:${r.club_id}`, r.name));
    sections.forEach((r) =>
      map.set(
        `club_section:${r.club_section_id}`,
        [r.clubs?.name, r.club_types?.name].filter(Boolean).join(' · '),
      ),
    );
    return map;
  }

  private async userNames(ids: string[]): Promise<Map<string, string>> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return new Map();
    const users = await this.prisma.users.findMany({
      where: { user_id: { in: unique } },
      select: { user_id: true, name: true, paternal_last_name: true },
    });
    return new Map(users.map((user) => [user.user_id, personName(user)]));
  }

  // ---------------------------------------------------------------------------
  // GET /admin/notifications/sends/summary
  // ---------------------------------------------------------------------------

  async summary(viewer: NotificationViewer, windowDays: number) {
    const since = addDays(businessToday(), -(windowDays - 1));
    const scoped = await this.scopedUsers.predicate(viewer.scope, 'u');
    const rows = await this.prisma.$queryRaw<
      Array<{
        target_type: string;
        sends: number;
        people: number;
        read: number;
        queued: number;
      }>
    >(Prisma.sql`
      WITH m AS (
        SELECT l.log_id, l.target_type, COALESCE(l.recipient_count, 0) AS rc
        FROM notification_logs l
        WHERE ${MANUAL} AND ${manualVisibilitySql(viewer)} AND ${DAY} >= ${since}::date
      ), c AS (
        SELECT d.log_id,
               (COUNT(*) FILTER (WHERE ${scoped}))::int AS people,
               (COUNT(d.read_at) FILTER (WHERE ${scoped}))::int AS read,
               COUNT(*)::int AS delivered
        FROM notification_deliveries d
        JOIN users u ON u.user_id = d.user_id
        WHERE d.log_id IN (SELECT log_id FROM m)
        GROUP BY d.log_id
      )
      SELECT m.target_type,
             COUNT(*)::int AS sends,
             COALESCE(SUM(c.people), 0)::int AS people,
             COALESCE(SUM(c.read), 0)::int AS read,
             COALESCE(SUM(GREATEST(m.rc - COALESCE(c.delivered, 0), 0)), 0)::int AS queued
      FROM m LEFT JOIN c ON c.log_id = m.log_id
      GROUP BY m.target_type`);

    const byDest = new Map<DestKind, { sends: number; people: number }>();
    let sends = 0;
    let people = 0;
    let read = 0;
    let queued = 0;
    for (const row of rows) {
      const kind = destKindOf(row.target_type);
      const current = byDest.get(kind) ?? { sends: 0, people: 0 };
      current.sends += Number(row.sends);
      current.people += Number(row.people);
      byDest.set(kind, current);
      sends += Number(row.sends);
      people += Number(row.people);
      read += Number(row.read);
      queued += Number(row.queued);
    }
    return {
      window_days: windowDays,
      sends,
      people,
      read,
      unread: people - read,
      queued,
      by_dest: DEST_KINDS.map((kind) => ({
        kind,
        ...(byDest.get(kind) ?? { sends: 0, people: 0 }),
      })),
    };
  }

  // ---------------------------------------------------------------------------
  // GET /admin/notifications/sends/:logId (+ recipients)
  // ---------------------------------------------------------------------------

  private async findVisibleManualLog(
    viewer: NotificationViewer,
    logId: number,
  ) {
    const log = await this.prisma.notification_logs.findUnique({
      where: { log_id: logId },
      select: {
        log_id: true,
        created_at: true,
        title: true,
        body: true,
        source: true,
        target_type: true,
        target_id: true,
        sent_by: true,
        dest_level: true,
        dest_path: true,
        audience: true,
        dest_club_type_id: true,
        recipient_count: true,
      },
    });
    if (
      !log ||
      !isManualSource(log.source) ||
      !isManualSendVisible(viewer, log)
    ) {
      throw new AppNotFoundException(ErrorCode.NOTIF_NOT_FOUND);
    }
    return log;
  }

  async getSend(viewer: NotificationViewer, logId: number) {
    const log = await this.findVisibleManualLog(viewer, logId);
    const scopeWhere = await this.audience.viewerUsersWhere(viewer);
    const recipients: Prisma.usersWhereInput = {
      AND: [
        { notification_deliveries: { some: { log_id: logId } } },
        scopeWhere,
      ],
    };
    const [people, read, delivered, withApp] = await Promise.all([
      this.prisma.users.count({ where: recipients }),
      this.prisma.users.count({
        where: {
          AND: [
            {
              notification_deliveries: {
                some: { log_id: logId, read_at: { not: null } },
              },
            },
            scopeWhere,
          ],
        },
      }),
      this.prisma.notification_deliveries.count({ where: { log_id: logId } }),
      this.prisma.users.count({ where: { AND: [recipients, WITH_APP_WHERE] } }),
    ]);
    const [dest] = await this.describeDestinations([log]);
    const senders = await this.userNames(log.sent_by ? [log.sent_by] : []);
    const kind = destKindOf(log.target_type);

    const readsByTerritory =
      kind === 'user' || !log.dest_path
        ? []
        : await this.readsByChild(
            viewer,
            log.dest_path,
            Prisma.sql`d.log_id = ${logId}`,
          );

    return {
      log_id: log.log_id,
      created_at: log.created_at.toISOString(),
      title: log.title,
      body: log.body,
      source: log.source,
      dest,
      sent_by: log.sent_by
        ? { user_id: log.sent_by, name: senders.get(log.sent_by) ?? '' }
        : null,
      facts: {
        people,
        read,
        unread: people - read,
        queued: Math.max((log.recipient_count ?? 0) - delivered, 0),
        with_app: withApp,
        inbox_only: Math.max(people - withApp, 0),
      },
      reads_by_territory: readsByTerritory,
      can_duplicate: this.canDuplicate(viewer, kind, log.dest_path),
    };
  }

  private canDuplicate(
    viewer: NotificationViewer,
    kind: DestKind,
    destPath: string | null,
  ): boolean {
    switch (kind) {
      case 'user':
        return viewer.canSend.user;
      case 'all':
        return viewer.canSend.all;
      case 'territory_role':
        return (
          viewer.canSend.territory_role &&
          !!destPath &&
          (viewer.isSuperAdmin || isAtOrBelow(destPath, viewer.rootPath))
        );
      default:
        // «Club o sección» is no longer a compose destination (S2).
        return false;
    }
  }

  async recipients(
    viewer: NotificationViewer,
    logId: number,
    query: {
      read?: 'all' | 'read' | 'unread';
      q?: string;
      page?: number;
      limit?: number;
    },
  ) {
    await this.findVisibleManualLog(viewer, logId);
    const page = query.page ?? 1;
    const limit = query.limit ?? 10;
    const scopeWhere = await this.audience.viewerUsersWhere(viewer);
    const term = query.q?.trim();
    const userWhere: Prisma.usersWhereInput = {
      AND: [
        scopeWhere,
        ...(term
          ? [
              {
                OR: [
                  { name: { contains: term, mode: 'insensitive' as const } },
                  {
                    paternal_last_name: {
                      contains: term,
                      mode: 'insensitive' as const,
                    },
                  },
                  usersInClubNamedWhere(term),
                ],
              },
            ]
          : []),
      ],
    };
    const base: Prisma.notification_deliveriesWhereInput = {
      log_id: logId,
      user: userWhere,
    };
    const readFilter: Prisma.notification_deliveriesWhereInput =
      query.read === 'read'
        ? { read_at: { not: null } }
        : query.read === 'unread'
          ? { read_at: null }
          : {};
    const where = { ...base, ...readFilter };

    const [all, readCount, total, rows] = await Promise.all([
      this.prisma.notification_deliveries.count({ where: base }),
      this.prisma.notification_deliveries.count({
        where: { ...base, read_at: { not: null } },
      }),
      this.prisma.notification_deliveries.count({ where }),
      this.prisma.notification_deliveries.findMany({
        where,
        orderBy: [{ user: { name: 'asc' } }, { user_id: 'asc' }],
        skip: (page - 1) * limit,
        take: limit,
        select: {
          user_id: true,
          read_at: true,
          user: {
            select: { name: true, paternal_last_name: true },
          },
        },
      }),
    ]);

    const clubs = await firstLiveClubByUser(
      this.prisma,
      rows.map((row) => row.user_id),
    );
    return {
      items: rows.map((row) => ({
        user_id: row.user_id,
        name: personName(row.user),
        club_name: clubs.get(row.user_id)?.clubName ?? null,
        read_at: row.read_at ? row.read_at.toISOString() : null,
      })),
      meta: { page, limit, total, totalPages: Math.ceil(total / limit) },
      counts: { all, read: readCount, unread: all - readCount },
    };
  }

  // ---------------------------------------------------------------------------
  // GET /admin/notifications/auto/:day/:source
  // ---------------------------------------------------------------------------

  async autoGroup(viewer: NotificationViewer, day: string, source: string) {
    if (!isValidAutoSource(source)) {
      throw new AppBadRequestException(ErrorCode.NOTIF_SOURCE_INVALID);
    }
    const sourceSql =
      source === UNKNOWN_SOURCE
        ? Prisma.sql`l.source IS NULL`
        : Prisma.sql`l.source = ${source}`;
    const groupSql = Prisma.sql`${sourceSql} AND ${DAY} = ${day}::date`;
    const scoped = await this.scopedUsers.predicate(viewer.scope, 'u');

    const [facts] = await this.prisma.$queryRaw<
      Array<{ sends: number; people: number; unread: number }>
    >(Prisma.sql`
      SELECT COUNT(DISTINCT l.log_id)::int AS sends,
             COUNT(DISTINCT d.user_id)::int AS people,
             (COUNT(DISTINCT d.user_id) FILTER (WHERE d.read_at IS NULL))::int AS unread
      FROM notification_logs l
      JOIN notification_deliveries d ON d.log_id = l.log_id
      JOIN users u ON u.user_id = d.user_id
      WHERE ${groupSql} AND ${scoped}`);
    const people = Number(facts?.people ?? 0);
    if (people === 0) {
      throw new AppNotFoundException(ErrorCode.NOTIF_NOT_FOUND);
    }
    const unread = Number(facts?.unread ?? 0);

    const [sample] = await this.prisma.$queryRaw<
      Array<{ title: string; body: string }>
    >(Prisma.sql`
      SELECT l.title, l.body
      FROM notification_logs l
      WHERE ${groupSql} AND EXISTS (
        SELECT 1 FROM notification_deliveries d
        JOIN users u ON u.user_id = d.user_id
        WHERE d.log_id = l.log_id AND ${scoped})
      ORDER BY l.created_at DESC
      LIMIT 1`);

    const category = getCategoryForSource(source) ?? null;
    let categorySettings: CategoryRow | null = null;
    if (category) {
      const rows = await this.categorySettings.listCategoryRows();
      categorySettings = rows.find((row) => row.id === category) ?? null;
    }

    return {
      day,
      source,
      category,
      mandatory: isMandatorySource(source),
      title_sample: sample?.title ?? '',
      body_sample: sample?.body ?? '',
      sends: Number(facts?.sends ?? 0),
      facts: { people, read: people - unread, unread },
      by_child_territory: await this.readsByChild(
        viewer,
        viewer.rootPath,
        groupSql,
      ),
      category_settings: categorySettings,
    };
  }

  // ---------------------------------------------------------------------------
  // Reads one level below a node
  // ---------------------------------------------------------------------------

  /**
   * People and reads per child of `parentPath`. Home territory
   * (`users.local_field_id → union → division`) attributes recipients below
   * system/division/union; below a local field or club the effective club
   * assignment does (lowest club / section id). Top 6 by people, then
   * `{ level: 'others' }`; recipients without a child → `{ level:
   * 'unattributed' }`. A section has no children.
   */
  async readsByChild(
    viewer: NotificationViewer,
    parentPath: string,
    deliveryFilter: Prisma.Sql,
  ): Promise<TerritoryReads[]> {
    const segments = parseDestPath(parentPath);
    const parentLevel = levelOfPath(parentPath);
    const parentId = segments[segments.length - 1]?.id;
    const localFieldId = segments.find((s) => s.level === 'local_field')?.id;

    let childLevel: NodeLevel;
    let keySql: Prisma.Sql;
    switch (parentLevel) {
      case 'system':
        childLevel = 'division';
        keySql = Prisma.sql`hu.division_id`;
        break;
      case 'division':
        childLevel = 'union';
        keySql = Prisma.sql`CASE WHEN hu.division_id = ${parentId} THEN hu.union_id END`;
        break;
      case 'union':
        childLevel = 'local_field';
        keySql = Prisma.sql`CASE WHEN hlf.union_id = ${parentId} THEN hlf.local_field_id END`;
        break;
      case 'local_field':
      case 'club': {
        childLevel = parentLevel === 'local_field' ? 'club' : 'club_section';
        const effective =
          typeof localFieldId === 'number'
            ? await this.scopedUsers.effectiveSql(
                { level: 'local_field', localFieldId },
                'cra',
              )
            : null;
        keySql =
          typeof parentId === 'number'
            ? effectiveChildKeySql(parentLevel, parentId, effective, 'u')
            : Prisma.sql`NULL::int`;
        break;
      }
      default:
        return [];
    }

    const scoped = await this.scopedUsers.predicate(viewer.scope, 'u');
    const rows = await this.prisma.$queryRaw<
      Array<{ id: number | null; people: number; unread: number }>
    >(Prisma.sql`
      SELECT ${keySql} AS id,
             COUNT(DISTINCT d.user_id)::int AS people,
             (COUNT(DISTINCT d.user_id) FILTER (WHERE d.read_at IS NULL))::int AS unread
      FROM notification_deliveries d
      JOIN notification_logs l ON l.log_id = d.log_id
      JOIN users u ON u.user_id = d.user_id
      LEFT JOIN local_fields hlf ON hlf.local_field_id = u.local_field_id
      LEFT JOIN unions hu ON hu.union_id = COALESCE(hlf.union_id, u.union_id)
      WHERE ${deliveryFilter} AND ${scoped}
      GROUP BY 1`);

    return this.rankTerritories(childLevel, rows);
  }

  private async rankTerritories(
    level: NodeLevel,
    rows: Array<{ id: number | null; people: number; unread: number }>,
  ): Promise<TerritoryReads[]> {
    const attributed = rows
      .filter((row) => row.id !== null && row.id !== undefined)
      .map((row) => ({
        id: Number(row.id),
        people: Number(row.people),
        read: Number(row.people) - Number(row.unread),
      }))
      .sort((a, b) => b.people - a.people || a.id - b.id);
    const unattributed = rows
      .filter((row) => row.id === null || row.id === undefined)
      .reduce(
        (acc, row) => ({
          people: acc.people + Number(row.people),
          read: acc.read + Number(row.people) - Number(row.unread),
        }),
        { people: 0, read: 0 },
      );

    const top = attributed.slice(0, TOP_TERRITORIES);
    const rest = attributed.slice(TOP_TERRITORIES);
    const ids: Record<Exclude<NodeLevel, 'system'>, Set<number>> = {
      division: new Set(),
      union: new Set(),
      local_field: new Set(),
      club: new Set(),
      club_section: new Set(),
    };
    if (level !== 'system') top.forEach((row) => ids[level].add(row.id));
    const names = await this.nodeNames(ids);

    const result: TerritoryReads[] = top.map((row) => ({
      level,
      id: row.id,
      name: names.get(`${level}:${row.id}`) ?? '',
      people: row.people,
      read: row.read,
    }));
    if (rest.length > 0) {
      result.push({
        level: 'others',
        id: null,
        name: 'Otros',
        people: rest.reduce((sum, row) => sum + row.people, 0),
        read: rest.reduce((sum, row) => sum + row.read, 0),
      });
    }
    if (unattributed.people > 0) {
      result.push({
        level: 'unattributed',
        id: null,
        name: 'Sin territorio',
        ...unattributed,
      });
    }
    return result;
  }
}

function isString(value: string | null): value is string {
  return typeof value === 'string';
}
