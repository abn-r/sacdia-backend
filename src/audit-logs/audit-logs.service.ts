import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AppNotFoundException } from '../common/errors/app.exception';
import { ErrorCode } from '../common/errors/error-codes';
import { PrismaService } from '../prisma/prisma.service';
import { applyActingForAttribution } from './acting-for-attribution';
import {
  getAuditCorrelationId,
  markExplicitAuditRecorded,
} from './audit-request-context';
import {
  allClassifiedEntityTypes,
  countChanges,
  deriveCategory,
  adminSegmentsOfCategory,
  allClassifiedAdminSegments,
  ADMIN_ENTITY_TYPES,
  deriveClient,
  deriveKind,
  entityTypesOfCategory,
  SESSION_ENTITY_TYPES,
  AUTH_ACTION_LOGIN,
  AUTH_ACTION_LOGIN_FAILED,
  type AuditCategory,
  type AuditClient,
  type AuditKind,
} from './audit-log-classification';
import { deriveClubHistory } from './club-history.mapper';
import type { ClubHistoryDetails } from './club-history.mapper';
import {
  deriveUserHistory,
  USER_HISTORY_HIDDEN_ACTIONS,
  type UserHistoryDetails,
} from './user-history.mapper';

export interface RecordEventDto {
  entity_type: string;
  entity_id: string;
  action: 'CREATED' | 'UPDATED' | 'DELETED' | (string & {});
  club_id?: number;
  actor_user_id?: string;
  /** Role the actor held when acting, when the caller knows it. */
  actor_role_name?: string;
  /** Profile the event is about; filled with the dependent while a guardian acts. */
  target_user_id?: string;
  summary?: string;
  changes?: Record<string, unknown>;
  result?: 'succeeded' | 'failed';
  /** 'service' (default) for domain events, 'http' for interceptor rows. */
  source?: 'http' | 'service';
  request_context?: Record<string, unknown>;
  /** Defaults to the ambient request correlation id when available. */
  correlation_id?: string;
  actor_kind?:
    | 'user'
    | 'anonymous'
    | 'system'
    | 'guardian_acting'
    | 'supervised_user'
    | 'linked_device'
    | 'released_user';
}

export interface AuditLogItem {
  audit_log_id: string;
  entity_type: string;
  entity_id: string;
  action: string;
  summary: string | null;
  actor: {
    user_id: string;
    name: string | null;
    paternal_last_name: string | null;
  } | null;
  created_at: string;
}

/** One club history entry: an AuditLogItem plus derived, whitelisted data. */
export interface ClubHistoryItem extends AuditLogItem {
  /** Section the event is about, when it is section-scoped. */
  section_id: number | null;
  /** Stable event code the client translates (raw action when unknown). */
  kind: string;
  details: ClubHistoryDetails;
}

export interface ListByClubResult {
  items: ClubHistoryItem[];
  next_cursor: string | null;
}

/** One per-user history entry (events whose subject is that user). */
export interface UserHistoryItem {
  audit_log_id: string;
  /** Stable event code the client translates (raw action when unknown). */
  kind: string;
  actor: AuditLogItem['actor'];
  created_at: string;
  details: UserHistoryDetails;
}

export interface ListByUserResult {
  items: UserHistoryItem[];
  next_cursor: string | null;
}

export interface AuditPerson {
  user_id: string;
  name: string | null;
  paternal_last_name: string | null;
}

export interface AdminAuditLogListItem {
  audit_log_id: string;
  entity_type: string;
  entity_id: string;
  action: string;
  result: string;
  source: string;
  summary: string | null;
  club_id: number | null;
  correlation_id: string | null;
  actor: AuditLogItem['actor'];
  created_at: string;
  actor_kind: string;
  actor_role_name: string | null;
  /** The affected person (`target_user_id`). */
  target: AuditPerson | null;
  /** Who the actor represented (the dependent while a guardian acts). */
  on_behalf_of: AuditPerson | null;
  club: { club_id: number; name: string | null } | null;
  category: AuditCategory;
  kind: AuditKind;
  client: AuditClient; // null = unknown (person acted, no User-Agent stored)
  status_code: number | null;
  changes_count: number;
  /** Masked identifier of a login attempt. */
  login_identifier: string | null;
}

