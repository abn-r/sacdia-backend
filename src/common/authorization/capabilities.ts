import type { ResolvedAuthorizationProfile } from '../services/authorization-context.service';
import { ActorScope } from './actor-scope';
import {
  resolveActorTerritoryScope,
  type ActorTerritoryScope,
} from './actor-territory-scope';
import {
  CAPABILITY_KEYS,
  type CapabilityKey,
} from './generated/capability-keys';
import type { ClubRoleName, GlobalRoleName } from './generated/role-names';
import {
  ADMIN_SCOPE_ROLES,
  CAMPOREE_TERRITORY_WRITE_ROLES,
  COORDINATOR_ROLES,
  DIVISION_ROLES,
  FIELD_ADMIN_ROLES,
  LOCAL_FIELD_ROLES,
  ROLES_REQUIRING_LOCAL_FIELD,
  SECTION_TREASURY_ROLES,
  UNION_ROLES,
} from './role-sets';
import { SECTION_ACCESS_RULES } from './section-access-rules';
import { canViewPeriodicReports } from './periodic-reports-access';
import { ClubRole, GlobalRole } from './roles';
import { resolveAllowedTargetRoles } from './user-role-tiers';

export type { CapabilityKey };

/**
 * What the actor can attempt, published in `GET /auth/me` as
 * `data.authorization.{capabilities,territory,assignable_global_roles,local_field_required_roles}` so the
 * admin panel and the app stop replicating role rules.
 *
 * Semantics of a capability: "the actor may ATTEMPT it on at least one
 * target". The services stay the authority and answer 403 when the concrete
 * target does not match (territory, club, window, state). Territory-based
 * keys are false for the `open` and `unconfigured` levels.
 *
 * Everything here is pure (no injection, no I/O): it reads an already
 * resolved profile and is computed PER REQUEST in `AuthService.getProfile`
 * after `stripClubContext`, so nothing enters the authorization cache and
 * `ResolvedAuthorizationProfile` keeps its shape.
 *
 * Adding a key: add its predicate to `CAPABILITY_DEFINITIONS`, run
 * `pnpm authz:generate` (which rewrites `generated/capability-keys.ts` for the
 * three repos from these keys) and extend `capabilities.spec.ts`.
 */

export type TerritoryLevel = ActorTerritoryScope['level'];

export type ActorTerritory = {
  level: TerritoryLevel;
  /**
   * Canonical (Spanish) name of the unit at `level`: division, union or local
   * field. Null for `all` / `open` / `unconfigured` or when the loaded scope
   * node carries no name.
   */
  name: string | null;
  division_id: number | null;
  union_id: number | null;
  local_field_id: number | null;
};

/** Everything the predicates read, derived once per profile. */
export type CapabilityContext = {
  /** Global roles (lower-cased) of the actor. */
  actor: ActorScope;
  territory: ActorTerritory;
  /**
   * Role of the active club grant (`effective.scope.club.role_name`), only
   * when that grant is `operational`; undefined otherwise (also after
   * `stripClubContext`).
   */
  activeClubRole: ClubRoleName | string | undefined;
  /**
   * Local field of the active club grant (`scope.local_field.id`), only when
   * that grant is `operational` and the id is numeric; null otherwise.
   */
  activeClubLocalFieldId: number | null;
  /** At least one `operational` club grant, active or not. */
  hasOperationalClubGrant: boolean;
  /** `profile.local_field_id` (the person's own field). */
  profileLocalFieldId: number | null;
  assignableGlobalRoles: string[];
  /** See `canViewPeriodicReports`: reports:read and not coordinator-only. */
  canViewPeriodicReports: boolean;
  /**
   * Effective permission keys (global roles, direct grants and the active
   * operational club grant). Only for capabilities that mirror a route that
   * needs a permission on top of the territory.
   */
  permissions: ReadonlySet<string>;
};

export type CapabilityPredicate = (ctx: CapabilityContext) => boolean;

