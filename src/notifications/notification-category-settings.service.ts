import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AppBadRequestException } from '../common/errors/app.exception';
import { ErrorCode } from '../common/errors/error-codes';
import { PrismaService } from '../prisma/prisma.service';
import {
  MOBILE_NOTIFICATION_CATEGORIES,
  NOTIFICATION_CATEGORIES,
  NotificationCategory,
} from './notification-categories.constants';
import { NOTIFICATION_SOURCE_MAP } from './notification-source-map.constants';
import { findSystemConfigValue } from '../common/reference-data/reference-data';
import { forgetReferenceData } from '../common/reference-data/reference-memory';

export const NOTIFICATION_CATEGORY_SETTINGS_KEY =
  'notifications.category_settings';
const MAX_SERIALIZABLE_TRANSACTION_ATTEMPTS = 3;

export type CategorySettingsMap = Record<
  NotificationCategory,
  { mobileEnabled: boolean; defaultEnabled: boolean }
>;

export type NotificationCategorySettingView = {
  id: NotificationCategory;
  mobileEnabled: boolean;
  defaultEnabled: boolean;
  mobileAppVisible: boolean;
};

/** `audit_logs.entity_type` of a category switch change (S4). */
export const NOTIFICATION_CATEGORY_AUDIT_ENTITY =
  'notification_category_settings';

/**
 * Legacy categories: nothing emits them any more; their sources arrive as
 * another category (source-map comments).
 */
export const LEGACY_CATEGORY_TARGETS: Partial<
  Record<NotificationCategory, NotificationCategory>
> = {
  investiture: 'approvals',
  validation: 'approvals',
  requests: 'approvals',
  camporees: 'activities',
};

export type CategorySwitch = {
  mobileEnabled: boolean;
  defaultEnabled: boolean;
};

export type CategorySettingChange = {
  category: NotificationCategory;
  before: CategorySwitch;
  after: CategorySwitch;
  /** |reach(after) − reach(before)|: people whose delivery changes. */
  affectedPeople: number;
};

export type CategoryRow = NotificationCategorySettingView & {
  legacy: boolean;
  legacy_target: string | null;
  sources: string[];
  reach: number;
  sent_30d: { people: number; read: number };
  last_change: {
    at: string;
    by: { user_id: string; name: string } | null;
  } | null;
};

export type CategoryHistoryEntry = {
  at: string;
  by: { user_id: string; name: string } | null;
  before: unknown;
  after: unknown;
  affected_people: number | null;
};

/** Active users and per-category preference rows (active users only). */
export type ReachCounts = {
  activeUsers: number;
  perCategory: Map<string, { off: number; on: number }>;
};

/**
 * People who receive a category today; mirrors
 * `NotificationPreferencesService.isAllowedForUser`: switch off → 0; enabled by
 * default → active users minus explicit opt-outs; disabled by default →
 * explicit opt-ins.
 */
export function reachFor(
  setting: CategorySwitch,
  counts: ReachCounts,
  category: string,
): number {
  if (!setting.mobileEnabled) return 0;
  const rows = counts.perCategory.get(category) ?? { off: 0, on: 0 };
  return setting.defaultEnabled
    ? Math.max(counts.activeUsers - rows.off, 0)
    : rows.on;
}

export function sourcesForCategory(category: string): string[] {
  return Object.entries(NOTIFICATION_SOURCE_MAP)
    .filter(([, mapped]) => mapped === category)
    .map(([source]) => source)
    .sort();
}

type RawDb = Pick<Prisma.TransactionClient, '$queryRaw'>;

function buildDefaultSettings(): CategorySettingsMap {
  const mobileVisible = new Set<string>(MOBILE_NOTIFICATION_CATEGORIES);

  return NOTIFICATION_CATEGORIES.reduce((acc, category) => {
    acc[category] = {
      mobileEnabled: mobileVisible.has(category),
      defaultEnabled: true,
    };
    return acc;
  }, {} as CategorySettingsMap);
}