export interface AdminAuditPivots {
  actor: number | null;
  target: number | null;
  entity: number | null;
  ip: number | null;
  correlation: number | null;
}

export interface AdminAuditLogDetail extends AdminAuditLogListItem {
  changes: Record<string, unknown> | null;
  request_context: Record<string, unknown> | null;
  pivots: AdminAuditPivots;
}

export interface ListAdminResult {
  items: AdminAuditLogListItem[];
  next_cursor: string | null;
}

/** Filters shared by the list and the counts endpoints. */
export type AdminAuditFilters = {
  entity_type?: string;
  /** A user UUID, or `none` for rows without actor. */
  actor_user_id?: string;
  action?: string;
  result?: string;
  source?: string;
  from?: string;
  to?: string;
  club_id?: number;
  correlation_id?: string;
  q?: string;
  category?: AuditCategory;
  target_user_id?: string;
  ip?: string;
  entity_id?: string;
};

export type ListAdminOpts = AdminAuditFilters & {
  kind?: AuditKind | 'all';
  limit?: number;
  cursor?: string;
};

export interface AdminAuditCounts {
  changes: number;
  failed: number;
  sessions: number;
  all: number;
  people: number;
  denied: number;
  failed_logins_top: {
    user: AuditPerson | null;
    login_identifier: string | null;
    count: number;
    last_success_at: string | null;
  } | null;
}

export interface AdminAuditActors {
  items: Array<AuditPerson & { count: number }>;
  none_count: number;
}

/** Columns the admin viewer reads; the list response never echoes the JSON ones. */
const ADMIN_ROW_SELECT = {
  audit_log_id: true,
  entity_type: true,
  entity_id: true,
  action: true,
  result: true,
  source: true,
  summary: true,
  club_id: true,
  correlation_id: true,
  actor_user_id: true,
  created_at: true,
  actor_kind: true,
  actor_role_name: true,
  target_user_id: true,
  // Read only to derive client / status_code / login_identifier / changes_count.
  request_context: true,
  changes: true,
  clubs: { select: { club_id: true, name: true } },
} satisfies Prisma.audit_logsSelect;

type AdminRow = Prisma.audit_logsGetPayload<{
  select: typeof ADMIN_ROW_SELECT;
}>;

/** Users searched by name for `q`: a safety cap, not a pagination. */
const Q_ACTOR_MATCH_LIMIT = 200;
const ACTORS_TOP = 100;

@Injectable()
export class AuditLogsService {
  private readonly logger = new Logger(AuditLogsService.name);

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Fire-and-forget event recorder. Errors are swallowed and logged so
   * callers are never blocked by audit-log failures.
   */
  async recordEvent(input: RecordEventDto): Promise<void> {
    const data = this.toAuditRow(input);
    try {
      await this.prisma.audit_logs.create({ data });
    } catch (err) {
      this.logger.warn(
        `[AuditLogs] Failed to record event ${data.action} ${data.entity_type}/${data.entity_id}: ${String(err)}`,
      );
    }
  }

  /**
   * Fail-closed recorder: same row as {@link recordEvent}, but a failed insert
   * is rethrown so the caller can refuse the operation (e.g. never hand out a
   * signed URL of a minor's consent form whose read was not audited). Pass a
   * transaction client to commit the row together with the domain write.
   */
  async recordEventOrThrow(
    input: RecordEventDto,
    db: Pick<Prisma.TransactionClient, 'audit_logs'> = this.prisma,
  ): Promise<void> {
    await db.audit_logs.create({ data: this.toAuditRow(input) });
  }

