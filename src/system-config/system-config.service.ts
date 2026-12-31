import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  AppBadRequestException,
  AppConflictException,
  AppNotFoundException,
} from '../common/errors/app.exception';
import { ErrorCode } from '../common/errors/error-codes';
import { PrismaService } from '../prisma/prisma.service';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import {
  getSystemConfigEntry,
  type SystemConfigCatalogEntry,
} from './system-config.catalog';
import { forgetReferenceData } from '../common/reference-data/reference-memory';

/** `audit_logs.entity_type` / action of a system config change. */
export const SYSTEM_CONFIG_AUDIT_ENTITY = 'system_config';
export const SYSTEM_CONFIG_AUDIT_ACTION = 'SYSTEM_CONFIG_UPDATED';
export const SYSTEM_CONFIG_HISTORY_LIMIT = 20;

export interface SystemConfigLastChange {
  at: Date;
  actor_user_id: string | null;
  actor_name: string | null;
}

export interface SystemConfigHistoryItem extends SystemConfigLastChange {
  before: string | null;
  after: string | null;
}

type ChangeRow = {
  entity_id: string;
  created_at: Date;
  actor_user_id: string | null;
  changes: unknown;
  name: string | null;
  paternal_last_name: string | null;
  change_count?: number;
};

function fullName(name: string | null, paternal: string | null): string | null {
  const joined = [name, paternal].filter(Boolean).join(' ').trim();
  return joined.length > 0 ? joined : null;
}

function readBeforeAfter(changes: unknown): {
  before: string | null;
  after: string | null;
} {
  const record =
    changes && typeof changes === 'object'
      ? (changes as Record<string, unknown>)
      : {};
  const pick = (v: unknown) => (typeof v === 'string' ? v : null);
  return { before: pick(record.before), after: pick(record.after) };
}

