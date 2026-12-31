import { Prisma, coordinator_assignment_type } from '@prisma/client';
import { CoordinationService } from './coordination.service';
import { ErrorCode } from '../common/errors/error-codes';
import { CoordinatorScopeCache } from '../common/services/coordinator-scope-cache.service';
import { createFakeCache } from '../common/services/coordinator-scope-cache.testing';
import { runWithRequestMemo } from '../common/context/request-memo';

describe('CoordinationService', () => {
  const prisma = {
    local_fields: { findUnique: jest.fn() },
    users: { findUnique: jest.fn(), findMany: jest.fn() },
    club_sections: { findUnique: jest.fn(), findMany: jest.fn() },
    club_role_assignments: { findFirst: jest.fn() },
    coordinator_assignments: { create: jest.fn(), findFirst: jest.fn() },
  };

  const authorizationContext = {
    resolveUserAuthorization: jest.fn(),
    canAccessHierarchyScope: jest.fn(),
  };

  const hierarchy = {
    resolveCurrent: jest.fn(),
  };

  const scopeCache = {
    getOrLoad: jest.fn(),
    invalidateAll: jest.fn(),
  };

  const actorWith = (...roles: string[]) => ({
    authorization: {
      grants: {
        global_roles: roles.map((role_name) => ({
          role_name,
          permissions: [],
          scope: {},
        })),
      },
    },
  });

  let service: CoordinationService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new CoordinationService(
      prisma as any,
      authorizationContext as any,
      hierarchy as any,
      scopeCache as any,
    );
  });

  it('rejects an assignment when the user is director of the same club_section', async () => {
    authorizationContext.resolveUserAuthorization.mockResolvedValue(
      actorWith('director-lf'),
    );
    authorizationContext.canAccessHierarchyScope.mockReturnValue(true);
    hierarchy.resolveCurrent.mockResolvedValue({ local_field_id: 10 });
    prisma.local_fields.findUnique.mockResolvedValue({ local_field_id: 10 });
    prisma.users.findUnique.mockResolvedValue({
      user_id: '11111111-1111-1111-1111-111111111111',
      local_field_id: 10,
      users_roles: [{ role_id: '22222222-2222-2222-2222-222222222222' }],
    });
    prisma.club_sections.findUnique.mockResolvedValue({
      club_section_id: 99,
      clubs: { local_field_id: 10 },
    });
    prisma.club_sections.findMany.mockResolvedValue([{ club_section_id: 99 }]);
    prisma.club_role_assignments.findFirst.mockResolvedValue({
      club_section_id: 99,
    });

    await expect(
      service.createAssignment('actor-user-id', 10, {
        user_id: '11111111-1111-1111-1111-111111111111',
        assignment_type: coordinator_assignment_type.SECTION,
        club_section_id: 99,
      }),
    ).rejects.toMatchObject({ code: ErrorCode.RECORD_CONFLICT });

    expect(prisma.coordinator_assignments.create).not.toHaveBeenCalled();
  });

  function stubManageAccess() {
    authorizationContext.resolveUserAuthorization.mockResolvedValue(
      actorWith('director-lf'),
    );
    authorizationContext.canAccessHierarchyScope.mockReturnValue(true);
    hierarchy.resolveCurrent.mockResolvedValue({ local_field_id: 10 });
    prisma.local_fields.findUnique.mockResolvedValue({ local_field_id: 10 });
  }

  it('dry-runs a GENERAL backfill without writing', async () => {
    stubManageAccess();
    prisma.coordinator_assignments.findFirst.mockResolvedValue(null);
    prisma.users.findMany.mockResolvedValue([
      {
        user_id: '11111111-1111-1111-1111-111111111111',
        email: 'coord@example.com',
        name: 'Ana',
        paternal_last_name: 'Lopez',
        maternal_last_name: null,
        created_at: new Date('2024-01-01'),
        users_roles: [{ roles: { role_name: 'coordinator' } }],
      },
    ]);
    prisma.club_sections.findMany.mockResolvedValue([
      { club_section_id: 1 },
      { club_section_id: 2 },
    ]);
    prisma.club_role_assignments.findFirst.mockResolvedValue(null);

    const result = await service.backfillLegacyAssignments(
      'actor-user-id',
      10,
      true,
    );

    expect(result.dry_run).toBe(true);
    expect(result.created).toHaveLength(1);
    expect(result.created[0]?.assignment_id).toBeNull();
    expect(result.created[0]?.user_id).toBe(
      '11111111-1111-1111-1111-111111111111',
    );
    expect(prisma.coordinator_assignments.create).not.toHaveBeenCalled();
  });

  it('skips a director candidate and selects the next coordinator', async () => {
    stubManageAccess();
    prisma.coordinator_assignments.findFirst.mockResolvedValue(null);
    prisma.users.findMany.mockResolvedValue([
      {
        user_id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
        email: 'director@example.com',
        name: 'Luis',
        paternal_last_name: null,
        maternal_last_name: null,
        created_at: new Date('2023-01-01'),
        users_roles: [{ roles: { role_name: 'general-coordinator' } }],
      },
      {
        user_id: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
        email: 'coord@example.com',
        name: 'Marta',
        paternal_last_name: null,
        maternal_last_name: null,
        created_at: new Date('2024-01-01'),
        users_roles: [{ roles: { role_name: 'coordinator' } }],
      },
    ]);
    prisma.club_sections.findMany.mockResolvedValue([{ club_section_id: 7 }]);
    prisma.club_role_assignments.findFirst.mockImplementation(
      ({ where }: { where: { user_id: string } }) => {
        if (where.user_id === 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa') {
          return Promise.resolve({ club_section_id: 7 });
        }
        return Promise.resolve(null);
      },
    );

    const result = await service.backfillLegacyAssignments(
      'actor-user-id',
      10,
      true,
    );

    expect(result.created).toEqual([
      expect.objectContaining({
        user_id: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
        role_name: 'coordinator',
      }),
    ]);
    expect(result.skipped).toEqual([
      expect.objectContaining({
        user_id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
        reason: 'director_conflict',
      }),
    ]);
  });

  it('does not create a second GENERAL when one already exists', async () => {
    stubManageAccess();
    prisma.coordinator_assignments.findFirst.mockImplementation(
      (args: { where?: { assignment_type?: string; user_id?: string } }) => {
        if (
          args.where?.assignment_type === coordinator_assignment_type.GENERAL
        ) {
          return Promise.resolve({
            assignment_id: 'existing-general',
            user_id: 'cccccccc-cccc-cccc-cccc-cccccccccccc',
          });
        }
        return Promise.resolve(null);
      },
    );
    prisma.users.findMany.mockResolvedValue([
      {
        user_id: 'dddddddd-dddd-dddd-dddd-dddddddddddd',
        email: 'other@example.com',
        name: 'Paz',
        paternal_last_name: null,
        maternal_last_name: null,
        created_at: new Date('2024-01-01'),
        users_roles: [{ roles: { role_name: 'coordinator' } }],
      },
    ]);
    prisma.club_sections.findMany.mockResolvedValue([{ club_section_id: 3 }]);
    prisma.club_role_assignments.findFirst.mockResolvedValue(null);

    const result = await service.backfillLegacyAssignments(
      'actor-user-id',
      10,
      false,
    );

    expect(result.existing_general?.assignment_id).toBe('existing-general');
    expect(result.created).toHaveLength(0);
    expect(result.skipped[0]?.reason).toBe('general_slot_taken');
    expect(prisma.coordinator_assignments.create).not.toHaveBeenCalled();
  });

  describe('writes are the local field job', () => {
    const calls: Array<[string, () => Promise<unknown>]> = [
      ['createZone', () => service.createZone('actor', 10, { name: 'Z' })],
      ['updateZone', () => service.updateZone('actor', 1, { name: 'Z' })],
      [
        'assignDistrictToZone',
        () => service.assignDistrictToZone('actor', 1, 2),
      ],
      [
        'removeDistrictFromZone',
        () => service.removeDistrictFromZone('actor', 1, 2),
      ],
      [
        'createAssignment',
        () =>
          service.createAssignment('actor', 10, {
            user_id: '11111111-1111-1111-1111-111111111111',
            assignment_type: coordinator_assignment_type.GENERAL,
          }),
      ],
      ['updateAssignment', () => service.updateAssignment('actor', 'a-1', {})],
      [
        'backfillLegacyAssignments',
        () => service.backfillLegacyAssignments('actor', 10),
      ],
    ];

    beforeEach(() => {
      authorizationContext.canAccessHierarchyScope.mockReturnValue(true);
      hierarchy.resolveCurrent.mockResolvedValue({ local_field_id: 10 });
      (prisma as any).coordination_zones = {
        findUnique: jest
          .fn()
          .mockResolvedValue({ zone_id: 1, local_field_id: 10 }),
      };
      (prisma.coordinator_assignments as any).findUnique = jest
        .fn()
        .mockResolvedValue({ assignment_id: 'a-1', local_field_id: 10 });
    });

    it.each(calls)(
      '%s rejects union and division roles with GUARD_PERMISSION_DENIED even when their territory covers the field',
      async (_name, call) => {
        for (const role of [
          'director-union',
          'assistant-union',
          'director-dia',
          'assistant-dia',
        ]) {
          authorizationContext.resolveUserAuthorization.mockResolvedValue(
            actorWith(role),
          );
          await expect(call()).rejects.toMatchObject({
            code: ErrorCode.GUARD_PERMISSION_DENIED,
          });
        }
        expect(hierarchy.resolveCurrent).not.toHaveBeenCalled();
      },
    );

    it.each([
      'admin',
      'assistant-admin',
      'super-admin',
      'director-lf',
      'assistant-lf',
    ])(
      'lets %s past the role check and on to the hierarchy check',
      async (role) => {
        authorizationContext.resolveUserAuthorization.mockResolvedValue(
          actorWith(role),
        );
        authorizationContext.canAccessHierarchyScope.mockReturnValue(false);
        await expect(
          service.createZone('actor', 10, { name: 'Z' }),
        ).rejects.toMatchObject({ code: ErrorCode.GUARD_PERMISSION_DENIED });
        expect(hierarchy.resolveCurrent).toHaveBeenCalledTimes(1);
      },
    );

    it('keeps reads open to a union role whose territory covers the field', async () => {
      authorizationContext.resolveUserAuthorization.mockResolvedValue(
        actorWith('director-union'),
      );
      (prisma as any).coordination_zones.findMany = jest
        .fn()
        .mockResolvedValue([]);
      (prisma.coordinator_assignments as any).findMany = jest
        .fn()
        .mockResolvedValue([]);
      await expect(service.listZones('actor', 10)).resolves.toEqual([]);
      await expect(service.listAssignments('actor', 10)).resolves.toEqual([]);
    });
  });
  describe('resolveCoordinatorLikeSectionScope (admin is territorial)', () => {
    const withTerritory = (
      roles: string[],
      global: Record<string, { id: number }> = {},
    ) => ({
      authorization: {
        ...actorWith(...roles).authorization,
        effective: { scope: { global } },
      },
    });

    it('keeps super-admin unfiltered', async () => {
      authorizationContext.resolveUserAuthorization.mockResolvedValue(
        withTerritory(['super-admin']),
      );
      await expect(
        service.resolveCoordinatorLikeSectionScope('actor'),
      ).resolves.toBeUndefined();
    });

    it('limits an admin anchored to a union to that union sections', async () => {
      authorizationContext.resolveUserAuthorization.mockResolvedValue(
        withTerritory(['admin'], { union: { id: 7 } }),
      );
      prisma.club_sections.findMany.mockResolvedValue([{ club_section_id: 5 }]);
      await expect(
        service.resolveCoordinatorLikeSectionScope('actor'),
      ).resolves.toEqual([5]);
      expect(prisma.club_sections.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            active: true,
            clubs: {
              is: { active: true, local_fields: { union_id: 7 } },
            },
          },
        }),
      );
    });

    it('gives an assistant-admin without territory no reach', async () => {
      authorizationContext.resolveUserAuthorization.mockResolvedValue(
        withTerritory(['assistant-admin']),
      );
      await expect(
        service.resolveCoordinatorLikeSectionScope('actor'),
      ).rejects.toMatchObject({ code: ErrorCode.ADMIN_USER_SCOPE_MISSING });
    });
  });
});

