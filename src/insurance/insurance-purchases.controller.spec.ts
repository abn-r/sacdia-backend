import { AUTHORIZATION_RESOURCE_KEY } from '../common/decorators/authorization-resource.decorator';
import { InsurancePurchasesController } from './insurance-purchases.controller';

describe('InsurancePurchasesController', () => {
  const controller = new InsurancePurchasesController({} as any, {} as any);

  it('declares a valid authorization resource for private purchase proof reads', () => {
    expect(
      Reflect.getMetadata(AUTHORIZATION_RESOURCE_KEY, controller.getProof),
    ).toEqual({ type: 'active_assignment' });
  });

  it('declares a valid authorization resource for purchase reads', () => {
    expect(
      Reflect.getMetadata(AUTHORIZATION_RESOURCE_KEY, controller.get),
    ).toEqual({ type: 'active_assignment' });
  });

  it('does not treat pending club assignments as section scope', () => {
    const actor = (controller as any).resolveActor(
      {
        user: { sub: 'user-1' },
        authorizationProfile: {
          authorization: {
            grants: {
              global_roles: [],
              club_assignments: [
                {
                  assignment_id: 'pending-1',
                  status: 'pending',
                  section: { club_section_id: 9 },
                  scope: { local_field: { id: 7 } },
                },
              ],
            },
            effective: { scope: { global: {} } },
          },
        },
      },
      9,
    );

    expect(actor.sectionIds).toEqual([]);
    expect(actor.localFieldId).toBeUndefined();
  });

  describe('admin reach', () => {
    const request = (role: string, localFieldId?: number) => ({
      user: { sub: 'user-1' },
      authorizationProfile: {
        authorization: {
          grants: { global_roles: [{ role_name: role }], club_assignments: [] },
          effective: {
            scope: {
              global:
                localFieldId === undefined
                  ? {}
                  : { local_field: { id: localFieldId } },
            },
          },
        },
      },
    });

    it('keeps super-admin national', () => {
      const actor = (controller as any).resolveActor(
        request('super-admin'),
        undefined,
        true,
      );
      expect(actor).toMatchObject({ globalAccess: true, canReview: true });
    });

    it('gives admin without a local field no reach', () => {
      const actor = (controller as any).resolveActor(
        request('admin'),
        undefined,
        true,
      );
      expect(actor).toMatchObject({ globalAccess: false, canReview: false });
    });

    it('limits admin with a local field to it', () => {
      const actor = (controller as any).resolveActor(
        request('admin', 7),
        undefined,
        true,
      );
      expect(actor).toMatchObject({
        globalAccess: false,
        localFieldId: 7,
        canReview: true,
      });
    });
  });
});
