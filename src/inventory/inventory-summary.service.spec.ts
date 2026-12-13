import { Prisma } from '@prisma/client';
import { ErrorCode } from '../common/errors/error-codes';
import { InventorySummaryService } from './inventory-summary.service';

type Role = { role_name: string; permissions: string[] };

/** Smallest resolved profile `ActorScope` and `getGlobalPermissions` read. */
function profile(opts: {
  roles: Role[];
  division?: number;
  union?: number;
  localField?: number;
  direct?: string[];
}) {
  const node = (id?: number) => (id === undefined ? null : { id });
  return {
    profile: { user_id: 'user-1' },
    authorization: {
      grants: {
        global_roles: opts.roles,
        direct_permissions: opts.direct ?? [],
        club_assignments: [],
      },
      active_assignment: { assignment_id: null },
      effective: {
        scope: {
          global: {
            division: node(opts.division),
            union: node(opts.union),
            local_field: node(opts.localField),
          },
          club: null,
        },
      },
    },
  } as any;
}

const READ = ['inventory:read'];
const WRITE = ['inventory:read', 'inventory:create', 'inventory:update'];
const ALL = [...WRITE, 'inventory:delete'];

const SUPER = profile({
  roles: [{ role_name: 'super-admin', permissions: ALL }],
});
const ADMIN_UNION = profile({
  roles: [{ role_name: 'admin', permissions: ALL }],
  union: 2,
});
const ASSISTANT_ADMIN = profile({
  roles: [{ role_name: 'assistant-admin', permissions: WRITE }],
  localField: 7,
});
const LF_READER = profile({
  roles: [{ role_name: 'director-lf', permissions: READ }],
  localField: 7,
});
const UNION_READER = profile({
  roles: [{ role_name: 'director-union', permissions: READ }],
  union: 2,
});
const DIVISION_READER = profile({
  roles: [{ role_name: 'director-dia', permissions: READ }],
  division: 1,
});
const CLUB_DIRECTOR = profile({
  roles: [{ role_name: 'user', permissions: [] }],
});
const UNCONFIGURED = profile({
  roles: [{ role_name: 'director-union', permissions: READ }],
});

const section = (id: number, typeId: number, typeName: string) => ({
  club_section_id: id,
  club_type_id: typeId,
  club_types: { name: typeName },
});
const club = (
  id: number,
  name: string,
  sections: ReturnType<typeof section>[],
  lf = { local_field_id: 7, name: 'Campo Siete' },
) => ({
  club_id: id,
  name,
  local_field_id: lf.local_field_id,
  local_fields: lf,
  club_sections: sections,
});
const group = (
  club_section_id: number,
  condition: string,
  count: number,
  amount: number | null,
) => ({
  club_section_id,
  condition,
  _count: { _all: count },
  _sum: { amount },
});

