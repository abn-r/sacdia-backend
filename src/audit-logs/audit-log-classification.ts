/**
 * Derived concepts of the admin audit viewer (kind, category, client) and the
 * login-identifier mask. Pure functions: the viewer computes them on read, the
 * database never stores them. Rows are never rewritten (audit_logs is
 * append-only).
 */
import { isDeepStrictEqual } from 'node:util';

export const AUDIT_KINDS = ['changes', 'failed', 'sessions'] as const;
export type AuditKind = (typeof AUDIT_KINDS)[number];

export const AUDIT_CATEGORIES = [
  'access',
  'permissions',
  'people',
  'family',
  'clubs',
  'activities',
  'certificates',
  'finance',
  'system',
  'other',
] as const;
export type AuditCategory = (typeof AUDIT_CATEGORIES)[number];

export const AUDIT_CLIENTS = ['panel', 'app', 'system', 'other'] as const;
/** `null` = unknown (a person acted but no User-Agent was stored). */
export type AuditClient = (typeof AUDIT_CLIENTS)[number] | null;

/** entity_type values whose rows are session events, whatever the result. */
export const SESSION_ENTITY_TYPES: readonly string[] = [
  'auth',
  'supervised_login',
];

/** Actions the login attribution writes (entity_type 'auth'). */
export const AUTH_ACTION_LOGIN = 'LOGIN';
export const AUTH_ACTION_LOGIN_FAILED = 'LOGIN_FAILED';
export const AUTH_ACTION_LOGOUT = 'LOGOUT';

/**
 * Theme of every entity_type the system writes. Keys are the exact stored
 * values (case sensitive: the SQL filter uses them verbatim). Two sources:
 * explicit domain events (recordEvent / CriticalAuditWriter / @Audit options)
 * and the HTTP interceptor, whose entity_type is the first route segment.
 * Anything missing falls into `other`.
 */
const CATEGORY_BY_ENTITY_TYPE: Readonly<Record<string, AuditCategory>> = {
  // Sesiones
  auth: 'access',
  supervised_login: 'access',

  // Roles y permisos
  role_permissions: 'permissions',
  roles: 'permissions',
  users_permissions: 'permissions',
  users_roles: 'permissions',
  role_assignment: 'permissions',
  role_requirements: 'permissions',
  'club-roles': 'permissions',

  // Personas y cargos
  users: 'people',
  user: 'people',
  club_members: 'people',
  club_enrollments: 'people',
  'club-enrollments': 'people',
  club_role_assignment: 'people',
  'class-counselor-assignments': 'people',
  membership_request: 'people',
  requests: 'people',
  annual_membership: 'people',
  investiture: 'people',
  'investiture-requests': 'people',
  'investiture-pastor-quota': 'people',
  director_succession_plan: 'people',
  'instructor-candidates': 'people',
  supervision: 'people',

  // Familia y menores
  guardianships: 'family',
  guardianship: 'family',
  guardianship_consent_evidence: 'family',
  dependent: 'family',
  dependent_profile: 'family',
  linked_device: 'family',

  // Clubes (incluye la estructura territorial que los agrupa)
  clubs: 'clubs',
  club: 'clubs',
  'club-sections': 'clubs',
  club_section: 'clubs',
  unions: 'clubs',
  divisions: 'clubs',
  districts: 'clubs',
  'local-fields': 'clubs',
  coordination: 'clubs',

  // Actividades y camporees (incluye progreso anual y reportes mensuales)
  activities: 'activities',
  camporees: 'activities',
  'local-camporees': 'activities',
  'union-camporees': 'activities',
  'camporee-events': 'activities',
  'camporee-event-templates': 'activities',
  'camporee-judges': 'activities',
  'camporee-staff': 'activities',
  'camporee-venues': 'activities',
  'camporee-event-judge-assignments': 'activities',
  'activity-series': 'activities',
  reports: 'activities',
  'annual-folders': 'activities',
  'annual-rankings': 'activities',
  'annual-ranking-configs': 'activities',
  'ranking-weights': 'activities',
  'member-ranking-weights': 'activities',
  'ranking-tiers': 'activities',
  'member-rankings': 'activities',
  'section-rankings': 'activities',
  'award-categories': 'activities',
  'monthly-reports': 'activities',
  monthly_report: 'activities',
  achievements: 'activities',

  // Certificados y constancias (incluye avance de clases y especialidades)
  certifications: 'certificates',
  'certificate-bulk-imports': 'certificates',
  'certificate-import-institutional-requests': 'certificates',
  service_credentials: 'certificates',
  'service-credentials': 'certificates',
  USER_HONOR: 'certificates',
  ENROLLMENT: 'certificates',
  enrollments: 'certificates',
  honor: 'certificates',
  honors: 'certificates',
  class: 'certificates',
  classes: 'certificates',
  'evidence-review': 'certificates',
  validation: 'certificates',

  // Finanzas y materiales
  finances: 'finance',
  'payment-orders': 'finance',
  'payment-obligations': 'finance',
  insurance: 'finance',
  materials: 'finance',
  inventory: 'finance',
  'camporee-orders': 'finance',
  'camporee-order-products': 'finance',
  'camporee-order-product-options': 'finance',
  'camporee-supply-payments': 'finance',

  // Sistema (`admin` is NOT here: see ADMIN_ENTITY_TYPES / categoryOfRow)
  'system-config': 'system',
  system_config: 'system',
  cron_job: 'system',
  notifications: 'system',
  'fcm-tokens': 'system',
  qr: 'system',
  notification_category_settings: 'system',
  support: 'system',
  resources: 'system',
  'resource-categories': 'system',
  ecclesiastical_year: 'system',
  'year-end': 'system',
  catalogs: 'system',
  legal: 'system',
};

