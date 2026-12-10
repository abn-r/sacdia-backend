import { resolveOrderActor } from './order-actor';

type GlobalScope = {
  local_field?: { id: number };
  union?: { id: number };
  division?: { id: number };
};

describe('resolveOrderActor admin reach', () => {
  const request = (role: string, localFieldId?: number, extra?: GlobalScope) =>
    ({
      user: { sub: 'user-1' },
      authorizationProfile: {
        authorization: {
          grants: { global_roles: [{ role_name: role }], club_assignments: [] },
          active_assignment: null,
          effective: {
            scope: {
              global: {
                ...(localFieldId === undefined
                  ? {}
                  : { local_field: { id: localFieldId } }),
                ...extra,
              },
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

  describe('territory (read-only reach, never grants review)', () => {
    it('gives a union director its union and no review', () => {
      expect(
        resolveOrderActor(
          request('director-union', undefined, { union: { id: 4 } }),
        ),
      ).toMatchObject({
        territory: { level: 'union', unionId: 4 },
        canReview: false,
        globalAccess: false,
      });
    });

    it('gives a division director its division and no review', () => {
      expect(
        resolveOrderActor(
          request('director-dia', undefined, { division: { id: 2 } }),
        ),
      ).toMatchObject({
        territory: { level: 'division', divisionId: 2 },
        canReview: false,
        globalAccess: false,
      });
    });

    it('gives admin with a union the union tier, without a local field it cannot review', () => {
      expect(
        resolveOrderActor(request('admin', undefined, { union: { id: 4 } })),
      ).toMatchObject({
        territory: { level: 'union', unionId: 4 },
        canReview: false,
      });
    });

    it('keeps admin with union AND local field as reviewer of its field', () => {
      expect(
        resolveOrderActor(request('admin', 7, { union: { id: 4 } })),
      ).toMatchObject({
        territory: { level: 'union', unionId: 4, localFieldId: 7 },
        canReview: true,
        localFieldId: 7,
      });
    });

    it('gives assistant-admin with a local field that field and no review', () => {
      expect(resolveOrderActor(request('assistant-admin', 7))).toMatchObject({
        territory: { level: 'local_field', localFieldId: 7 },
        canReview: false,
        localFieldId: 7,
      });
    });

    it('marks a union role without a union as unconfigured', () => {
      expect(resolveOrderActor(request('director-union')).territory).toEqual({
        level: 'unconfigured',
      });
    });

    it('leaves super-admin national', () => {
      expect(resolveOrderActor(request('super-admin')).territory).toEqual({
        level: 'all',
      });
    });
  });
});