const byString = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

const LEVELS_WITH_TERRITORY: readonly TerritoryLevel[] = [
  'all',
  'division',
  'union',
  'local_field',
];

const SUPER_ADMIN_ONLY: readonly GlobalRoleName[] = [GlobalRole.SUPER_ADMIN];
const PLATFORM_ADMINS: readonly GlobalRoleName[] = [
  GlobalRole.SUPER_ADMIN,
  GlobalRole.ADMIN,
];
const PLATFORM_ADMINS_AND_LOCAL_FIELD: readonly GlobalRoleName[] = [
  ...PLATFORM_ADMINS,
  ...LOCAL_FIELD_ROLES,
];
const ADMIN_SCOPE_AND_LOCAL_FIELD: readonly GlobalRoleName[] = [
  ...ADMIN_SCOPE_ROLES,
  ...LOCAL_FIELD_ROLES,
];
// assistant-admin manages users like admin (decision 2026-11-05, see
// user-role-tiers.ts); the route already admits it through the admin alias.
const USER_MANAGEMENT_ROLES: readonly GlobalRoleName[] = [
  ...ADMIN_SCOPE_ROLES,
  ...LOCAL_FIELD_ROLES,
  ...UNION_ROLES,
  ...DIVISION_ROLES,
];

const CLUB_OPERATIONAL_STAFF: readonly ClubRoleName[] = [
  ClubRole.DIRECTOR,
  ClubRole.DEPUTY_DIRECTOR,
  ClubRole.SECRETARY,
  ClubRole.TREASURER,
  ClubRole.SECRETARY_TREASURER,
  ClubRole.COUNSELOR,
];
const CLUB_ADMINISTRATIVE_STAFF: readonly ClubRoleName[] = [
  ClubRole.DIRECTOR,
  ClubRole.DEPUTY_DIRECTOR,
  ClubRole.SECRETARY,
  ClubRole.TREASURER,
  ClubRole.SECRETARY_TREASURER,
];
const CLUB_MANAGEMENT_STAFF: readonly ClubRoleName[] = [
  ClubRole.DIRECTOR,
  ClubRole.DEPUTY_DIRECTOR,
  ClubRole.SECRETARY,
  ClubRole.SECRETARY_TREASURER,
];
const CLUB_BOARD: readonly ClubRoleName[] = [
  ClubRole.DIRECTOR,
  ClubRole.SECRETARY,
  ClubRole.SECRETARY_TREASURER,
];
const CLUB_DIRECTION: readonly ClubRoleName[] = [
  ClubRole.DIRECTOR,
  ClubRole.DEPUTY_DIRECTOR,
];

const levelIn =
  (...levels: readonly TerritoryLevel[]): CapabilityPredicate =>
  ({ territory }) =>
    levels.includes(territory.level);

const globalRoleIn =
  (roles: readonly GlobalRoleName[]): CapabilityPredicate =>
  ({ actor }) =>
    actor.hasAnyRole(roles);

const clubRoleIn =
  (roles: readonly ClubRoleName[]): CapabilityPredicate =>
  ({ activeClubRole }) =>
    activeClubRole !== undefined &&
    (roles as readonly string[]).includes(activeClubRole);

const every =
  (...predicates: CapabilityPredicate[]): CapabilityPredicate =>
  (ctx) =>
    predicates.every((predicate) => predicate(ctx));

const hasPermission =
  (permission: string): CapabilityPredicate =>
  ({ permissions }) =>
    permissions.has(permission);

const some =
  (...predicates: CapabilityPredicate[]): CapabilityPredicate =>
  (ctx) =>
    predicates.some((predicate) => predicate(ctx));