@Injectable()
export class SystemConfigService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditLogs: AuditLogsService,
  ) {}

  /** Rows plus the catalog `meta` and the latest audited change per key. */
  async findAll() {
    const [rows, latest] = await Promise.all([
      this.prisma.system_config.findMany({ orderBy: { config_key: 'asc' } }),
      this.prisma.$queryRaw<ChangeRow[]>(Prisma.sql`
        SELECT entity_id, created_at, actor_user_id, changes,
               name, paternal_last_name, change_count
          FROM (
            SELECT a.entity_id, a.created_at, a.actor_user_id, a.changes,
                   u.name, u.paternal_last_name,
                   COUNT(*) OVER (PARTITION BY a.entity_id)::int AS change_count,
                   ROW_NUMBER() OVER (
                     PARTITION BY a.entity_id
                     ORDER BY a.created_at DESC, a.audit_log_id DESC
                   ) AS rn
              FROM audit_logs a
              LEFT JOIN users u ON u.user_id = a.actor_user_id
             WHERE a.entity_type = ${SYSTEM_CONFIG_AUDIT_ENTITY}
               AND a.action = ${SYSTEM_CONFIG_AUDIT_ACTION}
          ) t
         WHERE rn = 1
      `),
    ]);
    const lastByKey = new Map(latest.map((row) => [row.entity_id, row]));

    return rows.map((row) => {
      const change = lastByKey.get(row.config_key);
      return {
        ...row,
        meta: getSystemConfigEntry(row.config_key),
        last_change: change
          ? ({
              at: change.created_at,
              actor_user_id: change.actor_user_id,
              actor_name: fullName(change.name, change.paternal_last_name),
            } satisfies SystemConfigLastChange)
          : null,
        change_count: change?.change_count ?? 0,
      };
    });
  }

  async findByKey(key: string) {
    const config = await this.prisma.system_config.findUnique({
      where: { config_key: key },
    });

    if (!config) {
      throw new AppNotFoundException(ErrorCode.SYSTEM_CONFIG_NOT_FOUND);
    }

    return config;
  }

  /** Newest first, max 20 audited changes of one key (rows with before/after). */
  async getHistory(key: string): Promise<SystemConfigHistoryItem[]> {
    await this.findByKey(key);
    const rows = await this.prisma.$queryRaw<ChangeRow[]>(Prisma.sql`
      SELECT a.entity_id, a.created_at, a.actor_user_id, a.changes,
             u.name, u.paternal_last_name
        FROM audit_logs a
        LEFT JOIN users u ON u.user_id = a.actor_user_id
       WHERE a.entity_type = ${SYSTEM_CONFIG_AUDIT_ENTITY}
         AND a.action = ${SYSTEM_CONFIG_AUDIT_ACTION}
         AND a.entity_id = ${key}
       ORDER BY a.created_at DESC, a.audit_log_id DESC
       LIMIT ${SYSTEM_CONFIG_HISTORY_LIMIT}
    `);
    return rows.map((row) => ({
      at: row.created_at,
      actor_user_id: row.actor_user_id,
      actor_name: fullName(row.name, row.paternal_last_name),
      ...readBeforeAfter(row.changes),
    }));
  }

  /**
   * Non-throwing variant — returns null when the config key is not found.
   * Prefer this for optional feature flags and kill-switches.
   */
  async get(key: string): Promise<string | null> {
    const config = await this.prisma.system_config.findUnique({
      where: { config_key: key },
    });
    return config?.config_value ?? null;
  }

  /**
   * Validates against the catalog, writes the new value and ONE audit row
   * (before/after) in the same transaction: if the audit fails, the change
   * rolls back. The service-source row marks the request as explicitly
   * audited, so the HTTP interceptor adds no second row without values.
   */
  async updateByKey(key: string, configValue: string, actorUserId: string) {
    const entry = getSystemConfigEntry(key);
    if (!entry) {
      throw new AppBadRequestException(ErrorCode.SYSTEM_CONFIG_UNKNOWN_KEY, {
        key,
      });
    }
    if (entry.ownedBy) {
      throw new AppConflictException(
        ErrorCode.SYSTEM_CONFIG_MANAGED_ELSEWHERE,
        { key, owner: entry.ownedBy },
      );
    }

    const existing = await this.prisma.system_config.findUnique({
      where: { config_key: key },
    });
    if (!existing) {
      throw new AppNotFoundException(ErrorCode.SYSTEM_CONFIG_NOT_FOUND);
    }

    const nextValue = await this.normalizeValue(key, entry, configValue);

    const saved = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.system_config.update({
        where: { config_key: key },
        data: { config_value: nextValue },
      });
      await this.auditLogs.recordEventOrThrow(
        {
          entity_type: SYSTEM_CONFIG_AUDIT_ENTITY,
          entity_id: key,
          action: SYSTEM_CONFIG_AUDIT_ACTION,
          actor_user_id: actorUserId,
          source: 'service',
          summary: `${key}: ${existing.config_value} → ${nextValue}`.slice(
            0,
            500,
          ),
          changes: { before: existing.config_value, after: nextValue },
        },
        tx,
      );
      return updated;
    });
    forgetReferenceData(this.prisma, 'settings');
    return saved;
  }

  /** Throws SYSTEM_CONFIG_INVALID_VALUE; returns the canonical stored value. */
  private async normalizeValue(
    key: string,
    entry: SystemConfigCatalogEntry,
    raw: string,
  ): Promise<string> {
    const invalid: (reason: string) => never = (reason) => {
      throw new AppBadRequestException(ErrorCode.SYSTEM_CONFIG_INVALID_VALUE, {
        key,
        type: entry.type,
        reason,
        min: entry.min,
        max: entry.max,
        options: entry.options,
      });
    };
    const value = raw.trim();

    switch (entry.type) {
      case 'boolean':
        if (value !== 'true' && value !== 'false') {
          invalid('expected "true" or "false"');
        }
        return value;

      case 'integer': {
        if (!/^-?\d+$/.test(value)) invalid('expected an integer');
        const n = Number(value);
        if (!Number.isSafeInteger(n)) invalid('expected an integer');
        if (entry.min !== undefined && n < entry.min) {
          invalid(`must be >= ${entry.min}`);
        }
        if (entry.max !== undefined && n > entry.max) {
          invalid(`must be <= ${entry.max}`);
        }
        return String(n);
      }

      case 'enum':
        if (!entry.options?.includes(value)) {
          invalid(`expected one of: ${(entry.options ?? []).join(', ')}`);
        }
        return value;

      case 'field_list':
        return this.normalizeFieldList(value, invalid);

      case 'json':
        try {
          JSON.parse(value);
        } catch {
          invalid('expected valid JSON');
        }
        return value;

      case 'string':
        if (value.length === 0) invalid('must not be empty');
        return value;
    }
  }

  /**
   * `field_payment_orders_v1` is read with JSON.parse as an array of
   * local_field_id (FieldPaymentOrdersFlagService), so comma-separated input
   * is accepted but stored as a canonical JSON array.
   */
  private async normalizeFieldList(
    value: string,
    invalid: (reason: string) => never,
  ): Promise<string> {
    let items: unknown[];
    if (value.startsWith('[')) {
      try {
        const parsed: unknown = JSON.parse(value);
        if (!Array.isArray(parsed)) return invalid('expected a list of ids');
        items = parsed;
      } catch {
        return invalid('expected valid JSON');
      }
    } else {
      items = value === '' ? [] : value.split(',').map((s) => s.trim());
    }

    const ids: number[] = [];
    for (const item of items) {
      const text = typeof item === 'string' ? item : String(item);
      if (
        typeof item === 'boolean' ||
        item === null ||
        typeof item === 'object' ||
        !/^\d+$/.test(text)
      ) {
        return invalid('ids must be positive integers');
      }
      const id = Number(text);
      if (!Number.isSafeInteger(id) || id <= 0) {
        return invalid('ids must be positive integers');
      }
      if (!ids.includes(id)) ids.push(id);
    }
    ids.sort((a, b) => a - b);

    if (ids.length > 0) {
      const found = await this.prisma.local_fields.findMany({
        where: { local_field_id: { in: ids }, active: true },
        select: { local_field_id: true },
      });
      const known = new Set(found.map((f) => f.local_field_id));
      const missing = ids.filter((id) => !known.has(id));
      if (missing.length > 0) {
        return invalid(
          `local fields not found or inactive: ${missing.join(', ')}`,
        );
      }
    }
    return JSON.stringify(ids);
  }
}
