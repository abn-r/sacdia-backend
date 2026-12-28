import { type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PermissionsGuard } from '../common/guards/permissions.guard';
import { AuthorizationContextService } from '../common/services/authorization-context.service';
import type { ResolvedAuthorizationProfile } from '../common/services/authorization-context.service';
import type { InstitutionalHierarchyService } from '../common/services/institutional-hierarchy.service';
import type { PrismaService } from '../prisma/prisma.service';
import { ErrorCode } from '../common/errors/error-codes';
import { clubAssignmentEffectivityArgs } from '../common/authorization/testing/club-assignment-effectivity.testing';
import { ActivitiesController } from './activities.controller';

/**
 * Activities panel B2 (2026-12-10): who reaches which activity route, through
 * the REAL PermissionsGuard, Reflector, AuthorizationContextService territory
 * ladder and resource policies. Only Prisma and the hierarchy lookup are
 * doubles. Route permissions and resource metadata are read from
 * ActivitiesController, so a decorator change breaks these tests.
 *
 * Permissions mirror prisma/seeds/role-permissions.seed.sql (activities slice):
 * coordinators and the pastor hold activities:read + attendance:read; the
 * counselor holds activities:read + attendance:read + attendance:manage; local
 * field holds every activities/attendance permission; union and division,
 * after the B2 revocation, keep activities:read + attendance:read +
 * attendance:manage only.
 *
 * Fixture: club 100 (union 3, local field 73, district 7) has sections 5 and
 * 6. Activity 7 is joint (owner 5, active instances 5 and 6); activity 8 is a
 * single-section activity of section 6. Series 9 belongs to section 5. The
 * coordinator covers section 5 only; the pastor serves district 7.
 */

const USER = { role_name: 'user', permissions: [], scope: {} };
const READ = ['activities:read', 'attendance:read'];
const LF = [
  'activities:read',
  'activities:create',
  'activities:update',
  'activities:delete',
  'attendance:read',
  'attendance:manage',
];
const UNION_READ_ONLY = [
  'activities:read',
  'attendance:read',
  'attendance:manage',
];
const COUNSELOR = ['activities:read', 'attendance:read', 'attendance:manage'];

type Territory = { division?: number; union?: number; local_field?: number };

function actor(
  globalRoles: Array<{ role_name: string; permissions: string[] }>,
  territory: Territory = {},
  club?: { sectionId: number; permissions: string[] },
): ResolvedAuthorizationProfile {
  const scope = Object.fromEntries(
    Object.entries(territory).map(([key, id]) => [key, { id }]),
  );
  return {
    profile: { user_id: 'actor-1' },
    authorization: {
      grants: {
        global_roles: [
          USER,
          ...globalRoles.map((role) => ({ ...role, scope })),
        ],
        club_assignments: club
          ? [
              {
                assignment_id: 'a-1',
                operational: true,
                permissions: club.permissions,
                scope: {},
              },
            ]
          : [],
        direct_permissions: [],
      },
      active_assignment: { assignment_id: club ? 'a-1' : null },
      effective: {
        permissions: [],
        scope: {
          global: scope,
          club: club
            ? {
                club: { club_id: 100 },
                section: { club_section_id: club.sectionId },
              }
            : null,
        },
      },
    },
  } as unknown as ResolvedAuthorizationProfile;
}

const coordinator = () =>
  actor([{ role_name: 'coordinator', permissions: READ }]);
const zoneCoordinator = () =>
  actor([{ role_name: 'zone-coordinator', permissions: READ }]);
const pastor = () => actor([{ role_name: 'pastor', permissions: READ }]);
const directorLf = () =>
  actor([{ role_name: 'director-lf', permissions: LF }], {
    division: 1,
    union: 3,
    local_field: 73,
  });
const admin = () =>
  actor([{ role_name: 'admin', permissions: LF }], { division: 1, union: 3 });
const directorUnion = (club?: { sectionId: number; permissions: string[] }) =>
  actor(
    [{ role_name: 'director-union', permissions: UNION_READ_ONLY }],
    { division: 1, union: 3 },
    club,
  );