// Super-admin reviews everywhere; admin, assistant-admin and the local field
// roles need the local field anchored on their profile.
const localFieldReviewer: CapabilityPredicate = some(
  globalRoleIn([GlobalRole.SUPER_ADMIN]),
  every(
    globalRoleIn([
      GlobalRole.ADMIN,
      GlobalRole.ASSISTANT_ADMIN,
      ...LOCAL_FIELD_ROLES,
    ]),
    ({ profileLocalFieldId }) => profileLocalFieldId !== null,
  ),
);

const localFieldCamporeeReviewer: CapabilityPredicate = every(
  globalRoleIn(PLATFORM_ADMINS_AND_LOCAL_FIELD),
  levelIn('all', 'local_field'),
);

/**
 * Mirrors `resolveOrderActor` (`field-payment-orders/order-actor.ts`): a local
 * field role or an admin reviews with the field of its global scope OR the
 * field of its active club grant; only super-admin reviews everywhere.
 */
const fieldPaymentOrderReviewer: CapabilityPredicate = some(
  globalRoleIn([GlobalRole.SUPER_ADMIN]),
  every(
    globalRoleIn([...LOCAL_FIELD_ROLES, GlobalRole.ADMIN]),
    ({ territory, activeClubLocalFieldId }) =>
      territory.local_field_id !== null || activeClubLocalFieldId !== null,
  ),
);

const sectionAccess = (
  key: keyof typeof SECTION_ACCESS_RULES,
): CapabilityPredicate =>
  some(
    globalRoleIn(SECTION_ACCESS_RULES[key].globalRoles),
    clubRoleIn(SECTION_ACCESS_RULES[key].clubRoles),
  );

const sectionRoleManager: CapabilityPredicate = globalRoleIn(
  PLATFORM_ADMINS_AND_LOCAL_FIELD,
);

/**
 * Mirrors `SectionRoleMutationPolicy.assertCanMutate`: besides the global
 * section-role managers, the operational director of the active club section
 * may assign another user any role but director. The window and the "not
 * yourself / not director" checks stay on the server.
 */
const sectionRoleAssigner: CapabilityPredicate = some(
  sectionRoleManager,
  clubRoleIn([ClubRole.DIRECTOR]),
);

/**
 * Pastor and no other global role. `user` is the base role every self-registered
 * account carries, so it does not count: a pastor promoted from a registered
 * account (`pastor` + `user`) is as pastor-only as one created from the panel.
 * A club presence is a separate question each surface answers on its own
 * (onboarding rule 1, the app's `isPastorWithoutClub`).
 */
const pastorOnly: CapabilityPredicate = ({ actor }) =>
  actor.globalRoles.has(GlobalRole.PASTOR) &&
  [...actor.globalRoles].every(
    (role) => role === GlobalRole.PASTOR || role === GlobalRole.USER,
  );

const coordinationHubView: CapabilityPredicate = globalRoleIn([
  ...ADMIN_SCOPE_ROLES,
  ...COORDINATOR_ROLES,
  ...LOCAL_FIELD_ROLES,
]);

/**
 * Platform admins and every field-level role (Local Field, Union, Division)
 * with a configured territorial tier. False for `open` and `unconfigured`.
 */
const territorialSupervisor: CapabilityPredicate = every(
  globalRoleIn([...PLATFORM_ADMINS, ...FIELD_ADMIN_ROLES]),
  levelIn(...LEVELS_WITH_TERRITORY),
);

/**
 * Union and Division roles, whatever their territory: the persona that gets
 * the supervision surface in the app. Stays true when the territory is
 * `unconfigured` so the account keeps `club_exempt` (never `panel_only`).
 */
const supervisionAppView: CapabilityPredicate = globalRoleIn([
  ...UNION_ROLES,
  ...DIVISION_ROLES,
]);

/**
 * Key → pure predicate. Keys are the capability catalog: the generator emits
 * `generated/capability-keys.ts` (and the admin/app copies) from them, and
 * the `Record<CapabilityKey, …>` type keeps both in sync at compile time.
 */
export const CAPABILITY_DEFINITIONS: Record<
  CapabilityKey,
  CapabilityPredicate
