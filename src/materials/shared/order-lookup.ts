import { NotFoundException } from '@nestjs/common';
import type { PrismaService } from '../../prisma/prisma.service';
import { AppConflictException } from '../../common/errors/app.exception';
import { ErrorCode } from '../../common/errors/error-codes';
import type { MaterialsActor } from './materials-actor';

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: string): boolean {
  return UUID_RE.test(value);
}

/** Where a folio is searched: only the caller's orders, or a set of fields. */
export type OrderLookupScope =
  | { kind: 'own'; userId: string }
  | { kind: 'reach'; localFieldIds: number[] | 'all' };

/** Club callers only find their own orders; panel callers, their reach. */
export function lookupScopeFor(actor: MaterialsActor): OrderLookupScope {
  return actor.mode === 'club'
    ? { kind: 'own', userId: actor.userId }
    : { kind: 'reach', localFieldIds: actor.readLocalFieldIds };
}

/**
 * Resolves the `:folio` path segment to an order id (G2).
 *
 *  - UUID → returned as is, with no query. The caller loads the order and
 *    applies `assertCanRead` / `assertCanOperate`.
 *  - Folio → `folio_referencia` inside the scope. Folios are only unique per
 *    local field, so two fields in reach can share one: 0 hits → 404
 *    `order_not_found`, 2 hits → 409 `MATERIALS_ORDER_FOLIO_AMBIGUOUS`.
 */
export async function resolveOrderId(
  prisma: Pick<PrismaService, 'materialOrder'>,
  scope: OrderLookupScope,
  folioOrId: string,
): Promise<string> {
  if (isUuid(folioOrId)) return folioOrId;

  const where: Record<string, unknown> = { folio_referencia: folioOrId };
  if (scope.kind === 'own') {
    where.created_by = scope.userId;
  } else if (scope.localFieldIds !== 'all') {
    where.local_field_id = { in: scope.localFieldIds };
  }

  const hits = await prisma.materialOrder.findMany({
    where,
    select: { id: true },
    take: 2,
  });

  if (hits.length === 0) {
    throw new NotFoundException({
      code: 'order_not_found',
      message: `Order '${folioOrId}' not found`,
    });
  }
  if (hits.length > 1) {
    throw new AppConflictException(ErrorCode.MATERIALS_ORDER_FOLIO_AMBIGUOUS);
  }
  return hits[0].id;
}
