import { ErrorCode } from '../../../errors/error-codes';
import {
  CamporeeScopeLoader,
  TerritoryScopeValidator,
} from '../scope/territory-scope';
import {
  buildAuthorizationContext,
  buildCtx,
  buildResolvedWithRole,
  buildHierarchy,
  camporeeRow,
} from '../scope/territory-scope.testing';
import { CamporeePolicy } from './camporee.policy';

describe('CamporeePolicy', () => {
  const build = (found: unknown, canAccess: boolean) => {
    const prisma = {
      local_camporees: { findUnique: jest.fn().mockResolvedValue(found) },
    } as any;
    const hierarchy = buildHierarchy();
    return new CamporeePolicy(
      new TerritoryScopeValidator(
        buildAuthorizationContext(canAccess),
        prisma,
        hierarchy,
      ),
      new CamporeeScopeLoader(prisma, hierarchy),
    );
  };
  const ctx = () =>
    buildCtx(
      { type: 'camporee', idParam: 'camporeeId' },
      { params: { camporeeId: '8' } },
    );

  it('handles the camporee resource type', () => {
    expect(build(camporeeRow, true).type).toBe('camporee');
  });

  it('throws 404 when the camporee does not exist', async () => {
    await expect(build(null, true).resolve(ctx())).rejects.toMatchObject({
      status: 404,
      code: ErrorCode.CAMPOREE_NOT_FOUND,
    });
  });

  it('allows when the actor can access the hierarchy scope', async () => {
    await expect(build(camporeeRow, true).resolve(ctx())).resolves.toBe(true);
  });

  it('denies with GUARD_CLUB_SCOPE_REQUIRED otherwise', async () => {
    await expect(
      build(camporeeRow, false).resolve(ctx()),
    ).rejects.toMatchObject({
      status: 403,
      code: ErrorCode.GUARD_CLUB_SCOPE_REQUIRED,
    });
  });

  describe('read vs write by HTTP method (organizer-only writes)', () => {
    const request = (method: string) => ({
      method,
      params: { camporeeId: '8' },
    });
    const ctxAs = (method: string, role: string, scope: object) =>
      buildCtx(
        { type: 'camporee', idParam: 'camporeeId' },
        request(method),
        buildResolvedWithRole(role, scope),
      );

    it.each([
      ['director-union', { union: 2 }],
      ['director-dia', { division: 1 }],
    ])(
      'lets %s READ a local camporee of its territory',
      async (role, scope) => {
        await expect(
          build(camporeeRow, true).resolve(ctxAs('GET', role, scope)),
        ).resolves.toBe(true);
      },
    );

    it.each([
      ['director-union', { union: 2 }],
      ['assistant-union', { union: 2 }],
      ['director-dia', { division: 1 }],
      ['assistant-dia', { division: 1 }],
    ])('denies %s WRITE on a local camporee', async (role, scope) => {
      for (const method of ['POST', 'PATCH', 'PUT', 'DELETE']) {
        await expect(
          build(camporeeRow, true).resolve(ctxAs(method, role, scope)),
        ).rejects.toMatchObject({
          status: 403,
          code: ErrorCode.CAMPOREE_LOCAL_FIELD_ACCESS_DENIED,
        });
      }
    });

    it.each([
      ['admin', { union: 2 }],
      ['assistant-admin', { union: 2 }],
      ['admin', { division: 1 }],
      ['assistant-admin', { local_field: 3, union: 2 }],
    ])('lets %s with territory ids WRITE', async (role, scope) => {
      await expect(
        build(camporeeRow, true).resolve(ctxAs('PATCH', role, scope)),
      ).resolves.toBe(true);
    });

    it('lets the owning local field write', async () => {
      await expect(
        build(camporeeRow, true).resolve(
          ctxAs('PATCH', 'director-lf', { local_field: 3 }),
        ),
      ).resolves.toBe(true);
    });

    it('denies another local field (no territory access)', async () => {
      await expect(
        build(camporeeRow, false).resolve(
          ctxAs('PATCH', 'director-lf', { local_field: 99 }),
        ),
      ).rejects.toMatchObject({ code: ErrorCode.GUARD_CLUB_SCOPE_REQUIRED });
    });

    it('lets an unscoped global role (super-admin) write', async () => {
      await expect(
        build(camporeeRow, true).resolve(ctxAs('DELETE', 'super-admin', {})),
      ).resolves.toBe(true);
    });
  });
});