> = {
  'admin_panel.access': ({ actor }) =>
    [...actor.globalRoles].some((role) => role !== GlobalRole.USER),
  'admin_panel.pastor_only': pastorOnly,
  // The app serves a home without a club to these accounts. It drives the
  // club_exempt onboarding mode (see onboarding-mode.ts); extending it to
  // more roles moves them from panel_only to club_exempt and nothing else.
  'app.clubless_surface': some(
    pastorOnly,
    coordinationHubView,
    supervisionAppView,
  ),
  // Mirrors `territorialSupervisor` for the app: the persona is decided by the
  // role alone; every per-function key below still needs a configured tier.
  'analytics.operations_dashboard': some(
    territorialSupervisor,
    globalRoleIn(COORDINATOR_ROLES),
  ),
  // Recognition tiers and component weights are national: one set for every
  // union, so only platform admins change them (the backend routes use the
  // same roles). Union roles configure their own annual budgets instead.
  'annual_progress.configure_national': globalRoleIn(ADMIN_SCOPE_ROLES),
  'annual_progress.view_territory': territorialSupervisor,
  'audit.read_system': globalRoleIn(SUPER_ADMIN_ONLY),
  'camporee_orders.configure_offering': levelIn('all', 'local_field', 'union'),
  'camporee_orders.issue': clubRoleIn(CLUB_ADMINISTRATIVE_STAFF),
  'camporee_orders.review_payment': localFieldCamporeeReviewer,
  'camporee_supplies.configure': every(
    globalRoleIn([...PLATFORM_ADMINS, ...LOCAL_FIELD_ROLES, ...UNION_ROLES]),
    levelIn('all', 'local_field', 'union'),
  ),
  'camporee_supplies.deliver': localFieldCamporeeReviewer,
  'camporee_supplies.plan': clubRoleIn(CLUB_BOARD),
  'camporee_supplies.review_payment': localFieldCamporeeReviewer,
  // Role rule, not territory: admin / assistant-admin / super-admin write every
  // camporee of their territory; union and division roles do not (they read
  // local camporees). Same constant as TerritoryScopeValidator.
  'camporees.manage_territory': globalRoleIn(CAMPOREE_TERRITORY_WRITE_ROLES),
  'catalogs.edit': globalRoleIn(ADMIN_SCOPE_ROLES),
  'catalogs.manage_protected': globalRoleIn(SUPER_ADMIN_ONLY),
  'certificates.review_imports': localFieldReviewer,
  'club.active_director': clubRoleIn([ClubRole.DIRECTOR]),
  // Club board (directiva): director, deputy director, secretary, treasurer
  // and secretary-treasurer. Counselors, instructors and members are out.
  'club.administrative_staff': clubRoleIn(CLUB_ADMINISTRATIVE_STAFF),
  'club.operational_staff': clubRoleIn(CLUB_OPERATIONAL_STAFF),
  'club.staff_mode': ({ activeClubRole }) =>
    activeClubRole !== undefined && activeClubRole !== ClubRole.MEMBER,
  // Platform admins (assistant-admin included), Local Field, Union, Division,
  // coordinators and pastors approve or reject the annual enrollment of the
  // sections in their scope; the service decides which sections.
  'club_enrollments.validate': globalRoleIn([
    ...ADMIN_SCOPE_ROLES,
    ...LOCAL_FIELD_ROLES,
    ...UNION_ROLES,
    ...DIVISION_ROLES,
    ...COORDINATOR_ROLES,
    GlobalRole.PASTOR,
  ]),
  // Annual enrollment ("Inscripción anual"): union and division reach the
  // routes through territory but are out by product rule. Mirrors
  // `SectionAccessGuard` (`SECTION_ACCESS_RULES`); the section is checked there.
  'club_members.annual_continuations': sectionAccess(
    'club_members.annual_continuations',
  ),
  'club_roles.assign_section': sectionRoleAssigner,
  // The October–December window is still enforced by the server.
  'club_roles.designate_director': sectionRoleManager,
  'club_roles.succeed_director': sectionRoleManager,
  'club_sections.create_active': clubRoleIn(CLUB_DIRECTION),
  // Edit, enable or disable a section. Same rule as above (union and division
  // out); the deputy director lacks `club_sections:update` and stays out.
  'club_sections.manage': sectionAccess('club_sections.manage'),
  // Mirrors DELETE /clubs/:clubId and POST .../reactivate: clubs:delete is
  // super-admin and the local field; ClubPolicy keeps the field in its territory.
  'clubs.deactivate': globalRoleIn([
    GlobalRole.SUPER_ADMIN,
    ...LOCAL_FIELD_ROLES,
  ]),
  'clubs.manage_active': clubRoleIn(CLUB_MANAGEMENT_STAFF),
  'clubs.view_territory': territorialSupervisor,
  'coordination.hub_view': coordinationHubView,
  // Writing zones and assignments is the local field's job; union and division
  // only read. Not `levelIn`: `admin` anchors in a union and would get `union`.
  'coordination.manage': globalRoleIn(ADMIN_SCOPE_AND_LOCAL_FIELD),
  'field_payment_orders.review': fieldPaymentOrderReviewer,
  'folders.confirm_union': globalRoleIn(UNION_ROLES),
  // Mirrors the evaluation routes: `annual_folders:evaluate` plus a territory.
  // Division only holds `annual_folders:read`, so it stays out.
  'folders.evaluate': every(
    levelIn(...LEVELS_WITH_TERRITORY),
    hasPermission('annual_folders:evaluate'),
  ),
  // Read-only view of the folders under supervision: same levels as evaluate
  // (division included) and `annual_folders:read` or `annual_folders:evaluate`.
  // Mirrors GET /annual-folders/evaluation/queue; it never allows a write.
  'folders.view': every(
    levelIn(...LEVELS_WITH_TERRITORY),
    some(
      hasPermission('annual_folders:read'),
      hasPermission('annual_folders:evaluate'),
    ),
  ),
  'honors.review_instructor_proposals': localFieldReviewer,
  'institutional_certificates.review': globalRoleIn(SUPER_ADMIN_ONLY),
  // Mirrors the route's @ExactGlobalRoles(super-admin, director-lf, assistant-lf).
  'investiture.assign_district_pastors': globalRoleIn([
    GlobalRole.SUPER_ADMIN,
    ...LOCAL_FIELD_ROLES,
  ]),
  'investiture.authorize_requests': globalRoleIn([
    GlobalRole.SUPER_ADMIN,
    ...LOCAL_FIELD_ROLES,
    GlobalRole.PASTOR,
  ]),
  'investiture.board': clubRoleIn(CLUB_BOARD),
  'investiture.configure_field_window': globalRoleIn(
    ADMIN_SCOPE_AND_LOCAL_FIELD,
  ),
  'investiture.consult_field_window': globalRoleIn([
    ...ADMIN_SCOPE_AND_LOCAL_FIELD,
    ...UNION_ROLES,
    ...DIVISION_ROLES,
  ]),
  // Upload the payment receipt of any materials order of the active section,
  // not only of the caller's own. Same rule as `materialsPayableSectionOf`.
  'materials.pay_section_orders': clubRoleIn(SECTION_TREASURY_ROLES),
  'rbac.manage': globalRoleIn(SUPER_ADMIN_ONLY),
  'rbac.mutate_global_roles': globalRoleIn(SUPER_ADMIN_ONLY),
  'rbac.view_user_roles': globalRoleIn(PLATFORM_ADMINS),
  'requests.review_territory': territorialSupervisor,
  // Recompute a closed quarterly or annual report (support escape hatch).
  // Mirrors @ExactGlobalRoles(super-admin, admin) on the regenerate routes.
  'reports.regenerate_periodic': globalRoleIn(PLATFORM_ADMINS),
  // Platform admins only: División roles are scoped to their own division and
  // read it through `reports.view_territory`.
  // Admin reads the reports of its anchored territory, not all of them.
  'reports.view_all': globalRoleIn([GlobalRole.SUPER_ADMIN]),
  'reports.view_local_field': every(
    globalRoleIn([GlobalRole.ASSISTANT_ADMIN, ...LOCAL_FIELD_ROLES]),
    ({ territory }) => territory.local_field_id !== null,
  ),
  // Quarterly and annual reports: the actor holds reports:read and reaches a
  // territorial scope or a club section of their own. Coordinators (coordinator,
  // zone-coordinator, general-coordinator) with no other role are out, although
  // they keep reports:read for monthly reports and compliance.
  'reports.view_periodic': ({ canViewPeriodicReports }) =>
    canViewPeriodicReports,
  // Quarterly and annual reports inside a club detail: everyone above, plus
  // the pastor, who reads those of the clubs in their districts through the
  // `pastorDistrict` club routes (GET clubs/:clubId/{quarterly,annual}-reports).
  'reports.view_club_periodic': some(
    ({ canViewPeriodicReports }) => canViewPeriodicReports,
    globalRoleIn([GlobalRole.PASTOR]),
  ),
  'reports.view_territory': some(
    every(
      globalRoleIn(UNION_ROLES),
      ({ territory }) => territory.union_id !== null,
    ),
    every(
      globalRoleIn(DIVISION_ROLES),
      ({ territory }) => territory.division_id !== null,
    ),
  ),
  'reports.view_union': every(
    globalRoleIn(UNION_ROLES),
    ({ territory }) => territory.union_id !== null,
  ),
  'scoring_categories.manage': some(
    levelIn(...LEVELS_WITH_TERRITORY),
    ({ hasOperationalClubGrant }) => hasOperationalClubGrant,
  ),
  // Admin scope roles, Local Field, coordinators and pastors review the
  // counselor «constancia» of the people in their scope; the service decides
  // which people.
  'service_credentials.review': globalRoleIn([
    ...ADMIN_SCOPE_ROLES,
    ...LOCAL_FIELD_ROLES,
    ...COORDINATOR_ROLES,
    GlobalRole.PASTOR,
  ]),
  'supervision.app_view': supervisionAppView,
  'system.config.read': globalRoleIn(ADMIN_SCOPE_ROLES),
  'system.jobs.run': globalRoleIn(SUPER_ADMIN_ONLY),
  'union_camporees.approve_registrations': some(
    globalRoleIn(SUPER_ADMIN_ONLY),
    every(globalRoleIn(UNION_ROLES), levelIn('union')),
  ),
  // Create and edit units: the treasurer only reads them.
  'units.manage': clubRoleIn(CLUB_MANAGEMENT_STAFF),
  'users.create_in_scope': ({ assignableGlobalRoles }) =>
    assignableGlobalRoles.length > 0,
  'users.manage_in_scope': globalRoleIn(USER_MANAGEMENT_ROLES),
  'users.update_admin_fields': globalRoleIn(ADMIN_SCOPE_ROLES),
};

