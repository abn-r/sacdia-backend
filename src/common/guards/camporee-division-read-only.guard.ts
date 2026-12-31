import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';

import {
  CAMPOREE_TERRITORY_WRITE_ROLES,
  DIVISION_ROLES,
  LOCAL_FIELD_ROLES,
  UNION_ROLES,
} from '../authorization/role-sets';
import { AppForbiddenException } from '../errors/app.exception';
import { ErrorCode } from '../errors/error-codes';
import type { AuthorizationSnapshot } from '../services/authorization-context.service';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Division leadership only reads camporees. Put it AFTER PermissionsGuard on
 * organizer routes: it rejects every write by someone whose only territorial
 * role is a Division one. Admin, union and field roles are untouched.
 */
@Injectable()
export class CamporeeDivisionReadOnlyGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<{
      method: string;
      route?: { path?: string };
      url?: string;
      authorization?: AuthorizationSnapshot;
    }>();
    if (SAFE_METHODS.has(request.method)) return true;

    const roles = (request.authorization?.grants.global_roles ?? []).map(
      (grant) => grant.role_name.toLowerCase(),
    );
    const has = (set: readonly string[]) =>
      roles.some((role) => set.includes(role));
    if (
      !has(DIVISION_ROLES) ||
      has(CAMPOREE_TERRITORY_WRITE_ROLES) ||
      has(UNION_ROLES) ||
      has(LOCAL_FIELD_ROLES)
    ) {
      return true;
    }

    const path = request.route?.path ?? request.url ?? '';
    throw new AppForbiddenException(
      path.includes('union')
        ? ErrorCode.CAMPOREE_UNION_ACCESS_DENIED
        : ErrorCode.CAMPOREE_LOCAL_FIELD_ACCESS_DENIED,
    );
  }
}

/**
 * Same rule for routes that clubs use too (registration and payments): a
 * division leader who also holds a club role keeps that club's writes; the
 * resource scope check still decides which club.
 */
@Injectable()
export class CamporeeDivisionClubRouteGuard extends CamporeeDivisionReadOnlyGuard {
  override canActivate(context: ExecutionContext): boolean {
    const { authorization } = context.switchToHttp().getRequest<{
      authorization?: AuthorizationSnapshot;
    }>();
    if ((authorization?.grants.club_assignments ?? []).length > 0) return true;
    return super.canActivate(context);
  }
}
