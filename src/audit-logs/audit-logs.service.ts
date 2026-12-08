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
}

export interface AdminAuditLogDetail extends AdminAuditLogListItem {
  changes: Record<string, unknown> | null;
  request_context: Record<string, unknown> | null;
}

export interface ListAdminResult {
  items: AdminAuditLogListItem[];
  next_cursor: string | null;
}

export type ListAdminOpts = {
  entity_type?: string;
  actor_user_id?: string;
  action?: string;
  result?: string;
  source?: string;
  from?: string;
  to?: string;
  club_id?: number;
  correlation_id?: string;
  limit?: number;
  cursor?: string;
};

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
   * `changes` or `request_context`.
   */
  async listAdmin(opts: ListAdminOpts = {}): Promise<ListAdminResult> {
    const limit = Math.min(opts.limit ?? 50, 100);
    const cursor = opts.cursor !== undefined ? BigInt(opts.cursor) : undefined;

    const createdAt: Prisma.DateTimeFilter = {};
    if (opts.from) createdAt.gte = parseDateBound(opts.from, 'start');
    if (opts.to) createdAt.lte = parseDateBound(opts.to, 'end');

    const rows = await this.prisma.audit_logs.findMany({
      where: {
        ...(opts.entity_type ? { entity_type: opts.entity_type } : {}),
        ...(opts.actor_user_id ? { actor_user_id: opts.actor_user_id } : {}),
        ...(opts.action ? { action: opts.action } : {}),
        ...(opts.result ? { result: opts.result } : {}),
        ...(opts.source ? { source: opts.source } : {}),
        ...(opts.club_id !== undefined ? { club_id: opts.club_id } : {}),
        ...(opts.correlation_id ? { correlation_id: opts.correlation_id } : {}),
        ...(Object.keys(createdAt).length > 0 ? { created_at: createdAt } : {}),
        ...(cursor !== undefined ? { audit_log_id: { lt: cursor } } : {}),
      },
      orderBy: { audit_log_id: 'desc' },
      take: limit + 1,
      select: {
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
      },
    });

    const hasMore = rows.length > limit;
    const items = hasMore ? rows.slice(0, limit) : rows;
    const usersMap = await this.hydrateActors(
      items.map((r) => r.actor_user_id),
    );

    const result: AdminAuditLogListItem[] = items.map((r) => ({
      audit_log_id: r.audit_log_id.toString(),
      entity_type: r.entity_type,
      entity_id: r.entity_id,
      action: r.action,
      result: r.result,
      source: r.source,
      summary: r.summary,
      club_id: r.club_id,
      correlation_id: r.correlation_id,
      actor: this.toActor(r.actor_user_id, usersMap),
      created_at: r.created_at.toISOString(),
    }));

    const lastItem = items[items.length - 1];
    const next_cursor =
      hasMore && lastItem ? lastItem.audit_log_id.toString() : null;

    return { items: result, next_cursor };
  }

  async getById(auditLogId: string): Promise<AdminAuditLogDetail> {
    if (!/^\d+$/.test(auditLogId)) {
      throw new AppNotFoundException(ErrorCode.RECORD_NOT_FOUND);
    }

    const row = await this.prisma.audit_logs.findUnique({
      where: { audit_log_id: BigInt(auditLogId) },
    });

    if (!row) {
      throw new AppNotFoundException(ErrorCode.RECORD_NOT_FOUND);
    }

    const usersMap = await this.hydrateActors([row.actor_user_id]);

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
      changes: asJsonObject(row.changes),
      request_context: asJsonObject(row.request_context),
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
