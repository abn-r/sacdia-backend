import {
  CanActivate,
  ExecutionContext,
  Injectable,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ActorScope } from '../authorization/actor-scope';
import {
  SECTION_ACCESS_RULES,
  type SectionAccessKey,
} from '../authorization/section-access-rules';
import { AppForbiddenException } from '../errors/app.exception';
import { ErrorCode } from '../errors/error-codes';
import { AuthorizationContextService } from '../services/authorization-context.service';

export const SECTION_ACCESS_KEY = 'section_access';

/**
 * Route needs one of the global roles of the rule OR an operational club
 * assignment, with one of the rule's club roles, in the `:sectionId` of the
 * route. Runs AFTER `PermissionsGuard` (territory and permission already
 * checked): its only job is to refuse actors whose sole way in is a union or
 * division global role.
 */
export const RequireSectionAccess = (key: SectionAccessKey) =>
  SetMetadata(SECTION_ACCESS_KEY, key);

@Injectable()
export class SectionAccessGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly authorizationContext: AuthorizationContextService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const key = this.reflector.getAllAndOverride<SectionAccessKey | undefined>(
      SECTION_ACCESS_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (!key) return true;

    const request = context.switchToHttp().getRequest();
    const userId = request.user?.sub;
    if (!userId) {
      throw new AppForbiddenException(ErrorCode.GUARD_USER_NOT_AUTHENTICATED);
    }

    const rule = SECTION_ACCESS_RULES[key];
    const sectionId = Number.parseInt(String(request.params?.sectionId), 10);
    const resolved =
      await this.authorizationContext.resolveUserAuthorization(userId);

    if (ActorScope.from(resolved).hasAnyRole(rule.globalRoles)) return true;

    const clubRoles: readonly string[] = rule.clubRoles;
    const hasSectionAssignment =
      Number.isFinite(sectionId) &&
      resolved.authorization.grants.club_assignments.some(
        (grant) =>
          grant.operational === true &&
          grant.section.club_section_id === sectionId &&
          clubRoles.includes(grant.role_name),
      );
    if (hasSectionAssignment) return true;

    throw new AppForbiddenException(rule.errorCode);
  }
}
