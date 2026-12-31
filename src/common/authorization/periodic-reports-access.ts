import type { ResolvedAuthorizationProfile } from '../services/authorization-context.service';
import { ActorScope } from './actor-scope';
import { GlobalRole } from './roles';

/**
 * Role sets that decide report visibility (monthly, compliance, quarterly and
 * annual). `src/reports/report-visibility-scope.ts` resolves the scope with
 * them; the capability `reports.view_periodic` reads the same sets.
 */
/** Super-admin is national: reports of every territory. */
export const PLATFORM_REPORTS_ROLES: ReadonlySet<string> = new Set([
  GlobalRole.SUPER_ADMIN,
]);

/**
 * Admin / assistant-admin: reports of their anchored territory (union, then
 * local field, then division; see `ActorScope.territorialTier`). Without an
 * anchor they reach nothing.
 */
export const ADMIN_REPORTS_ROLES: ReadonlySet<string> = new Set([
  GlobalRole.ADMIN,
  GlobalRole.ASSISTANT_ADMIN,
]);

/** División roles: reports of their own division only. */
export const DIVISION_REPORTS_ROLES: ReadonlySet<string> = new Set([
  GlobalRole.DIRECTOR_DIA,
  GlobalRole.ASSISTANT_DIA,
]);

export const UNION_REPORTS_ROLES: ReadonlySet<string> = new Set([
  GlobalRole.DIRECTOR_UNION,
  GlobalRole.ASSISTANT_UNION,
]);

export const LOCAL_FIELD_REPORTS_ROLES: ReadonlySet<string> = new Set([
  GlobalRole.DIRECTOR_LF,
  GlobalRole.ASSISTANT_LF,
]);

export const COORDINATOR_REPORT_ROLES: ReadonlySet<string> = new Set([
  GlobalRole.COORDINATOR,
  GlobalRole.ZONE_COORDINATOR,
  GlobalRole.GENERAL_COORDINATOR,
]);

/** Club section of the active club grant, when there is one. */
export function activeGrantSectionId(
  resolved: ResolvedAuthorizationProfile,
): number | undefined {
  const authorization = resolved.authorization as
    Partial<ResolvedAuthorizationProfile['authorization']> | undefined;
  const activeAssignmentId = authorization?.active_assignment?.assignment_id;
  const grant = (authorization?.grants?.club_assignments ?? []).find(
    (assignment) => assignment.assignment_id === activeAssignmentId,
  );
  const sectionId = grant?.section?.club_section_id;
  return typeof sectionId === 'number' ? sectionId : undefined;
}

/**
 * Sections where the actor holds a CURRENT club assignment: the operational
 * grants (active status, current ecclesiastical year) plus the section of the
 * active grant. Quarterly and annual reports are per section, and an actor
 * whose access comes from a club role sees only the reports of these.
 */
export function grantedReportSectionIds(
  resolved: ResolvedAuthorizationProfile,
): number[] {
  const authorization = resolved.authorization as
    Partial<ResolvedAuthorizationProfile['authorization']> | undefined;
  const ids = new Set<number>();
  for (const grant of authorization?.grants?.club_assignments ?? []) {
    if (grant.operational !== true) continue;
    const sectionId = grant.section?.club_section_id;
    if (typeof sectionId === 'number') ids.add(sectionId);
  }
  const active = activeGrantSectionId(resolved);
  if (active !== undefined) ids.add(active);
  return [...ids].sort((a, b) => a - b);
}

/**
 * Club routes (`clubs/:clubId/...-reports`): the sections of the club the
 * actor is limited to. `undefined` means no limit: a territorial role (or the
 * platform / admin roles) reaches every section within its scope. A club-role
 * actor gets the sections of their current assignments (possibly none). The
 * district pastor is not decided here: the route passes `pastorDistrictGrant`
 * and skips this check.
 */
export function clubRoleReportSectionLimit(
  resolved: ResolvedAuthorizationProfile,
): number[] | undefined {
  const actor = ActorScope.from(resolved);
  if (
    actor.hasAnyRole(PLATFORM_REPORTS_ROLES) ||
    actor.hasAnyRole(ADMIN_REPORTS_ROLES) ||
    actor.hasAnyRole(DIVISION_REPORTS_ROLES) ||
    actor.hasAnyRole(UNION_REPORTS_ROLES) ||
    actor.hasAnyRole(LOCAL_FIELD_REPORTS_ROLES)
  ) {
    return undefined;
  }
  return grantedReportSectionIds(resolved);
}

/**
 * True when the actor reaches reports ONLY through the coordinator branch:
 * a coordinator role with no territorial role and no club section of their
 * own. Quarterly and annual reports are not for them (the shared
 * `reports:read` / `reports:download` permissions stay because monthly
 * reports and compliance need them).
 */
export function isCoordinatorOnlyForPeriodicReports(
  resolved: ResolvedAuthorizationProfile,
): boolean {
  const actor = ActorScope.from(resolved);
  if (
    actor.hasAnyRole(PLATFORM_REPORTS_ROLES) ||
    actor.hasAnyRole(ADMIN_REPORTS_ROLES) ||
    actor.hasAnyRole(DIVISION_REPORTS_ROLES) ||
    actor.hasAnyRole(UNION_REPORTS_ROLES) ||
    actor.hasAnyRole(LOCAL_FIELD_REPORTS_ROLES)
  ) {
    return false;
  }
  if (!actor.hasAnyRole(COORDINATOR_REPORT_ROLES)) return false;
  return activeGrantSectionId(resolved) === undefined;
}

/**
 * Whether the actor can see quarterly / annual reports at all: holds
 * `reports:read` and resolves to a territorial scope or to a club section of
 * their own (never coordinator-only).
 */
export function canViewPeriodicReports(
  resolved: ResolvedAuthorizationProfile,
): boolean {
  const permissions =
    (
      resolved.authorization as
        Partial<ResolvedAuthorizationProfile['authorization']> | undefined
    )?.effective?.permissions ?? [];
  if (!permissions.includes('reports:read')) return false;

  const actor = ActorScope.from(resolved);
  if (
    actor.hasAnyRole(PLATFORM_REPORTS_ROLES) ||
    actor.hasAnyRole(ADMIN_REPORTS_ROLES) ||
    actor.hasAnyRole(DIVISION_REPORTS_ROLES) ||
    actor.hasAnyRole(UNION_REPORTS_ROLES) ||
    actor.hasAnyRole(LOCAL_FIELD_REPORTS_ROLES)
  ) {
    return true;
  }
  return activeGrantSectionId(resolved) !== undefined;
}
