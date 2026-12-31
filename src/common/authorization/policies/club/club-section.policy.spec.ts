import { ErrorCode } from '../../../errors/error-codes';
import type { PolicyContext } from '../resource-policy';
import { InstanceScopeValidator } from '../scope/instance-scope';
import { ClubSectionPolicy } from './club-section.policy';

const section = { club_section_id: 5, main_club_id: 10, club_type_id: 2 };
const row = section;

describe('ClubSectionPolicy', () => {
  const build = (found: unknown, canManage: boolean) => {
    const prisma = {
      club_sections: { findUnique: jest.fn().mockResolvedValue(found) },
    } as any;
    const authorizationContext = {
      canManageClub: jest.fn().mockResolvedValue(canManage),
    } as any;
    return new ClubSectionPolicy(
      prisma,
      new InstanceScopeValidator(prisma, authorizationContext),
    );
  };
  const ctx = (): PolicyContext => ({
    userId: 'user-1',
    request: { params: { sectionId: '5' } },
    resolved: {
      authorization: { effective: { scope: { club: null } } },
    } as any,
    requirement: { permissions: ['x:y'], mode: 'all' },
    resource: { type: 'club_section' },
  });

  it('handles the club_section resource type', () => {
    expect(build(row, true).type).toBe('club_section');
  });

  it('throws 404 when the resource does not exist', async () => {
    await expect(build(null, true).resolve(ctx())).rejects.toMatchObject({
      status: 404,
      code: ErrorCode.CLUB_SECTION_NOT_FOUND,
    });
  });

  it('allows when the actor can manage the club', async () => {
    await expect(build(row, true).resolve(ctx())).resolves.toBe(true);
  });

  it('denies with GUARD_CLUB_SCOPE_REQUIRED otherwise', async () => {
    await expect(build(row, false).resolve(ctx())).rejects.toMatchObject({
      status: 403,
      code: ErrorCode.GUARD_CLUB_SCOPE_REQUIRED,
    });
  });

  describe('coordinatorSections opt-in', () => {
    const coordinatorCtx = (): PolicyContext => ({
      ...ctx(),
      resource: { type: 'club_section', coordinatorSections: true },
    });
    const buildCoordinator = (covers: boolean) => {
      const prisma = {
        club_sections: { findUnique: jest.fn().mockResolvedValue(row) },
      } as any;
      const scopes = new InstanceScopeValidator(prisma, {
        canManageClub: jest.fn().mockResolvedValue(false),
      } as any);
      jest.spyOn(scopes, 'coordinatorSectionsCheck').mockReturnValue({
        requirement: { permissions: ['x:y'], mode: 'all' },
        clubAuthority: false,
      });
      const covered = jest
        .spyOn(scopes, 'coordinatorCoversSection')
        .mockResolvedValue(covers);
      return { policy: new ClubSectionPolicy(prisma, scopes), covered };
    };

    it('allows a coordinator whose assignments cover the section', async () => {
      const { policy, covered } = buildCoordinator(true);
      const context = coordinatorCtx();
      await expect(policy.resolve(context)).resolves.toBe(true);
      expect(covered).toHaveBeenCalledWith(
        'user-1',
        context.resolved,
        context.requirement,
        5,
      );
      expect(context.request.coordinatorSectionGrant).toBe(true);
    });

    it('denies a coordinator whose assignments do not cover the section', async () => {
      const { policy } = buildCoordinator(false);
      await expect(policy.resolve(coordinatorCtx())).rejects.toMatchObject({
        status: 403,
        code: ErrorCode.GUARD_CLUB_SCOPE_REQUIRED,
      });
    });
  });

  describe('pastorDistrict opt-in', () => {
    const PASTOR_ID = 'pastor-1';
    const buildPastor = (opts: {
      districts?: number[];
      clubDistrict?: number;
      found?: unknown;
    }) => {
      const prisma = {
        club_sections: {
          findUnique: jest
            .fn()
            .mockResolvedValue(opts.found === undefined ? row : opts.found),
        },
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
              active: true,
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
      } as any;
      const scopes = new InstanceScopeValidator(prisma, {
        canManageClub: jest.fn().mockResolvedValue(false),
      } as any);
      return new ClubSectionPolicy(prisma, scopes);
    };
    const pastorCtx = (
      roles = ['pastor'],
      pastorDistrict = true,
      clubId = '10',
    ): PolicyContext => ({
      userId: PASTOR_ID,
      request: { params: { sectionId: '5', clubId } },
      resolved: {
        authorization: {
          grants: {
            global_roles: roles.map((role_name) => ({ role_name })),
            club_assignments: [],
          },
          effective: { scope: { club: null } },
        },
      } as any,
      requirement: { permissions: ['x:y'], mode: 'all' },
      resource: {
        type: 'club_section',
        clubIdParam: 'clubId',
        ...(pastorDistrict ? { pastorDistrict: true } : {}),
      },
    });

    it('admits a pastor whose district holds the club and flags the grant', async () => {
      const context = pastorCtx();
      await expect(
        buildPastor({ districts: [3], clubDistrict: 3 }).resolve(context),
      ).resolves.toBe(true);
      expect(context.request.pastorDistrictGrant).toBe(true);
    });

    it('denies a pastor whose districts do not hold the club', async () => {
      const context = pastorCtx();
      await expect(
        buildPastor({ districts: [4], clubDistrict: 3 }).resolve(context),
      ).rejects.toMatchObject({
        status: 403,
        code: ErrorCode.GUARD_CLUB_SCOPE_REQUIRED,
      });
      expect(context.request.pastorDistrictGrant).toBeUndefined();
    });

    it('keeps denying a non-pastor and a route that did not opt in', async () => {
      const served = { districts: [3], clubDistrict: 3 };
      await expect(
        buildPastor(served).resolve(pastorCtx(['coordinator'])),
      ).rejects.toMatchObject({ code: ErrorCode.GUARD_CLUB_SCOPE_REQUIRED });
      await expect(
        buildPastor(served).resolve(pastorCtx(['pastor'], false)),
      ).rejects.toMatchObject({ code: ErrorCode.GUARD_CLUB_SCOPE_REQUIRED });
    });

    it('still answers 404 when the section belongs to another club', async () => {
      await expect(
        buildPastor({ districts: [3], clubDistrict: 3 }).resolve(
          pastorCtx(['pastor'], true, '99'),
        ),
      ).rejects.toMatchObject({
        status: 404,
        code: ErrorCode.CLUB_SECTION_NOT_FOUND,
      });
    });
  });
});
