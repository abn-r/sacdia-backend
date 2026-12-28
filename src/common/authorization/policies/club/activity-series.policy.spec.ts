import { ErrorCode } from '../../../errors/error-codes';
import type { PolicyContext } from '../resource-policy';
import { InstanceScopeValidator } from '../scope/instance-scope';
import { ActivitySeriesPolicy } from './activity-series.policy';

const section = { club_section_id: 5, main_club_id: 10, club_type_id: 2 };
const single = {
  is_joint: false,
  club_id: 10,
  club_section_id: 5,
  club_sections: section,
  activity_series_sections: [{ club_section_id: 5 }],
};
const joint = {
  ...single,
  is_joint: true,
  activity_series_sections: [{ club_section_id: 5 }, { club_section_id: 6 }],
};

describe('ActivitySeriesPolicy', () => {
  const build = (found: unknown, canManage: boolean) => {
    const prisma = {
      activity_series: { findUnique: jest.fn().mockResolvedValue(found) },
    } as any;
    const authorizationContext = {
      canManageClub: jest.fn().mockResolvedValue(canManage),
    } as any;
    return new ActivitySeriesPolicy(
      prisma,
      new InstanceScopeValidator(prisma, authorizationContext),
    );
  };
  const ctx = (activeSectionId?: number): PolicyContext => ({
    userId: 'user-1',
    request: { params: { seriesId: '4' } },
    resolved: {
      authorization: {
        effective: {
          scope: {
            club: activeSectionId
              ? {
                  club: { club_id: 10 },
                  section: { club_section_id: activeSectionId },
                }
              : null,
          },
        },
      },
    } as any,
    requirement: { permissions: ['x:y'], mode: 'all' },
    resource: { type: 'activity_series' },
  });

  it('handles the activity_series resource type', () => {
    expect(build(single, true).type).toBe('activity_series');
  });

  it('throws 404 when the series does not exist', async () => {
    await expect(build(null, true).resolve(ctx())).rejects.toMatchObject({
      code: ErrorCode.ACTIVITY_SERIES_NOT_FOUND,
    });
  });

  it('allows when the actor can manage the club', async () => {
    await expect(build(single, true).resolve(ctx())).resolves.toBe(true);
  });

  it('denies with GUARD_CLUB_SCOPE_REQUIRED otherwise', async () => {
    await expect(build(single, false).resolve(ctx())).rejects.toMatchObject({
      code: ErrorCode.GUARD_CLUB_SCOPE_REQUIRED,
    });
  });

  it('joint: allows a participating active section', async () => {
    await expect(build(joint, false).resolve(ctx(6))).resolves.toBe(true);
  });

  it('joint: denies a non-participating active section', async () => {
    await expect(build(joint, false).resolve(ctx(9))).rejects.toMatchObject({
      code: ErrorCode.GUARD_CLUB_SCOPE_REQUIRED,
    });
  });

  describe('read-only coordinator and pastor (activities panel B2)', () => {
    const buildRead = (
      found: unknown,
      opts: { covered?: number[]; districts?: number[] } = {},
    ) => {
      const prisma = {
        activity_series: { findUnique: jest.fn().mockResolvedValue(found) },
        club_sections: {
          findUnique: jest.fn().mockResolvedValue({
            active: true,
            club_type_id: 2,
            clubs: { active: true, local_field_id: 1, districlub_type_id: 7 },
          }),
        },
        coordinator_assignments: {
          findFirst: jest.fn(({ where }: any) =>
            Promise.resolve(
              (opts.covered ?? []).includes(where.AND[1].OR[0].club_section_id)
                ? { assignment_id: 'c' }
                : null,
            ),
          ),
        },
        district_investiture_pastors: {
          findMany: jest
            .fn()
            .mockResolvedValue(
              (opts.districts ?? []).map((id) => ({ districlub_type_id: id })),
            ),
        },
        users: {
          findMany: jest
            .fn()
            .mockResolvedValue([
              { user_id: 'user-1', active: true, users_roles: [{ id: 1 }] },
            ]),
        },
        clubs: {
          findFirst: jest.fn(({ where }: any) =>
            Promise.resolve(
              where.districlub_type_id.in.includes(7) ? { club_id: 10 } : null,
            ),
          ),
        },
      } as any;
      const authorizationContext = {
        canManageClub: jest.fn().mockResolvedValue(false),
      } as any;
      return new ActivitySeriesPolicy(
        prisma,
        new InstanceScopeValidator(prisma, authorizationContext),
      );
    };
    const readCtx = (
      role: string,
      flags: { coordinatorSections?: boolean; pastorDistrict?: boolean },
    ): PolicyContext => ({
      userId: 'user-1',
      request: { params: { seriesId: '4' } },
      resolved: {
        authorization: {
          grants: {
            global_roles: [
              { role_name: role, permissions: ['activities:read'] },
            ],
            club_assignments: [],
            direct_permissions: [],
          },
          active_assignment: { assignment_id: null },
          effective: { scope: { club: null } },
        },
      } as any,
      requirement: { permissions: ['activities:read'], mode: 'all' },
      resource: { type: 'activity_series', ...flags },
    });
    const flagsOn = { coordinatorSections: true, pastorDistrict: true };

    it('a coordinator covering one participating section of a joint series reads it', async () => {
      const context = readCtx('coordinator', flagsOn);
      await expect(
        buildRead(joint, { covered: [6] }).resolve(context),
      ).resolves.toBe(true);
      expect(context.request.coordinatorSectionGrant).toBe(true);
      expect(context.request.coordinatorSectionIds).toEqual([6]);
    });

    it('a coordinator covering the owner section of a single series reads it', async () => {
      const context = readCtx('coordinator', flagsOn);
      await expect(
        buildRead(single, { covered: [5] }).resolve(context),
      ).resolves.toBe(true);
      expect(context.request.coordinatorSectionIds).toEqual([5]);
    });

    it('a coordinator covering no participating section is refused', async () => {
      await expect(
        buildRead(joint, { covered: [9] }).resolve(
          readCtx('coordinator', flagsOn),
        ),
      ).rejects.toMatchObject({ code: ErrorCode.GUARD_CLUB_SCOPE_REQUIRED });
    });

    it('without the flags a covering coordinator is refused', async () => {
      await expect(
        buildRead(joint, { covered: [5, 6] }).resolve(
          readCtx('coordinator', {}),
        ),
      ).rejects.toMatchObject({ code: ErrorCode.GUARD_CLUB_SCOPE_REQUIRED });
    });

    it('the pastor of the club district reads the series', async () => {
      const context = readCtx('pastor', flagsOn);
      await expect(
        buildRead(joint, { districts: [7] }).resolve(context),
      ).resolves.toBe(true);
      expect(context.request.pastorDistrictGrant).toBe(true);
    });

    it('a pastor of another district, or without the flag, is refused', async () => {
      await expect(
        buildRead(joint, { districts: [8] }).resolve(
          readCtx('pastor', flagsOn),
        ),
      ).rejects.toMatchObject({ code: ErrorCode.GUARD_CLUB_SCOPE_REQUIRED });
      await expect(
        buildRead(joint, { districts: [7] }).resolve(readCtx('pastor', {})),
      ).rejects.toMatchObject({ code: ErrorCode.GUARD_CLUB_SCOPE_REQUIRED });
    });
  });
});
