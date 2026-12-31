import { ErrorCode } from '../common/errors/error-codes';
import {
  InsuranceConfigScopeResolver,
  describeInsuranceConfigViewer,
} from './insurance-config-scope';

describe('InsuranceConfigScopeResolver', () => {
  const resolver = new InsuranceConfigScopeResolver();

  const profileFor = (
    roleName: string,
    localFieldId: number | string | undefined = 41,
  ) =>
    ({
      authorization: {
        grants: { global_roles: [{ role_name: roleName }] },
        effective: {
          scope: {
            global:
              localFieldId === undefined
                ? {}
                : { local_field: { id: localFieldId } },
          },
        },
      },
    }) as any;

  it.each(['director-lf', 'assistant-lf'])(
    'derives Campo only from the effective scope for %s',
    (roleName) => {
      expect(resolver.resolve(profileFor(roleName, 73))).toEqual({
        localFieldId: 73,
      });
    },
  );

  const withoutLocalField = (roleName: string) => {
    const profile = profileFor(roleName);
    profile.authorization.effective.scope.global = {};
    return profile;
  };

  it('refuses a local field role that asks for another local field', () => {
    expect(() => resolver.resolve(profileFor('director-lf', 73), 74)).toThrow(
      expect.objectContaining({
        code: ErrorCode.INSURANCE_CONFIG_LOCAL_FIELD_SCOPE_REQUIRED,
      }),
    );
  });

  it('lets super-admin without a local field configure the requested one', () => {
    expect(resolver.resolve(withoutLocalField('super-admin'), 4)).toEqual({
      localFieldId: 4,
    });
  });

  it('gives admin without a local field no reach, even naming one', () => {
    expect(() => resolver.resolve(withoutLocalField('admin'), 4)).toThrow(
      expect.objectContaining({
        code: ErrorCode.INSURANCE_CONFIG_LOCAL_FIELD_SCOPE_REQUIRED,
      }),
    );
  });

  it.each(['admin', 'super-admin'])(
    'requires %s without a local field to name one',
    (roleName) => {
      expect(() => resolver.resolve(withoutLocalField(roleName))).toThrow(
        expect.objectContaining({
          code: ErrorCode.INSURANCE_CONFIG_LOCAL_FIELD_SCOPE_REQUIRED,
        }),
      );
    },
  );

  it('keeps an admin with a local field to that one', () => {
    expect(resolver.resolve(profileFor('admin', 41))).toEqual({
      localFieldId: 41,
    });
  });

  it('rejects a role other than director-lf or assistant-lf', () => {
    expect(() => resolver.resolve(profileFor('director-union'))).toThrow(
      expect.objectContaining({
        code: ErrorCode.INSURANCE_CONFIG_ROLE_FORBIDDEN,
      }),
    );
  });

  it('rejects a local field scope that is absent or not numeric', () => {
    const withoutLocalField = profileFor('director-lf');
    withoutLocalField.authorization.effective.scope.global = {};
    expect(() => resolver.resolve(withoutLocalField)).toThrow(
      expect.objectContaining({
        code: ErrorCode.INSURANCE_CONFIG_LOCAL_FIELD_SCOPE_REQUIRED,
      }),
    );
    expect(() => resolver.resolve(profileFor('director-lf', '41'))).toThrow(
      expect.objectContaining({
        code: ErrorCode.INSURANCE_CONFIG_LOCAL_FIELD_SCOPE_REQUIRED,
      }),
    );
  });
});

describe('describeInsuranceConfigViewer (non-throwing mirror of the resolver)', () => {
  const resolver = new InsuranceConfigScopeResolver();
  const profile = (roleName: string, localFieldId?: number) =>
    ({
      authorization: {
        grants: { global_roles: [{ role_name: roleName }] },
        effective: {
          scope: {
            global:
              localFieldId === undefined
                ? {}
                : { local_field: { id: localFieldId } },
          },
        },
      },
    }) as any;

  it.each(['director-lf', 'assistant-lf', 'admin', 'super-admin'])(
    '%s anchored to a Local Field configures its own',
    (role) => {
      expect(describeInsuranceConfigViewer(profile(role, 73))).toEqual({
        can_configure: true,
        config_local_field_id: 73,
        can_choose_config_field: false,
      });
    },
  );

  it('super-admin without a Local Field chooses the field', () => {
    expect(describeInsuranceConfigViewer(profile('super-admin'))).toEqual({
      can_configure: true,
      config_local_field_id: null,
      can_choose_config_field: true,
    });
  });

  it.each(['admin', 'assistant-lf', 'director-union'])(
    '%s without a Local Field (or without a configuring role) cannot configure',
    (role) => {
      expect(describeInsuranceConfigViewer(profile(role))).toEqual({
        can_configure: false,
        config_local_field_id: null,
        can_choose_config_field: false,
      });
    },
  );

  it('refuses union / division roles even when anchored to a Local Field', () => {
    expect(
      describeInsuranceConfigViewer(profile('director-union', 5)).can_configure,
    ).toBe(false);
  });

  it('agrees with the resolver on every combination', () => {
    const roles = [
      'director-lf',
      'assistant-lf',
      'admin',
      'assistant-admin',
      'super-admin',
      'director-union',
      'pastor',
    ];
    for (const role of roles) {
      for (const field of [undefined, 9]) {
        const p = profile(role, field);
        let resolves = true;
        try {
          resolver.resolve(p, field === undefined ? 123 : undefined);
        } catch {
          resolves = false;
        }
        expect(describeInsuranceConfigViewer(p).can_configure).toBe(resolves);
      }
    }
  });
});
