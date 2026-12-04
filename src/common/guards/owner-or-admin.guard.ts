import { Injectable, CanActivate, ExecutionContext } from '@nestjs/common';
import { AuthorizationContextService } from '../services/authorization-context.service';
import { AppForbiddenException } from '../errors/app.exception';
import { ErrorCode } from '../errors/error-codes';
import { GlobalRole } from '../authorization/roles';
import { isTargetUserInActorScope } from '../authorization/target-user-scope';
import { MemberTerritoryScopeService } from '../authorization/member-territory-scope.service';
import { PrismaService } from '../../prisma/prisma.service';

const OWNER_OR_ADMIN_ROLES = [
  GlobalRole.ADMIN,
  GlobalRole.ASSISTANT_ADMIN,
  GlobalRole.SUPER_ADMIN,
] as const;

/**
 * Guard que permite acceso si:
 * 1. El usuario es el propietario del recurso (userId en params coincide con el usuario autenticado)
 * 2. El usuario tiene un rol global administrativo (admin, assistant-admin,
 *    super-admin) Y el dueño del recurso está dentro de su territorio:
 *    super-admin alcanza a cualquiera; admin / assistant-admin solo a miembros
 *    de su territorio ancla (sin territorio configurado no alcanzan a nadie).
 *
 * El rol `coordinator` no es atajo administrativo: su autoridad vive en
 * `coordinator_assignments` (`club_section_ids`), no en este bypass.
 */
@Injectable()
export class OwnerOrAdminGuard implements CanActivate {
  constructor(
    private readonly authorizationContext: AuthorizationContextService,
    private readonly prisma: PrismaService,
    private readonly memberScope: MemberTerritoryScopeService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest();
    const user = request.user;

    if (!user || !user.sub) {
      throw new AppForbiddenException(ErrorCode.GUARD_USER_NOT_AUTHENTICATED);
    }

    // Obtener userId de los parámetros de la ruta
    const resourceUserId = request.params?.userId;

    if (!resourceUserId) {
      throw new AppForbiddenException(ErrorCode.GUARD_USER_ID_PARAM_MISSING);
    }

    // Caso 1: El usuario es el propietario
    if (user.sub === resourceUserId) {
      return true;
    }

    // Caso 2: El usuario tiene rol administrativo global
    const isAdmin = await this.authorizationContext.hasAnyGlobalRole(user.sub, [
      ...OWNER_OR_ADMIN_ROLES,
    ]);

    if (isAdmin) {
      const resolved = await this.authorizationContext.resolveUserAuthorization(
        user.sub,
      );
      if (
        await isTargetUserInActorScope(
          { prisma: this.prisma, memberScope: this.memberScope },
          user.sub,
          resolved,
          resourceUserId,
        )
      ) {
        return true;
      }
    }

    throw new AppForbiddenException(ErrorCode.GUARD_OWNER_OR_ADMIN_REQUIRED);
  }
}
