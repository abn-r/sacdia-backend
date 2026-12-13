import type { PrismaService } from '../../prisma/prisma.service';
import { ActorScope } from '../../common/authorization/actor-scope';
import { ADMIN_SCOPE_ROLES } from '../../common/authorization/role-sets';
import type { ResolvedAuthorizationProfile } from '../../common/services/authorization-context.service';
import {
  resolveMaterialsActor,
  type MaterialsActor,
} from '../shared/materials-actor';

/**
 * Who writes categories (G4): the materials actor plus whether the caller
 * holds a global admin role (super-admin, admin, assistant-admin). Admin
 * roles edit any category; a field operator only the ones used by its own
 * field.
 */
export type CategoryActor = { actor: MaterialsActor; isAdmin: boolean };

type CategoryRequest = {
  user?: { sub?: string };
  authorization?: unknown;
  authorizationProfile?: ResolvedAuthorizationProfile;
};

export async function resolveCategoryActor(
  prisma: Pick<PrismaService, 'local_fields'>,
  request: CategoryRequest,
): Promise<CategoryActor> {
  const actor = await resolveMaterialsActor(prisma, request as never);
  const profile =
    request.authorizationProfile ??
    ({
      profile: { user_id: request.user?.sub ?? '' },
      authorization: request.authorization,
    } as unknown as ResolvedAuthorizationProfile);
  const isAdmin = ActorScope.from(profile).hasAnyRole(ADMIN_SCOPE_ROLES);
  return { actor, isAdmin };
}
