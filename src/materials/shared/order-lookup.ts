import { NotFoundException } from '@nestjs/common';
import type { PrismaService } from '../../prisma/prisma.service';
import { AppConflictException } from '../../common/errors/app.exception';
import { ErrorCode } from '../../common/errors/error-codes';
import { clubOrdersWhere, type MaterialsActor } from './materials-actor';

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: string): boolean {
  return UUID_RE.test(value);
}

/**
 * Where a folio is searched: the caller's orders, plus those of their section
 * when they may read them, or a set of fields.
 */
export type OrderLookupScope =
  | { kind: 'own'; userId: string; clubSectionId?: number | null }
  | { kind: 'reach'; localFieldIds: number[] | 'all' };

/** Club callers find what they may read; panel callers, their reach. */
export function lookupScopeFor(actor: MaterialsActor): OrderLookupScope {
  return actor.mode === 'club'
    ? {
        kind: 'own',
        userId: actor.userId,
        clubSectionId: actor.readClubSectionId,
      }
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
    Object.assign(
      where,
      clubOrdersWhere({
        userId: scope.userId,
        readClubSectionId: scope.clubSectionId ?? null,
      }),
    );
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