  private toAuditRow(
    input: RecordEventDto,
  ): Prisma.audit_logsUncheckedCreateInput {
    // While a guardian acts for a dependent, the actor is the guardian and the
    // dependent is the target (see applyActingForAttribution).
    const dto = applyActingForAttribution(input);
    const source = dto.source ?? 'service';
    // Domain events mark the request context up front (even if the insert
    // fails) so the HTTP interceptor never emits a redundant generic row.
    if (source === 'service') {
      markExplicitAuditRecorded();
    }
    return {
      entity_type: dto.entity_type,
      entity_id: dto.entity_id,
      action: dto.action,
      club_id: dto.club_id ?? null,
      actor_user_id: dto.actor_user_id ?? null,
      ...(dto.actor_role_name
        ? { actor_role_name: dto.actor_role_name.slice(0, 64) }
        : {}),
      target_user_id: dto.target_user_id ?? null,
      summary: dto.summary ?? null,
      changes:
        dto.changes !== undefined
          ? (dto.changes as Prisma.InputJsonValue)
          : Prisma.JsonNull,
      result: dto.result ?? 'succeeded',
      source,
      request_context:
        dto.request_context !== undefined
          ? (dto.request_context as Prisma.InputJsonValue)
          : Prisma.JsonNull,
      correlation_id: dto.correlation_id ?? getAuditCorrelationId() ?? null,
      actor_kind: dto.actor_kind ?? 'user',
    };
  }

  /**
   * Returns the audit history for a club, cursor-paginated descending by
   * created_at (newest first). cursor is the audit_log_id of the last seen
   * item (exclusive lower bound when paginating backwards by ID desc).
   */
  async listByClub(
    clubId: number,
    opts: { limit?: number; cursor?: bigint },
  ): Promise<ListByClubResult> {
    const limit = Math.min(opts.limit ?? 50, 100);

    const rows = await this.prisma.audit_logs.findMany({
      where: {
        club_id: clubId,
        // HTTP interceptor rows ("POST /api/v1/...") are not domain events.
        source: 'service',
        ...(opts.cursor !== undefined
          ? { audit_log_id: { lt: opts.cursor } }
          : {}),
      },
      orderBy: { audit_log_id: 'desc' },
      take: limit + 1,
      select: {
        audit_log_id: true,
        entity_type: true,
        entity_id: true,
        action: true,
        summary: true,
        actor_user_id: true,
        target_user_id: true,
        // Read only to derive `details`; never returned as is.
        changes: true,
        target_scope: true,
        actor_scope: true,
        created_at: true,
      },
    });

    const hasMore = rows.length > limit;
    const items = hasMore ? rows.slice(0, limit) : rows;
    const derived = items.map((r) => deriveClubHistory(r));
    const usersMap = await this.hydrateActors([
      ...items.map((r) => r.actor_user_id),
      ...items.map((r, i) =>
        derived[i].needs_target_name ? r.target_user_id : null,
      ),
    ]);

    const result: ClubHistoryItem[] = items.map((r, i) => {
      const d = derived[i];
      const details = { ...d.details };
      if (d.needs_target_name) {
        const target = r.target_user_id
          ? usersMap.get(r.target_user_id)
          : undefined;
        const fullName = [target?.name, target?.paternal_last_name]
          .filter(Boolean)
          .join(' ');
        details.target_name = fullName || null;
      }
      return {
        audit_log_id: r.audit_log_id.toString(),
        entity_type: r.entity_type,
        entity_id: r.entity_id,
        action: r.action,
        summary: r.summary,
        actor: this.toActor(r.actor_user_id, usersMap),
        created_at: r.created_at.toISOString(),
        section_id: d.section_id,
        kind: d.kind,
        details,
      };
    });

    const lastItem = items[items.length - 1];
    const next_cursor =
      hasMore && lastItem ? lastItem.audit_log_id.toString() : null;

    return { items: result, next_cursor };
  }

