import {
  AppConflictException,
  AppForbiddenException,
} from '../common/errors/app.exception';
import { ErrorCode } from '../common/errors/error-codes';
import { isSuperAdminSnapshot } from '../common/authorization/role-checks';
import type { AuthorizationSnapshot } from '../common/services/authorization-context.service';

/**
 * Catalog rows are deactivated and reactivated either through DELETE or by
 * sending `active` on PATCH. Both paths must demand the same thing: whatever
 * the DELETE route of that resource requires.
 */
export type CatalogStatusRoute = {
  /** Permission on the resource's DELETE route (e.g. `catalogs:delete`). */
  deletePermission: string;
  /** True when the DELETE route is also restricted to the super admin role. */
  superAdminOnly?: boolean;
};

type RequestWithAuthorization = {
  authorization?: AuthorizationSnapshot | null;
};

/** Global permissions of the actor, as PermissionsGuard computes them for `global` resources. */
function globalPermissions(authorization: AuthorizationSnapshot): Set<string> {
  return new Set([
    ...authorization.grants.global_roles.flatMap((grant) => grant.permissions),
    ...(authorization.grants.direct_permissions ?? []),
  ]);
}

/**
 * Whether the actor may change the `active` flag of a catalog row.
 *
 * Reads the snapshot PermissionsGuard stores on the request, so it costs no
 * extra query. A missing snapshot means "no": the check fails closed.
 */
export function canChangeCatalogStatus(
  request: object,
  route: CatalogStatusRoute,
): boolean {
  const authorization = (request as RequestWithAuthorization).authorization;
  if (!authorization) return false;
  if (route.superAdminOnly && !isSuperAdminSnapshot(authorization)) {
    return false;
  }
  return globalPermissions(authorization).has(route.deletePermission);
}

export type CatalogStatusChange = 'activate' | 'deactivate' | 'none';

/**
 * Compares the requested `active` with the stored one. Sending the stored
 * value (the edit form always does) is not a status change and never errors.
 */
export function resolveCatalogStatusChange(
  current: boolean,
  requested: boolean | undefined,
  canChangeStatus: boolean,
): CatalogStatusChange {
  if (typeof requested !== 'boolean' || requested === current) return 'none';
  if (!canChangeStatus) {
    throw new AppForbiddenException(ErrorCode.ADMIN_CATALOG_STATUS_FORBIDDEN);
  }
  return requested ? 'activate' : 'deactivate';
}

/**
 * 409 for a row that still has active dependents. `count` travels in `data`
 * because the filter only echoes `data` to the client.
 */
export function catalogInUseConflict(
  code: ErrorCode,
  id: number | string,
  count: number,
): AppConflictException {
  return new AppConflictException(code, { id, count }, { id, count });
}

export type CatalogParent = 'unions' | 'local_fields' | 'districts';

/** 409 for reactivating a territory row whose parent is inactive. */
export function catalogParentInactiveConflict(
  id: number,
  parent: CatalogParent,
  parentId: number,
): AppConflictException {
  return new AppConflictException(
    ErrorCode.ADMIN_CATALOG_PARENT_INACTIVE,
    { id, parent, parentId },
    { id, parent, parentId },
  );
}

/** Routes whose DELETE needs more than a permission key. */
export const CATALOG_STATUS_ROUTES = {
  catalogs: { deletePermission: 'catalogs:delete' },
  catalogsSuperAdmin: {
    deletePermission: 'catalogs:delete',
    superAdminOnly: true,
  },
} as const satisfies Record<string, CatalogStatusRoute>;