/**
 * HTTP rows of the /admin/* controllers carry entity_type `admin` (first route
 * segment), or `[REDACTED]` when the first segment looked like a token. Their
 * theme comes from the route segment after `/admin/`.
 */
export const ADMIN_ENTITY_TYPES: readonly string[] = ['admin', '[REDACTED]'];

/** Theme of each `/admin/<segment>` route (controller prefixes of src/admin and friends). */
const CATEGORY_BY_ADMIN_SEGMENT: Readonly<Record<string, AuditCategory>> = {
  // Roles y permisos
  rbac: 'permissions',
  'role-requirements': 'permissions',

  // Personas y cargos
  users: 'people',
  investiture: 'people',
  medicines: 'people',
  diseases: 'people',
  allergies: 'people',

  // Familia y menores
  'relationship-types': 'family',

  // Clubes y estructura territorial
  coordination: 'clubs',
  unions: 'clubs',
  divisions: 'clubs',
  districts: 'clubs',
  'local-fields': 'clubs',
  churches: 'clubs',
  countries: 'clubs',
  'club-types': 'clubs',
  'club-ideals': 'clubs',

  // Actividades, logros y reportes
  achievements: 'activities',
  'activity-types': 'activities',
  'camporee-event-types': 'activities',
  'quarterly-reports': 'activities',
  'annual-reports': 'activities',

  // Certificados, clases y especialidades
  certifications: 'certificates',
  'certificate-bulk-imports': 'certificates',
  'certificate-import-institutional-requests': 'certificates',
  'honor-instructor-proposals': 'certificates',
  honors: 'certificates',
  'honors-catalog': 'certificates',
  'master-honors': 'certificates',
  'honor-categories': 'certificates',
  classes: 'certificates',
  'class-sections': 'certificates',
  'class-modules': 'certificates',

  // Finanzas y materiales
  'finance-categories': 'finance',
  'inventory-categories': 'finance',

  // Sistema
  analytics: 'system',
  support: 'system',
  notifications: 'system',
  catalogs: 'system',
  'audit-logs': 'system',
  'cron-alerts': 'system',
  'cron-jobs': 'system',
  'ecclesiastical-years': 'system',
};