  /**
   * Returns the domain events about a user (`target_user_id` = the user,
   * `source: 'service'` only), cursor-paginated descending by audit_log_id.
   * Scope/role checks are the caller's job. Whitelisted shape only: no raw
   * `changes`, request context or scopes.
   */
  async listByUser(
    userId: string,
    opts: { limit?: number; cursor?: bigint },
  ): Promise<ListByUserResult> {
    const limit = Math.min(Math.max(opts.limit ?? 50, 1), 100);

    const rows = await this.prisma.audit_logs.findMany({
      where: {
        target_user_id: userId,
        source: 'service',
        action: { notIn: [...USER_HISTORY_HIDDEN_ACTIONS] },
        ...(opts.cursor !== undefined
          ? { audit_log_id: { lt: opts.cursor } }
          : {}),
      },
      orderBy: { audit_log_id: 'desc' },
      take: limit + 1,
      select: {
        audit_log_id: true,
        entity_type: true,
        action: true,
        actor_user_id: true,
        // Read only to derive `details`; never returned as is.
        changes: true,
        target_scope: true,
        created_at: true,
      },
    });

    const hasMore = rows.length > limit;
    const items = hasMore ? rows.slice(0, limit) : rows;
    const derived = items.map((r) => deriveUserHistory(r));
    const usersMap = await this.hydrateActors(
      items.map((r) => r.actor_user_id),
    );

    const roleIds = [
      ...new Set(
        derived.map((d) => d.role_id).filter((id): id is string => id !== null),
      ),
    ];
    const roleNames = new Map<string, string>();
    if (roleIds.length > 0) {
      const roles = await this.prisma.roles.findMany({
        where: { role_id: { in: roleIds } },
        select: { role_id: true, role_name: true },
      });
      for (const role of roles) roleNames.set(role.role_id, role.role_name);
    }

    const result: UserHistoryItem[] = items.map((r, i) => {
      const d = derived[i];
      const details: UserHistoryDetails = { ...d.details };
      if (d.role_id !== null) {
        details.role_name = roleNames.get(d.role_id) ?? null;
      }
      return {
        audit_log_id: r.audit_log_id.toString(),
        kind: d.kind,
        actor: this.toActor(r.actor_user_id, usersMap),
        created_at: r.created_at.toISOString(),
        details,
      };
    });

    const lastItem = items[items.length - 1];
    const next_cursor =
      hasMore && lastItem ? lastItem.audit_log_id.toString() : null;

    return { items: result, next_cursor };
  }

  /**
   * Global audit viewer. No territorial scope — callers must already be
   * authorized as super-admin with `audit:read`. List never returns
   * `changes` or `request_context` (they are only read to derive the
   * summary fields).
   */
  async listAdmin(opts: ListAdminOpts = {}): Promise<ListAdminResult> {
    const limit = Math.min(opts.limit ?? 50, 100);
    const cursor = opts.cursor !== undefined ? BigInt(opts.cursor) : undefined;

    const where = await this.buildAdminWhere(opts);
    const and = [...((where.AND as Prisma.audit_logsWhereInput[]) ?? [])];
    const kindFilter = kindWhere(opts.kind);
    if (kindFilter) and.push(kindFilter);

    const rows = await this.prisma.audit_logs.findMany({
      where: {
        ...where,
        ...(and.length > 0 ? { AND: and } : {}),
        ...(cursor !== undefined ? { audit_log_id: { lt: cursor } } : {}),
      },
      orderBy: { audit_log_id: 'desc' },
      take: limit + 1,
      select: ADMIN_ROW_SELECT,
    });

    const hasMore = rows.length > limit;
    const items = hasMore ? rows.slice(0, limit) : rows;
    const usersMap = await this.hydrateActors(items.flatMap(personIdsOf));

    const result = items.map((r) => this.toAdminItem(r, usersMap));

    const lastItem = items[items.length - 1];
    const next_cursor =
      hasMore && lastItem ? lastItem.audit_log_id.toString() : null;

    return { items: result, next_cursor };
  }

