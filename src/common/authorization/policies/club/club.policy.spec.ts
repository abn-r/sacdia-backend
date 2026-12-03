import { ErrorCode } from '../../../errors/error-codes';
import type { PolicyContext } from '../resource-policy';
import { ClubPolicy } from './club.policy';

describe('ClubPolicy', () => {
  const build = (canManage: boolean) => {
    const authorizationContext = {
      canManageClub: jest.fn().mockResolvedValue(canManage),
    } as any;
    return new ClubPolicy(authorizationContext);
  };
  const ctx = (params: object, activeClubId?: number): PolicyContext => ({
    userId: 'user-1',
    request: { params },
    resolved: {
      authorization: {
        effective: {
          scope: {
            club: activeClubId ? { club: { club_id: activeClubId } } : null,
          },
        },
      },
    } as any,
    requirement: { permissions: ['x:y'], mode: 'all' },
    resource: { type: 'club' },
  });

  it('handles the club resource type', () => {
    expect(build(false).type).toBe('club');
  });

  it('allows a member of the requested club without a hierarchy lookup', async () => {
    await expect(build(false).resolve(ctx({ clubId: '10' }, 10))).resolves.toBe(
      true,
    );
  });

  it('allows when the actor can manage the club', async () => {
    await expect(build(true).resolve(ctx({ clubId: '10' }))).resolves.toBe(
      true,
    );
  });

  it('denies with GUARD_CLUB_SCOPE_REQUIRED otherwise', async () => {
    await expect(
      build(false).resolve(ctx({ clubId: '10' })),
    ).rejects.toMatchObject({ code: ErrorCode.GUARD_CLUB_SCOPE_REQUIRED });
  });

  it('denies when the club id is missing', async () => {
    await expect(build(true).resolve(ctx({}))).rejects.toMatchObject({
      code: ErrorCode.GUARD_CLUB_SCOPE_REQUIRED,
    });
  });

  describe('coordinatorSections opt-in', () => {
    const buildWithScopes = (opts: {
      canManage?: boolean;
      check?: { clubAuthority: boolean };
      sections?: number[];
      covered?: number[];
      coordinatorRole?: boolean;
    }) => {
      const authorizationContext = {
        canManageClub: jest.fn().mockResolvedValue(opts.canManage ?? false),
      } as any;
      const prisma = {
        club_sections: {
          findMany: jest
            .fn()
            .mockImplementation(({ where }: any) =>
              Promise.resolve(
                (opts.sections ?? [])
                  .filter(
                    (id) =>
                      where.club_section_id === undefined ||
                      where.club_section_id === id,
                  )
                  .map((id) => ({ club_section_id: id })),
              ),
            ),
        },
      } as any;
      const scopes = {
        coordinatorRoleCarries: jest
          .fn()
          .mockReturnValue(opts.coordinatorRole ?? true),
        coordinatorSectionsCheck: jest.fn().mockReturnValue(
          opts.check
            ? {
                requirement: { permissions: ['x:y'], mode: 'all' },
                ...opts.check,
              }
            : undefined,
        ),
        coordinatorCoversSection: jest
          .fn()
          .mockImplementation(
            (_u: string, _r: unknown, _q: unknown, id: number) =>
              Promise.resolve((opts.covered ?? []).includes(id)),
          ),
      } as any;
      return {
        policy: new ClubPolicy(authorizationContext, prisma, scopes),
        prisma,
        scopes,
      };
    };
    const optIn = (
      params: object,
      activeClubId?: number,
      idParam?: string,
    ): PolicyContext => {
      const base = ctx(params, activeClubId);
      return {
        ...base,
        resource: { type: 'club', coordinatorSections: true, idParam },
      };
    };

    it('keeps the club rule when the route did not opt in', async () => {
      const { policy, prisma } = buildWithScopes({ covered: [1] });
      await expect(policy.resolve(ctx({ clubId: '10' }))).rejects.toMatchObject(
        { code: ErrorCode.GUARD_CLUB_SCOPE_REQUIRED },
      );
      expect(prisma.club_sections.findMany).not.toHaveBeenCalled();
    });

    it('lets club authority in without narrowing the sections', async () => {
      const { policy, prisma } = buildWithScopes({
        check: { clubAuthority: true },
      });
      const context = optIn({ clubId: '10' }, 10);
      await expect(policy.resolve(context)).resolves.toBe(true);
      expect(context.request.coordinatorSectionGrant).toBeUndefined();
      expect(prisma.club_sections.findMany).not.toHaveBeenCalled();
    });

    it('ignores the club branches when only a coordinator role carries the permission', async () => {
      const { policy } = buildWithScopes({
        canManage: true,
        check: { clubAuthority: false },
        sections: [1, 2],
        covered: [],
      });
      await expect(
        policy.resolve(optIn({ clubId: '10' }, 10)),
      ).rejects.toMatchObject({ code: ErrorCode.GUARD_CLUB_SCOPE_REQUIRED });
    });

    it('denies without loading sections when no coordinator role carries the permission', async () => {
      const { policy, prisma } = buildWithScopes({
        check: { clubAuthority: true },
        sections: [1],
        covered: [1],
        coordinatorRole: false,
      });
      await expect(
        policy.resolve(optIn({ clubId: '10' })),
      ).rejects.toMatchObject({ code: ErrorCode.GUARD_CLUB_SCOPE_REQUIRED });
      expect(prisma.club_sections.findMany).not.toHaveBeenCalled();
    });

    it('grants a coordinator the covered sections only', async () => {
      const { policy, prisma } = buildWithScopes({
        check: { clubAuthority: false },
        sections: [1, 2, 3],
        covered: [2, 3],
      });
      const context = optIn({ clubId: '10' });
      await expect(policy.resolve(context)).resolves.toBe(true);
      expect(context.request).toMatchObject({
        coordinatorSectionGrant: true,
        coordinatorSectionIds: [2, 3],
      });
      expect(prisma.club_sections.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { main_club_id: 10, active: true },
        }),
      );
    });

    it('falls back to the coordinator path when club authority does not reach the club', async () => {
      const { policy } = buildWithScopes({
        check: { clubAuthority: true },
        sections: [1],
        covered: [1],
      });
      const context = optIn({ clubId: '10' });
      await expect(policy.resolve(context)).resolves.toBe(true);
      expect(context.request.coordinatorSectionIds).toEqual([1]);
    });

    it('needs the route section itself when idParam is set', async () => {
      const { policy, prisma } = buildWithScopes({
        check: { clubAuthority: false },
        sections: [1, 2],
        covered: [1],
      });
      const covered = optIn(
        { clubId: '10', sectionId: '1' },
        undefined,
        'sectionId',
      );
      await expect(policy.resolve(covered)).resolves.toBe(true);
      expect(covered.request.coordinatorSectionIds).toEqual([1]);
      expect(prisma.club_sections.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { main_club_id: 10, active: true, club_section_id: 1 },
        }),
      );

      await expect(
        policy.resolve(
          optIn({ clubId: '10', sectionId: '2' }, undefined, 'sectionId'),
        ),
      ).rejects.toMatchObject({ code: ErrorCode.GUARD_CLUB_SCOPE_REQUIRED });
    });
  });
});