const directorDia = () =>
  actor([{ role_name: 'director-dia', permissions: UNION_READ_ONLY }], {
    division: 1,
  });
const counselor = (sectionId = 5) =>
  actor([], {}, { sectionId, permissions: COUNSELOR });

describe('ActivitiesController route access (activities panel B2)', () => {
  const resolveUserAuthorization = jest.fn();
  const hierarchy = { resolveCurrent: jest.fn() };
  const coveredByCoordinator = new Set([5]);
  const prisma = {
    activities: {
      findUnique: jest.fn(({ where }: { where: { activity_id: number } }) =>
        Promise.resolve(
          where.activity_id === 7
            ? {
                is_joint: true,
                club_section_id: 5,
                club_sections: {
                  club_section_id: 5,
                  main_club_id: 100,
                  club_type_id: 2,
                },
                activity_instances: [
                  { club_section_id: 5 },
                  { club_section_id: 6 },
                ],
              }
            : {
                is_joint: false,
                club_section_id: 6,
                club_sections: {
                  club_section_id: 6,
                  main_club_id: 100,
                  club_type_id: 1,
                },
                activity_instances: [{ club_section_id: 6 }],
              },
        ),
      ),
    },
    activity_series: {
      findUnique: jest.fn().mockResolvedValue({
        is_joint: false,
        club_id: 100,
        club_section_id: 5,
        club_sections: {
          club_section_id: 5,
          main_club_id: 100,
          club_type_id: 2,
        },
        activity_series_sections: [{ club_section_id: 5 }],
      }),
    },
    club_sections: {
      findMany: jest
        .fn()
        .mockResolvedValue([{ club_section_id: 5 }, { club_section_id: 6 }]),
      findUnique: jest.fn().mockResolvedValue({
        active: true,
        club_type_id: 2,
        clubs: { active: true, local_field_id: 73, districlub_type_id: 7 },
      }),
    },
    coordinator_assignments: {
      findFirst: jest.fn(
        ({
          where,
        }: {
          where: { AND: [unknown, { OR: [{ club_section_id: number }] }] };
        }) =>
          Promise.resolve(
            coveredByCoordinator.has(where.AND[1].OR[0].club_section_id)
              ? { assignment_id: 'ca-1' }
              : null,
          ),
      ),
    },
    coordination_zone_districts: { findMany: jest.fn().mockResolvedValue([]) },
    district_investiture_pastors: {
      findMany: jest.fn().mockResolvedValue([{ districlub_type_id: 7 }]),
    },
    users: {
      findMany: jest.fn().mockResolvedValue([
        {
          user_id: 'actor-1',
          active: true,
          users_roles: [{ user_role_id: 'r' }],
        },
      ]),
      count: jest.fn(),
    },
    clubs: {
      findFirst: jest.fn(
        ({
          where,
        }: {
          where: { club_id: number; districlub_type_id: { in: number[] } };
        }) =>
          Promise.resolve(
            where.club_id === 100 && where.districlub_type_id.in.includes(7)
              ? { club_id: 100 }
              : null,
          ),
      ),
    },
    club_role_assignments: { findMany: jest.fn(), findFirst: jest.fn() },
  };

  const authorizationContext = new AuthorizationContextService(
    prisma as unknown as PrismaService,
    hierarchy as unknown as InstitutionalHierarchyService,
    ...(new Array(8).fill(undefined) as [
      never,
      never,
      never,
      never,
      never,
      never,
      never,
      never,
    ]),
  );
  authorizationContext.resolveUserAuthorization =
    resolveUserAuthorization as never;

  const guard = new PermissionsGuard(
    new Reflector(),
    authorizationContext,
    prisma as unknown as PrismaService,
    hierarchy as unknown as InstitutionalHierarchyService,
    ...clubAssignmentEffectivityArgs(),
  );

  type Request = Record<string, unknown>;
  const call = async (
    handlerName: keyof ActivitiesController,
    params: Record<string, string>,
    profile: ResolvedAuthorizationProfile,
  ): Promise<Request> => {
    resolveUserAuthorization.mockResolvedValue(profile);
    const handler = ActivitiesController.prototype[handlerName];
    const request: Request = {
      user: { sub: 'actor-1' },
      params,
      query: {},
      body: {},
    };
    await guard.canActivate({
      getHandler: () => handler,
      getClass: () => ActivitiesController,
      switchToHttp: () => ({ getRequest: () => request }),
    } as unknown as ExecutionContext);
    return request;
  };

  beforeEach(() => {
    prisma.club_role_assignments.findMany.mockResolvedValue([]);
    hierarchy.resolveCurrent.mockResolvedValue({
      division_id: 1,
      union_id: 3,
      local_field_id: 73,
    });
  });

  const JOINT = { activityId: '7' };
  const SINGLE_UNCOVERED = { activityId: '8' };
  const SERIES = { seriesId: '9' };
  const CLUB = { clubId: '100' };

  describe('A. coordinators and pastors read', () => {
    it.each([
      ['coordinator', coordinator],
      ['zone-coordinator', zoneCoordinator],
    ])(
      '%s lists the club, narrowed to the covered sections',
      async (_r, who) => {
        const request = await call('findByClub', CLUB, who());
        expect(request.coordinatorSectionGrant).toBe(true);
        expect(request.coordinatorSectionIds).toEqual([5]);
        expect(request.pastorDistrictGrant).toBeUndefined();
      },
    );

    it.each([
      ['findOne', JOINT],
      ['getAttendance', JOINT],
      ['getMyRsvp', JOINT],
      ['findSeries', SERIES],
    ] as const)(
      'coordinator reads %s when a participating section is covered',
      async (handler, params) => {
        const request = await call(handler, params, coordinator());
        expect(request.coordinatorSectionGrant).toBe(true);
        expect(request.coordinatorSectionIds).toEqual([5]);
      },
    );

    it.each([['findOne'], ['getAttendance'], ['getMyRsvp']] as const)(
      'coordinator gets 403 on %s of an activity with no covered section',
      async (handler) => {
        await expect(
          call(handler, SINGLE_UNCOVERED, coordinator()),
        ).rejects.toMatchObject({ code: ErrorCode.GUARD_CLUB_SCOPE_REQUIRED });
      },
    );

    it.each([
      ['findByClub', CLUB],
      ['findOne', JOINT],
      ['findOne', SINGLE_UNCOVERED],
      ['getAttendance', JOINT],
      ['getMyRsvp', JOINT],
      ['findSeries', SERIES],
    ] as const)(
      'pastor of the club district reads %s (whole club)',
      async (handler, params) => {
        const request = await call(handler, params, pastor());
        expect(request.pastorDistrictGrant).toBe(true);
        expect(request.coordinatorSectionGrant).toBeUndefined();
      },
    );

    it('pastor of another district gets 403', async () => {
      prisma.district_investiture_pastors.findMany.mockResolvedValueOnce([
        { districlub_type_id: 8 },
      ]);
      await expect(call('findOne', JOINT, pastor())).rejects.toMatchObject({
        code: ErrorCode.GUARD_CLUB_SCOPE_REQUIRED,
      });
    });
  });

  describe('A. coordinators and pastors never write', () => {
    const writes = [
      ['create', CLUB, ErrorCode.GUARD_PERMISSION_DENIED],
      ['createSeries', CLUB, ErrorCode.GUARD_PERMISSION_DENIED],
      ['previewSeries', CLUB, ErrorCode.GUARD_PERMISSION_DENIED],
      ['update', JOINT, ErrorCode.GUARD_PERMISSION_DENIED],
      ['remove', JOINT, ErrorCode.GUARD_PERMISSION_DENIED],
      ['uploadImage', JOINT, ErrorCode.GUARD_PERMISSION_DENIED],
      ['recordAttendance', JOINT, ErrorCode.GUARD_PERMISSION_DENIED],
      ['getAttendanceRoster', JOINT, ErrorCode.GUARD_PERMISSION_DENIED],
      // Writes with only activities:read: the flags are off, so the policy
      // refuses (no territory, no active section).
      ['setRsvp', JOINT, ErrorCode.GUARD_CLUB_SCOPE_REQUIRED],
      ['cancelFutureSeries', SERIES, ErrorCode.GUARD_PERMISSION_DENIED],
      ['extendSeries', SERIES, ErrorCode.GUARD_PERMISSION_DENIED],
    ] as const;

    it.each(
      [
        ['coordinator', coordinator],
        ['pastor', pastor],
      ].flatMap(([role, who]) =>
        writes.map(([handler, params, code]) => [
          role as string,
          handler,
          params,
          code,
          who as () => ResolvedAuthorizationProfile,
        ]),
      ),
    )('%s gets 403 on %s', async (_role, handler, params, code, who) => {
      await expect(call(handler, params, who())).rejects.toMatchObject({
        code,
      });
    });

    it('a coordinator granted attendance:manage still cannot take roll (flag off on the roster and POST attendance)', async () => {
      const withManage = actor([
        {
          role_name: 'coordinator',
          permissions: [...READ, 'attendance:manage'],
        },
      ]);
      await expect(
        call('recordAttendance', JOINT, withManage),
      ).rejects.toMatchObject({ code: ErrorCode.GUARD_CLUB_SCOPE_REQUIRED });
      await expect(
        call('getAttendanceRoster', JOINT, withManage),
      ).rejects.toMatchObject({ code: ErrorCode.GUARD_CLUB_SCOPE_REQUIRED });
    });
  });

  describe('B. roll-taking through territory needs activities:update', () => {
    it.each([
      ['director-lf', directorLf],
      ['admin', admin],
    ])('%s takes roll and reads the roster', async (_r, who) => {
      await expect(
        call('recordAttendance', JOINT, who()),
      ).resolves.toBeDefined();
      await expect(
        call('getAttendanceRoster', SINGLE_UNCOVERED, who()),
      ).resolves.toBeDefined();
    });

    it.each([
      ['director-union', () => directorUnion()],
      ['director-dia', directorDia],
    ])(
      '%s (read-only) gets ACTIVITY_TERRITORY_READ_ONLY on POST attendance and the roster',
      async (_r, who) => {
        for (const [handler, params] of [
          ['recordAttendance', JOINT],
          ['recordAttendance', SINGLE_UNCOVERED],
          ['getAttendanceRoster', JOINT],
          ['getAttendanceRoster', SINGLE_UNCOVERED],
        ] as const) {
          await expect(call(handler, params, who())).rejects.toMatchObject({
            code: ErrorCode.ACTIVITY_TERRITORY_READ_ONLY,
          });
        }
      },
    );

    it('director-union still reads activities and attendance through territory', async () => {
      for (const [handler, params] of [
        ['findOne', JOINT],
        ['getAttendance', JOINT],
        ['findSeries', SERIES],
        ['findByClub', CLUB],
      ] as const) {
        await expect(
          call(handler, params, directorUnion()),
        ).resolves.toBeDefined();
      }
    });

    it('director-union who is staff of a participating section keeps club powers', async () => {
      const staff = directorUnion({ sectionId: 6, permissions: COUNSELOR });
      await expect(
        call('recordAttendance', JOINT, staff),
      ).resolves.toBeDefined();
      await expect(
        call('getAttendanceRoster', SINGLE_UNCOVERED, staff),
      ).resolves.toBeDefined();
    });

    it('a club counselor with attendance:manage and no activities:update keeps taking roll', async () => {
      await expect(
        call('recordAttendance', JOINT, counselor(5)),
      ).resolves.toBeDefined();
      await expect(
        call('getAttendanceRoster', JOINT, counselor(6)),
      ).resolves.toBeDefined();
      await expect(
        call('recordAttendance', SINGLE_UNCOVERED, counselor(6)),
      ).resolves.toBeDefined();
    });

    it('a club counselor of a non-participating section is still refused with the generic code', async () => {
      await expect(
        call('recordAttendance', SINGLE_UNCOVERED, counselor(5)),
      ).rejects.toMatchObject({ code: ErrorCode.GUARD_CLUB_SCOPE_REQUIRED });
    });
  });
});