  /** Tab and KPI totals for the same filters as the list (no kind / paging). */
  async countsAdmin(
    filters: AdminAuditFilters = {},
  ): Promise<AdminAuditCounts> {
    const where = await this.buildAdminWhere(filters);
    const withKind = (kind: AuditKind | 'all'): Prisma.audit_logsWhereInput => {
      const extra = kindWhere(kind);
      return extra ? { AND: [where, extra] } : where;
    };

    const [changes, failed, sessions, all, actorGroups, denied, top] =
      await Promise.all([
        this.prisma.audit_logs.count({ where: withKind('changes') }),
        this.prisma.audit_logs.count({ where: withKind('failed') }),
        this.prisma.audit_logs.count({ where: withKind('sessions') }),
        this.prisma.audit_logs.count({ where }),
        this.prisma.audit_logs.groupBy({
          by: ['actor_user_id'],
          where: {
            AND: [
              where,
              {
                actor_user_id: { not: null },
                actor_kind: { notIn: ['anonymous', 'system'] },
              },
            ],
          },
        }),
        this.prisma.audit_logs.count({
          where: {
            AND: [
              where,
              {
                OR: [
                  { action: 'AUTHORIZATION_DENIED' },
                  { request_context: { path: ['status_code'], equals: 403 } },
                ],
              },
            ],
          },
        }),
        this.failedLoginsTop(filters),
      ]);

    return {
      changes,
      failed,
      sessions,
      all,
      people: actorGroups.length,
      denied,
      failed_logins_top: top,
    };
  }

  /** Top actors of a period for the actors picker, plus the rows with none. */
  async listActorsAdmin(
    period: { from?: string; to?: string } = {},
  ): Promise<AdminAuditActors> {
    const createdAt = createdAtFilter(period);
    const periodWhere: Prisma.audit_logsWhereInput =
      createdAt !== undefined ? { created_at: createdAt } : {};

    const [groups, noneCount] = await Promise.all([
      this.prisma.audit_logs.groupBy({
        by: ['actor_user_id'],
        where: { ...periodWhere, actor_user_id: { not: null } },
        _count: { _all: true },
        orderBy: { _count: { actor_user_id: 'desc' } },
        take: ACTORS_TOP,
      }),
      this.prisma.audit_logs.count({
        where: { ...periodWhere, actor_user_id: null },
      }),
    ]);

    const usersMap = await this.hydrateActors(
      groups.map((g) => g.actor_user_id),
    );
    const items = groups
      .filter(
        (g): g is typeof g & { actor_user_id: string } =>
          g.actor_user_id !== null,
      )
      .map((g) => ({
        user_id: g.actor_user_id,
        name: usersMap.get(g.actor_user_id)?.name ?? null,
        paternal_last_name:
          usersMap.get(g.actor_user_id)?.paternal_last_name ?? null,
        count: g._count._all,
      }));

    return { items, none_count: noneCount };
  }

  async getById(auditLogId: string): Promise<AdminAuditLogDetail> {
    if (!/^\d+$/.test(auditLogId)) {
      throw new AppNotFoundException(ErrorCode.RECORD_NOT_FOUND);
    }

    const row = await this.prisma.audit_logs.findUnique({
      where: { audit_log_id: BigInt(auditLogId) },
      select: ADMIN_ROW_SELECT,
    });

    if (!row) {
      throw new AppNotFoundException(ErrorCode.RECORD_NOT_FOUND);
    }

    const [usersMap, pivots] = await Promise.all([
      this.hydrateActors(personIdsOf(row)),
      this.pivotsOf(row),
    ]);

    return {
      ...this.toAdminItem(row, usersMap),
      changes: asJsonObject(row.changes),
      request_context: asJsonObject(row.request_context),
      pivots,
    };
  }

  /** Totals of rows sharing each pivot of one event, without date limit. */
  private async pivotsOf(row: AdminRow): Promise<AdminAuditPivots> {
    const ip = stringField(asJsonObject(row.request_context), 'ip');
    const [actor, target, entity, ipTotal, correlation] = await Promise.all([
      row.actor_user_id
        ? this.prisma.audit_logs.count({
            where: { actor_user_id: row.actor_user_id },
          })
        : null,
      row.target_user_id
        ? this.prisma.audit_logs.count({
            where: { target_user_id: row.target_user_id },
          })
        : null,
      row.entity_id && row.entity_id !== '-'
        ? this.prisma.audit_logs.count({
            where: { entity_type: row.entity_type, entity_id: row.entity_id },
          })
        : null,
      ip
        ? this.prisma.audit_logs.count({
            where: { request_context: { path: ['ip'], equals: ip } },
          })
        : null,
      row.correlation_id
        ? this.prisma.audit_logs.count({
            where: { correlation_id: row.correlation_id },
          })
        : null,
    ]);
    return { actor, target, entity, ip: ipTotal, correlation };
  }

