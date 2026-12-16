import { SetMetadata } from '@nestjs/common';
import type { PermissionKey } from '../authorization/generated/permission-keys';

export const AUTHORIZATION_RESOURCE_KEY = 'authorization_resource';

export type AuthorizationResourceType =
  | 'global'
  | 'active_assignment'
  | 'club'
  | 'club_section'
  | 'camporee'
  | 'union_camporee'
  | 'camporee_event'
  | 'camporee_venue'
  | 'camporee_payment'
  | 'activity'
  | 'activity_series'
  | 'finance'
  | 'inventory_instance'
  | 'inventory_item'
  | 'club_assignment'
  | 'class_counselor_assignment'
  | 'investiture_enrollment'
  | 'monthly_report'
  | 'insurance_member'
  | 'insurance_record'
  | 'user';

export type AuthorizationResourceValueSource = 'param' | 'query' | 'body';

export type AuthorizationTenantBindingKind =
  | 'club'
  | 'club_section'
  | 'local_field'
  | 'union'
  | 'camporee'
  | 'union_camporee'
  | 'club_enrollment_territory'
  | 'union_camporee_participant'
  | 'club_section_membership'
  | 'union_membership'
  | 'local_field_membership';

/**
 * Binds a tenant identifier carried by the request (param, query or body) to
 * the actor's assignment / territory scope. Enforced by `PermissionsGuard`
 * after the resource-type check, for every resource type. A missing value is
 * rejected unless `optional` is set.
 *
 * `club_enrollment_territory` takes a club enrollment UUID instead of a
 * numeric id, resolves it to its club and requires the actor's territory to
 * cover that club (an active club assignment does not qualify).
 *
 * `union_camporee_participant` (union camporee id): same predicate as the
 * `union_camporee` resource policy (`validateUnionCamporeeScope`): owner union
 * hierarchy, participating local field with an
 * active `union_camporee_local_fields` row, or a club actor whose active local
 * field participates. The `union_camporee` bind kind stays owner-only.
 *
 * `club_section_membership` (club section id): the actor can manage the
 * section's club (`canManageClub`) OR holds any operational club assignment in
 * that club. Reproduces the rankings "any assignment" rule.
 *
 * `union_membership` / `local_field_membership` (union / local field id): the
 * actor's hierarchy covers it (`assertHierarchyAccess`) OR any operational
 * club assignment of the actor has that union / local field in its scope.
 * Reproduces `assertUserBelongsToUnion` / `assertUserBelongsToLocalField`.
 */
export type AuthorizationTenantBinding = {
  kind: AuthorizationTenantBindingKind;
  source: AuthorizationResourceValueSource;
  field: string;
  optional?: boolean;
};

export type AuthorizationResourceMetadata = {
  type: AuthorizationResourceType;
  idParam?: string;
  clubIdParam?: string;
  ownerParam?: string;
  instanceTypeSource?: AuthorizationResourceValueSource;
  instanceTypeField?: string;
  /**
   * Opt-in, per route; honored for `club`, `club_section`, `club_assignment`,
   * `monthly_report`, `activity` and `activity_series` resources only (`club`:
   * read-only club detail; the coordinator passes when the scope covers one of
   * the club's sections, see ClubPolicy; `activity` / `activity_series`:
   * read-only activity routes, the coordinator passes when the scope covers
   * one participating section, owner or active instance, joint included).
   * A GLOBAL coordinator / zone-coordinator /
   * general-coordinator passes the section scope check when a coordinator
   * ROLE carries the route's required permission(s) and the canonical
   * coordinator scope (coordinator_assignments) covers the resolved section.
   * Never set it on routes that manage the club (approve, finances, report
   * drafting/submission...): coordinators review, they do not run clubs.
   */
  coordinatorSections?: boolean;
  /**
   * Opt-in, per route; honored for `club`, `club_section`, `activity` and
   * `activity_series` resources only (read-only club detail, section members and history; the
   * activity list, detail, attendance, own RSVP read and series detail). When
   * the generic and coordinator checks refuse, a GLOBAL pastor passes if the
   * club (for activities: the activity's club) belongs to a district they
   * serve (`district_investiture_pastors`) while they can authorize; the
   * request then carries `pastorDistrictGrant = true`.
   * Never set it on routes that write or that return health or contact data.
   * Section members are allowed by product decision (read-only, the pastor
   * holds `club_roles:read`); the handler must stay a plain read.
   * `club_section`: the class counselor list; with the grant the handler
   * strips contact data (email) from the response.
   */
  pastorDistrict?: boolean;
  /**
   * Opt-in, per route; honored for `activity`, `inventory_instance` and
   * `inventory_item` resources (the inventory policies report the denial as
   * `INVENTORY_TERRITORY_READ_ONLY`). When the scope
   * check is met through TERRITORY (`canManageClub`), the actor's global
   * grants (global roles other than the base `user` role and the coordinator
   * roles, plus direct grants) must ALSO carry every permission listed here;
   * otherwise only an active club assignment in a participating section lets
   * the request in, and the denial is `ACTIVITY_TERRITORY_READ_ONLY`. Club
   * staff (active assignment) are not affected. Used on roll-taking routes so
   * a territorial role that keeps `attendance:manage` for other modules
   * (camporees, QR) but is read-only on activities cannot take attendance.
   */
  territoryAlsoRequires?: PermissionKey[];
  /**
   * Opt-in, per route; honored for `union_camporee` only. Non-safe HTTP
   * methods require the organizing union's hierarchy (owner scope): a
   * participating local field keeps read access but cannot write organizer
   * configuration (events, venues, staff, judges).
   */
  organizerOnly?: boolean;
  bind?: AuthorizationTenantBinding[];
};

export function AuthorizationResource(
  resource: AuthorizationResourceMetadata,
): ClassDecorator & MethodDecorator {
  return SetMetadata(AUTHORIZATION_RESOURCE_KEY, resource);
}
