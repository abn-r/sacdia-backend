import {
  AppBadRequestException,
  AppForbiddenException,
} from '../common/errors/app.exception';
import { ErrorCode } from '../common/errors/error-codes';
import {
  type ActorTerritoryScope,
  asAuthorizationSnapshot,
  resolveActorTerritoryScope,
} from '../common/authorization/actor-territory-scope';

/**
 * Resources V2 access rules (contract §2.2 + reviewer resolution 9.8).
 *
 * - The actor's anchor is its territorial tier (`ActorScope.territorialTier()`):
 *   super-admin = `all`; admin / assistant-admin and territorial roles = one
 *   division, union or local field; everyone else = `open`.
 * - Create, edit, delete and restore happen ONLY where the resource scope
 *   equals the anchor exactly (`all`: anywhere, `system` included).
 * - `open` and `unconfigured` never manage resources.
 */

export const RESOURCE_SCOPE_LEVELS = [
  'system',
  'division',
  'union',
  'local_field',
] as const;
export type ResourceScopeLevel = (typeof RESOURCE_SCOPE_LEVELS)[number];

export type TerritorialLevel = Exclude<ResourceScopeLevel, 'system'>;

export type ResourceAnchor =
  | { tier: 'all' }
  | { tier: 'open' }
  | { tier: 'unconfigured' }
  | { tier: TerritorialLevel; id: number };

const DENIED_CODE: Record<ResourceScopeLevel, ErrorCode> = {
  system: ErrorCode.RESOURCE_SCOPE_ACCESS_DENIED_SYSTEM,
  division: ErrorCode.RESOURCE_SCOPE_ACCESS_DENIED_DIVISION,
  union: ErrorCode.RESOURCE_SCOPE_ACCESS_DENIED_UNION,
  local_field: ErrorCode.RESOURCE_SCOPE_ACCESS_DENIED_LOCAL_FIELD,
};

export function isResourceScopeLevel(
  value: unknown,
): value is ResourceScopeLevel {
  return (
    typeof value === 'string' &&
    (RESOURCE_SCOPE_LEVELS as readonly string[]).includes(value)
  );
}

export function anchorFromScope(scope: ActorTerritoryScope): ResourceAnchor {
  switch (scope.level) {
    case 'all':
    case 'open':
    case 'unconfigured':
      return { tier: scope.level };
    case 'division':
      return { tier: 'division', id: scope.divisionId };
    case 'union':
      return { tier: 'union', id: scope.unionId };
    case 'local_field':
      return { tier: 'local_field', id: scope.localFieldId };
  }
}

/** Anchor of the request actor (`req.authorization` snapshot). */
export function resolveResourceAnchor(userContext: unknown): ResourceAnchor {
  return anchorFromScope(
    resolveActorTerritoryScope(
      userContext as Parameters<typeof resolveActorTerritoryScope>[0],
    ),
  );
}

/** Effective permission keys of the request actor. */
export function actorPermissions(userContext: unknown): ReadonlySet<string> {
  const snapshot =
    asAuthorizationSnapshot(
      userContext as Parameters<typeof asAuthorizationSnapshot>[0],
    ) ??
    (userContext as { effective?: { permissions?: string[] } } | undefined);
  return new Set(snapshot?.effective?.permissions ?? []);
}

/** True when the resource scope equals the actor's anchor exactly. */
export function isAtAnchor(
  anchor: ResourceAnchor,
  scopeLevel: string,
  scopeId: number | null | undefined,
): boolean {
  if (anchor.tier === 'all') {
    return isResourceScopeLevel(scopeLevel);
  }
  if (anchor.tier === 'open' || anchor.tier === 'unconfigured') {
    return false;
  }
  return scopeLevel === anchor.tier && scopeId === anchor.id;
}

/**
 * Anchor rule for create / upload-url / from-uploaded / PATCH / DELETE /
 * restore. Keeps the error codes of the old `validateScopeAuthorization`.
 */
export function assertCanManageAtScope(
  anchor: ResourceAnchor,
  scopeLevel: string,
  scopeId: number | null | undefined,
): void {
  if (!isResourceScopeLevel(scopeLevel)) {
    throw new AppBadRequestException(ErrorCode.RESOURCE_SCOPE_LEVEL_INVALID, {
      scope_level: scopeLevel,
    });
  }
  if (anchor.tier === 'unconfigured') {
    throw new AppForbiddenException(ErrorCode.ADMIN_USER_SCOPE_MISSING);
  }
  if (isAtAnchor(anchor, scopeLevel, scopeId)) {
    return;
  }
  throw new AppForbiddenException(
    DENIED_CODE[scopeLevel],
    scopeLevel === 'system' ? undefined : { scope_id: String(scopeId) },
  );
}
