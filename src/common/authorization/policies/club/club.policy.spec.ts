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

  describe('routes that name a section (idParam)', () => {
    const sectionCtx = (
      activeSectionId: number | undefined,
      requestedSectionId: string,
    ): PolicyContext => ({
      userId: 'user-1',
      request: { params: { clubId: '10', sectionId: requestedSectionId } },
      resolved: {
        authorization: {
          effective: {
            scope: {
              club:
                activeSectionId === undefined
                  ? null
                  : {
                      club: { club_id: 10 },
                      section: { club_section_id: activeSectionId },
                    },
            },
          },
        },
      } as any,
      requirement: { permissions: ['club_roles:read'], mode: 'all' },
      resource: { type: 'club', clubIdParam: 'clubId', idParam: 'sectionId' },
    });

    it('admits a club role of that section', async () => {
      await expect(build(false).resolve(sectionCtx(30, '30'))).resolves.toBe(
        true,
      );
    });

    it('refuses a club role of another section of the same club', async () => {
      await expect(
        build(false).resolve(sectionCtx(31, '30')),
      ).rejects.toMatchObject({ code: ErrorCode.GUARD_CLUB_SCOPE_REQUIRED });
    });

    it('keeps the whole club for a territorial actor', async () => {
      await expect(
        build(true).resolve(sectionCtx(undefined, '30')),
      ).resolves.toBe(true);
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

  describe('pastorDistrict opt-in', () => {
    const PASTOR_ID = 'pastor-1';

    const buildForPastor = (opts: {
      districts?: number[];
      clubDistrict?: number;
      eligible?: boolean;
      canManage?: boolean;
    }) => {
      const authorizationContext = {
        canManageClub: jest.fn().mockResolvedValue(opts.canManage ?? false),
      } as any;
      const prisma = {
        district_investiture_pastors: {
          findMany: jest
            .fn()
            .mockResolvedValue(
              (opts.districts ?? []).map((id) => ({ districlub_type_id: id })),
            ),
        },
        users: {
          findMany: jest.fn().mockResolvedValue([
            {
              user_id: PASTOR_ID,
              active: opts.eligible ?? true,
              users_roles: [{ user_role_id: 'r-1' }],
            },
          ]),
        },
        clubs: {
          findFirst: jest
            .fn()
            .mockImplementation(({ where }: any) =>
              Promise.resolve(
                opts.clubDistrict !== undefined &&
                  where.districlub_type_id.in.includes(opts.clubDistrict)
                  ? { club_id: where.club_id }
                  : null,
              ),
            ),
        },
        club_sections: { findMany: jest.fn().mockResolvedValue([]) },
      } as any;
      const scopes = {
        coordinatorRoleCarries: jest.fn().mockReturnValue(false),
        coordinatorSectionsCheck: jest.fn().mockReturnValue({
          requirement: { permissions: ['clubs:read'], mode: 'all' },
          clubAuthority: true,
        }),
        coordinatorCoversSection: jest.fn().mockResolvedValue(false),
      } as any;
      return {
        policy: new ClubPolicy(authorizationContext, prisma, scopes),
        prisma,
      };
    };

    const pastorCtx = (
      roles: string[] = ['pastor'],
      pastorDistrict = true,
    ): PolicyContext => ({
      userId: PASTOR_ID,
      request: { params: { clubId: '10' } },
      resolved: {
        authorization: {
          grants: {
            global_roles: roles.map((role_name) => ({ role_name })),
            club_assignments: [],
          },
          effective: { scope: { club: null } },
        },
      } as any,
      requirement: { permissions: ['clubs:read'], mode: 'all' },
      resource: {
        type: 'club',
        coordinatorSections: true,
        ...(pastorDistrict ? { pastorDistrict: true } : {}),
      },
    });

    it('admits a pastor whose district holds the club, read-only and unnarrowed', async () => {
      const { policy, prisma } = buildForPastor({
        districts: [7],
        clubDistrict: 7,
      });
      const context = pastorCtx();

      await expect(policy.resolve(context)).resolves.toBe(true);
      expect(context.request.pastorDistrictGrant).toBe(true);
      expect(context.request.coordinatorSectionGrant).toBeUndefined();
      expect(prisma.clubs.findFirst).toHaveBeenCalledWith({
        where: { club_id: 10, districlub_type_id: { in: [7] } },
        select: { club_id: true },
      });
    });

    it('denies a club outside the districts the pastor serves', async () => {
      const { policy } = buildForPastor({ districts: [7], clubDistrict: 8 });

      await expect(policy.resolve(pastorCtx())).rejects.toMatchObject({
        code: ErrorCode.GUARD_CLUB_SCOPE_REQUIRED,
      });
    });

    it('denies a pastor who can no longer authorize (inactive account)', async () => {
      const { policy, prisma } = buildForPastor({
        districts: [7],
        clubDistrict: 7,
        eligible: false,
      });

      await expect(policy.resolve(pastorCtx())).rejects.toMatchObject({
        code: ErrorCode.GUARD_CLUB_SCOPE_REQUIRED,
      });
      expect(prisma.clubs.findFirst).not.toHaveBeenCalled();
    });

    it('denies an actor without the pastor role, even with district rows', async () => {
      const { policy, prisma } = buildForPastor({
        districts: [7],
        clubDistrict: 7,
      });

      await expect(
        policy.resolve(pastorCtx(['coordinator'])),
      ).rejects.toMatchObject({ code: ErrorCode.GUARD_CLUB_SCOPE_REQUIRED });
      expect(
        prisma.district_investiture_pastors.findMany,
      ).not.toHaveBeenCalled();
    });

    it('admits a pastor of the district on a section-scoped route (members)', async () => {
      const { policy } = buildForPastor({ districts: [7], clubDistrict: 7 });
      const context: PolicyContext = {
        ...pastorCtx(),
        request: { params: { clubId: '10', sectionId: '2' } },
        resource: {
          type: 'club',
          clubIdParam: 'clubId',
          idParam: 'sectionId',
          coordinatorSections: true,
          pastorDistrict: true,
        },
      };

      await expect(policy.resolve(context)).resolves.toBe(true);
      expect(context.request.pastorDistrictGrant).toBe(true);
    });

    it('denies a pastor of another district on a section-scoped route (members)', async () => {
      const { policy } = buildForPastor({ districts: [7], clubDistrict: 8 });
      const context: PolicyContext = {
        ...pastorCtx(),
        request: { params: { clubId: '10', sectionId: '2' } },
        resource: {
          type: 'club',
          clubIdParam: 'clubId',
          idParam: 'sectionId',
          coordinatorSections: true,
          pastorDistrict: true,
        },
      };

      await expect(policy.resolve(context)).rejects.toMatchObject({
        code: ErrorCode.GUARD_CLUB_SCOPE_REQUIRED,
      });
    });

    it('keeps the generic rule on routes that did not opt in', async () => {
      const { policy, prisma } = buildForPastor({
        districts: [7],
        clubDistrict: 7,
      });

      await expect(
        policy.resolve(pastorCtx(['pastor'], false)),
      ).rejects.toMatchObject({ code: ErrorCode.GUARD_CLUB_SCOPE_REQUIRED });
      expect(
        prisma.district_investiture_pastors.findMany,
      ).not.toHaveBeenCalled();
    });

    it('does not mark the pastor grant when club authority already lets the actor in', async () => {
      const { policy, prisma } = buildForPastor({
        districts: [7],
        clubDistrict: 7,
        canManage: true,
      });
      const context = pastorCtx();

      await expect(policy.resolve(context)).resolves.toBe(true);
      expect(context.request.pastorDistrictGrant).toBeUndefined();
      expect(
        prisma.district_investiture_pastors.findMany,
      ).not.toHaveBeenCalled();
    });
  });
});
