import { Injectable } from '@nestjs/common';
import { AppForbiddenException } from '../common/errors/app.exception';
import { ErrorCode } from '../common/errors/error-codes';
import type { ResolvedAuthorizationProfile } from '../common/services/authorization-context.service';
import { GlobalRole } from '../common/authorization/roles';

const INSURANCE_CONFIG_ROLES = new Set([
  GlobalRole.DIRECTOR_LF,
  GlobalRole.ASSISTANT_LF,
]);
/** Admin acts inside its anchored local field only; super-admin is national. */
const INSURANCE_ADMIN_ROLES = new Set([
  GlobalRole.ADMIN,
  GlobalRole.SUPER_ADMIN,
]);

export type InsuranceConfigScope = {
  localFieldId: number;
};

type ConfigScopeFailure =
  | ErrorCode.INSURANCE_CONFIG_ROLE_FORBIDDEN
  | ErrorCode.INSURANCE_CONFIG_LOCAL_FIELD_SCOPE_REQUIRED;

type ConfigScopeEvaluation =
  { ok: true; localFieldId: number } | { ok: false; code: ConfigScopeFailure };

function evaluateConfigScope(
  profile: ResolvedAuthorizationProfile,
  requestedLocalFieldId?: number,
): ConfigScopeEvaluation {
  const roles = new Set(
    profile.authorization.grants.global_roles.map((grant) =>
      grant.role_name.toLowerCase(),
    ),
  );
  const isFieldRole = [...INSURANCE_CONFIG_ROLES].some((role) =>
    roles.has(role),
  );
  const isAdmin = [...INSURANCE_ADMIN_ROLES].some((role) => roles.has(role));

  if (!isFieldRole && !isAdmin) {
    return { ok: false, code: ErrorCode.INSURANCE_CONFIG_ROLE_FORBIDDEN };
  }

  const ownLocalFieldId =
    profile.authorization.effective.scope.global.local_field?.id;
  if (typeof ownLocalFieldId === 'number') {
    if (
      requestedLocalFieldId !== undefined &&
      requestedLocalFieldId !== ownLocalFieldId
    ) {
      return {
        ok: false,
        code: ErrorCode.INSURANCE_CONFIG_LOCAL_FIELD_SCOPE_REQUIRED,
      };
    }
    return { ok: true, localFieldId: ownLocalFieldId };
  }

  if (
    roles.has(GlobalRole.SUPER_ADMIN) &&
    requestedLocalFieldId !== undefined
  ) {
    return { ok: true, localFieldId: requestedLocalFieldId };
  }

  return {
    ok: false,
    code: ErrorCode.INSURANCE_CONFIG_LOCAL_FIELD_SCOPE_REQUIRED,
  };
}

export type InsuranceConfigViewer = {
  /** Same rule as `InsuranceConfigScopeResolver.resolve`, without throwing. */
  can_configure: boolean;
  /** The actor's own Local Field when anchored; null otherwise. */
  config_local_field_id: number | null;
  /** Super-admin without an own Local Field picks the one to configure. */
  can_choose_config_field: boolean;
};

/**
 * Non-throwing mirror of `InsuranceConfigScopeResolver`: whether the actor
 * can configure insurance and on which Local Field. Kept next to the resolver
 * and built on the same evaluation so the two cannot drift apart.
 */
export function describeInsuranceConfigViewer(
  profile: ResolvedAuthorizationProfile,
): InsuranceConfigViewer {
  // A Local Field in the actor's scope resolves on its own; otherwise probe
  // with an arbitrary requested field (only a super-admin without one passes).
  const own = evaluateConfigScope(profile);
  if (own.ok) {
    return {
      can_configure: true,
      config_local_field_id: own.localFieldId,
      can_choose_config_field: false,
    };
  }
  const probe = evaluateConfigScope(profile, 0);
  return {
    can_configure: probe.ok,
    config_local_field_id: null,
    can_choose_config_field: probe.ok,
  };
}

@Injectable()
export class InsuranceConfigScopeResolver {
  /**
   * The local field whose insurance products and cycles the actor manages.
   *
   * - director-lf / assistant-lf: their own local field; asking for another
   *   one is refused.
   * - admin: territorial. They act like a local field role
   *   on the local field of their global scope; without one they reach
   *   nothing (a union / division anchor has no local field to configure).
   * - super-admin (national): the local field of their global scope when
   *   they have one, otherwise the one they request (`?local_field_id=`),
   *   which is then required.
   */
  resolve(
    profile: ResolvedAuthorizationProfile,
    requestedLocalFieldId?: number,
  ): InsuranceConfigScope {
    const result = evaluateConfigScope(profile, requestedLocalFieldId);
    if (!result.ok) {
      throw new AppForbiddenException(result.code);
    }
    return { localFieldId: result.localFieldId };
  }
}
