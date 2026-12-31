import {
  assertReviewerCanAccessLocalField,
  resolveReviewerAccess,
} from './reviewer-scope';

const errors = {
  reviewerNotFound: () => new Error('not-found'),
  scopeRequired: () => new Error('scope-required'),
};

function prismaWith(roles: string[], localFieldId: number | null) {
  return {
    users: {
      findUnique: jest.fn().mockResolvedValue({
        local_field_id: localFieldId,
        users_roles: roles.map((role_name) => ({ roles: { role_name } })),
      }),
    },
  } as never;
}

describe('resolveReviewerAccess', () => {
  it('keeps super-admin national', async () => {
    await expect(
      resolveReviewerAccess(prismaWith(['super-admin'], null), 'u', errors),
    ).resolves.toEqual({ global: true, localFieldId: null, superAdmin: true });
  });

  it.each(['admin', 'assistant-admin'])(
    'limits %s with a local field to it',
    async (role) => {
      const access = await resolveReviewerAccess(
        prismaWith([role], 7),
        'u',
        errors,
      );
      expect(access).toEqual({
        global: false,
        localFieldId: 7,
        superAdmin: false,
      });
      expect(() =>
        assertReviewerCanAccessLocalField(access, 8, () => new Error('denied')),
      ).toThrow('denied');
    },
  );

  it.each(['admin', 'assistant-admin'])(
    'gives %s without a local field no reach',
    async (role) => {
      await expect(
        resolveReviewerAccess(prismaWith([role], null), 'u', errors),
      ).rejects.toThrow('scope-required');
    },
  );
});
