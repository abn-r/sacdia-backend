import { NotFoundException } from '@nestjs/common';
import type { PrismaService } from '../../prisma/prisma.service';
import { AppForbiddenException } from '../../common/errors/app.exception';
import { ErrorCode } from '../../common/errors/error-codes';
import { ActorScope } from '../../common/authorization/actor-scope';
import {
  localFieldsWhereForActor,
  type ActorTerritoryScope,
} from '../../common/authorization/actor-territory-scope';
import type {
  AuthorizationSnapshot,
  ResolvedAuthorizationProfile,
} from '../../common/services/authorization-context.service';

/**
 * Who acts on Materiales and what they may do (Materiales V2, contract §2.2).
 *
 *  - operate   → resolves lines, approves, confirms receipts, delivers,
 *                cancels, marks refunds done. Local Field roles, admin /
 *                assistant-admin anchored to a Local Field, super-admin.
 *  - supervise → read only over the fields of the territory. Union and
 *                division roles, admin / assistant-admin anchored to a union
 *                or a division.
 *  - club      → app caller (tier `open`): own orders only.
 *
 * The guard still requires the permission; this adds the territory. Never
 * infer "can operate" from permissions: an admin anchored to a union keeps
 * `materiales:approve` through its wildcard grants.
 */
export type MaterialsActor = {
  userId: string;
  tier: ActorTerritoryScope;
  mode: 'operate' | 'supervise' | 'club';
  /** tier local_field → its id; tier all → null (any field). */
  operateLocalFieldId: number | null;
  /** Fields the actor may read. `[]` for the club mode. */
  readLocalFieldIds: number[] | 'all';
};

type OrderRef = { local_field_id: number; created_by: string };

/** `unconfigured` has no mode: it answers 403 ADMIN_USER_SCOPE_MISSING. */
export function materialsModeForTier(
  tier: ActorTerritoryScope,
): MaterialsActor['mode'] {
  switch (tier.level) {
    case 'all':
    case 'local_field':
      return 'operate';
    case 'union':
    case 'division':
      return 'supervise';
    case 'open':
      return 'club';
    case 'unconfigured':
      throw new AppForbiddenException(ErrorCode.ADMIN_USER_SCOPE_MISSING);
  }
}

/**
 * Pure builder. `readLocalFieldIds` is only meaningful for union / division
 * (the fields of the territory, resolved by the caller); the other tiers
 * derive it from the tier itself.
 */
export function buildMaterialsActor(
  userId: string,
  tier: ActorTerritoryScope,
  territoryLocalFieldIds: number[] = [],
): MaterialsActor {
  const mode = materialsModeForTier(tier);
  switch (tier.level) {
    case 'all':
      return {
        userId,
        tier,
        mode,
        operateLocalFieldId: null,
        readLocalFieldIds: 'all',
      };
    case 'local_field':
      return {
        userId,
        tier,
        mode,
        operateLocalFieldId: tier.localFieldId,
        readLocalFieldIds: [tier.localFieldId],
      };
    case 'union':
    case 'division':
      return {
        userId,
        tier,
        mode,
        operateLocalFieldId: null,
        readLocalFieldIds: territoryLocalFieldIds,
      };
    default:
      return {
        userId,
        tier,
        mode,
        operateLocalFieldId: null,
        readLocalFieldIds: [],
      };
  }
}

type ActorRequest = {
  user?: { sub?: string };
  authorization?: AuthorizationSnapshot;
  authorizationProfile?: ResolvedAuthorizationProfile;
};

/**
 * Resolves the actor of a request once: tier from the already-resolved
 * profile (`PermissionsGuard` sets `request.authorizationProfile`) and, for
 * union / division, one query for the fields of the territory.
 */
export async function resolveMaterialsActor(
  prisma: Pick<PrismaService, 'local_fields'>,
  request: ActorRequest,
): Promise<MaterialsActor> {
  const userId = request.user?.sub ?? '';
  const profile =
    request.authorizationProfile ??
    ({
      profile: { user_id: userId },
      authorization: request.authorization,
    } as unknown as ResolvedAuthorizationProfile);
  const tier = ActorScope.from(profile).territorialTier();
  // Throws for `unconfigured` before touching the database.
  materialsModeForTier(tier);

  if (tier.level === 'union' || tier.level === 'division') {
    const rows = await prisma.local_fields.findMany({
      where: localFieldsWhereForActor(tier),
      select: { local_field_id: true },
    });
    return buildMaterialsActor(
      userId,
      tier,
      rows.map((row) => row.local_field_id),
    );
  }
  return buildMaterialsActor(userId, tier);
}

function inReach(actor: MaterialsActor, localFieldId: number): boolean {
  return (
    actor.readLocalFieldIds === 'all' ||
    actor.readLocalFieldIds.includes(localFieldId)
  );
}

/** True only for the operate mode, on its own field (any field for `all`). */
export function canOperateOn(
  actor: MaterialsActor,
  localFieldId: number,
): boolean {
  if (actor.mode !== 'operate') return false;
  if (actor.tier.level === 'all') return true;
  return actor.operateLocalFieldId === localFieldId;
}

function orderNotFound(): NotFoundException {
  return new NotFoundException({
    code: 'order_not_found',
    message: 'Order not found',
  });
}

/**
 * Read access. Club: own orders. Panel modes: orders of the fields in reach.
 * A miss answers 404 order_not_found (never reveal existence).
 */
export function assertCanRead(actor: MaterialsActor, order: OrderRef): void {
  if (actor.mode === 'club') {
    if (order.created_by !== actor.userId) throw orderNotFound();
    return;
  }
  if (!inReach(actor, order.local_field_id)) throw orderNotFound();
}

/**
 * Write access. Order of answers: club → 403 MATERIALS_PANEL_SCOPE_REQUIRED;
 * outside reach → 404 (before revealing anything else); supervise → 403
 * MATERIALS_SUPERVISE_ONLY; operate on another field → 404.
 */
export function assertCanOperate(
  actor: MaterialsActor,
  localFieldId: number,
): void {
  if (actor.mode === 'club') {
    throw new AppForbiddenException(ErrorCode.MATERIALS_PANEL_SCOPE_REQUIRED);
  }
  if (!inReach(actor, localFieldId)) throw orderNotFound();
  if (actor.mode === 'supervise') {
    throw new AppForbiddenException(ErrorCode.MATERIALS_SUPERVISE_ONLY);
  }
  if (!canOperateOn(actor, localFieldId)) throw orderNotFound();
}

/** Panel-only reads (counts, admin catalog, collection): club answers 403. */
export function assertPanelActor(actor: MaterialsActor): void {
  if (actor.mode === 'club') {
    throw new AppForbiddenException(ErrorCode.MATERIALS_PANEL_SCOPE_REQUIRED);
  }
}