  /**
   * The account with most LOGIN_FAILED in the period (by affected person, or by
   * masked identifier when there is no account) and the last good login of that
   * person after the last failure. Period only: the other list filters do not
   * apply to this card.
   */
  private async failedLoginsTop(
    period: AdminAuditFilters,
  ): Promise<AdminAuditCounts['failed_logins_top']> {
    const createdAt = createdAtFilter(period);
    const conditions: Prisma.Sql[] = [
      Prisma.sql`entity_type = 'auth'`,
      Prisma.sql`action = ${AUTH_ACTION_LOGIN_FAILED}`,
    ];
    if (createdAt?.gte)
      conditions.push(Prisma.sql`created_at >= ${createdAt.gte}`);
    if (createdAt?.lte)
      conditions.push(Prisma.sql`created_at <= ${createdAt.lte}`);

    const rows = await this.prisma.$queryRaw<
      Array<{
        user_id: string | null;
        login_identifier: string | null;
        count: number;
        last_failure_at: Date;
      }>
    >(Prisma.sql`
      SELECT target_user_id::text AS user_id,
             CASE WHEN target_user_id IS NULL
                  THEN request_context->>'login_identifier' END AS login_identifier,
             count(*)::int AS count,
             max(created_at) AS last_failure_at
      FROM audit_logs
      WHERE ${Prisma.join(conditions, ' AND ')}
      GROUP BY 1, 2
      ORDER BY count DESC, last_failure_at DESC
      LIMIT 1
    `);

    const top = rows[0];
    if (!top) return null;

    let user: AuditPerson | null = null;
    let lastSuccessAt: string | null = null;
    if (top.user_id) {
      const usersMap = await this.hydrateActors([top.user_id]);
      user = {
        user_id: top.user_id,
        name: usersMap.get(top.user_id)?.name ?? null,
        paternal_last_name:
          usersMap.get(top.user_id)?.paternal_last_name ?? null,
      };
      const success = await this.prisma.audit_logs.findFirst({
        where: {
          entity_type: 'auth',
          action: AUTH_ACTION_LOGIN,
          result: 'succeeded',
          actor_user_id: top.user_id,
          created_at: { gt: top.last_failure_at },
        },
        orderBy: { audit_log_id: 'desc' },
        select: { created_at: true },
      });
      lastSuccessAt = success?.created_at.toISOString() ?? null;
    }

    return {
      user,
      login_identifier: top.login_identifier,
      count: top.count,
      last_success_at: lastSuccessAt,
    };
  }

  /** Filters shared by list and counts. Existing filters stay flat on the where. */
  private async buildAdminWhere(
    f: AdminAuditFilters,
  ): Promise<Prisma.audit_logsWhereInput> {
    const createdAt = createdAtFilter(f);
    const and: Prisma.audit_logsWhereInput[] = [];

    if (f.category) {
      and.push(categoryWhere(f.category));
    }
    const q = f.q?.trim();
    if (q) {
      and.push(await this.textSearchWhere(q));
    }

    return {
      ...(f.entity_type ? { entity_type: f.entity_type } : {}),
      ...(f.actor_user_id
        ? { actor_user_id: f.actor_user_id === 'none' ? null : f.actor_user_id }
        : {}),
      ...(f.action ? { action: f.action } : {}),
      ...(f.result ? { result: f.result } : {}),
      ...(f.source ? { source: f.source } : {}),
      ...(f.club_id !== undefined ? { club_id: f.club_id } : {}),
      ...(f.correlation_id ? { correlation_id: f.correlation_id } : {}),
      ...(f.target_user_id ? { target_user_id: f.target_user_id } : {}),
      ...(f.entity_id ? { entity_id: f.entity_id } : {}),
      ...(f.ip ? { request_context: { path: ['ip'], equals: f.ip } } : {}),
      ...(createdAt ? { created_at: createdAt } : {}),
      ...(and.length > 0 ? { AND: and } : {}),
    };
  }

