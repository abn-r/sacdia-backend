/**
 * Typed catalog of the `system_config` keys the backend reads.
 *
 * One entry per key that code or a cron job consumes. The catalog drives
 * the validation of `PATCH /system-config/:key` and the `meta` the panel gets
 * on every row of `GET /system-config`. A key that is not here cannot be
 * edited (a typo in the panel must never become a silent no-op).
 *
 * Ranges come from how each reader uses the value; where the reader gives no
 * bound, the bound here is a deliberate product-sane limit (see `bounds` note
 * on the entry).
 */
export type SystemConfigType =
  'boolean' | 'integer' | 'enum' | 'field_list' | 'json' | 'string';

export type SystemConfigTopic =
  | 'investiture'
  | 'reports'
  | 'ranking'
  | 'membership'
  | 'finance'
  | 'notifications';

export type SystemConfigReader = 'cron' | 'panel' | 'app';

export interface SystemConfigCatalogEntry {
  type: SystemConfigType;
  min?: number;
  max?: number;
  unit?: 'days' | 'minutes' | 'percent' | 'points' | 'activities' | 'people';
  options?: string[];
  topic: SystemConfigTopic;
  impact: 'high' | 'normal';
  readers: SystemConfigReader[];
  /** No process reads the value today. */
  unread?: true;
  /** Edited in another screen; PATCH /system-config refuses it. */
  ownedBy?: 'notifications';
}

export const SYSTEM_CONFIG_CATALOG: Readonly<
  Record<string, SystemConfigCatalogEntry>
> = {
  'investiture.min_approval_percentage': {
    type: 'integer',
    min: 0,
    max: 100,
    unit: 'percent',
    topic: 'investiture',
    impact: 'high',
    readers: ['panel', 'app'],
  },
  'reports.auto_generate_day': {
    type: 'integer',
    min: 1,
    max: 28,
    topic: 'reports',
    impact: 'high',
    readers: ['cron', 'panel', 'app'],
  },
  'reports.auto_generate_enabled': {
    type: 'boolean',
    topic: 'reports',
    impact: 'high',
    readers: ['cron'],
  },
  'reports.quarterly_auto_generate_enabled': {
    type: 'boolean',
    topic: 'reports',
    impact: 'high',
    readers: ['cron'],
  },
  'reports.annual_auto_generate_enabled': {
    type: 'boolean',
    topic: 'reports',
    impact: 'high',
    readers: ['cron'],
  },
  'reports.periodic_freeze_grace_days': {
    type: 'integer',
    min: 0,
    max: 90,
    unit: 'days',
    topic: 'reports',
    impact: 'high',
    readers: ['cron', 'panel'],
  },
  'reports.reminders_enabled': {
    type: 'boolean',
    topic: 'reports',
    impact: 'normal',
    readers: ['cron'],
  },
  'ranking.recalculation_enabled': {
    type: 'boolean',
    topic: 'ranking',
    impact: 'high',
    readers: ['cron', 'panel'],
  },
  'ranking.activities_registered_target': {
    type: 'integer',
    min: 1,
    max: 365,
    unit: 'activities',
    topic: 'ranking',
    impact: 'normal',
    readers: ['cron', 'panel'],
  },
  'member_ranking.recalculation_enabled': {
    type: 'boolean',
    topic: 'ranking',
    impact: 'high',
    readers: ['cron', 'panel'],
  },
  'member_ranking.member_visibility': {
    type: 'enum',
    options: ['self_only', 'self_and_top_n', 'hidden'],
    topic: 'ranking',
    impact: 'high',
    readers: ['app'],
  },
  'member_ranking.top_n': {
    type: 'integer',
    min: 1,
    max: 50,
    unit: 'people',
    topic: 'ranking',
    impact: 'normal',
    readers: ['app'],
  },
  'scoring.category_max_points_cap': {
    type: 'integer',
    min: 1,
    max: 100,
    unit: 'points',
    topic: 'ranking',
    impact: 'normal',
    readers: ['panel'],
  },
  'membership.pending_timeout_days': {
    type: 'integer',
    min: 1,
    max: 90,
    unit: 'days',
    topic: 'membership',
    impact: 'high',
    readers: ['cron', 'panel', 'app'],
  },
  field_payment_orders_v1: {
    type: 'field_list',
    topic: 'finance',
    impact: 'high',
    readers: ['panel', 'app'],
  },
  'field_payment_orders.expiry_days': {
    type: 'integer',
    min: 1,
    max: 90,
    unit: 'days',
    topic: 'finance',
    impact: 'normal',
    readers: ['cron', 'panel'],
  },
  'camporee_orders.expiry_days': {
    type: 'integer',
    min: 1,
    max: 90,
    unit: 'days',
    topic: 'finance',
    impact: 'normal',
    readers: ['cron', 'panel'],
  },
  activity_reminder_minutes_before: {
    type: 'integer',
    min: 0,
    max: 1440,
    unit: 'minutes',
    topic: 'notifications',
    impact: 'normal',
    readers: ['cron'],
  },
  'notifications.category_settings': {
    type: 'json',
    topic: 'notifications',
    impact: 'high',
    readers: ['cron', 'app'],
    ownedBy: 'notifications',
  },
};

export function getSystemConfigEntry(
  key: string,
): SystemConfigCatalogEntry | null {
  return Object.prototype.hasOwnProperty.call(SYSTEM_CONFIG_CATALOG, key)
    ? SYSTEM_CONFIG_CATALOG[key]
    : null;
}
