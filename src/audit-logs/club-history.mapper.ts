/**
 * Derives the client-facing shape of a club history entry from a stored
 * audit row. Only a whitelisted, derived `details` object leaves this module:
 * `changes`, `request_context` and the scopes are never exposed raw.
 */
export type ClubHistoryDetailValue = string | number | boolean | null;
export type ClubHistoryDetails = Record<string, ClubHistoryDetailValue>;

export interface ClubHistoryRowInput {
  entity_type: string;
  entity_id: string;
  action: string;
  changes: unknown;
  target_scope: unknown;
  actor_scope: unknown;
}

export interface ClubHistoryDerived {
  section_id: number | null;
  kind: string;
  details: ClubHistoryDetails;
  /** Set for events about a person; the service hydrates the display name. */
  needs_target_name: boolean;
}

const ROLE_KINDS = new Set([
  'CLUB_ROLE_ASSIGNED',
  'CLUB_ROLE_UPDATED',
  'CLUB_ROLE_REVOKED',
  'DIRECTOR_SUCCEEDED',
]);
const DIRECTOR_PLAN_KINDS = new Set([
  'DIRECTOR_SUCCESSION_SCHEDULED',
  'DIRECTOR_SUCCESSION_REPLACED',
  'DIRECTOR_SUCCESSION_CANCELLED',
]);
/** Club columns whose change names (never values) may be listed. */
const CLUB_FIELD_WHITELIST = [
  'name',
  'address',
  'description',
  'local_field_id',
  'districlub_type_id',
  'church_id',
] as const;
const SECTION_FIELDS = new Set(['fee', 'souls_target']);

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

function asScalar(value: unknown): ClubHistoryDetailValue {
  return typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean'
    ? value
    : null;
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

export function deriveClubHistory(
  row: ClubHistoryRowInput,
): ClubHistoryDerived {
  const changes = asObject(row.changes);
  const before = asObject(changes?.before);
  const after = asObject(changes?.after);
  const targetScope = asObject(row.target_scope);
  const actorScope = asObject(row.actor_scope);

  const isSectionEntity = row.entity_type === 'club_section';
  const section_id =
    asInt(targetScope?.club_section_id) ??
    asInt(actorScope?.club_section_id) ??
    asInt(changes?.club_section_id) ??
    (isSectionEntity ? asInt(row.entity_id) : null);

  const details: ClubHistoryDetails = {};
  let kind = row.action;
  let needs_target_name = false;

  if (ROLE_KINDS.has(row.action)) {
    needs_target_name = true;
    details.role_name =
      asString(after?.role_name) ?? asString(before?.role_name);
  } else if (DIRECTOR_PLAN_KINDS.has(row.action)) {
    needs_target_name = true;
    details.role_name = 'director';
  } else if (row.entity_type === 'club' && row.action === 'CREATED') {
    kind = 'CLUB_CREATED';
  } else if (row.entity_type === 'club' && row.action === 'DELETED') {
    kind = 'CLUB_DEACTIVATED';
  } else if (row.entity_type === 'club' && row.action === 'UPDATED') {
    const active = asObject(changes?.active);
    const fields = CLUB_FIELD_WHITELIST.filter((f) => f in (changes ?? {}));
    if (active && typeof active.to === 'boolean' && fields.length === 0) {
      kind = active.to ? 'CLUB_REACTIVATED' : 'CLUB_DEACTIVATED';
    } else {
      kind = 'CLUB_UPDATED';
      details.fields = fields.length > 0 ? fields.join(',') : null;
    }
  } else if (isSectionEntity && row.action === 'CREATED') {
    kind = 'SECTION_CREATED';
  } else if (row.action === 'SECTION_UPDATED') {
    const field = asString(changes?.field);
    details.field = field !== null && SECTION_FIELDS.has(field) ? field : null;
    details.from = asScalar(changes?.from);
    details.to = asScalar(changes?.to);
  }

  return { section_id, kind, details, needs_target_name };
}