  /**
   * `q` matches the summary (contains), an exact entity_id, an exact
   * audit_log_id (numeric q), an exact IP, or the actor's name (every word of
   * q must be contained in the first name or the paternal last name).
   */
  private async textSearchWhere(
    q: string,
  ): Promise<Prisma.audit_logsWhereInput> {
    const or: Prisma.audit_logsWhereInput[] = [
      { summary: { contains: q, mode: 'insensitive' } },
      { entity_id: q },
      { request_context: { path: ['ip'], equals: q } },
    ];
    if (/^\d{1,18}$/.test(q)) {
      or.push({ audit_log_id: BigInt(q) });
    }

    const words = q.split(/\s+/).filter(Boolean).slice(0, 4);
    const actors = await this.prisma.users.findMany({
      where: {
        AND: words.map((word) => ({
          OR: [
            { name: { contains: word, mode: 'insensitive' as const } },
            {
              paternal_last_name: {
                contains: word,
                mode: 'insensitive' as const,
              },
            },
          ],
        })),
      },
      select: { user_id: true },
      take: Q_ACTOR_MATCH_LIMIT,
    });
    if (actors.length > 0) {
      or.push({ actor_user_id: { in: actors.map((u) => u.user_id) } });
    }
    return { OR: or };
  }

  private toAdminItem(
    row: AdminRow,
    usersMap: ActorMap,
  ): AdminAuditLogListItem {
    const context = asJsonObject(row.request_context);
    const statusCode = context?.status_code;
    return {
      audit_log_id: row.audit_log_id.toString(),
      entity_type: row.entity_type,
      entity_id: row.entity_id,
      action: row.action,
      result: row.result,
      source: row.source,
      summary: row.summary,
      club_id: row.club_id,
      correlation_id: row.correlation_id,
      actor: this.toActor(row.actor_user_id, usersMap),
      created_at: row.created_at.toISOString(),
      actor_kind: row.actor_kind,
      actor_role_name: row.actor_role_name,
      target: this.toActor(row.target_user_id, usersMap),
      on_behalf_of: this.toActor(onBehalfOfId(row, context), usersMap),
      club: row.clubs
        ? { club_id: row.clubs.club_id, name: row.clubs.name ?? null }
        : null,
      category: deriveCategory(row),
      kind: deriveKind(row),
      client: deriveClient({
        actor_kind: row.actor_kind,
        actor_user_id: row.actor_user_id,
        source: row.source,
        request_context: context,
      }),
      status_code: typeof statusCode === 'number' ? statusCode : null,
      changes_count: countChanges(row.changes),
      login_identifier: stringField(context, 'login_identifier'),
    };
  }

  private toActor(
    actorUserId: string | null,
    usersMap: ActorMap,
  ): AuditLogItem['actor'] {
    if (!actorUserId) return null;
    return {
      user_id: actorUserId,
      name: usersMap.get(actorUserId)?.name ?? null,
      paternal_last_name: usersMap.get(actorUserId)?.paternal_last_name ?? null,
    };
  }

  private async hydrateActors(
    actorIds: Array<string | null>,
  ): Promise<ActorMap> {
    const uniqueIds = [
      ...new Set(actorIds.filter((id): id is string => id !== null)),
    ];
    const usersMap: ActorMap = new Map();
    if (uniqueIds.length === 0) return usersMap;

    const users = await this.prisma.users.findMany({
      where: { user_id: { in: uniqueIds } },
      select: { user_id: true, name: true, paternal_last_name: true },
    });
    for (const user of users) {
      usersMap.set(user.user_id, {
        name: user.name ?? null,
        paternal_last_name: user.paternal_last_name ?? null,
      });
    }
    return usersMap;
  }
}

type ActorMap = Map<
  string,
  { name: string | null; paternal_last_name: string | null }
>;