function parseStoredSettings(
  raw: string | null | undefined,
): CategorySettingsMap {
  const defaults = buildDefaultSettings();
  if (!raw?.trim()) return defaults;

  try {
    const parsed = JSON.parse(raw) as Partial<
      Record<string, { mobileEnabled?: boolean; defaultEnabled?: boolean }>
    >;

    for (const category of NOTIFICATION_CATEGORIES) {
      const override = parsed[category];
      if (!override) continue;
      if (typeof override.mobileEnabled === 'boolean') {
        defaults[category].mobileEnabled = override.mobileEnabled;
      }
      if (typeof override.defaultEnabled === 'boolean') {
        defaults[category].defaultEnabled = override.defaultEnabled;
      }
    }
  } catch {
    return defaults;
  }

  return defaults;
}

function buildCategorySettingViews(
  settings: CategorySettingsMap,
): NotificationCategorySettingView[] {
  const mobileVisible = new Set<string>(MOBILE_NOTIFICATION_CATEGORIES);

  return NOTIFICATION_CATEGORIES.map((id) => ({
    id,
    mobileEnabled: settings[id].mobileEnabled,
    defaultEnabled: settings[id].defaultEnabled,
    mobileAppVisible: mobileVisible.has(id),
  }));
}

function isSerializableWriteConflict(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === 'P2034'
  );
}

@Injectable()
export class NotificationCategorySettingsService {
  constructor(private readonly prisma: PrismaService) {}

  async getSettingsMap(): Promise<CategorySettingsMap> {
    return parseStoredSettings(
      await findSystemConfigValue(
        this.prisma,
        NOTIFICATION_CATEGORY_SETTINGS_KEY,
      ),
    );
  }

  async listCategorySettings(): Promise<NotificationCategorySettingView[]> {
    const settings = await this.getSettingsMap();
    return buildCategorySettingViews(settings);
  }

