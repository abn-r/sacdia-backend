import { ErrorCode } from '../../common/errors/error-codes';
import { GlobalRole } from '../../common/authorization/roles';
import { actorProfile } from '../../common/testing/actor-scope.fixture';
import type { MemberTerritoryScopeService } from '../../common/authorization/member-territory-scope.service';
import type { PrismaService } from '../../prisma/prisma.service';
import type { ClubDataRecipientsService } from '../club-data-recipients.service';
import {
  NotificationAudienceService,
  type NotificationViewer,
} from './notification-audience.service';

const USER_A = '11111111-1111-4111-8111-111111111111';
const EFFECTIVE = { active: true, status: 'active' };
const ADMIN_PERMS = ['notifications:send', 'notifications:broadcast'];

function makePrisma() {
  return {
    divisions: { findUnique: jest.fn(), findMany: jest.fn() },
    unions: {
      findUnique: jest.fn().mockResolvedValue({
        name: 'Unión Cordillera',
        division_id: 1,
        divisions: { name: 'División Interamericana' },
      }),
      findMany: jest.fn(),
    },
    local_fields: {
      findUnique: jest.fn().mockResolvedValue({
        name: 'Campo Norte',
        union_id: 3,
        unions: { name: 'Unión Cordillera', division_id: 1 },
      }),
      findMany: jest.fn(),
    },
    clubs: { findUnique: jest.fn(), findMany: jest.fn() },
    club_sections: { findUnique: jest.fn(), findMany: jest.fn() },
    club_types: { findMany: jest.fn() },
    users: {
      findUnique: jest.fn(),
      findMany: jest.fn(),
      count: jest.fn(),
    },
    club_role_assignments: { findMany: jest.fn() },
    guardianships: { findMany: jest.fn().mockResolvedValue([]) },
  };
}

function build(prisma = makePrisma()) {
  const memberTerritory = {
    effectiveAssignmentForScope: jest.fn().mockResolvedValue(EFFECTIVE),
    effectiveAssignmentForLocalField: jest.fn().mockResolvedValue(EFFECTIVE),
  };
  const clubData = {
    filterClubDataRecipients: jest.fn(async (ids: string[]) => ids),
  };
  const service = new NotificationAudienceService(
    prisma as unknown as PrismaService,
    memberTerritory as unknown as MemberTerritoryScopeService,
    clubData as unknown as ClubDataRecipientsService,
  );
  return { service, prisma, memberTerritory, clubData };
}

const unionAdmin = () =>
  actorProfile({
    userId: 'admin-union',
    globalRoles: [{ roleName: GlobalRole.ADMIN, permissions: ADMIN_PERMS }],
    territory: { union: { id: 3 }, division: { id: 1 } },
  });

describe('NotificationAudienceService — viewer', () => {
  it('anchors an admin with a union at the union node', async () => {
    const { service } = build();
    const viewer = await service.resolveViewer(unionAdmin(), 'admin-union');

    expect(viewer.scope).toMatchObject({ level: 'union', unionId: 3 });
    expect(viewer.rootPath).toBe('/d:1/u:3');
    expect(viewer.territory).toEqual({
      level: 'union',
      id: 3,
      name: 'Unión Cordillera',
      path: '/d:1/u:3',
    });
    expect(viewer.canSend).toEqual({
      user: true,
      territory_role: true,
      all: true,
    });
    expect(viewer.isSuperAdmin).toBe(false);
  });

  it('gives super-admin the whole system', async () => {
    const { service } = build();
    const profile = actorProfile({
      userId: 'sa',
      globalRoles: [{ roleName: GlobalRole.SUPER_ADMIN, permissions: [] }],
    });
    const viewer = await service.resolveViewer(profile, 'sa');

    expect(viewer.scope).toEqual({ level: 'all' });
    expect(viewer.rootPath).toBe('/');
    expect(viewer.isSuperAdmin).toBe(true);
    expect(viewer.canSend.user).toBe(false);
  });

  it('rejects an unanchored admin with ADMIN_USER_SCOPE_MISSING', async () => {
    const { service } = build();
    const profile = actorProfile({
      userId: 'admin-x',
      globalRoles: [{ roleName: GlobalRole.ADMIN, permissions: ADMIN_PERMS }],
    });

    await expect(
      service.resolveViewer(profile, 'admin-x'),
    ).rejects.toMatchObject({ code: ErrorCode.ADMIN_USER_SCOPE_MISSING });
  });

  it('rejects a missing profile', async () => {
    const { service } = build();
    await expect(service.resolveViewer(undefined, 'x')).rejects.toMatchObject({
      code: ErrorCode.ADMIN_USER_SCOPE_MISSING,
    });
  });
});

