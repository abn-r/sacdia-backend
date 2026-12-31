/**
 * Derives the client-facing shape of a per-user history entry from a stored
 * audit row whose subject (`target_user_id`) is that user. Only a whitelisted,
 * derived `details` object leaves this module: `changes`, `request_context`
 * and the scopes are never exposed raw.
 */
export type UserHistoryDetailValue = string | number | boolean | null;
export type UserHistoryDetails = Record<string, UserHistoryDetailValue>;

export interface UserHistoryRowInput {
  entity_type: string;
  action: string;
  changes: unknown;
  target_scope: unknown;
}

export interface UserHistoryDerived {
  /** Stable event code the client translates (raw action when unknown). */
  kind: string;
  details: UserHistoryDetails;
  /** Set for global-role events; the service hydrates the role name. */
  role_id: string | null;
}

/** Actions that are reads or no-ops, never shown in a history. */
export const USER_HISTORY_HIDDEN_ACTIONS: readonly string[] = [
  'read',
  'summary_viewed',
  'RBAC_GLOBAL_ROLE_ASSIGNMENT_NOOP',
  'RBAC_GLOBAL_ROLE_REVOCATION_NOOP',
];

/** `users` columns whose NAME (never value) may be listed in `details.fields`. */
const USER_FIELD_WHITELIST = [
  'active',
  'access_app',
  'access_panel',
  'approval_status',
] as const;
const APPROVAL_STATUSES = new Set(['pending', 'approved', 'rejected']);
const ROLE_KINDS = new Set([
  'RBAC_GLOBAL_ROLE_ASSIGNED',
  'RBAC_GLOBAL_ROLE_REVOKED',
]);

function asObject(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asInt(value: unknown): number | null {
  if (typeof value === 'number' && Number.isInteger(value)) return value;
  if (typeof value === 'string' && /^\d+$/.test(value)) return Number(value);
  return null;
}

export function deriveUserHistory(
  row: UserHistoryRowInput,
): UserHistoryDerived {
  const changes = asObject(row.changes);
  const targetScope = asObject(row.target_scope);
  const details: UserHistoryDetails = {};
  let role_id: string | null = null;

  if (row.entity_type === 'users_roles' && ROLE_KINDS.has(row.action)) {
    role_id =
      typeof targetScope?.role_id === 'string' ? targetScope.role_id : null;
  } else if (row.entity_type === 'user' && row.action === 'USER_UPDATED') {
    const raw = Array.isArray(changes?.fields) ? changes.fields : [];
    const fields = USER_FIELD_WHITELIST.filter((f) => raw.includes(f));
    details.fields = fields.length > 0 ? fields.join(',') : null;
    details.active =
      typeof changes?.active === 'boolean' ? changes.active : null;
    const approval = changes?.approval_status;
    details.approval_status =
      typeof approval === 'string' && APPROVAL_STATUSES.has(approval)
        ? approval
        : null;
  } else if (
    row.entity_type === 'user' &&
    row.action === 'USER_SESSIONS_REVOKED_ALL'
  ) {
    details.count = asInt(changes?.count);
  }

  return { kind: row.action, details, role_id };
}
