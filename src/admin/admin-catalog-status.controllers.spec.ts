import type { AuthorizationSnapshot } from '../common/services/authorization-context.service';
import { AdminGeographyController } from './admin-geography.controller';
import { AdminReferenceController } from './admin-reference.controller';

const snapshot = (roleName: string, permissions: string[]) =>
  ({
    grants: {
      global_roles: [{ role_name: roleName, permissions }],
      club_assignments: [],
      direct_permissions: [],
    },
  }) as unknown as AuthorizationSnapshot;

const request = (authorization: AuthorizationSnapshot) =>
  ({ user: { sub: 'actor' }, authorization }) as never;

describe('catalog status wiring in controllers', () => {
  it('geography: passes the church delete permission result to the service', async () => {
    const service = { updateChurch: jest.fn().mockResolvedValue({}) };
    const controller = new AdminGeographyController(service as never);

    await controller.updateChurch(
      1,
      { active: false },
      request(snapshot('admin', ['churches:update'])),
    );
    await controller.updateChurch(
      1,
      { active: false },
      request(snapshot('super-admin', ['churches:delete'])),
    );

    expect(service.updateChurch.mock.calls.map((call) => call[3])).toEqual([
      false,
      true,
    ]);
  });

  it('reference: club types need the delete permission AND super-admin, like their DELETE', async () => {
    const service = { updateClubType: jest.fn().mockResolvedValue({}) };
    const controller = new AdminReferenceController(
      service as never,
      {} as never,
    );

    await controller.updateClubType(
      1,
      { active: false },
      request(snapshot('admin', ['catalogs:delete'])),
    );
    await controller.updateClubType(
      1,
      { active: false },
      request(snapshot('super-admin', ['catalogs:delete'])),
    );

    expect(service.updateClubType.mock.calls.map((call) => call[3])).toEqual([
      false,
      true,
    ]);
  });

  it('reference: summary returns the service payload under data', async () => {
    const service = {
      getCatalogsSummary: jest.fn().mockResolvedValue({ items: [] }),
    };
    const controller = new AdminReferenceController(
      service as never,
      {} as never,
    );

    await expect(controller.getCatalogsSummary()).resolves.toEqual({
      status: 'success',
      data: { items: [] },
    });
  });
});