function parseDateBound(value: string, edge: 'start' | 'end'): Date {
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return new Date(
      edge === 'end' ? `${value}T23:59:59.999Z` : `${value}T00:00:00.000Z`,
    );
  }
  return new Date(value);
}

function asJsonObject(
  value: Prisma.JsonValue | null,
): Record<string, unknown> | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }
  return value;
}

function createdAtFilter(period: {
  from?: string;
  to?: string;
}): Prisma.DateTimeFilter | undefined {
  const createdAt: Prisma.DateTimeFilter = {};
  if (period.from) createdAt.gte = parseDateBound(period.from, 'start');
  if (period.to) createdAt.lte = parseDateBound(period.to, 'end');
  return Object.keys(createdAt).length > 0 ? createdAt : undefined;
}

/** Extra condition of a kind tab; null for `all` or unset. */
/** summary is `METHOD /api/v1/admin/<segment>[/...]`: mirrors adminSegmentOfSummary. */
function adminSegmentMatch(segments: string[]): Prisma.audit_logsWhereInput[] {
  return segments.flatMap((segment) => [
    { summary: { contains: `/admin/${segment}/` } },
    { summary: { endsWith: `/admin/${segment}` } },
  ]);
}

/**
 * SQL twin of deriveCategory: entity types of the category, plus admin-route
 * rows (entity_type `admin` / `[REDACTED]`) whose `/admin/<segment>` belongs to
 * it. `other` = unclassified entity types plus admin rows with an unknown or
 * redacted segment.
 */
function categoryWhere(category: AuditCategory): Prisma.audit_logsWhereInput {
  const adminRows = { entity_type: { in: [...ADMIN_ENTITY_TYPES] } };
  if (category === 'other') {
    return {
      OR: [
        {
          entity_type: {
            notIn: [...allClassifiedEntityTypes(), ...ADMIN_ENTITY_TYPES],
          },
        },
        {
          AND: [
            adminRows,
            { NOT: { OR: adminSegmentMatch(allClassifiedAdminSegments()) } },
          ],
        },
      ],
    };
  }
  const or: Prisma.audit_logsWhereInput[] = [
    { entity_type: { in: entityTypesOfCategory(category) } },
  ];
  const segments = adminSegmentsOfCategory(category);
  if (segments.length > 0) {
    or.push({ AND: [adminRows, { OR: adminSegmentMatch(segments) }] });
  }
  return { OR: or };
}

function kindWhere(
  kind: AuditKind | 'all' | undefined,
): Prisma.audit_logsWhereInput | null {
  switch (kind) {
    case 'sessions':
      return { entity_type: { in: [...SESSION_ENTITY_TYPES] } };
    case 'changes':
      return {
        entity_type: { notIn: [...SESSION_ENTITY_TYPES] },
        result: 'succeeded',
      };
    case 'failed':
      return {
        entity_type: { notIn: [...SESSION_ENTITY_TYPES] },
        result: { not: 'succeeded' },
      };
    default:
      return null;
  }
}

function stringField(
  source: Record<string, unknown> | null,
  key: string,
): string | null {
  const value = source?.[key];
  return typeof value === 'string' && value.length > 0 ? value : null;
}

/**
 * Who a guardian represented: the dependent recorded by the acting-for
 * attribution (`request_context.acting_for.dependent_user_id`), else the
 * row's target. Only rows of a guardian acting have one.
 */
function onBehalfOfId(
  row: Pick<AdminRow, 'actor_kind' | 'target_user_id'>,
  context: Record<string, unknown> | null,
): string | null {
  if (row.actor_kind !== 'guardian_acting') return null;
  const actingFor = context?.acting_for;
  if (actingFor !== null && typeof actingFor === 'object') {
    const dependent = (actingFor as Record<string, unknown>).dependent_user_id;
    if (typeof dependent === 'string') return dependent;
  }
  return row.target_user_id;
}

function personIdsOf(row: AdminRow): Array<string | null> {
  return [
    row.actor_user_id,
    row.target_user_id,
    onBehalfOfId(row, asJsonObject(row.request_context)),
  ];
}