  /**
   * `onWrite` runs inside the same serializable transaction as the switch
   * write (S4 audit row): if it throws, the change is rolled back.
   */
  async updateCategorySetting(
    category: string,
    patch: { mobileEnabled?: boolean; defaultEnabled?: boolean },
    onWrite?: (
      tx: Prisma.TransactionClient,
      change: CategorySettingChange,
    ) => Promise<void>,
  ): Promise<NotificationCategorySettingView[]> {
    if (!(NOTIFICATION_CATEGORIES as readonly string[]).includes(category)) {
      throw new AppBadRequestException(ErrorCode.NOTIF_INVALID_CATEGORY);
    }

    if (
      patch.mobileEnabled === undefined &&
      patch.defaultEnabled === undefined
    ) {
      throw new AppBadRequestException(ErrorCode.SYSTEM_CONFIG_VALUE_REQUIRED);
    }

    for (
      let attempt = 1;
      attempt <= MAX_SERIALIZABLE_TRANSACTION_ATTEMPTS;
      attempt += 1
    ) {
      try {
        const next = await this.prisma.$transaction(
          async (tx) => {
            const row = await tx.system_config.findUnique({
              where: { config_key: NOTIFICATION_CATEGORY_SETTINGS_KEY },
              select: { config_value: true },
            });
            const current = parseStoredSettings(row?.config_value);
            const nextSettings: CategorySettingsMap = {
              ...current,
              [category as NotificationCategory]: {
                ...current[category as NotificationCategory],
                ...(patch.mobileEnabled !== undefined
                  ? { mobileEnabled: patch.mobileEnabled }
                  : {}),
                ...(patch.defaultEnabled !== undefined
                  ? { defaultEnabled: patch.defaultEnabled }
                  : {}),
              },
            };
            const payload = JSON.stringify(nextSettings);
            const key = category as NotificationCategory;

            await tx.system_config.upsert({
              where: { config_key: NOTIFICATION_CATEGORY_SETTINGS_KEY },
              create: {
                config_key: NOTIFICATION_CATEGORY_SETTINGS_KEY,
                config_value: payload,
                config_type: 'json',
                description:
                  'Global notification category delivery settings (mobileEnabled + defaultEnabled per category).',
              },
              update: {
                config_value: payload,
              },
            });

            if (onWrite) {
              const counts = await this.reachCounts(tx);
              const before = { ...current[key] };
              const after = { ...nextSettings[key] };
              await onWrite(tx, {
                category: key,
                before,
                after,
                affectedPeople: Math.abs(
                  reachFor(after, counts, key) - reachFor(before, counts, key),
                ),
              });
            }

            return nextSettings;
          },
          { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
        );

        forgetReferenceData(this.prisma, 'settings');
        return buildCategorySettingViews(next);
      } catch (error: unknown) {
        if (
          attempt < MAX_SERIALIZABLE_TRANSACTION_ATTEMPTS &&
          isSerializableWriteConflict(error)
        ) {
          continue;
        }
        throw error;
      }
    }

    /* istanbul ignore next -- loop either returns or throws */
    throw new Error('Unable to update notification category settings');
  }

  // ---------------------------------------------------------------------------
  // Automatic notices V2 (S4): reach, impact, 30-day sends, change history
  // ---------------------------------------------------------------------------

  async reachCounts(db: RawDb = this.prisma): Promise<ReachCounts> {
    const [active] = await db.$queryRaw<Array<{ count: number }>>(Prisma.sql`
      SELECT COUNT(*)::int AS count FROM users WHERE active = TRUE
    `);
    const rows = await db.$queryRaw<
      Array<{ category: string; off: number; on: number }>
    >(Prisma.sql`
      SELECT p.category,
             COUNT(*) FILTER (WHERE p.enabled = FALSE)::int AS off,
             COUNT(*) FILTER (WHERE p.enabled = TRUE)::int AS on
      FROM notification_preferences p
      JOIN users u ON u.user_id = p.user_id AND u.active = TRUE
      GROUP BY p.category
    `);
    return {
      activeUsers: Number(active?.count ?? 0),
      perCategory: new Map(
        rows.map((row) => [
          row.category,
          { off: Number(row.off), on: Number(row.on) },
        ]),
      ),
    };
  }

  /** Category list of «Avisos automáticos» (additive fields over the views). */
  async listCategoryRows(): Promise<CategoryRow[]> {
    const [views, counts, sent, changes] = await Promise.all([
      this.listCategorySettings(),
      this.reachCounts(),
      this.sentLast30Days(),
      this.lastChanges(),
    ]);
    return views.map((view) => {
      const sources = sourcesForCategory(view.id);
      const sent30 = sources.reduce(
        (acc, source) => {
          const row = sent.get(source);
          return row
            ? { people: acc.people + row.people, read: acc.read + row.read }
            : acc;
        },
        { people: 0, read: 0 },
      );
      return {
        ...view,
        legacy: view.id in LEGACY_CATEGORY_TARGETS,
        legacy_target: LEGACY_CATEGORY_TARGETS[view.id] ?? null,
        sources,
        reach: reachFor(view, counts, view.id),
        sent_30d: sent30,
        last_change: changes.get(view.id) ?? null,
      };
    });
  }

  /** People who would gain (+) or stop (−) receiving after a switch change. */
  async impact(
    category: string,
    field: 'mobileEnabled' | 'defaultEnabled',
    value: boolean,
  ): Promise<{ current_reach: number; next_reach: number; delta: number }> {
    if (!(NOTIFICATION_CATEGORIES as readonly string[]).includes(category)) {
      throw new AppBadRequestException(ErrorCode.NOTIF_INVALID_CATEGORY);
    }
    const key = category as NotificationCategory;
    const [settings, counts] = await Promise.all([
      this.getSettingsMap(),
      this.reachCounts(),
    ]);
    const current = settings[key];
    const next = { ...current, [field]: value };
    const currentReach = reachFor(current, counts, key);
    const nextReach = reachFor(next, counts, key);
    return {
      current_reach: currentReach,
      next_reach: nextReach,
      delta: nextReach - currentReach,
    };
  }

  /** Audited changes of a category switch, newest first. */
  async categoryHistory(
    category: string,
    limit: number,
  ): Promise<CategoryHistoryEntry[]> {
    if (!(NOTIFICATION_CATEGORIES as readonly string[]).includes(category)) {
      throw new AppBadRequestException(ErrorCode.NOTIF_INVALID_CATEGORY);
    }
    const rows = await this.prisma.audit_logs.findMany({
      where: {
        entity_type: NOTIFICATION_CATEGORY_AUDIT_ENTITY,
        entity_id: category,
      },
      orderBy: { created_at: 'desc' },
      take: limit,
      select: { created_at: true, actor_user_id: true, changes: true },
    });
    const names = await this.userNames(
      rows.map((row) => row.actor_user_id).filter(isString),
    );
    return rows.map((row) => {
      const changes = (row.changes ?? {}) as {
        before?: unknown;
        after?: unknown;
        affected_people?: unknown;
      };
      return {
        at: row.created_at.toISOString(),
        by: row.actor_user_id
          ? {
              user_id: row.actor_user_id,
              name: names.get(row.actor_user_id) ?? '',
            }
          : null,
        before: changes.before ?? null,
        after: changes.after ?? null,
        affected_people:
          typeof changes.affected_people === 'number'
            ? changes.affected_people
            : null,
      };
    });
  }

  /** Automatic deliveries per source in the last 30 days (system-wide). */
  private async sentLast30Days(): Promise<
    Map<string, { people: number; read: number }>
  > {
    const sources = Object.keys(NOTIFICATION_SOURCE_MAP);
    const rows = await this.prisma.$queryRaw<
      Array<{ source: string; people: number; read: number }>
    >(Prisma.sql`
      SELECT l.source,
             COUNT(*)::int AS people,
             COUNT(d.read_at)::int AS read
      FROM notification_logs l
      JOIN notification_deliveries d ON d.log_id = l.log_id
      WHERE l.created_at >= NOW() - INTERVAL '30 days'
        AND l.source = ANY(${sources}::text[])
      GROUP BY l.source
    `);
    return new Map(
      rows.map((row) => [
        row.source,
        { people: Number(row.people), read: Number(row.read) },
      ]),
    );
  }

  private async lastChanges(): Promise<
    Map<string, NonNullable<CategoryRow['last_change']>>
  > {
    const rows = await this.prisma.$queryRaw<
      Array<{
        entity_id: string;
        created_at: Date;
        actor_user_id: string | null;
      }>
    >(Prisma.sql`
      SELECT DISTINCT ON (entity_id) entity_id, created_at, actor_user_id
      FROM audit_logs
      WHERE entity_type = ${NOTIFICATION_CATEGORY_AUDIT_ENTITY}
      ORDER BY entity_id, created_at DESC
    `);
    const names = await this.userNames(
      rows.map((row) => row.actor_user_id).filter(isString),
    );
    return new Map(
      rows.map((row) => [
        row.entity_id,
        {
          at: new Date(row.created_at).toISOString(),
          by: row.actor_user_id
            ? {
                user_id: row.actor_user_id,
                name: names.get(row.actor_user_id) ?? '',
              }
            : null,
        },
      ]),
    );
  }

  private async userNames(ids: string[]): Promise<Map<string, string>> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return new Map();
    const users = await this.prisma.users.findMany({
      where: { user_id: { in: unique } },
      select: { user_id: true, name: true, paternal_last_name: true },
    });
    return new Map(
      users.map((user) => [
        user.user_id,
        [user.name, user.paternal_last_name]
          .map((part) => part?.trim())
          .filter(Boolean)
          .join(' '),
      ]),
    );
  }

  async isMobileEnabled(category: string): Promise<boolean> {
    const settings = await this.getSettingsMap();
    if (!(NOTIFICATION_CATEGORIES as readonly string[]).includes(category)) {
      return true;
    }
    return settings[category as NotificationCategory].mobileEnabled;
  }

  async getDefaultEnabled(category: string): Promise<boolean> {
    const settings = await this.getSettingsMap();
    if (!(NOTIFICATION_CATEGORIES as readonly string[]).includes(category)) {
      return true;
    }
    return settings[category as NotificationCategory].defaultEnabled;
  }
}

function isString(value: string | null): value is string {
  return typeof value === 'string';
}