/** `territory` block of `GET /auth/me`, from `resolveActorTerritoryScope`. */
export function computeTerritory(
  resolved: ResolvedAuthorizationProfile,
): ActorTerritory {
  const scope = resolveActorTerritoryScope(resolved);
  const ids: {
    divisionId?: number;
    unionId?: number;
    localFieldId?: number;
  } =
    scope.level === 'division' ||
    scope.level === 'union' ||
    scope.level === 'local_field'
      ? scope
      : {};
  const globalScope = resolved.authorization?.effective?.scope?.global;
  const node =
    scope.level === 'division'
      ? globalScope?.division
      : scope.level === 'union'
        ? globalScope?.union
        : scope.level === 'local_field'
          ? globalScope?.local_field
          : undefined;
  return {
    level: scope.level,
    name: node?.name ?? null,
    division_id: ids.divisionId ?? null,
    union_id: ids.unionId ?? null,
    local_field_id: ids.localFieldId ?? null,
  };
}

/**
 * Global roles the actor may assign when creating a user (tier below their
 * own, see `user-role-tiers.ts`), sorted ascending. `[]` outside the admin
 * tiers.
 */
export function assignableGlobalRoles(
  resolved: ResolvedAuthorizationProfile,
): string[] {
  return resolveAllowedTargetRoles(ActorScope.from(resolved).globalRoles).sort(
    byString,
  );
}

