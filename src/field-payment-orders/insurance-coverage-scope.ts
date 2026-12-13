import type { ActorTerritoryScope } from '../common/authorization/actor-territory-scope';
import { AppForbiddenException } from '../common/errors/app.exception';
import { ErrorCode } from '../common/errors/error-codes';
import type { InsuranceCoverageViewerScope } from './dto/insurance-coverage.dto';
import type { OrderActor } from './order-actor';

export interface InsuranceCoverageScope {
  /** Territory used to build the club / Local Field filters. */
  territory: Extract<
    ActorTerritoryScope,
    { level: 'all' | 'division' | 'union' | 'local_field' }
  >;
  viewer: InsuranceCoverageViewerScope;
}

/**
 * Territory of the insurance coverage views. Same decision order as
 * `FieldPaymentOrdersService.buildReadScopeWhere` (the payment-orders queue),
 * minus its club-roles fallback:
 *  1. `globalAccess` (super-admin without Local Field) -> everything.
 *  2. `canReview` with a Local Field -> that Local Field.
 *  3. territorial reader (local_field / union / division) -> its territory.
 *  4. `unconfigured` -> 403 ADMIN_USER_SCOPE_MISSING.
 *  5. anything else (`open`: pastor, coordinators, club roles) -> 403
 *     INSURANCE_COVERAGE_SCOPE_FORBIDDEN.
 */
export function resolveInsuranceCoverageScope(
  actor: OrderActor,
): InsuranceCoverageScope {
  if (actor.globalAccess) {
    return { territory: { level: 'all' }, viewer: { level: 'all', id: null } };
  }
  if (actor.canReview && typeof actor.localFieldId === 'number') {
    return {
      territory: { level: 'local_field', localFieldId: actor.localFieldId },
      viewer: { level: 'local_field', id: actor.localFieldId },
    };
  }
  const territory = actor.territory;
  switch (territory.level) {
    case 'all':
      return {
        territory: { level: 'all' },
        viewer: { level: 'all', id: null },
      };
    case 'local_field':
      return {
        territory,
        viewer: { level: 'local_field', id: territory.localFieldId },
      };
    case 'union':
      return { territory, viewer: { level: 'union', id: territory.unionId } };
    case 'division':
      return {
        territory,
        viewer: { level: 'division', id: territory.divisionId },
      };
    case 'unconfigured':
      throw new AppForbiddenException(ErrorCode.ADMIN_USER_SCOPE_MISSING);
    default:
      throw new AppForbiddenException(
        ErrorCode.INSURANCE_COVERAGE_SCOPE_FORBIDDEN,
      );
  }
}