/** Route segment right after `/admin/` in a stored summary (`METHOD /api/v1/admin/x/...`). */
export function adminSegmentOfSummary(summary: string | null): string | null {
  if (!summary) return null;
  const match = /\/admin\/([^/\s?]+)/.exec(summary);
  return match ? match[1] : null;
}

/** Known `/admin/<segment>` route segments of a category (never `other`). */
export function adminSegmentsOfCategory(category: AuditCategory): string[] {
  return Object.entries(CATEGORY_BY_ADMIN_SEGMENT)
    .filter(([, value]) => value === category)
    .map(([segment]) => segment);
}

/** Every classified `/admin/<segment>`: an admin row outside them is `other`. */
export function allClassifiedAdminSegments(): string[] {
  return Object.keys(CATEGORY_BY_ADMIN_SEGMENT);
}

export function isAdminEntityType(entityType: string): boolean {
  return ADMIN_ENTITY_TYPES.includes(entityType);
}

export function categoryOfEntityType(entityType: string): AuditCategory {
  return CATEGORY_BY_ENTITY_TYPE[entityType] ?? 'other';
}

/**
 * Category of a stored row. entity_type `admin` / `[REDACTED]` are classified
 * by the segment after `/admin/` in the summary (an HTTP row's summary is
 * `METHOD path`); unknown or redacted segment -> `other`. The list filter
 * (entityTypes/segments in buildAdminWhere) mirrors this exactly.
 */
export function deriveCategory(row: {
  entity_type: string;
  summary: string | null;
}): AuditCategory {
  if (isAdminEntityType(row.entity_type)) {
    const segment = adminSegmentOfSummary(row.summary);
    return (segment && CATEGORY_BY_ADMIN_SEGMENT[segment]) || 'other';
  }
  return categoryOfEntityType(row.entity_type);
}

/** Known entity_type values of a category (never `other`). */
export function entityTypesOfCategory(category: AuditCategory): string[] {
  return Object.entries(CATEGORY_BY_ENTITY_TYPE)
    .filter(([, value]) => value === category)
    .map(([entityType]) => entityType);
}

/** Every classified entity_type: `other` is "none of these". */
export function allClassifiedEntityTypes(): string[] {
  return Object.keys(CATEGORY_BY_ENTITY_TYPE);
}

export function isSessionEntityType(entityType: string): boolean {
  return SESSION_ENTITY_TYPES.includes(entityType);
}

export function deriveKind(row: {
  entity_type: string;
  result: string;
}): AuditKind {
  if (isSessionEntityType(row.entity_type)) return 'sessions';
  return row.result === 'succeeded' ? 'changes' : 'failed';
}

/** User-Agent prefixes of the SACDIA Flutter app (see ClientUserAgentInterceptor). */
const APP_USER_AGENT_PREFIXES = ['SACDIA/', 'Dart/', 'sacdia-app'];
/**
 * Panel: the Next.js server actions call the API with Node's fetch, whose
 * default User-Agent is exactly `node`; the browser-side axios client sends the
 * browser's `Mozilla/...`. `SACDIAAdmin/` is reserved for an explicit tag.
 */
const PANEL_USER_AGENT_PREFIXES = ['Mozilla/', 'SACDIAAdmin/'];