export function buildCapabilityContext(
  resolved: ResolvedAuthorizationProfile,
): CapabilityContext {
  const actor = ActorScope.from(resolved);
  // Tolerant of partial profiles, like `ActorScope.from`.
  const authorization = resolved.authorization as
    Partial<ResolvedAuthorizationProfile['authorization']> | undefined;
  const clubGrants = authorization?.grants?.club_assignments ?? [];
  const activeClub = authorization?.effective?.scope?.club ?? null;
  const activeGrant = activeClub
    ? clubGrants.find(
        (grant) => grant.assignment_id === activeClub.assignment_id,
      )
    : undefined;
  const activeClubRole =
    activeGrant?.operational === true
      ? activeClub?.role_name?.toLowerCase()
      : undefined;
  const activeGrantLocalFieldId =
    activeGrant?.operational === true
      ? activeGrant.scope?.local_field?.id
      : undefined;
  const activeClubLocalFieldId =
    typeof activeGrantLocalFieldId === 'number'
      ? activeGrantLocalFieldId
      : null;
  const profileLocalFieldId =
    (resolved.profile as { local_field_id?: number | null } | undefined)
      ?.local_field_id ?? null;

  return {
    actor,
    territory: computeTerritory(resolved),
    activeClubRole,
    activeClubLocalFieldId,
    hasOperationalClubGrant: clubGrants.some(
      (grant) => grant.operational === true,
    ),
    profileLocalFieldId,
    assignableGlobalRoles: assignableGlobalRoles(resolved),
    canViewPeriodicReports: canViewPeriodicReports(resolved),
    permissions: new Set(authorization?.effective?.permissions ?? []),
  };
}