describe('CoordinationService coverage, zones and assignment lifecycle', () => {
  const NOW = new Date('2026-12-14T15:00:00.000Z');
  const day = (offset: number) => {
    const date = new Date('2026-12-14T00:00:00.000Z');
    date.setUTCDate(date.getUTCDate() + offset);
    return date;
  };
  const U = (n: number) =>
    `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

  const mock = () => ({
    local_fields: { findUnique: jest.fn(), findMany: jest.fn() },
    club_types: { findMany: jest.fn() },
    club_sections: { findMany: jest.fn(), findUnique: jest.fn() },
    districts: { findMany: jest.fn(), findUnique: jest.fn() },
    coordination_zones: {
      findMany: jest.fn(),
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
    },
    coordination_zone_districts: {
      findMany: jest.fn(),
      findFirst: jest.fn(),
      create: jest.fn(),
      createMany: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
    },
    coordinator_assignments: {
      findMany: jest.fn(),
      findFirst: jest.fn(),
      findUnique: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
    },
    club_role_assignments: { findMany: jest.fn(), findFirst: jest.fn() },
    users: { findMany: jest.fn(), findUnique: jest.fn() },
    $transaction: jest.fn(),
    $queryRaw: jest.fn(),
  });

  let prisma: ReturnType<typeof mock>;
  let authorizationContext: {
    resolveUserAuthorization: jest.Mock;
    canAccessHierarchyScope: jest.Mock;
  };
  let hierarchy: { resolveCurrent: jest.Mock };
  let scopeCache: { getOrLoad: jest.Mock; invalidateAll: jest.Mock };
  let service: CoordinationService;

  const actor = (
    roles: string[],
    global: Record<string, { id: number }> = {},
  ) => ({
    authorization: {
      grants: {
        global_roles: roles.map((role_name) => ({
          role_name,
          permissions: [],
          scope: {},
        })),
      },
      effective: { scope: { global } },
    },
  });

  const field = {
    local_field_id: 10,
    name: 'Campo Norte',
    union_id: 7,
    unions: { name: 'Union Uno', division_id: 1 },
  };

  const person = (n: number, name: string, roles = ['coordinator']) => ({
    user_id: U(n),
    name,
    paternal_last_name: 'Perez',
    maternal_last_name: null,
    email: `${name.toLowerCase()}@example.com`,
    local_field_id: 10,
    users_roles: roles.map((role_name) => ({ roles: { role_name } })),
  });

  const row = (over: Record<string, unknown>) => ({
    assignment_id: 'a-x',
    user_id: U(1),
    local_field_id: 10,
    assignment_type: coordinator_assignment_type.GENERAL,
    zone_id: null,
    club_type_id: null,
    club_section_id: null,
    active: true,
    start_date: day(-30),
    end_date: null,
    created_by: null,
    created_at: day(-30),
    users: {
      user_id: U(1),
      email: 'x@example.com',
      name: 'X',
      paternal_last_name: 'Y',
      maternal_last_name: null,
    },
    coordination_zones: null,
    club_types: null,
    club_sections: null,
    creator: null,
    ...over,
  });

  const section = (
    id: number,
    typeId: number,
    clubId: number,
    districtId: number,
  ) => ({
    club_section_id: id,
    club_type_id: typeId,
    clubs: {
      club_id: clubId,
      name: `Club ${clubId}`,
      local_field_id: 10,
      districlub_type_id: districtId,
    },
  });

  beforeAll(() => {
    jest.useFakeTimers({ now: NOW });
  });
  afterAll(() => {
    jest.useRealTimers();
  });

  beforeEach(() => {
    prisma = mock();
    prisma.$transaction.mockImplementation((fn: (tx: unknown) => unknown) =>
      fn(prisma),
    );
    authorizationContext = {
      resolveUserAuthorization: jest.fn(),
      canAccessHierarchyScope: jest.fn().mockReturnValue(true),
    };
    hierarchy = {
      resolveCurrent: jest.fn().mockResolvedValue({ local_field_id: 10 }),
    };
    scopeCache = {
      getOrLoad: jest.fn(
        (_userId: string, _day: string, load: () => Promise<unknown>) => load(),
      ),
      invalidateAll: jest.fn(),
    };
    service = new CoordinationService(
      prisma as never,
      authorizationContext as never,
      hierarchy as never,
      scopeCache as never,
    );
    authorizationContext.resolveUserAuthorization.mockResolvedValue(
      actor(['director-lf'], { local_field: { id: 10 } }),
    );
  });

  describe('getLocalFieldCoverage', () => {
    function stubField(opts: { general: boolean }) {
      prisma.local_fields.findUnique.mockResolvedValue(field);
      prisma.club_types.findMany.mockResolvedValue([
        { club_type_id: 1, name: 'Conquistadores' },
      ]);
      prisma.club_sections.findMany.mockResolvedValue([
        section(1, 1, 100, 1), // zone-covered
        section(2, 1, 101, 2), // free district
        section(3, 2, 100, 1), // other club type than the zone assignment
        section(4, 1, 102, 3), // scheduled SECTION assignment only
      ]);
      prisma.districts.findMany.mockResolvedValue([
        { districlub_type_id: 1, name: 'D1', local_field_id: 10 },
        { districlub_type_id: 2, name: 'D2', local_field_id: 10 },
        { districlub_type_id: 3, name: 'D3', local_field_id: 10 },
      ]);
      prisma.coordination_zones.findMany.mockResolvedValue([
        {
          zone_id: 5,
          local_field_id: 10,
          name: 'Z1',
          description: null,
          active: true,
          districts: [{ districlub_type_id: 1 }],
        },
        {
          zone_id: 6,
          local_field_id: 10,
          name: 'Z2',
          description: null,
          active: false,
          districts: [],
        },
      ]);
      prisma.coordinator_assignments.findMany.mockResolvedValue([
        ...(opts.general
          ? [row({ assignment_id: 'gen', user_id: U(1), created_at: day(-3) })]
          : []),
        row({
          assignment_id: 'zone',
          user_id: U(2),
          assignment_type: coordinator_assignment_type.ZONE,
          zone_id: 5,
          club_type_id: 1,
          created_at: day(-2),
          creator: { user_id: U(9), name: 'Admin', paternal_last_name: 'Uno' },
        }),
        row({
          assignment_id: 'sched',
          user_id: U(3),
          assignment_type: coordinator_assignment_type.SECTION,
          club_section_id: 4,
          start_date: day(5),
        }),
        row({
          assignment_id: 'old',
          user_id: U(4),
          assignment_type: coordinator_assignment_type.SECTION,
          club_section_id: 2,
          active: false,
          end_date: day(-10),
        }),
      ]);
      prisma.users.findMany.mockResolvedValue([
        person(1, 'Ana'),
        person(2, 'Beto'),
        person(3, 'Cami'),
        person(4, 'Dani'),
        person(5, 'Eli', ['zone-coordinator']),
      ]);
      prisma.club_role_assignments.findMany.mockResolvedValue([
        { user_id: U(5), club_section_id: 3 },
      ]);
    }

    it('derives the 3 coverage states from current assignments only', async () => {
      stubField({ general: true });
      const result = await service.getLocalFieldCoverage('actor', 10);
      const bySection = Object.fromEntries(
        result.sections.map((s) => [s.club_section_id, s]),
      );

      expect(bySection[1]).toMatchObject({
        coverage: 'covered',
        covered_by: ['zone'],
        zone_id: 5,
      });
      // wrong club type, scheduled and ended rows do not cover: only GENERAL does
      expect(bySection[2]).toMatchObject({
        coverage: 'general_only',
        covered_by: [],
        zone_id: null,
      });
      expect(bySection[3]).toMatchObject({ coverage: 'general_only' });
      expect(bySection[4]).toMatchObject({ coverage: 'general_only' });
      expect(result.summary).toMatchObject({
        clubs: 3,
        sections: 4,
        with_coordinator: 1,
        general_only: 3,
        without: 0,
        districts: 3,
        free_districts: 2,
        zones_active: 1,
        assignments_current: 2,
        unassigned_people: 2,
      });
    });

    it('reports none when there is no GENERAL and an inactive zone covers nothing', async () => {
      stubField({ general: false });
      const result = await service.getLocalFieldCoverage('actor', 10);
      expect(result.general).toBeNull();
      expect(result.summary).toMatchObject({
        with_coordinator: 1,
        general_only: 0,
        without: 3,
      });
      expect(result.sections.filter((s) => s.coverage === 'none')).toHaveLength(
        3,
      );
    });

    it('lists every assignment (current, scheduled, ended) with status, count and creator', async () => {
      stubField({ general: true });
      const result = await service.getLocalFieldCoverage('actor', 10);

      expect(
        result.assignments.map((a) => [a.assignment_id, a.status]),
      ).toEqual([
        ['zone', 'current'],
        ['gen', 'current'],
        ['sched', 'scheduled'],
        ['old', 'ended'],
      ]);
      const byId = Object.fromEntries(
        result.assignments.map((a) => [a.assignment_id, a]),
      );
      expect(byId.zone.sections_count).toBe(1);
      expect(byId.gen.sections_count).toBe(4);
      expect(byId.sched.sections_count).toBe(0);
      expect(byId.zone.created_by).toEqual({
        user_id: U(9),
        name: 'Admin',
        paternal_last_name: 'Uno',
      });
      expect(byId.zone.start_date).toBe('2026-11-14');
      expect(result.today).toBe('2026-12-14');
      expect(result.general?.assignment_id).toBe('gen');
    });

    it('returns zones, districts, unassigned people and can_manage', async () => {
      stubField({ general: true });
      const result = await service.getLocalFieldCoverage('actor', 10);

      expect(result.zones[0]).toMatchObject({
        zone_id: 5,
        district_ids: [1],
        clubs: 1,
        sections: 2,
      });
      expect(result.districts.map((d) => [d.district_id, d.zone_id])).toEqual([
        [1, 5],
        [2, null],
        [3, null],
      ]);
      // Dani only had an ended assignment: unassigned too.
      expect(result.unassigned.map((c) => c.user_id)).toEqual([U(4), U(5)]);
      expect(result.unassigned[1]).toMatchObject({
        role_name: 'zone-coordinator',
        local_field_name: 'Campo Norte',
        assignment_ids: [],
        director_section_ids: [3],
      });
      expect(result.can_manage).toBe(true);
      expect(result.local_field).toMatchObject({ union_name: 'Union Uno' });
    });

    it('batches: one query per table, however many assignments', async () => {
      stubField({ general: true });
      await service.getLocalFieldCoverage('actor', 10);
      expect(prisma.club_sections.findMany).toHaveBeenCalledTimes(1);
      expect(prisma.coordinator_assignments.findMany).toHaveBeenCalledTimes(1);
      expect(prisma.users.findMany).toHaveBeenCalledTimes(1);
      expect(prisma.club_role_assignments.findMany).toHaveBeenCalledTimes(1);
    });

    it('can_manage is false for a union role that only reads', async () => {
      stubField({ general: true });
      authorizationContext.resolveUserAuthorization.mockResolvedValue(
        actor(['director-union']),
      );
      const result = await service.getLocalFieldCoverage('actor', 10);
      expect(result.can_manage).toBe(false);
    });

    it('404s an unknown field and 403s one out of territory', async () => {
      prisma.local_fields.findUnique.mockResolvedValue(null);
      await expect(
        service.getLocalFieldCoverage('actor', 99),
      ).rejects.toMatchObject({
        code: ErrorCode.ADMIN_LOCAL_FIELD_NOT_FOUND,
      });
      prisma.local_fields.findUnique.mockResolvedValue(field);
      authorizationContext.canAccessHierarchyScope.mockReturnValue(false);
      await expect(
        service.getLocalFieldCoverage('actor', 10),
      ).rejects.toMatchObject({
        code: ErrorCode.GUARD_PERMISSION_DENIED,
      });
    });
  });

  describe('listCoverage', () => {
    it('summarises the reachable fields in one batch and names the GENERAL holder', async () => {
      authorizationContext.resolveUserAuthorization.mockResolvedValue(
        actor(['director-union'], { union: { id: 7 } }),
      );
      prisma.local_fields.findMany.mockResolvedValue([
        field,
        { ...field, local_field_id: 11, name: 'Campo Sur' },
      ]);
      prisma.club_sections.findMany.mockResolvedValue([
        section(1, 1, 100, 1),
        {
          ...section(2, 1, 200, 9),
          clubs: {
            club_id: 200,
            name: 'C',
            local_field_id: 11,
            districlub_type_id: 9,
          },
        },
      ]);
      prisma.districts.findMany.mockResolvedValue([]);
      prisma.coordination_zones.findMany.mockResolvedValue([]);
      prisma.coordinator_assignments.findMany.mockResolvedValue([
        row({
          assignment_id: 'g10',
          users: {
            user_id: U(1),
            email: 'a@x.com',
            name: 'Ana',
            paternal_last_name: 'Perez',
            maternal_last_name: null,
          },
        }),
      ]);
      prisma.users.findMany.mockResolvedValue([person(7, 'Gus')]);

      const result = await service.listCoverage('actor');

      expect(prisma.local_fields.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { union_id: 7, active: true } }),
      );
      expect(prisma.club_sections.findMany).toHaveBeenCalledTimes(1);
      expect(result.fields).toHaveLength(2);
      expect(result.fields[0]).toMatchObject({
        local_field_id: 10,
        sections: 1,
        general_only: 1,
        with_coordinator: 0,
        without: 0,
        assignments_current: 1,
        general: { user_id: U(1), name: 'Ana', paternal_last_name: 'Perez' },
        can_manage: false,
      });
      expect(result.fields[1]).toMatchObject({
        local_field_id: 11,
        without: 1,
        general: null,
        unassigned_people: 0,
      });
    });

    it('scopes the fields to the actor territory and returns nothing without one', async () => {
      authorizationContext.resolveUserAuthorization.mockResolvedValue(
        actor(['admin'], { union: { id: 7 } }),
      );
      prisma.local_fields.findMany.mockResolvedValue([]);
      await service.listCoverage('actor');
      expect(prisma.local_fields.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { union_id: 7, active: true } }),
      );

      prisma.local_fields.findMany.mockClear();
      authorizationContext.resolveUserAuthorization.mockResolvedValue(
        actor(['director-lf']),
      );
      await expect(service.listCoverage('actor')).resolves.toEqual({
        fields: [],
      });
      expect(prisma.local_fields.findMany).not.toHaveBeenCalled();
    });
  });

  describe('listCandidates', () => {
    beforeEach(() => {
      prisma.local_fields.findUnique.mockResolvedValue({ local_field_id: 10 });
      prisma.local_fields.findMany.mockResolvedValue([
        { local_field_id: 10, name: 'Campo Norte' },
      ]);
      prisma.coordinator_assignments.findMany.mockResolvedValue([
        { assignment_id: 'cur', user_id: U(1) },
        { assignment_id: 'sch', user_id: U(1) },
      ]);
      prisma.club_sections.findMany.mockResolvedValue([{ club_section_id: 3 }]);
      prisma.club_role_assignments.findMany.mockResolvedValue([
        { user_id: U(1), club_section_id: 3 },
      ]);
    });

    it('limits to the field, ranks the role, and flags director sections and open assignments', async () => {
      prisma.$queryRaw.mockResolvedValue([{ user_id: U(1) }]);
      prisma.users.findMany.mockResolvedValue([
        person(1, 'Ana', ['zone-coordinator', 'general-coordinator']),
      ]);
      const result = await service.listCandidates('actor', 10, {
        q: 'ana  pérez',
      });

      // Accent-insensitive match runs in SQL first; tokens are folded.
      const sql = prisma.$queryRaw.mock.calls[0][0];
      expect(sql.values).toEqual(expect.arrayContaining(['%ana%', '%perez%']));
      const args = prisma.users.findMany.mock.calls[0][0];
      expect(args.where.local_field_id).toBe(10);
      expect(args.where.user_id).toEqual({ in: [U(1)] });
      expect(args.take).toBe(51);
      expect(result.truncated).toBe(false);
      expect(result.items[0]).toMatchObject({
        user_id: U(1),
        role_name: 'general-coordinator',
        local_field_name: 'Campo Norte',
        assignment_ids: ['cur', 'sch'],
        director_section_ids: [3],
      });
    });

    it('ignores all_fields for everyone but super-admin', async () => {
      prisma.users.findMany.mockResolvedValue([]);
      await service.listCandidates('actor', 10, { all_fields: true });
      expect(prisma.users.findMany.mock.calls[0][0].where.local_field_id).toBe(
        10,
      );

      authorizationContext.resolveUserAuthorization.mockResolvedValue(
        actor(['super-admin']),
      );
      await service.listCandidates('actor', 10, { all_fields: true });
      expect(prisma.users.findMany.mock.calls[1][0].where).not.toHaveProperty(
        'local_field_id',
      );
    });

    it('caps at 50 and flags truncated', async () => {
      prisma.users.findMany.mockResolvedValue(
        Array.from({ length: 51 }, (_, i) => person(i + 1, `P${i}`)),
      );
      const result = await service.listCandidates('actor', 10, {});
      expect(result.items).toHaveLength(50);
      expect(result.truncated).toBe(true);
    });
  });

  describe('zones', () => {
    it('creates a zone with its districts in one transaction', async () => {
      prisma.local_fields.findUnique.mockResolvedValue({ local_field_id: 10 });
      prisma.coordination_zones.findFirst.mockResolvedValue(null);
      prisma.coordination_zones.create.mockResolvedValue({
        zone_id: 5,
        local_field_id: 10,
      });
      prisma.districts.findMany.mockResolvedValue([
        { districlub_type_id: 1, local_field_id: 10 },
        { districlub_type_id: 2, local_field_id: 10 },
      ]);
      prisma.coordination_zone_districts.findFirst.mockResolvedValue(null);

      await service.createZone('actor', 10, {
        name: ' Norte ',
        district_ids: [1, 2, 2],
      });

      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
      expect(
        prisma.coordination_zone_districts.createMany,
      ).toHaveBeenCalledWith({
        data: [
          { zone_id: 5, districlub_type_id: 1, active: true },
          { zone_id: 5, districlub_type_id: 2, active: true },
        ],
      });
    });

    it('409s zone_name_taken (with the reason in the body) and never inserts', async () => {
      prisma.local_fields.findUnique.mockResolvedValue({ local_field_id: 10 });
      prisma.coordination_zones.findFirst.mockResolvedValue({ zone_id: 2 });
      const failure = service.createZone('actor', 10, { name: 'Norte' });
      await expect(failure).rejects.toMatchObject({
        code: ErrorCode.RECORD_CONFLICT,
        status: 409,
      });
      await failure.catch((error) => {
        expect(error.getResponse().data).toEqual({ reason: 'zone_name_taken' });
      });
      expect(prisma.coordination_zones.create).not.toHaveBeenCalled();
    });

    it('rejects districts of another field or already in an active zone', async () => {
      prisma.local_fields.findUnique.mockResolvedValue({ local_field_id: 10 });
      prisma.coordination_zones.findFirst.mockResolvedValue(null);
      prisma.coordination_zones.create.mockResolvedValue({ zone_id: 5 });
      prisma.districts.findMany.mockResolvedValue([
        { districlub_type_id: 1, local_field_id: 99 },
      ]);
      await expect(
        service.createZone('actor', 10, { name: 'N', district_ids: [1] }),
      ).rejects.toMatchObject({ status: 400 });

      prisma.districts.findMany.mockResolvedValue([
        { districlub_type_id: 1, local_field_id: 10 },
      ]);
      prisma.coordination_zone_districts.findFirst.mockResolvedValue({
        districlub_type_id: 1,
      });
      const failure = service.createZone('actor', 10, {
        name: 'N',
        district_ids: [1],
      });
      await expect(failure).rejects.toMatchObject({ status: 409 });
      await failure.catch((error) =>
        expect(error.getResponse().data.reason).toBe(
          'district_already_in_active_zone',
        ),
      );
    });

    it('deactivating a zone frees its districts in the same transaction', async () => {
      prisma.coordination_zones.findUnique.mockResolvedValue({
        zone_id: 5,
        local_field_id: 10,
        active: true,
      });
      prisma.coordination_zones.update.mockResolvedValue({
        zone_id: 5,
        active: false,
      });

      await service.updateZone('actor', 5, { active: false });

      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
      expect(
        prisma.coordination_zone_districts.updateMany,
      ).toHaveBeenCalledWith({
        where: { zone_id: 5, active: true },
        data: { active: false },
      });
    });

    it('reactivating a zone leaves it without districts and renaming to a used name 409s', async () => {
      prisma.coordination_zones.findUnique.mockResolvedValue({
        zone_id: 5,
        local_field_id: 10,
        active: false,
      });
      prisma.coordination_zones.update.mockResolvedValue({
        zone_id: 5,
        active: true,
      });
      await service.updateZone('actor', 5, { active: true });
      expect(
        prisma.coordination_zone_districts.updateMany,
      ).not.toHaveBeenCalled();

      prisma.coordination_zones.findFirst.mockResolvedValue({ zone_id: 8 });
      const failure = service.updateZone('actor', 5, { name: 'Usado' });
      await expect(failure).rejects.toMatchObject({ status: 409 });
      await failure.catch((error) =>
        expect(error.getResponse().data.reason).toBe('zone_name_taken'),
      );
    });

    it('PUT districts: reactivates, creates and switches off to leave exactly the list', async () => {
      prisma.coordination_zones.findUnique.mockResolvedValue({
        zone_id: 5,
        local_field_id: 10,
        active: true,
      });
      prisma.districts.findMany.mockResolvedValue([
        { districlub_type_id: 1, local_field_id: 10 },
        { districlub_type_id: 2, local_field_id: 10 },
      ]);
      prisma.coordination_zone_districts.findFirst.mockResolvedValue(null);
      prisma.coordination_zone_districts.findMany.mockResolvedValue([
        { zone_district_id: 11, districlub_type_id: 1, active: false },
        { zone_district_id: 12, districlub_type_id: 3, active: true },
      ]);

      const result = await service.putZoneDistricts('actor', 5, {
        district_ids: [1, 2],
      });

      expect(
        prisma.coordination_zone_districts.updateMany,
      ).toHaveBeenCalledWith({
        where: { zone_district_id: { in: [12] } },
        data: { active: false },
      });
      expect(
        prisma.coordination_zone_districts.updateMany,
      ).toHaveBeenCalledWith({
        where: { zone_district_id: { in: [11] } },
        data: { active: true },
      });
      expect(
        prisma.coordination_zone_districts.createMany,
      ).toHaveBeenCalledWith({
        data: [{ zone_id: 5, districlub_type_id: 2, active: true }],
      });
      expect(result).toEqual({ zone_id: 5, district_ids: [1, 2] });
    });

    it('PUT districts on an inactive zone 409s zone_inactive', async () => {
      prisma.coordination_zones.findUnique.mockResolvedValue({
        zone_id: 5,
        local_field_id: 10,
        active: false,
      });
      const failure = service.putZoneDistricts('actor', 5, {
        district_ids: [1],
      });
      await expect(failure).rejects.toMatchObject({ status: 409 });
      await failure.catch((error) =>
        expect(error.getResponse().data.reason).toBe('zone_inactive'),
      );
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });
  });

  describe('createAssignment slots', () => {
    const dto = {
      user_id: U(1),
      assignment_type: coordinator_assignment_type.GENERAL,
    };

    function stubCreate(userFieldId = 10) {
      prisma.local_fields.findUnique.mockResolvedValue({ local_field_id: 10 });
      prisma.users.findUnique.mockResolvedValue({
        user_id: U(1),
        local_field_id: userFieldId,
        users_roles: [{ role_id: 'r' }],
      });
      prisma.club_sections.findMany.mockResolvedValue([{ club_section_id: 1 }]);
      prisma.club_role_assignments.findFirst.mockResolvedValue(null);
      prisma.coordinator_assignments.updateMany.mockResolvedValue({ count: 0 });
      prisma.coordinator_assignments.findFirst.mockResolvedValue(null);
      prisma.coordinator_assignments.create.mockResolvedValue({
        assignment_id: 'new',
      });
    }

    it('switches off expired rows of the same slot before inserting', async () => {
      stubCreate();
      await service.createAssignment('actor', 10, dto);

      expect(prisma.coordinator_assignments.updateMany).toHaveBeenCalledWith({
        where: expect.objectContaining({
          assignment_type: 'GENERAL',
          local_field_id: 10,
          active: true,
          end_date: { lt: day(0) },
        }),
        data: { active: false },
      });
      const order = [
        prisma.coordinator_assignments.updateMany.mock.invocationCallOrder[0],
        prisma.coordinator_assignments.create.mock.invocationCallOrder[0],
      ];
      expect(order[0]).toBeLessThan(order[1]);
    });

    it.each([
      [dto, 'general_slot_taken'],
      [
        {
          user_id: U(1),
          assignment_type: coordinator_assignment_type.ZONE,
          zone_id: 5,
          club_type_id: 1,
        },
        'zone_type_slot_taken',
      ],
      [
        {
          user_id: U(1),
          assignment_type: coordinator_assignment_type.SECTION,
          club_section_id: 1,
        },
        'section_slot_taken',
      ],
    ])('409s %# with reason %s and the holder', async (input, reason) => {
      stubCreate();
      prisma.coordination_zones.findUnique.mockResolvedValue({
        local_field_id: 10,
      });
      prisma.club_types.findMany.mockResolvedValue([]);
      (prisma as any).club_types.findUnique = jest
        .fn()
        .mockResolvedValue({ club_type_id: 1 });
      prisma.club_sections.findUnique.mockResolvedValue({
        club_section_id: 1,
        clubs: { local_field_id: 10 },
      });
      prisma.coordination_zone_districts.findMany.mockResolvedValue([
        { districlub_type_id: 1 },
      ]);
      prisma.coordinator_assignments.findFirst.mockResolvedValue({
        assignment_id: 'holder-1',
      });

      const failure = service.createAssignment('actor', 10, input);
      await expect(failure).rejects.toMatchObject({ status: 409 });
      await failure.catch((error) =>
        expect(error.getResponse().data).toEqual({
          reason,
          holder_assignment_id: 'holder-1',
        }),
      );
      expect(prisma.coordinator_assignments.create).not.toHaveBeenCalled();
    });

    it('400s user_local_field_mismatch for a person of another field, unless super-admin', async () => {
      stubCreate(99);
      const failure = service.createAssignment('actor', 10, dto);
      await expect(failure).rejects.toMatchObject({ status: 400 });
      await failure.catch((error) =>
        expect(error.getResponse().data.reason).toBe(
          'user_local_field_mismatch',
        ),
      );

      authorizationContext.resolveUserAuthorization.mockResolvedValue(
        actor(['super-admin']),
      );
      await expect(
        service.createAssignment('actor', 10, dto),
      ).resolves.toBeDefined();
    });

    it('turns a racing P2002 on the partial index into a reasoned 409', async () => {
      stubCreate();
      prisma.coordinator_assignments.create.mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError('dup', {
          code: 'P2002',
          clientVersion: 'x',
          meta: { target: 'uq_coordinator_general_active_per_lf' },
        }),
      );
      const failure = service.createAssignment('actor', 10, dto);
      await expect(failure).rejects.toMatchObject({ status: 409 });
      await failure.catch((error) =>
        expect(error.getResponse().data.reason).toBe('general_slot_taken'),
      );
    });
  });

  describe('endAssignment', () => {
    const base = {
      assignment_id: 'a-1',
      local_field_id: 10,
      user_id: U(1),
      assignment_type: coordinator_assignment_type.GENERAL,
      zone_id: null,
      club_type_id: null,
      club_section_id: null,
      active: true,
      start_date: day(-30),
      end_date: null,
    };

    beforeEach(() => {
      prisma.coordinator_assignments.update.mockImplementation(
        ({ data }: { data: Record<string, unknown> }) =>
          Promise.resolve(row({ ...base, ...data })),
      );
      prisma.club_sections.findMany.mockResolvedValue([{ club_section_id: 1 }]);
    });

    it('ends today by default: inactive with end_date today', async () => {
      prisma.coordinator_assignments.findUnique.mockResolvedValue(base);
      const result = await service.endAssignment('actor', 'a-1', {});
      expect(prisma.coordinator_assignments.update).toHaveBeenCalledWith(
        expect.objectContaining({ data: { active: false, end_date: day(0) } }),
      );
      expect(result.status).toBe('ended');
    });

    it('a future end_date keeps it active, "Termina el ..."', async () => {
      prisma.coordinator_assignments.findUnique.mockResolvedValue(base);
      const result = await service.endAssignment('actor', 'a-1', {
        end_date: '2026-12-31',
      });
      expect(prisma.coordinator_assignments.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: { end_date: new Date('2026-12-31T00:00:00.000Z') },
        }),
      );
      expect(result).toMatchObject({
        status: 'current',
        end_date: '2026-12-31',
        active: true,
      });
    });

    it('cancels a scheduled one with end_date = start_date', async () => {
      prisma.coordinator_assignments.findUnique.mockResolvedValue({
        ...base,
        start_date: day(7),
      });
      const result = await service.endAssignment('actor', 'a-1', {
        end_date: '2027-01-30',
      });
      expect(prisma.coordinator_assignments.update).toHaveBeenCalledWith(
        expect.objectContaining({ data: { active: false, end_date: day(7) } }),
      );
      expect(result.status).toBe('ended');
    });

    it('closes on a past date and rejects one before the start', async () => {
      prisma.coordinator_assignments.findUnique.mockResolvedValue(base);
      await service.endAssignment('actor', 'a-1', { end_date: '2026-12-01' });
      expect(prisma.coordinator_assignments.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: {
            active: false,
            end_date: new Date('2026-12-01T00:00:00.000Z'),
          },
        }),
      );

      const failure = service.endAssignment('actor', 'a-1', {
        end_date: '2026-01-01',
      });
      await expect(failure).rejects.toMatchObject({ status: 400 });
      await failure.catch((error) =>
        expect(error.getResponse().data.reason).toBe('invalid_date_range'),
      );
    });

    it('409s an already ended one (inactive or past end_date)', async () => {
      for (const ended of [
        { ...base, active: false },
        { ...base, end_date: day(-1) },
      ]) {
        prisma.coordinator_assignments.findUnique.mockResolvedValue(ended);
        const failure = service.endAssignment('actor', 'a-1', {});
        await expect(failure).rejects.toMatchObject({ status: 409 });
        await failure.catch((error) =>
          expect(error.getResponse().data.reason).toBe(
            'assignment_already_ended',
          ),
        );
      }
      expect(prisma.coordinator_assignments.update).not.toHaveBeenCalled();
    });
  });

  describe('updateAssignment end_date', () => {
    const base = {
      assignment_id: 'a-1',
      local_field_id: 10,
      user_id: U(1),
      assignment_type: coordinator_assignment_type.GENERAL,
      zone_id: null,
      club_type_id: null,
      club_section_id: null,
      active: true,
      start_date: day(-30),
      end_date: day(30),
    };

    beforeEach(() => {
      prisma.coordinator_assignments.findUnique.mockResolvedValue(base);
      prisma.users.findUnique.mockResolvedValue({
        user_id: U(1),
        local_field_id: 10,
        users_roles: [{ role_id: 'r' }],
      });
      prisma.club_sections.findMany.mockResolvedValue([]);
      prisma.coordinator_assignments.update.mockImplementation(
        ({ data }: { data: Record<string, unknown> }) =>
          Promise.resolve(row({ ...base, ...data })),
      );
    });

    it('clears the end date when end_date is null', async () => {
      await service.updateAssignment('actor', 'a-1', { end_date: null });
      expect(prisma.coordinator_assignments.update).toHaveBeenCalledWith(
        expect.objectContaining({ data: { end_date: null } }),
      );
    });

    it('keeps the end date when end_date is omitted', async () => {
      await service.updateAssignment('actor', 'a-1', {
        start_date: day(-20).toISOString().slice(0, 10),
      });
      const { data } = prisma.coordinator_assignments.update.mock.calls[0][0];
      expect(data).not.toHaveProperty('end_date');
    });
  });

  describe('replaceAssignment', () => {
    const zoneAssignment = {
      assignment_id: 'a-1',
      local_field_id: 10,
      user_id: U(1),
      assignment_type: coordinator_assignment_type.ZONE,
      zone_id: 5,
      club_type_id: 2,
      club_section_id: null,
      active: true,
      start_date: day(-30),
      end_date: null,
    };

    beforeEach(() => {
      prisma.coordinator_assignments.findUnique.mockResolvedValue(
        zoneAssignment,
      );
      prisma.users.findUnique.mockResolvedValue({
        user_id: U(2),
        local_field_id: 10,
        users_roles: [{ role_id: 'r' }],
      });
      prisma.coordination_zone_districts.findMany.mockResolvedValue([
        { districlub_type_id: 1 },
      ]);
      prisma.club_sections.findMany.mockResolvedValue([{ club_section_id: 1 }]);
      prisma.club_role_assignments.findFirst.mockResolvedValue(null);
      prisma.coordinator_assignments.update.mockImplementation(
        ({ data }: { data: Record<string, unknown> }) =>
          Promise.resolve(row({ ...zoneAssignment, ...data })),
      );
      prisma.coordinator_assignments.create.mockImplementation(
        ({ data }: { data: Record<string, unknown> }) =>
          Promise.resolve(row({ ...data, assignment_id: 'a-2' })),
      );
    });

    it('ends the old one today and creates the new one with the same scope, in one transaction', async () => {
      const result = await service.replaceAssignment('actor', 'a-1', {
        user_id: U(2),
      });

      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
      expect(prisma.coordinator_assignments.update).toHaveBeenCalledWith(
        expect.objectContaining({ data: { active: false, end_date: day(0) } }),
      );
      expect(prisma.coordinator_assignments.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            user_id: U(2),
            local_field_id: 10,
            assignment_type: 'ZONE',
            zone_id: 5,
            club_type_id: 2,
            club_section_id: null,
            start_date: day(0),
            created_by: 'actor',
          }),
        }),
      );
      expect(result.ended.status).toBe('ended');
      expect(result.created).toMatchObject({
        assignment_id: 'a-2',
        status: 'current',
      });
    });

    it('cancels a scheduled one and honours the new start_date', async () => {
      prisma.coordinator_assignments.findUnique.mockResolvedValue({
        ...zoneAssignment,
        start_date: day(10),
      });
      await service.replaceAssignment('actor', 'a-1', {
        user_id: U(2),
        start_date: '2026-12-30',
      });
      expect(prisma.coordinator_assignments.update).toHaveBeenCalledWith(
        expect.objectContaining({ data: { active: false, end_date: day(10) } }),
      );
      expect(prisma.coordinator_assignments.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            start_date: new Date('2026-12-30T00:00:00.000Z'),
          }),
        }),
      );
    });

    it('validates the new person like a create: other field, director of the scope, ended source', async () => {
      prisma.users.findUnique.mockResolvedValue({
        user_id: U(2),
        local_field_id: 99,
        users_roles: [{ role_id: 'r' }],
      });
      await expect(
        service.replaceAssignment('actor', 'a-1', { user_id: U(2) }),
      ).rejects.toMatchObject({
        status: 400,
      });

      prisma.users.findUnique.mockResolvedValue({
        user_id: U(2),
        local_field_id: 10,
        users_roles: [{ role_id: 'r' }],
      });
      prisma.club_role_assignments.findFirst.mockResolvedValue({
        club_section_id: 1,
      });
      await expect(
        service.replaceAssignment('actor', 'a-1', { user_id: U(2) }),
      ).rejects.toMatchObject({
        status: 409,
      });

      prisma.coordinator_assignments.findUnique.mockResolvedValue({
        ...zoneAssignment,
        active: false,
      });
      await expect(
        service.replaceAssignment('actor', 'a-1', { user_id: U(2) }),
      ).rejects.toMatchObject({
        status: 409,
      });
      expect(prisma.coordinator_assignments.create).not.toHaveBeenCalled();
    });
  });

  describe('listAssignments', () => {
    it('adds status and created_by', async () => {
      prisma.coordinator_assignments.findMany.mockResolvedValue([
        row({
          assignment_id: 's',
          start_date: day(3),
          creator: { user_id: U(9), name: 'A', paternal_last_name: 'B' },
        }),
      ]);
      const result = await service.listAssignments('actor', 10);
      expect(result[0]).toMatchObject({
        assignment_id: 's',
        status: 'scheduled',
        created_by: { user_id: U(9), name: 'A', paternal_last_name: 'B' },
      });
      expect(result[0]).not.toHaveProperty('creator');
    });
  });

  describe('new writes are the local field job', () => {
    it.each([
      [
        'putZoneDistricts',
        () =>
          (service as any).putZoneDistricts('actor', 5, { district_ids: [] }),
      ],
      ['endAssignment', () => service.endAssignment('actor', 'a-1', {})],
      [
        'replaceAssignment',
        () => service.replaceAssignment('actor', 'a-1', { user_id: U(2) }),
      ],
    ])('%s rejects union and division roles', async (_name, call) => {
      prisma.coordination_zones.findUnique.mockResolvedValue({
        zone_id: 5,
        local_field_id: 10,
        active: true,
      });
      prisma.coordinator_assignments.findUnique.mockResolvedValue({
        assignment_id: 'a-1',
        local_field_id: 10,
      });
      for (const role of [
        'director-union',
        'assistant-union',
        'director-dia',
        'assistant-dia',
      ]) {
        authorizationContext.resolveUserAuthorization.mockResolvedValue(
          actor([role]),
        );
        await expect(call()).rejects.toMatchObject({
          code: ErrorCode.GUARD_PERMISSION_DENIED,
        });
      }
    });
  });

  describe('coordinator scope cache invalidation', () => {
    const assignment = {
      assignment_id: 'a-1',
      local_field_id: 10,
      user_id: U(1),
      assignment_type: coordinator_assignment_type.GENERAL,
      zone_id: null,
      club_type_id: null,
      club_section_id: null,
      active: true,
      start_date: day(-30),
      end_date: null,
    };
    let events: string[];

    beforeEach(() => {
      events = [];
      prisma.$transaction.mockImplementation(
        async (fn: (tx: unknown) => Promise<unknown>) => {
          const result = await fn(prisma);
          events.push('commit');
          return result;
        },
      );
      scopeCache.invalidateAll.mockImplementation(async () => {
        events.push('invalidate');
      });
      prisma.local_fields.findUnique.mockResolvedValue({ local_field_id: 10 });
      prisma.users.findUnique.mockResolvedValue({
        user_id: U(2),
        local_field_id: 10,
        users_roles: [{ role_id: 'r' }],
      });
      prisma.coordination_zones.findUnique.mockResolvedValue({
        zone_id: 5,
        local_field_id: 10,
        active: true,
      });
      prisma.coordination_zones.create.mockResolvedValue({ zone_id: 5 });
      prisma.coordination_zones.update.mockResolvedValue({ zone_id: 5 });
      prisma.districts.findUnique.mockResolvedValue({
        districlub_type_id: 1,
        local_field_id: 10,
      });
      prisma.districts.findMany.mockResolvedValue([
        { districlub_type_id: 1, local_field_id: 10 },
      ]);
      prisma.coordination_zone_districts.findMany.mockResolvedValue([]);
      prisma.club_sections.findMany.mockResolvedValue([{ club_section_id: 1 }]);
      prisma.coordinator_assignments.findUnique.mockResolvedValue(assignment);
      prisma.coordinator_assignments.create.mockResolvedValue(
        row({ assignment_id: 'a-2' }),
      );
      prisma.coordinator_assignments.update.mockResolvedValue(row(assignment));
    });

    const writes: Array<[string, () => jest.Mock, () => Promise<unknown>]> = [
      [
        'createZone',
        () => prisma.coordination_zones.create,
        () => service.createZone('actor', 10, { name: 'N' }),
      ],
      [
        'updateZone',
        () => prisma.coordination_zones.update,
        () => service.updateZone('actor', 5, { active: false }),
      ],
      [
        'putZoneDistricts',
        () => prisma.coordination_zone_districts.createMany,
        () => service.putZoneDistricts('actor', 5, { district_ids: [1] }),
      ],
      [
        'assignDistrictToZone',
        () => prisma.coordination_zone_districts.create,
        () => service.assignDistrictToZone('actor', 5, 1),
      ],
      [
        'removeDistrictFromZone',
        () => prisma.coordination_zone_districts.update,
        () => {
          prisma.coordination_zone_districts.findFirst.mockResolvedValue({
            zone_district_id: 'zd-1',
          });
          return service.removeDistrictFromZone('actor', 5, 1);
        },
      ],
      [
        'createAssignment',
        () => prisma.coordinator_assignments.create,
        () =>
          service.createAssignment('actor', 10, {
            user_id: U(2),
            assignment_type: coordinator_assignment_type.GENERAL,
          }),
      ],
      [
        'updateAssignment',
        () => prisma.coordinator_assignments.update,
        () => service.updateAssignment('actor', 'a-1', { user_id: U(2) }),
      ],
      [
        'endAssignment',
        () => prisma.coordinator_assignments.update,
        () => service.endAssignment('actor', 'a-1', {}),
      ],
      [
        'replaceAssignment',
        () => prisma.coordinator_assignments.create,
        () => service.replaceAssignment('actor', 'a-1', { user_id: U(2) }),
      ],
    ];

    it.each(writes)(
      '%s invalidates once after the write',
      async (_name, write, call) => {
        await call();

        expect(write()).toHaveBeenCalled();
        expect(scopeCache.invalidateAll).toHaveBeenCalledTimes(1);
        expect(events.at(-1)).toBe('invalidate');
      },
    );

    it.each(writes)(
      '%s does not invalidate when the write fails',
      async (_name, write, call) => {
        write().mockRejectedValue(new Error('write failed'));

        await expect(call()).rejects.toThrow('write failed');
        expect(scopeCache.invalidateAll).not.toHaveBeenCalled();
      },
    );
  });

  describe('coordinator scope after a change of assignment', () => {
    let rows: Array<Record<string, unknown>>;

    beforeEach(() => {
      rows = [
        {
          assignment_id: 'a-1',
          local_field_id: 10,
          user_id: U(1),
          assignment_type: coordinator_assignment_type.GENERAL,
          zone_id: null,
          club_type_id: null,
          club_section_id: null,
          active: true,
          start_date: day(-30),
          end_date: null,
        },
      ];
      prisma.coordinator_assignments.findMany.mockImplementation(
        ({ where }: { where: { user_id: string } }) =>
          Promise.resolve(
            rows.filter((r) => r.user_id === where.user_id && r.active),
          ),
      );
      prisma.coordinator_assignments.findUnique.mockImplementation(() =>
        Promise.resolve({ ...rows[0] }),
      );
      prisma.coordinator_assignments.update.mockImplementation(
        ({ data }: { data: Record<string, unknown> }) => {
          Object.assign(rows[0], data);
          return Promise.resolve(row(rows[0]));
        },
      );
      prisma.coordinator_assignments.create.mockImplementation(
        ({ data }: { data: Record<string, unknown> }) => {
          rows.push({ ...data, assignment_id: 'a-2' });
          return Promise.resolve(row({ ...data, assignment_id: 'a-2' }));
        },
      );
      prisma.users.findUnique.mockResolvedValue({
        user_id: U(2),
        local_field_id: 10,
        users_roles: [{ role_id: 'r' }],
      });
      prisma.club_sections.findMany.mockResolvedValue([section(1, 1, 100, 1)]);
      service = new CoordinationService(
        prisma as never,
        authorizationContext as never,
        hierarchy as never,
        new CoordinatorScopeCache(createFakeCache() as never),
      );
    });

    const idsOf = (userId: string) =>
      service.getEffectiveCoordinatorSectionIds(userId);

    it('an ended assignment is gone on the next read', async () => {
      await runWithRequestMemo(async () => {
        await expect(idsOf(U(1))).resolves.toEqual([1]);

        await service.endAssignment('actor', 'a-1', {});

        await expect(idsOf(U(1))).resolves.toEqual([]);
      });
      await expect(idsOf(U(1))).resolves.toEqual([]);
    });

    it('a replacement moves the scope to the new person', async () => {
      await expect(idsOf(U(1))).resolves.toEqual([1]);
      await expect(idsOf(U(2))).resolves.toEqual([]);

      await service.replaceAssignment('actor', 'a-1', { user_id: U(2) });

      await expect(idsOf(U(1))).resolves.toEqual([]);
      await expect(idsOf(U(2))).resolves.toEqual([1]);
    });

    it('hands out a copy of the section ids', async () => {
      await runWithRequestMemo(async () => {
        (await idsOf(U(1))).push(99);

        await expect(idsOf(U(1))).resolves.toEqual([1]);
      });
    });
  });
});
