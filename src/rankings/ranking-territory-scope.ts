import type { Prisma } from '@prisma/client';
import type { ResolvedAuthorizationProfile } from '../common/services/authorization-context.service';
import { ActorScope } from '../common/authorization/actor-scope';
import { GlobalRole } from '../common/authorization/roles';

/**
 * Territory tiers above the local field for ranking reads.
 *
 * `read_division` and `read_union` sit between `read_global` (national, no
 * restriction) and `read_lf`. The caller's division or union comes from the
 * global role scope; without one the caller sees nothing.
 *
 * `read_global` is national, so only super-admin uses it. Admin and
 * assistant-admin hold it through their wildcard grant but are territorial:
 * they read at the level of their anchor (union, then local field, then
 * division), and nothing without one.
 */
export type RankingTerritory =
  | { level: 'division'; id: number | null }
  | { level: 'union'; id: number | null }
  | { level: 'local_field'; id: number | null };

const ADMIN_ROLES = [GlobalRole.ADMIN, GlobalRole.ASSISTANT_ADMIN];

/** Whether `read_global` opens every club for this caller (super-admin only). */
export function hasNationalRankingRead(
  profile: ResolvedAuthorizationProfile,
  permission: string,
): boolean {
  const actor = ActorScope.from(profile);
  if (actor.hasRole(GlobalRole.SUPER_ADMIN)) return true;
  if (actor.hasAnyRole(ADMIN_ROLES)) return false;
  return profile.authorization.effective.permissions.includes(permission);
}

/** The anchor of an admin / assistant-admin as a ranking territory. */
function adminRankingTerritory(
  profile: ResolvedAuthorizationProfile,
): RankingTerritory | null {
  const actor = ActorScope.from(profile);
  if (actor.hasRole(GlobalRole.SUPER_ADMIN) || !actor.hasAnyRole(ADMIN_ROLES)) {
    return null;
  }
  const tier = actor.territorialTier();
  switch (tier.level) {
    case 'division':
      return { level: 'division', id: tier.divisionId };
    case 'union':
      return { level: 'union', id: tier.unionId };
    case 'local_field':
      return { level: 'local_field', id: tier.localFieldId };
    default:
      return { level: 'union', id: null };
  }
}

/** Club fields a row check needs: local field → union → division. */
export type RankingClubTerritory = {
  local_field_id: number | null;
  local_fields?: {
    union_id: number;
    unions?: { division_id: number } | null;
  } | null;
} | null;

export const RANKING_CLUB_TERRITORY_SELECT = {
  club_id: true,
  local_field_id: true,
  local_fields: {
    select: { union_id: true, unions: { select: { division_id: true } } },
  },
} as const;

export function resolveRankingTerritory(
  profile: ResolvedAuthorizationProfile,
  permissions: { division: string; union: string },
): RankingTerritory | null {
  const adminTerritory = adminRankingTerritory(profile);
  if (adminTerritory) return adminTerritory;

  const perms = profile.authorization.effective.permissions;
  const scope = profile.authorization.effective.scope.global;

  if (perms.includes(permissions.division)) {
    return { level: 'division', id: numberOrNull(scope.division?.id) };
  }
  if (perms.includes(permissions.union)) {
    return { level: 'union', id: numberOrNull(scope.union?.id) };
  }
  return null;
}

/** WHERE on the related club. Null when the caller has no territory id. */
export function rankingTerritoryClubWhere(
  territory: RankingTerritory,
): Prisma.clubsWhereInput | null {
  if (territory.id === null) return null;
  if (territory.level === 'local_field') {
    return { local_field_id: territory.id };
  }
  return territory.level === 'division'
    ? { local_fields: { unions: { division_id: territory.id } } }
    : { local_fields: { union_id: territory.id } };
}

export function clubInRankingTerritory(
  territory: RankingTerritory,
  club: RankingClubTerritory,
): boolean {
  if (territory.id === null || !club) return false;
  if (territory.level === 'local_field') {
    return club.local_field_id === territory.id;
  }
  if (!club.local_fields) return false;
  return territory.level === 'division'
    ? club.local_fields.unions?.division_id === territory.id
    : club.local_fields.union_id === territory.id;
}

function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' ? value : null;
}
