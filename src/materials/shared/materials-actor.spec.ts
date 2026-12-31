import { NotFoundException } from '@nestjs/common';
import type { AuthorizationSnapshot } from '../../common/services/authorization-context.service';
import {
  assertCanOperate,
  assertCanRead,
  assertPanelActor,
  buildMaterialsActor,
  canOperateOn,
  materialsPayableSectionOf,
  materialsSectionOf,
  resolveMaterialsActor,
} from './materials-actor';

function snapshot(options: {
  role?: string;
  localFieldId?: number;
  unionId?: number;
  divisionId?: number;
}): AuthorizationSnapshot {
  return {
    grants: {
      global_roles: options.role
        ? [{ role_name: options.role, permissions: [], scope: {} }]
        : [],
      club_assignments: [],
      direct_permissions: [],
    },
    active_assignment: { assignment_id: null },
    effective: {
      permissions: [],
      scope: {
        global: {
          ...(options.divisionId === undefined
            ? {}
            : { division: { id: options.divisionId } }),
          ...(options.unionId === undefined
            ? {}
            : { union: { id: options.unionId } }),
          ...(options.localFieldId === undefined
            ? {}
            : { local_field: { id: options.localFieldId } }),
        },
        club: null,
      },
    },
  };
}

function request(options: Parameters<typeof snapshot>[0]) {
  return {
    user: { sub: 'u1' },
    authorizationProfile: {
      profile: { user_id: 'u1' },
      authorization: snapshot(options),
    },
  } as never;
}

describe('materialsSectionOf', () => {
  const snapshot = (
    over: { permissions?: string[]; operational?: boolean } = {},
    activeId: string | null = 'a1',
  ) =>
    ({
      active_assignment: { assignment_id: activeId },
      grants: {
        club_assignments: [
          {
            assignment_id: 'a1',
            operational: true,
            permissions: ['materiales:read'],
            section: { club_section_id: 5 },
            ...over,
          },
          {
            assignment_id: 'a2',
            operational: true,
            permissions: ['materiales:read'],
            section: { club_section_id: 6 },
          },
        ],
      },
    }) as never;

  it('is the section of the active assignment', () => {
    expect(materialsSectionOf(snapshot())).toBe(5);
    expect(materialsSectionOf(snapshot({}, 'a2'))).toBe(6);
  });

  it.each([
    ['the role does not grant materiales:read', snapshot({ permissions: [] })],
    ['the assignment is not operational', snapshot({ operational: false })],
    ['there is no active assignment', snapshot({}, null)],
    ['there is no authorization', undefined],
  ])('is null when %s', (_, authorization) => {
    expect(materialsSectionOf(authorization)).toBeNull();
  });
});

describe('materialsPayableSectionOf', () => {
  const snapshot = (over: Record<string, unknown> = {}) =>
    ({
      active_assignment: { assignment_id: 'a1' },
      grants: {
        club_assignments: [
          {
            assignment_id: 'a1',
            role_name: 'treasurer',
            operational: true,
            permissions: ['materiales:read', 'materiales:upload-receipt'],
            section: { club_section_id: 5 },
            ...over,
          },
        ],
      },
    }) as never;

  it.each(['treasurer', 'secretary-treasurer'])(
    'is the active section for %s',
    (role_name) => {
      expect(materialsPayableSectionOf(snapshot({ role_name }))).toBe(5);
    },
  );

  it.each(['director', 'deputy-director', 'secretary', 'member'])(
    'is null for %s, who only pays their own',
    (role_name) => {
      expect(materialsPayableSectionOf(snapshot({ role_name }))).toBeNull();
    },
  );

  it.each([
    ['the permission was removed from the role', { permissions: [] }],
    ['the assignment is not operational', { operational: false }],
  ])('is null when %s', (_, over) => {
    expect(materialsPayableSectionOf(snapshot(over))).toBeNull();
  });
});