function viewerAt(
  scope: NotificationViewer['scope'],
  rootPath: string,
): NotificationViewer {
  return {
    userId: 'viewer',
    isSuperAdmin: scope.level === 'all',
    scope,
    rootPath,
    territory: { level: 'union', id: 3, name: 'U', path: rootPath },
    canSend: { user: true, territory_role: true, all: true },
  };
}

describe('NotificationAudienceService — recipients', () => {
  const lfViewer = viewerAt(
    { level: 'local_field', localFieldId: 7 },
    '/d:1/u:3/lf:7',
  );

  it('«Todos» per tier: super-admin = every active user, others = active AND territory cut (S1)', async () => {
    const { service, prisma, memberTerritory } = build();
    prisma.users.findMany.mockResolvedValue([{ user_id: 'a' }]);

    await service.allRecipientIds(viewerAt({ level: 'all' }, '/'));
    expect(prisma.users.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({ where: { active: true } }),
    );

    await service.allRecipientIds(lfViewer);
    expect(memberTerritory.effectiveAssignmentForScope).toHaveBeenCalledWith(
      lfViewer.scope,
    );
    expect(prisma.users.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: {
          AND: [
            { active: true },
            {
              OR: [
                { local_field_id: 7 },
                {
                  club_role_assignments: {
                    some: {
                      ...EFFECTIVE,
                      club_sections: { clubs: { local_field_id: 7 } },
                    },
                  },
                },
              ],
            },
          ],
        },
      }),
    );

    await service.allRecipientIds(
      viewerAt({ level: 'division', divisionId: 1 }, '/d:1'),
    );
    const divisionWhere = prisma.users.findMany.mock.calls.at(-1)[0].where;
    expect(JSON.stringify(divisionWhere)).toContain('"division_id":1');
  });

  it('«Una persona»: 404 unknown, 403 out of scope, 422 inactive', async () => {
    const { service, prisma } = build();

    prisma.users.findUnique.mockResolvedValueOnce(null);
    await expect(
      service.assertUserRecipient(lfViewer, USER_A),
    ).rejects.toMatchObject({ code: ErrorCode.NOTIF_TARGET_NOT_FOUND });

    await expect(
      service.assertUserRecipient(lfViewer, 'not-a-uuid'),
    ).rejects.toMatchObject({ code: ErrorCode.NOTIF_TARGET_NOT_FOUND });

    prisma.users.findUnique.mockResolvedValueOnce({ active: true });
    prisma.users.count.mockResolvedValueOnce(0);
    await expect(
      service.assertUserRecipient(lfViewer, USER_A),
    ).rejects.toMatchObject({ code: ErrorCode.NOTIF_TARGET_OUT_OF_SCOPE });

    prisma.users.findUnique.mockResolvedValueOnce({ active: false });
    prisma.users.count.mockResolvedValueOnce(1);
    await expect(
      service.assertUserRecipient(lfViewer, USER_A),
    ).rejects.toMatchObject({ code: ErrorCode.NOTIF_RECIPIENT_INACTIVE });

    prisma.users.findUnique.mockResolvedValueOnce({ active: true });
    prisma.users.count.mockResolvedValueOnce(1);
    await expect(
      service.assertUserRecipient(lfViewer, USER_A),
    ).resolves.toBeUndefined();
  });

  it('super-admin may notify anyone active without a scope query', async () => {
    const { service, prisma } = build();
    prisma.users.findUnique.mockResolvedValueOnce({ active: true });

    await service.assertUserRecipient(viewerAt({ level: 'all' }, '/'), USER_A);
    expect(prisma.users.count).not.toHaveBeenCalled();
  });

  it('a node outside the anchor is 403 NOTIF_TARGET_OUT_OF_SCOPE; a missing node 404', async () => {
    const { service, prisma } = build();
    prisma.local_fields.findUnique.mockResolvedValueOnce({
      name: 'Campo Sur',
      union_id: 4,
      unions: { name: 'Otra', division_id: 1 },
    });
    await expect(
      service.loadNodeInScope(
        viewerAt({ level: 'union', unionId: 3 }, '/d:1/u:3'),
        'local_field',
        9,
      ),
    ).rejects.toMatchObject({ code: ErrorCode.NOTIF_TARGET_OUT_OF_SCOPE });

    prisma.local_fields.findUnique.mockResolvedValueOnce(null);
    await expect(
      service.loadNodeInScope(lfViewer, 'local_field', 99),
    ).rejects.toMatchObject({ code: ErrorCode.NOTIF_TARGET_NOT_FOUND });

    // Above the anchor is outside too.
    await expect(
      service.loadNodeInScope(lfViewer, 'union', 3),
    ).rejects.toMatchObject({ code: ErrorCode.NOTIF_TARGET_OUT_OF_SCOPE });
  });

  describe('«Por territorio y rol»', () => {
    const node = {
      level: 'local_field' as const,
      id: 7,
      name: 'Campo Norte',
      path: '/d:1/u:3/lf:7',
      parentName: 'Unión Cordillera',
      localFieldId: 7,
    };

    function seedAssignments(prisma: ReturnType<typeof makePrisma>) {
      prisma.club_role_assignments.findMany.mockResolvedValue([
        { user_id: 'member-1', roles: { role_name: 'member' } },
        { user_id: 'member-2', roles: { role_name: 'member' } },
        { user_id: 'dir-1', roles: { role_name: 'director' } },
        { user_id: 'sec-1', roles: { role_name: 'secretary-treasurer' } },
        { user_id: 'coun-1', roles: { role_name: 'counselor' } },
        { user_id: 'inst-1', roles: { role_name: 'instructor' } },
        // Same person with two roles counts once.
        { user_id: 'dir-1', roles: { role_name: 'counselor' } },
      ]);
      prisma.guardianships.findMany.mockResolvedValue([
        { guardian_user_id: 'parent-1' },
        { guardian_user_id: 'parent-1' },
        { guardian_user_id: 'parent-2' },
      ]);
    }

    it('splits the membership into board, counselors and parents', async () => {
      const { service, prisma, memberTerritory } = build();
      seedAssignments(prisma);

      const sets = await service.territoryAudienceSets(node, {
        level: 'local_field',
        id: 7,
        clubTypeId: 2,
      });

      expect(
        memberTerritory.effectiveAssignmentForLocalField,
      ).toHaveBeenCalledWith(7);
      expect(prisma.club_role_assignments.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            ...EFFECTIVE,
            club_sections: { clubs: { local_field_id: 7 }, club_type_id: 2 },
            users: { active: true },
          }),
        }),
      );
      expect(sets.membership.sort()).toEqual(
        ['coun-1', 'dir-1', 'inst-1', 'member-1', 'member-2', 'sec-1'].sort(),
      );
      expect(sets.board.sort()).toEqual(['dir-1', 'sec-1']);
      // «Consejeros» = counselor only, never instructor (§9.3).
      expect(sets.counselors.sort()).toEqual(['coun-1', 'dir-1']);
      expect(sets.parents.sort()).toEqual(['parent-1', 'parent-2']);
      expect(prisma.guardianships.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            is_custodian: false,
            is_test_data: false,
            guardian_user_id: { not: null },
            consent_status: { not: 'revoked' },
            guardian: { active: true },
          }),
        }),
      );
    });

    it('drops recipients the club-data gate denies (FP3-03)', async () => {
      const { service, prisma, clubData } = build();
      seedAssignments(prisma);
      clubData.filterClubDataRecipients.mockImplementation(
        async (ids: string[]) =>
          ids.filter((id) => id !== 'member-2' && id !== 'parent-2'),
      );

      const sets = await service.territoryAudienceSets(node, {
        level: 'local_field',
        id: 7,
      });

      expect(sets.membership).not.toContain('member-2');
      expect(sets.parents).toEqual(['parent-1']);
    });

    it('uses the scope predicate of a union / division node', async () => {
      const { service, prisma, memberTerritory } = build();
      prisma.club_role_assignments.findMany.mockResolvedValue([]);

      await service.territoryAudienceSets(
        {
          level: 'union',
          id: 3,
          name: 'U',
          path: '/d:1/u:3',
          parentName: null,
          localFieldId: null,
        },
        { level: 'union', id: 3 },
      );
      expect(memberTerritory.effectiveAssignmentForScope).toHaveBeenCalledWith({
        level: 'union',
        unionId: 3,
      });
    });

    it('previews every audience count and the with-app split of the chosen one', async () => {
      const { service, prisma } = build();
      seedAssignments(prisma);
      prisma.users.count.mockResolvedValue(1);

      const preview = await service.territoryPreview(
        node,
        { level: 'local_field', id: 7 },
        'board',
      );

      expect(preview).toEqual({
        people: 2,
        with_app: 1,
        by_audience: { membership: 6, board: 2, counselors: 2, parents: 2 },
      });
    });
  });
});
