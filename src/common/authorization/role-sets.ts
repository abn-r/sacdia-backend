import type { ClubRoleName, GlobalRoleName } from './generated/role-names';
import { ClubRole, GlobalRole } from './roles';

/** Platform administration scope. */
export const ADMIN_SCOPE_ROLES: readonly GlobalRoleName[] = [
  GlobalRole.SUPER_ADMIN,
  GlobalRole.ADMIN,
  GlobalRole.ASSISTANT_ADMIN,
];

export const LOCAL_FIELD_ROLES: readonly GlobalRoleName[] = [
  GlobalRole.DIRECTOR_LF,
  GlobalRole.ASSISTANT_LF,
];

export const UNION_ROLES: readonly GlobalRoleName[] = [
  GlobalRole.DIRECTOR_UNION,
  GlobalRole.ASSISTANT_UNION,
];

export const DIVISION_ROLES: readonly GlobalRoleName[] = [
  GlobalRole.DIRECTOR_DIA,
  GlobalRole.ASSISTANT_DIA,
];

// All field-level admin roles (lf/union/dia, director/assistant) share an
// identical permission set via JOIN-copy from `assistant-lf` in
// prisma/seeds/role-permissions.seed.sql. They are therefore treated as
// mutually equivalent at the guard level.
export const FIELD_ADMIN_ROLES: readonly GlobalRoleName[] = [
  GlobalRole.DIRECTOR_LF,
  GlobalRole.ASSISTANT_LF,
  GlobalRole.DIRECTOR_UNION,
  GlobalRole.ASSISTANT_UNION,
  GlobalRole.DIRECTOR_DIA,
  GlobalRole.ASSISTANT_DIA,
];

/**
 * Single source for the camporee territory-write rule. Roles in
 * `CAMPOREE_TERRITORY_WRITE_ROLES` write every camporee of their territory;
 * `CAMPOREE_TERRITORY_READ_ONLY_ROLES` (union / division leadership) read the
 * LOCAL camporees of their territory but never write them. Used by
 * `TerritoryScopeValidator` and the `camporees.manage_territory` capability.
 */
export const CAMPOREE_TERRITORY_WRITE_ROLES: readonly GlobalRoleName[] =
  ADMIN_SCOPE_ROLES;
export const CAMPOREE_TERRITORY_READ_ONLY_ROLES: readonly GlobalRoleName[] = [
  ...UNION_ROLES,
  ...DIVISION_ROLES,
];

export const COORDINATOR_ROLES: readonly GlobalRoleName[] = [
  GlobalRole.COORDINATOR,
  GlobalRole.ZONE_COORDINATOR,
  GlobalRole.GENERAL_COORDINATOR,
];

/**
 * Roles that cannot be created without a Field (local_field_id). The backend
 * publishes the subset the actor may assign as
 * `authorization.local_field_required_roles` (GET /auth/me); clients read that
 * list and never compare role names themselves.
 */
export const ROLES_REQUIRING_LOCAL_FIELD: readonly GlobalRoleName[] = [
  GlobalRole.PASTOR,
];

/** Club roles that handle the money of their section. */
export const SECTION_TREASURY_ROLES: readonly ClubRoleName[] = [
  ClubRole.TREASURER,
  ClubRole.SECRETARY_TREASURER,
];
