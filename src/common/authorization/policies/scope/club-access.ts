import { AppForbiddenException } from '../../../errors/app.exception';
import { ErrorCode } from '../../../errors/error-codes';
import type {
  AuthorizationContextService,
  ResolvedAuthorizationProfile,
} from '../../../services/authorization-context.service';

export async function assertClubAccess(
  authorizationContext: AuthorizationContextService,
  userId: string,
  resolved: ResolvedAuthorizationProfile,
  clubId: number,
  sectionId?: number,
): Promise<void> {
  // Checked first because it needs no DB: a member of the club passes
  // without the territorial hierarchy lookup inside canManageClub. A club
  // role is per section: when the route names a section, the active
  // assignment must be in that section (as in annual folders and
  // investiture requests), not just in the same club.
  const activeClubScope = resolved.authorization.effective.scope.club;
  if (
    activeClubScope &&
    activeClubScope.club.club_id === clubId &&
    (sectionId === undefined ||
      activeClubScope.section.club_section_id === sectionId)
  ) {
    return;
  }

  if (await authorizationContext.canManageClub(userId, clubId, resolved)) {
    return;
  }

  throw new AppForbiddenException(ErrorCode.GUARD_CLUB_SCOPE_REQUIRED);
}
