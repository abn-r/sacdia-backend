import { resolveOrderActor } from './order-actor';

describe('resolveOrderActor admin reach', () => {
  const request = (role: string, localFieldId?: number) =>
    ({
      user: { sub: 'user-1' },
      authorizationProfile: {
        authorization: {
          grants: { global_roles: [{ role_name: role }], club_assignments: [] },
          active_assignment: null,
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
    }) as any;

  it('keeps super-admin national', () => {
    expect(resolveOrderActor(request('super-admin'))).toMatchObject({
      globalAccess: true,
      canReview: true,
    });
  });

  it.each(['admin', 'assistant-admin'])(
    'gives %s without a local field no reach',
    (role) => {
      expect(resolveOrderActor(request(role))).toMatchObject({
        globalAccess: false,
        canReview: false,
      });
    },
  );

  it('limits admin with a local field to it', () => {
    expect(resolveOrderActor(request('admin', 7))).toMatchObject({
      globalAccess: false,
      localFieldId: 7,
      canReview: true,
    });
  });
});
