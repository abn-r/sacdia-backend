import type { PrismaService } from '../../prisma/prisma.service';
import { firstLiveClubByUser } from '../../common/authorization/notification-audience-scope';

/**
 * Destination of a manual (`admin:*`) send, stored on `notification_logs`
 * (migration 20261215103000_notifications_v2_send_destination).
 *
 * `dest_path` is the materialized path of the destination node:
 * `/` (system), `/d:{division}`, `/d:{d}/u:{union}`, `/d:{d}/u:{u}/lf:{lf}`,
 * `…/c:{club}`, `…/c:{club}/s:{section}`. A `user` destination carries the
 * path of the recipient's local field (or null when unknown).
 */
export const NODE_LEVELS = [
  'system',
  'division',
  'union',
  'local_field',
  'club',
  'club_section',
] as const;
export type NodeLevel = (typeof NODE_LEVELS)[number];
export type DestLevel = NodeLevel | 'user';

export const AUDIENCES = [
  'membership',
  'board',
  'counselors',
  'parents',
] as const;
export type NotificationAudience = (typeof AUDIENCES)[number];

export type NotificationDestinationColumns = {
  dest_level: DestLevel;
  dest_path: string | null;
  audience?: NotificationAudience | null;
  dest_club_type_id?: number | null;
  recipient_count?: number | null;
};

export const MANUAL_SOURCE_PREFIX = 'admin:';

/**
 * `admin:year_*` (year end and year cut) keeps the prefix so it can never be
 * opted out, but the system sends it: nobody wrote it by hand.
 */
export const SYSTEM_ADMIN_SOURCE_PREFIX = 'admin:year_';

export function isManualSource(source: string | null | undefined): boolean {
  return (
    typeof source === 'string' &&
    source.startsWith(MANUAL_SOURCE_PREFIX) &&
    !source.startsWith(SYSTEM_ADMIN_SOURCE_PREFIX)
  );
}

const SEGMENT_PREFIX: Record<Exclude<NodeLevel, 'system'>, string> = {
  division: 'd',
  union: 'u',
  local_field: 'lf',
  club: 'c',
  club_section: 's',
};

const PREFIX_LEVEL: Record<string, Exclude<NodeLevel, 'system'>> = {
  d: 'division',
  u: 'union',
  lf: 'local_field',
  c: 'club',
  s: 'club_section',
};

export type PathIds = {
  divisionId?: number | null;
  unionId?: number | null;
  localFieldId?: number | null;
  clubId?: number | null;
  sectionId?: number | null;
};

/** Path down to the deepest consecutive id given; `/` when none. */
export function buildDestPath(ids: PathIds): string {
  const ordered: Array<
    [Exclude<NodeLevel, 'system'>, number | null | undefined]
  > = [
    ['division', ids.divisionId],
    ['union', ids.unionId],
    ['local_field', ids.localFieldId],
    ['club', ids.clubId],
    ['club_section', ids.sectionId],
  ];
  let path = '';
  for (const [level, id] of ordered) {
    if (typeof id !== 'number') break;
    path += `/${SEGMENT_PREFIX[level]}:${id}`;
  }
  return path === '' ? '/' : path;
}

export type PathSegment = { level: Exclude<NodeLevel, 'system'>; id: number };

export function parseDestPath(path: string | null | undefined): PathSegment[] {
  if (!path || path === '/') return [];
  return path
    .split('/')
    .filter(Boolean)
    .map((part) => {
      const [prefix, raw] = part.split(':');
      const level = PREFIX_LEVEL[prefix];
      const id = Number(raw);
      return level && Number.isInteger(id) ? { level, id } : null;
    })
    .filter((segment): segment is PathSegment => segment !== null);
}

/** Level of the node a path points to. */
export function levelOfPath(path: string): NodeLevel {
  const segments = parseDestPath(path);
  return segments.length === 0 ? 'system' : segments[segments.length - 1].level;
}

/** Every strict ancestor of `path`, root first (`/d:1/u:3` → `/`, `/d:1`). */
export function ancestorPaths(path: string): string[] {
  const segments = parseDestPath(path);
  const result = segments.length > 0 ? ['/'] : [];
  let current = '';
  for (const segment of segments.slice(0, -1)) {
    current += `/${SEGMENT_PREFIX[segment.level]}:${segment.id}`;
    result.push(current);
  }
  return result;
}

/** `path` equals `root` or sits below it. */
export function isAtOrBelow(path: string, root: string): boolean {
  if (root === '/') return true;
  return path === root || path.startsWith(`${root}/`);
}

type PathDb = Pick<
  PrismaService,
  'club_sections' | 'clubs' | 'local_fields' | 'unions' | 'divisions' | 'users'
>;

/** Path of a local field (`/d:/u:/lf:`), null when it does not exist. */
export async function localFieldPath(
  db: PathDb,
  localFieldId: number,
): Promise<string | null> {
  const lf = await db.local_fields.findUnique({
    where: { local_field_id: localFieldId },
    select: { union_id: true, unions: { select: { division_id: true } } },
  });
  if (!lf) return null;
  return buildDestPath({
    divisionId: lf.unions?.division_id,
    unionId: lf.union_id,
    localFieldId,
  });
}

/** Path of a club section, null when the section or its chain is missing. */
export async function clubSectionPath(
  db: PathDb,
  sectionId: number,
): Promise<{ path: string; clubTypeId: number } | null> {
  const section = await db.club_sections.findUnique({
    where: { club_section_id: sectionId },
    select: {
      club_type_id: true,
      clubs: {
        select: {
          club_id: true,
          local_field_id: true,
          local_fields: {
            select: {
              union_id: true,
              unions: { select: { division_id: true } },
            },
          },
        },
      },
    },
  });
  const club = section?.clubs;
  if (!section || !club?.local_fields) return null;
  return {
    path: buildDestPath({
      divisionId: club.local_fields.unions?.division_id,
      unionId: club.local_fields.union_id,
      localFieldId: club.local_field_id,
      clubId: club.club_id,
      sectionId,
    }),
    clubTypeId: section.club_type_id,
  };
}

/**
 * Home path of a person: their own local field, else the local field of their
 * first live club assignment (lowest section id). Null when neither exists.
 */
export async function userHomePath(
  db: PathDb & Pick<PrismaService, 'club_role_assignments'>,
  userId: string,
): Promise<string | null> {
  const user = await db.users.findUnique({
    where: { user_id: userId },
    select: { local_field_id: true },
  });
  if (typeof user?.local_field_id === 'number') {
    return localFieldPath(db, user.local_field_id);
  }
  const lfId = (await firstLiveClubByUser(db, [userId])).get(
    userId,
  )?.localFieldId;
  return typeof lfId === 'number' ? localFieldPath(db, lfId) : null;
}