describe('resolveMaterialsActor', () => {
  const prisma = {
    local_fields: {
      findMany: jest
        .fn()
        .mockResolvedValue([{ local_field_id: 3 }, { local_field_id: 4 }]),
    },
  };

  beforeEach(() => jest.clearAllMocks());

  it('super-admin operates on any field and reads all', async () => {
    const actor = await resolveMaterialsActor(
      prisma as never,
      request({ role: 'super-admin' }),
    );
    expect(actor).toMatchObject({
      mode: 'operate',
      operateLocalFieldId: null,
      readLocalFieldIds: 'all',
    });
    expect(canOperateOn(actor, 99)).toBe(true);
    expect(prisma.local_fields.findMany).not.toHaveBeenCalled();
  });

  it.each(['director-lf', 'assistant-lf'])(
    '%s operates on its own field only',
    async (role) => {
      const actor = await resolveMaterialsActor(
        prisma as never,
        request({ role, localFieldId: 9, unionId: 2 }),
      );
      expect(actor).toMatchObject({
        mode: 'operate',
        operateLocalFieldId: 9,
        readLocalFieldIds: [9],
      });
      expect(canOperateOn(actor, 9)).toBe(true);
      expect(canOperateOn(actor, 10)).toBe(false);
    },
  );

  it.each(['director-union', 'assistant-union'])(
    '%s supervises the fields of the union',
    async (role) => {
      const actor = await resolveMaterialsActor(
        prisma as never,
        request({ role, unionId: 2, localFieldId: 9 }),
      );
      expect(actor).toMatchObject({
        mode: 'supervise',
        operateLocalFieldId: null,
        readLocalFieldIds: [3, 4],
      });
      expect(canOperateOn(actor, 3)).toBe(false);
    },
  );

  it.each(['director-dia', 'assistant-dia'])(
    '%s supervises the fields of the division',
    async (role) => {
      const actor = await resolveMaterialsActor(
        prisma as never,
        request({ role, divisionId: 1 }),
      );
      expect(actor.mode).toBe('supervise');
      expect(actor.readLocalFieldIds).toEqual([3, 4]);
    },
  );

  it.each(['admin', 'assistant-admin'])(
    '%s anchored to a union supervises even when it also has a local field',
    async (role) => {
      const actor = await resolveMaterialsActor(
        prisma as never,
        request({ role, unionId: 2, localFieldId: 9 }),
      );
      expect(actor.mode).toBe('supervise');
      expect(canOperateOn(actor, 9)).toBe(false);
    },
  );

  it.each(['admin', 'assistant-admin'])(
    '%s anchored to a local field operates on it',
    async (role) => {
      const actor = await resolveMaterialsActor(
        prisma as never,
        request({ role, localFieldId: 9 }),
      );
      expect(actor).toMatchObject({
        mode: 'operate',
        operateLocalFieldId: 9,
        readLocalFieldIds: [9],
      });
    },
  );

  it('admin anchored only to a division supervises', async () => {
    const actor = await resolveMaterialsActor(
      prisma as never,
      request({ role: 'admin', divisionId: 1 }),
    );
    expect(actor.mode).toBe('supervise');
  });

  it('admin with no anchor answers 403 ADMIN_USER_SCOPE_MISSING', async () => {
    await expect(
      resolveMaterialsActor(prisma as never, request({ role: 'admin' })),
    ).rejects.toMatchObject({
      response: { code: 'ADMIN_USER_SCOPE_MISSING' },
    });
  });

  it('a club-only caller (tier open) is the club mode', async () => {
    const actor = await resolveMaterialsActor(prisma as never, request({}));
    expect(actor).toMatchObject({
      mode: 'club',
      userId: 'u1',
      readLocalFieldIds: [],
    });
  });
});

describe('assertCanRead / assertCanOperate', () => {
  const order = {
    local_field_id: 9,
    created_by: 'owner',
    club_section_id: 5,
  };
  const operator = buildMaterialsActor('u1', {
    level: 'local_field',
    localFieldId: 9,
  });
  const supervisor = buildMaterialsActor(
    'u1',
    { level: 'union', unionId: 2 },
    [9, 10],
  );
  const club = buildMaterialsActor('owner', { level: 'open' });

  it('club reads only its own orders, a miss is 404', () => {
    expect(() => assertCanRead(club, order)).not.toThrow();
    expect(() =>
      assertCanRead(buildMaterialsActor('other', { level: 'open' }), order),
    ).toThrow(NotFoundException);
  });

  it('the board of the section reads it; the board of another one does not', () => {
    const board = (sectionId: number) =>
      buildMaterialsActor('other', { level: 'open' }, [], sectionId);
    expect(() => assertCanRead(board(5), order)).not.toThrow();
    expect(() => assertCanRead(board(6), order)).toThrow(NotFoundException);
  });

  it('panel reads inside the reach and answers 404 outside', () => {
    expect(() => assertCanRead(operator, order)).not.toThrow();
    expect(() => assertCanRead(supervisor, order)).not.toThrow();
    expect(() =>
      assertCanRead(operator, { ...order, local_field_id: 10 }),
    ).toThrow(NotFoundException);
    expect(() =>
      assertCanRead(supervisor, { ...order, local_field_id: 11 }),
    ).toThrow(NotFoundException);
  });

  it('operate: own field passes, other field is 404', () => {
    expect(() => assertCanOperate(operator, 9)).not.toThrow();
    expect(() => assertCanOperate(operator, 10)).toThrow(NotFoundException);
  });

  it('super-admin operates on any field', () => {
    const all = buildMaterialsActor('u1', { level: 'all' });
    expect(() => assertCanOperate(all, 77)).not.toThrow();
  });

  it('supervise inside the reach is 403 MATERIALS_SUPERVISE_ONLY', () => {
    expect(() => assertCanOperate(supervisor, 9)).toThrow(
      expect.objectContaining({
        response: expect.objectContaining({
          code: 'MATERIALS_SUPERVISE_ONLY',
        }),
      }),
    );
  });

  it('supervise outside the reach is 404, not 403 (never reveal existence)', () => {
    expect(() => assertCanOperate(supervisor, 11)).toThrow(NotFoundException);
  });

  it('club cannot operate and panel-only reads answer MATERIALS_PANEL_SCOPE_REQUIRED', () => {
    const expected = expect.objectContaining({
      response: expect.objectContaining({
        code: 'MATERIALS_PANEL_SCOPE_REQUIRED',
      }),
    });
    expect(() => assertCanOperate(club, 9)).toThrow(expected);
    expect(() => assertPanelActor(club)).toThrow(expected);
    expect(() => assertPanelActor(operator)).not.toThrow();
    expect(() => assertPanelActor(supervisor)).not.toThrow();
  });
});