export function deriveClient(row: {
  actor_kind: string;
  actor_user_id?: string | null;
  source: string;
  request_context: Record<string, unknown> | null;
}): AuditClient {
  if (row.actor_kind === 'system') return 'system';
  const rawUserAgent = row.request_context?.user_agent;
  const userAgent = typeof rawUserAgent === 'string' ? rawUserAgent : '';
  if (APP_USER_AGENT_PREFIXES.some((p) => userAgent.startsWith(p))) {
    return 'app';
  }
  if (
    userAgent === 'node' ||
    PANEL_USER_AGENT_PREFIXES.some((p) => userAgent.startsWith(p))
  ) {
    return 'panel';
  }
  const hasActor = Boolean(row.actor_user_id);
  // `system` only for the system actor or a service row nobody acted on.
  if (!hasActor && row.source === 'service') return 'system';
  // A person acted but no User-Agent was stored: unknown, not "system".
  if (hasActor && !userAgent) return null;
  return 'other';
}

/**
 * Number of DATA points a `changes` payload says changed (same normalization
 * as the panel): before/after objects -> keys whose value differs (union of
 * keys); added/removed -> added.length + removed.length (before/after arrays
 * ignored); from_X/to_X -> one per pair, plus the remaining flat keys; flat ->
 * number of keys. `temporal` and metadata (via, method) beside before/after
 * do not count.
 */
export function countChanges(changes: unknown): number {
  if (!isPlainObject(changes)) return 0;

  const hasAdded = Array.isArray(changes.added);
  const hasRemoved = Array.isArray(changes.removed);
  if (hasAdded || hasRemoved) {
    return (
      (hasAdded ? (changes.added as unknown[]).length : 0) +
      (hasRemoved ? (changes.removed as unknown[]).length : 0)
    );
  }

  if ('before' in changes || 'after' in changes) {
    const { before, after } = changes;
    if (Array.isArray(before) || Array.isArray(after)) {
      const b = Array.isArray(before) ? before : [];
      const a = Array.isArray(after) ? after : [];
      return (
        b.filter((v) => !a.some((w) => isDeepStrictEqual(v, w))).length +
        a.filter((v) => !b.some((w) => isDeepStrictEqual(v, w))).length
      );
    }
    const b = isPlainObject(before) ? before : {};
    const a = isPlainObject(after) ? after : {};
    const union = new Set([...Object.keys(b), ...Object.keys(a)]);
    return [...union].filter((key) => !sameValue(b[key], a[key])).length;
  }

  const keys = Object.keys(changes);
  let count = 0;
  for (const key of keys) {
    if (key.startsWith('from_') && keys.includes(`to_${key.slice(5)}`)) {
      // One data point per from/to pair; empty -> empty is no change.
      if (!sameValue(changes[key], changes[`to_${key.slice(5)}`])) count += 1;
    } else if (key.startsWith('to_') && keys.includes(`from_${key.slice(3)}`)) {
      continue;
    } else {
      count += 1;
    }
  }
  return count;
}

/** Missing, null, '' and [] are all "empty"; empty -> empty is not a change. */
function isEmptyValue(value: unknown): boolean {
  return (
    value === undefined ||
    value === null ||
    value === '' ||
    (Array.isArray(value) && value.length === 0)
  );
}

function sameValue(before: unknown, after: unknown): boolean {
  if (isEmptyValue(before) && isEmptyValue(after)) return true;
  return isDeepStrictEqual(before, after);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const MASK_DOTS = '•••';

/**
 * Masks a login identifier before it is stored: the first 4 characters of the
 * local part (just the first when it has 4 or fewer) plus three dots, and the
 * whole domain. `tomas.aguilar@correo.org` -> `toma•••@correo.org`. A login
 * handle (no '@') is masked as a local part with no domain.
 */
export function maskLoginIdentifier(identifier: string): string {
  const trimmed = identifier.trim();
  const at = trimmed.lastIndexOf('@');
  const local = at >= 0 ? trimmed.slice(0, at) : trimmed;
  const domain = at >= 0 ? trimmed.slice(at) : '';
  const chars = Array.from(local);
  const visible = chars.length <= 4 ? chars.slice(0, 1) : chars.slice(0, 4);
  return `${visible.join('')}${MASK_DOTS}${domain}`.slice(0, 100);
}
