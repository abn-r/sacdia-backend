import { ErrorCode } from '../../../errors/error-codes';
import {
  CamporeeScopeLoader,
  TerritoryScopeValidator,
} from '../scope/territory-scope';
import {
  buildAuthorizationContext,
  buildCtx,
  buildHierarchy,
  buildResolvedWithRole,
  unionRow,
} from '../scope/territory-scope.testing';
import { UnionCamporeePolicy } from './union-camporee.policy';

describe('UnionCamporeePolicy', () => {
  const build = (found: unknown, canAccess: boolean) => {
    const prisma = {
      union_camporees: { findUnique: jest.fn().mockResolvedValue(found) },
      union_camporee_local_fields: {
        findFirst: jest.fn().mockResolvedValue(null),
      },
    } as any;
    const hierarchy = buildHierarchy();
    return new UnionCamporeePolicy(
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
      { type: 'union_camporee', idParam: 'unionCamporeeId' },
      { params: { unionCamporeeId: '4' } },
    );

  it('handles the union_camporee resource type', () => {
    expect(build(unionRow, true).type).toBe('union_camporee');
  });

  it('throws 404 when the union camporee does not exist', async () => {
    await expect(build(null, true).resolve(ctx())).rejects.toMatchObject({
      status: 404,
      code: ErrorCode.CAMPOREE_UNION_CAMPOREE_NOT_FOUND,
    });
  });

  it('allows when the actor can access the hierarchy scope', async () => {
    await expect(build(unionRow, true).resolve(ctx())).resolves.toBe(true);
  });

  it('denies with GUARD_CLUB_SCOPE_REQUIRED otherwise', async () => {
    await expect(build(unionRow, false).resolve(ctx())).rejects.toMatchObject({
      status: 403,
      code: ErrorCode.GUARD_CLUB_SCOPE_REQUIRED,
    });
  });

  describe('participating local field vs organizer-only routes', () => {
    const buildParticipant = () => {
      const prisma = {
        union_camporees: { findUnique: jest.fn().mockResolvedValue(unionRow) },
        union_camporee_local_fields: {
          findFirst: jest.fn().mockResolvedValue({ local_field_id: 5 }),
        },
      } as any;
      const hierarchy = buildHierarchy();
      return new UnionCamporeePolicy(
        new TerritoryScopeValidator(
          buildAuthorizationContext(false),
          prisma,
          hierarchy,
        ),
        new CamporeeScopeLoader(prisma, hierarchy),
      );
    };
    const ctxFor = (method: string, organizerOnly?: boolean) =>
      buildCtx(
        {
          type: 'union_camporee',
          idParam: 'unionCamporeeId',
          ...(organizerOnly ? { organizerOnly } : {}),
        },
        { method, params: { unionCamporeeId: '4' } },
        buildResolvedWithRole('director-lf', { local_field: 5 }),
      );

    it('denies the participant LF on organizerOnly writes', async () => {
      await expect(
        buildParticipant().resolve(ctxFor('POST', true)),
      ).rejects.toMatchObject({ code: ErrorCode.GUARD_CLUB_SCOPE_REQUIRED });
    });

    it('keeps participant LF reads on organizerOnly routes', async () => {
      await expect(
        buildParticipant().resolve(ctxFor('GET', true)),
      ).resolves.toBe(true);
    });

    it('keeps participant LF writes on regular union routes (clubs, payments)', async () => {
      await expect(buildParticipant().resolve(ctxFor('POST'))).resolves.toBe(
        true,
      );
    });

    it('lets the organizing union write organizerOnly routes', async () => {
      await expect(
        build(unionRow, true).resolve(ctxFor('POST', true)),
      ).resolves.toBe(true);
    });
  });
});
