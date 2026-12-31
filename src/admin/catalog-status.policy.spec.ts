import { ErrorCode } from '../common/errors/error-codes';
import type { AuthorizationSnapshot } from '../common/services/authorization-context.service';
import {
  canChangeCatalogStatus,
  resolveCatalogStatusChange,
} from './catalog-status.policy';

const snapshot = (
  roleName: string,
  permissions: string[],
  direct: string[] = [],
): AuthorizationSnapshot =>
  ({
    grants: {
      global_roles: [{ role_name: roleName, permissions }],
      club_assignments: [],
      direct_permissions: direct,
    },
  }) as unknown as AuthorizationSnapshot;

describe('canChangeCatalogStatus', () => {
  const route = { deletePermission: 'catalogs:delete' };

  it('is false when the guard stored no authorization snapshot', () => {
    expect(canChangeCatalogStatus({}, route)).toBe(false);
  });

  it('is false for an admin that lacks the delete permission', () => {
    const request = { authorization: snapshot('admin', ['catalogs:update']) };
    expect(canChangeCatalogStatus(request, route)).toBe(false);
  });

  it('is true when a global role carries the delete permission', () => {
    const request = {
      authorization: snapshot('super-admin', ['catalogs:delete']),
    };
    expect(canChangeCatalogStatus(request, route)).toBe(true);
  });

  it('is true when the delete permission is granted directly', () => {
    const request = {
      authorization: snapshot('admin', [], ['catalogs:delete']),
    };
    expect(canChangeCatalogStatus(request, route)).toBe(true);
  });

  it('does not accept a different resource delete permission', () => {
    const request = {
      authorization: snapshot('admin', ['honors:delete']),
    };
    expect(canChangeCatalogStatus(request, route)).toBe(false);
  });

  describe('super-admin only routes', () => {
    const superOnly = { ...route, superAdminOnly: true };

    it('rejects a non super-admin even with the permission', () => {
      const request = {
        authorization: snapshot('admin', ['catalogs:delete']),
      };
      expect(canChangeCatalogStatus(request, superOnly)).toBe(false);
    });

    it('accepts a super-admin with the permission', () => {
      const request = {
        authorization: snapshot('super-admin', ['catalogs:delete']),
      };
      expect(canChangeCatalogStatus(request, superOnly)).toBe(true);
    });

    it('rejects a super-admin lacking the permission', () => {
      const request = { authorization: snapshot('super-admin', []) };
      expect(canChangeCatalogStatus(request, superOnly)).toBe(false);
    });
  });
});

describe('resolveCatalogStatusChange', () => {
  it('ignores a missing or unchanged value, whatever the permission', () => {
    expect(resolveCatalogStatusChange(true, undefined, false)).toBe('none');
    expect(resolveCatalogStatusChange(true, true, false)).toBe('none');
    expect(resolveCatalogStatusChange(false, false, false)).toBe('none');
  });

  it('throws 403 with the status code when the actor cannot change it', () => {
    expect.assertions(2);
    try {
      resolveCatalogStatusChange(true, false, false);
    } catch (error) {
      expect((error as { code: ErrorCode }).code).toBe(
        ErrorCode.ADMIN_CATALOG_STATUS_FORBIDDEN,
      );
      expect((error as { getStatus(): number }).getStatus()).toBe(403);
    }
  });

  it('reports the direction of an allowed change', () => {
    expect(resolveCatalogStatusChange(true, false, true)).toBe('deactivate');
    expect(resolveCatalogStatusChange(false, true, true)).toBe('activate');
  });
});