describe('InventorySummaryService', () => {
  let prisma: any;
  let inventory: any;
  let service: InventorySummaryService;

  beforeEach(() => {
    prisma = {
      clubs: {
        findMany: jest.fn().mockResolvedValue([]),
        findUnique: jest.fn(),
      },
      local_fields: {
        count: jest.fn().mockResolvedValue(3),
        findUnique: jest.fn(),
      },
      club_inventory: {
        groupBy: jest.fn().mockResolvedValue([]),
        findMany: jest.fn().mockResolvedValue([]),
      },
      inventory_history: { groupBy: jest.fn().mockResolvedValue([]) },
      $queryRaw: jest.fn().mockResolvedValue([]),
    };
    inventory = {
      serializeItems: jest.fn(async (items: any[]) =>
        items.map((item) => ({ inventory_id: item.club_inventory_id })),
      ),
    };
    service = new InventorySummaryService(prisma, inventory);
  });

  const queryCount = () =>
    prisma.clubs.findMany.mock.calls.length +
    prisma.local_fields.count.mock.calls.length +
    prisma.club_inventory.groupBy.mock.calls.length +
    prisma.$queryRaw.mock.calls.length;

  describe('getSummary: tiers', () => {
    it.each([
      ['super-admin (all)', SUPER, {}],
      [
        'division',
        DIVISION_READER,
        { local_fields: { unions: { division_id: 1 } } },
      ],
      ['union', UNION_READER, { local_fields: { union_id: 2 } }],
      ['local field', LF_READER, { local_field_id: 7 }],
    ])('cuts the clubs of the %s tier', async (_name, actor, cut) => {
      await service.getSummary(actor);
      const where = prisma.clubs.findMany.mock.calls[0][0].where;
      expect(where.active).toBe(true);
      expect(where.club_sections).toEqual({ some: { active: true } });
      expect(where.AND).toEqual([cut]);
    });

    it('answers 403 INVENTORY_TERRITORY_REQUIRED for the open tier', async () => {
      await expect(service.getSummary(CLUB_DIRECTOR)).rejects.toMatchObject({
        status: 403,
        code: ErrorCode.INVENTORY_TERRITORY_REQUIRED,
      });
      expect(prisma.clubs.findMany).not.toHaveBeenCalled();
    });

    it('answers 403 ADMIN_USER_SCOPE_MISSING when unconfigured', async () => {
      await expect(service.getSummary(UNCONFIGURED)).rejects.toMatchObject({
        status: 403,
        code: ErrorCode.ADMIN_USER_SCOPE_MISSING,
      });
      expect(prisma.clubs.findMany).not.toHaveBeenCalled();
    });
  });

  describe('getSummary: local_field_id', () => {
    it('narrows inside the reach', async () => {
      prisma.local_fields.findUnique.mockResolvedValue({
        local_field_id: 9,
        union_id: 2,
        unions: { division_id: 1 },
      });
      await service.getSummary(UNION_READER, 9);
      expect(prisma.clubs.findMany.mock.calls[0][0].where.AND).toEqual([
        { local_fields: { union_id: 2 } },
        { local_field_id: 9 },
      ]);
    });

    it('answers 403 for a Local Field outside the reach', async () => {
      prisma.local_fields.findUnique.mockResolvedValue({
        local_field_id: 40,
        union_id: 5,
        unions: { division_id: 1 },
      });
      await expect(service.getSummary(UNION_READER, 40)).rejects.toMatchObject({
        status: 403,
        code: ErrorCode.GUARD_PERMISSION_DENIED,
      });
      expect(prisma.clubs.findMany).not.toHaveBeenCalled();
    });

    it('answers 403 for another field when the actor is a Local Field role', async () => {
      await expect(service.getSummary(LF_READER, 8)).rejects.toMatchObject({
        status: 403,
      });
    });
  });

  describe('getSummary: rows', () => {
    const run = async (
      conditions: Array<[string, number, number | null]>,
      extra: { value?: string | null; lastChange?: Date | null } = {},
    ) => {
      prisma.clubs.findMany.mockResolvedValue([
        club(1, 'Orion', [section(10, 2, 'Conquistadores')]),
      ]);
      prisma.club_inventory.groupBy.mockResolvedValue(
        conditions.map(([c, n, a]) => group(10, c, n, a)),
      );
      prisma.$queryRaw
        .mockResolvedValueOnce(
          extra.value === undefined
            ? []
            : [{ club_section_id: 10, value: extra.value }],
        )
        .mockResolvedValueOnce(
          extra.lastChange
            ? [{ club_section_id: 10, last_change_at: extra.lastChange }]
            : [],
        );
      const result = await service.getSummary(SUPER);
      return result.clubs[0];
    };

    it('counts items, pieces, regular and bad per club', async () => {
      const row = await run([
        ['bueno', 4, 10],
        ['regular', 2, 5],
        ['malo', 1, 1],
      ]);
      expect(row).toMatchObject({
        club_id: 1,
        name: 'Orion',
        local_field: { local_field_id: 7, name: 'Campo Siete' },
        sections: [
          {
            club_section_id: 10,
            club_type_id: 2,
            club_type_name: 'Conquistadores',
          },
        ],
        items: 7,
        pieces: 16,
        regular: 2,
        bad: 1,
      });
    });

    it.each([
      [0, 0, false],
      [1, 0, true],
      [0, 2, false],
      [0, 3, true],
      [1, 3, true],
    ])(
      'attention with bad=%i regular=%i is %s',
      async (bad, regular, expected) => {
        const conditions: Array<[string, number, number | null]> = [
          ['bueno', 5, 5],
        ];
        if (regular) conditions.push(['regular', regular, regular]);
        if (bad) conditions.push(['malo', bad, bad]);
        const row = await run(conditions);
        expect(row.attention).toBe(expected);
      },
    );

    it('sums value as a decimal string and keeps two decimals', async () => {
      const row = await run([['bueno', 2, 5]], { value: '1234.5' });
      expect(row.value_estimated).toBe('1234.50');
    });

    it('sums the value of every section of the club', async () => {
      prisma.clubs.findMany.mockResolvedValue([
        club(1, 'Orion', [section(10, 2, 'C'), section(11, 3, 'G')]),
      ]);
      prisma.club_inventory.groupBy.mockResolvedValue([
        group(10, 'bueno', 1, 2),
        group(11, 'bueno', 1, 3),
      ]);
      prisma.$queryRaw
        .mockResolvedValueOnce([
          { club_section_id: 10, value: '0.10' },
          { club_section_id: 11, value: '0.20' },
        ])
        .mockResolvedValueOnce([]);
      const result = await service.getSummary(SUPER);
      expect(result.clubs[0].value_estimated).toBe('0.30');
      expect(result.clubs[0].pieces).toBe(5);
    });

    it('reports last_change_at as the latest history row of any section', async () => {
      prisma.clubs.findMany.mockResolvedValue([
        club(1, 'Orion', [section(10, 2, 'C'), section(11, 3, 'G')]),
      ]);
      prisma.club_inventory.groupBy.mockResolvedValue([]);
      prisma.$queryRaw.mockResolvedValueOnce([]).mockResolvedValueOnce([
        {
          club_section_id: 10,
          last_change_at: new Date('2026-03-01T10:00:00Z'),
        },
        {
          club_section_id: 11,
          last_change_at: new Date('2026-05-02T10:00:00Z'),
        },
      ]);
      const result = await service.getSummary(SUPER);
      expect(result.clubs[0].last_change_at).toBe('2026-05-02T10:00:00.000Z');
    });

    it('returns zeros, "0.00" and null for a club without items', async () => {
      const row = await run([]);
      expect(row).toMatchObject({
        items: 0,
        pieces: 0,
        regular: 0,
        bad: 0,
        value_estimated: '0.00',
        last_change_at: null,
        attention: false,
      });
    });

    it('totals clubs, attention clubs and bad items', async () => {
      prisma.clubs.findMany.mockResolvedValue([
        club(1, 'A', [section(10, 2, 'C')]),
        club(2, 'B', [section(20, 2, 'C')]),
        club(3, 'C', [section(30, 2, 'C')]),
      ]);
      prisma.club_inventory.groupBy.mockResolvedValue([
        group(10, 'malo', 2, 2),
        group(20, 'regular', 3, 3),
        group(30, 'regular', 2, 2),
      ]);
      const result = await service.getSummary(SUPER);
      expect(result.totals).toEqual({
        clubs: 3,
        attention_clubs: 2,
        bad_items: 2,
      });
    });

    it('runs a fixed number of queries whatever the number of clubs', async () => {
      const many = (n: number) =>
        Array.from({ length: n }, (_, i) =>
          club(i + 1, `Club ${i}`, [section(100 + i, 2, 'C')]),
        );
      prisma.clubs.findMany.mockResolvedValue(many(1));
      await service.getSummary(SUPER);
      const withOne = queryCount();

      for (const m of Object.values<any>(prisma)) {
        if (typeof m === 'function') m.mockClear?.();
        else Object.values<any>(m).forEach((fn) => fn.mockClear?.());
      }
      prisma.clubs.findMany.mockResolvedValue(many(60));
      await service.getSummary(SUPER);
      expect(queryCount()).toBe(withOne);
      expect(withOne).toBeLessThanOrEqual(5);
    });

    it('passes every section id to the aggregates in one call', async () => {
      prisma.clubs.findMany.mockResolvedValue([
        club(1, 'A', [section(10, 2, 'C'), section(11, 3, 'G')]),
        club(2, 'B', [section(20, 2, 'C')]),
      ]);
      await service.getSummary(SUPER);
      expect(prisma.club_inventory.groupBy).toHaveBeenCalledTimes(1);
      expect(
        prisma.club_inventory.groupBy.mock.calls[0][0].where.club_section_id,
      ).toEqual({ in: [10, 11, 20] });
    });
  });

  describe('getSummary: viewer', () => {
    it('is multi_field when the reach has more than one field', async () => {
      const result = await service.getSummary(UNION_READER);
      expect(result.viewer.multi_field).toBe(true);
    });

    it('is not multi_field for a Local Field role (no count query)', async () => {
      const result = await service.getSummary(LF_READER);
      expect(result.viewer.multi_field).toBe(false);
      expect(prisma.local_fields.count).not.toHaveBeenCalled();
    });

    it('is not multi_field when the union has one field', async () => {
      prisma.local_fields.count.mockResolvedValue(1);
      expect((await service.getSummary(UNION_READER)).viewer.multi_field).toBe(
        false,
      );
    });

    it('grants create and delete to admin, only create to assistant-admin', async () => {
      expect((await service.getSummary(ADMIN_UNION)).viewer).toMatchObject({
        can_create: true,
        can_delete: true,
      });
      expect((await service.getSummary(ASSISTANT_ADMIN)).viewer).toMatchObject({
        can_create: true,
        can_delete: false,
      });
    });

    it('denies both to territorial roles without the permissions', async () => {
      for (const actor of [LF_READER, UNION_READER, DIVISION_READER]) {
        expect((await service.getSummary(actor)).viewer).toMatchObject({
          can_create: false,
          can_delete: false,
        });
      }
    });

    it('does not count a club-role grant as territory permission', async () => {
      const lf = profile({
        roles: [{ role_name: 'director-lf', permissions: READ }],
        localField: 7,
      });
      lf.authorization.grants.club_assignments = [
        {
          assignment_id: 'a1',
          permissions: ['inventory:create', 'inventory:delete'],
        },
      ];
      expect((await service.getSummary(lf)).viewer).toMatchObject({
        can_create: false,
        can_delete: false,
      });
    });
  });

  describe('getClubOverview', () => {
    const clubRow = {
      club_id: 1,
      name: 'Orion',
      local_fields: { local_field_id: 7, name: 'Campo Siete' },
      club_sections: [
        section(10, 2, 'Conquistadores'),
        section(11, 3, 'Guias'),
      ],
    };
    const item = (
      id: number,
      sectionId: number,
      condition: string,
      amount: number,
      value: number | null,
    ) => ({
      club_inventory_id: id,
      club_section_id: sectionId,
      condition,
      amount,
      estimated_value: value === null ? null : new Prisma.Decimal(value),
    });

    it('answers 403 INVENTORY_TERRITORY_REQUIRED for the open tier', async () => {
      await expect(
        service.getClubOverview(CLUB_DIRECTOR, 1),
      ).rejects.toMatchObject({
        status: 403,
        code: ErrorCode.INVENTORY_TERRITORY_REQUIRED,
      });
      expect(prisma.clubs.findUnique).not.toHaveBeenCalled();
    });

    it('answers 403 ADMIN_USER_SCOPE_MISSING when unconfigured', async () => {
      await expect(
        service.getClubOverview(UNCONFIGURED, 1),
      ).rejects.toMatchObject({ code: ErrorCode.ADMIN_USER_SCOPE_MISSING });
    });

    it('answers 404 when the club does not exist', async () => {
      prisma.clubs.findUnique.mockResolvedValue(null);
      await expect(service.getClubOverview(SUPER, 99)).rejects.toMatchObject({
        status: 404,
        code: ErrorCode.CLUB_NOT_FOUND,
      });
    });

    it('groups items by section with counts, summary and last_change_at', async () => {
      prisma.clubs.findUnique.mockResolvedValue(clubRow);
      prisma.club_inventory.findMany.mockResolvedValue([
        item(1, 10, 'bueno', 4, 10),
        item(2, 10, 'malo', 1, 100.5),
        item(3, 11, 'regular', 2, null),
      ]);
      prisma.inventory_history.groupBy.mockResolvedValue([
        {
          inventory_id: 1,
          _max: { created_at: new Date('2026-02-01T00:00:00Z') },
        },
        {
          inventory_id: 2,
          _max: { created_at: new Date('2026-04-01T00:00:00Z') },
        },
        // A deleted item still moves the club's last change.
        {
          inventory_id: 77,
          _max: { created_at: new Date('2026-06-01T00:00:00Z') },
        },
      ]);

      const result = await service.getClubOverview(ADMIN_UNION, 1);

      expect(result.club).toEqual({
        club_id: 1,
        name: 'Orion',
        local_field: { local_field_id: 7, name: 'Campo Siete' },
      });
      expect(result.summary).toEqual({
        sections: 2,
        items: 3,
        pieces: 7,
        regular: 1,
        bad: 1,
        value_estimated: '140.50',
        last_change_at: '2026-06-01T00:00:00.000Z',
      });
      expect(result.sections.map((s) => s.counts)).toEqual([
        { items: 2, regular: 0, bad: 1 },
        { items: 1, regular: 1, bad: 0 },
      ]);
      expect(result.sections[0]).toMatchObject({
        club_section_id: 10,
        club_type_id: 2,
        club_type_name: 'Conquistadores',
      });
      expect(result.sections[0].items).toEqual([
        { inventory_id: 1, last_change_at: '2026-02-01T00:00:00.000Z' },
        { inventory_id: 2, last_change_at: '2026-04-01T00:00:00.000Z' },
      ]);
      expect(result.sections[1].items).toEqual([
        { inventory_id: 3, last_change_at: null },
      ]);
    });

    it('lists sections without items and queries only active items', async () => {
      prisma.clubs.findUnique.mockResolvedValue(clubRow);
      const result = await service.getClubOverview(SUPER, 1);
      expect(result.sections).toHaveLength(2);
      expect(result.sections[0]).toMatchObject({
        counts: { items: 0, regular: 0, bad: 0 },
        items: [],
      });
      expect(result.summary.value_estimated).toBe('0.00');
      expect(result.summary.last_change_at).toBeNull();
      expect(prisma.club_inventory.findMany.mock.calls[0][0].where).toEqual({
        active: true,
        club_section_id: { in: [10, 11] },
      });
    });

    it('uses the item serializer of the section list for the item shape', async () => {
      prisma.clubs.findUnique.mockResolvedValue(clubRow);
      const rows = [item(1, 10, 'bueno', 1, 1)];
      prisma.club_inventory.findMany.mockResolvedValue(rows);
      await service.getClubOverview(SUPER, 1);
      expect(inventory.serializeItems).toHaveBeenCalledWith(rows);
    });

    it.each([
      [
        'admin',
        ADMIN_UNION,
        { can_create: true, can_update: true, can_delete: true },
      ],
      [
        'assistant-admin',
        ASSISTANT_ADMIN,
        { can_create: true, can_update: true, can_delete: false },
      ],
      [
        'Local Field role',
        LF_READER,
        { can_create: false, can_update: false, can_delete: false },
      ],
      [
        'union role',
        UNION_READER,
        { can_create: false, can_update: false, can_delete: false },
      ],
      [
        'division role',
        DIVISION_READER,
        { can_create: false, can_update: false, can_delete: false },
      ],
    ])('viewer flags for %s', async (_name, actor, expected) => {
      prisma.clubs.findUnique.mockResolvedValue(clubRow);
      expect((await service.getClubOverview(actor, 1)).viewer).toEqual(
        expected,
      );
    });
  });
});