/** Capability keys the actor holds, sorted ascending (byte order). */
export function computeCapabilities(
  resolved: ResolvedAuthorizationProfile,
): CapabilityKey[] {
  const ctx = buildCapabilityContext(resolved);
  return CAPABILITY_KEYS.filter((key) => CAPABILITY_DEFINITIONS[key](ctx)).sort(
    byString,
  );
}

/**
 * Roles the actor may assign that cannot be created without a Field:
 * `assignable_global_roles` ∩ `ROLES_REQUIRING_LOCAL_FIELD`, same role-name
 * form and order as `assignable_global_roles`.
 */
export function localFieldRequiredRoles(
  assignableRoles: readonly string[],
): string[] {
  const requiring = new Set<string>(ROLES_REQUIRING_LOCAL_FIELD);
  return assignableRoles.filter((role) => requiring.has(role));
}

/** The four blocks `GET /auth/me` adds to `data.authorization`. */
export function computeActorAuthorizationSummary(
  resolved: ResolvedAuthorizationProfile,
): {
  capabilities: CapabilityKey[];
  territory: ActorTerritory;
  assignable_global_roles: string[];
  local_field_required_roles: string[];
} {
  const ctx = buildCapabilityContext(resolved);
  return {
    capabilities: CAPABILITY_KEYS.filter((key) =>
      CAPABILITY_DEFINITIONS[key](ctx),
    ).sort(byString),
    territory: ctx.territory,
    assignable_global_roles: ctx.assignableGlobalRoles,
    local_field_required_roles: localFieldRequiredRoles(
      ctx.assignableGlobalRoles,
    ),
  };
}
