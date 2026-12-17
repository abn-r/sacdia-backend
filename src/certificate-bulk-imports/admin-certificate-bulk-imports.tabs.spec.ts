import { AdminCertificateBulkImportsService } from './admin-certificate-bulk-imports.service';

const SUPER = { local_field_id: null, roles: ['super-admin'] };
const LOCAL = { local_field_id: 7, roles: ['director-lf'] };

function setup(reviewer = SUPER) {
  const batches = {
    findMany: jest.fn().mockResolvedValue([]),
    count: jest.fn().mockResolvedValue(0),
    aggregate: jest.fn().mockResolvedValue({ _min: { submitted_at: null } }),
    findFirst: jest.fn(),
  };
  const prisma = {
    users: {
      findUnique: jest.fn().mockResolvedValue({
        local_field_id: reviewer.local_field_id,
        users_roles: reviewer.roles.map((role_name) => ({
          roles: { role_name },
        })),
      }),
    },
    users_pr: { findMany: jest.fn().mockResolvedValue([]) },
    club_role_assignments: { findMany: jest.fn().mockResolvedValue([]) },
    local_fields: {
      findMany: jest
        .fn()
        .mockResolvedValue([{ local_field_id: 1, name: 'Campo Valle Alto' }]),
      findUnique: jest
        .fn()
        .mockResolvedValue({ local_field_id: 7, name: 'Campo Siete' }),
    },
    certificate_bulk_import_batches: batches,
    certificate_bulk_import_items: { count: jest.fn().mockResolvedValue(21) },
  };
  const service = new AdminCertificateBulkImportsService(
    prisma as never,
    {} as never,
    {} as never,
  );
  return { service, prisma, batches };
}

const whereOf = (mock: jest.Mock, call = 0) => mock.mock.calls[call][0].where;
const json = (value: unknown) => JSON.stringify(value);

describe('AdminCertificateBulkImportsService tabs', () => {
  describe('where builders', () => {
    it('decide: some visible SUBMITTED/RESUBMITTED item; institutional rows are excluded', async () => {
      const { service, batches } = setup();
      await service.list('r', { tab: 'decide' });
      const where = whereOf(batches.findMany);
      expect(where.AND).toContainEqual({
        active: true,
        submitted_at: { not: null },
      });
      const tab = where.AND[1].items.some.AND;
      expect(tab[1]).toEqual({ status: { in: ['SUBMITTED', 'RESUBMITTED'] } });
      // visible = active and not GM-02/GM-03
      expect(tab[0].active).toBe(true);
      expect(json(tab[0])).toContain('GM-02');
      expect(json(tab[0])).toContain('GM-03');
      expect(json(tab[0])).toContain('notIn');
    });

    it('a batch whose only open items are institutional is not in decide nor in countPending', async () => {
      const { service, batches } = setup();
      await service.countPending('r');
      const where = whereOf(batches.count);
      // The only way into decide is a VISIBLE open item: the institutional
      // exclusion lives inside the same `some`, on the same row.
      const some = where.AND[1].items.some.AND;
      expect(json(some[0])).toContain('"notIn":["GM-02","GM-03"]');
      expect(some[1].status.in).toEqual(['SUBMITTED', 'RESUBMITTED']);
      expect(where.AND[1].items.none).toBeUndefined();
    });

    it('member: no visible open item and some visible REJECTED', async () => {
      const { service, batches } = setup();
      await service.list('r', { tab: 'member' });
      const [, none, some] = [
        null,
        ...whereOf(batches.findMany)
          .AND.slice(1)
          .map((p: any) => p),
      ].slice(0, 3);
      expect(none.items.none.AND[1].status.in).toEqual([
        'SUBMITTED',
        'RESUBMITTED',
      ]);
      expect(some.items.some.AND[1]).toEqual({ status: 'REJECTED' });
      expect(batches.findMany.mock.calls[0][0].orderBy).toEqual([
        { reviewed_at: { sort: 'desc', nulls: 'last' } },
      ]);
    });

    it('done: no visible open, no visible REJECTED, some visible APPROVED', async () => {
      const { service, batches } = setup();
      await service.list('r', { tab: 'done' });
      const and = whereOf(batches.findMany).AND;
      expect(and[1].items.none.AND[1].status.in).toEqual([
        'SUBMITTED',
        'RESUBMITTED',
      ]);
      expect(and[2].items.none.AND[1]).toEqual({ status: 'REJECTED' });
      expect(and[3].items.some.AND[1]).toEqual({ status: 'APPROVED' });
    });

    it('batch status never decides the tab', async () => {
      const { service, batches } = setup();
      await service.list('r', { tab: 'decide' });
      expect(json(whereOf(batches.findMany))).not.toContain(
        '"status":{"in":["SUBMITTED","PARTIALLY',
      );
      expect(whereOf(batches.findMany).AND[0]).not.toHaveProperty('status');
    });
  });

  describe('list response', () => {
    it('returns counts, open_items, oldest and scope for a global reviewer', async () => {
      const { service, batches, prisma } = setup();
      batches.count
        .mockResolvedValueOnce(8) // total of the tab
        .mockResolvedValueOnce(8) // decide
        .mockResolvedValueOnce(3) // member
        .mockResolvedValueOnce(3); // done
      batches.aggregate.mockResolvedValue({
        _min: { submitted_at: new Date('2026-12-05T00:00:00Z') },
      });

      const result = await service.list('r', { page: 1, limit: 20 });

      expect(result.meta).toEqual({
        page: 1,
        limit: 20,
        total: 8,
        counts: { decide: 8, member: 3, done: 3 },
        open_items: 21,
        oldest_submitted_at: new Date('2026-12-05T00:00:00Z'),
        scope: { global: true, local_field: null },
        fields: [{ local_field_id: 1, name: 'Campo Valle Alto' }],
      });
      // open_items = visible open items inside decide batches
      const itemWhere = whereOf(prisma.certificate_bulk_import_items.count);
      expect(itemWhere.batch).toEqual(whereOf(batches.aggregate));
      expect(itemWhere.AND[1]).toEqual({
        status: { in: ['SUBMITTED', 'RESUBMITTED'] },
      });
    });

    it('non-global reviewer: local scope, no fields, local_field_id from the query ignored', async () => {
      const { service, batches } = setup(LOCAL);
      const result = await service.list('r', { local_field_id: 99 });
      expect(json(whereOf(batches.findMany))).toContain('"local_field_id":7');
      expect(json(whereOf(batches.findMany))).not.toContain('99');
      expect(result.meta.scope).toEqual({
        global: false,
        local_field: { local_field_id: 7, name: 'Campo Siete' },
      });
      expect(result.meta).not.toHaveProperty('fields');
    });

    it('global reviewer may narrow by local_field_id', async () => {
      const { service, batches } = setup();
      await service.list('r', { local_field_id: 3 });
      expect(whereOf(batches.findMany).AND[0]).toEqual({
        active: true,
        submitted_at: { not: null },
        local_field_id: 3,
      });
    });

    it('counts, open_items and oldest use search and filters but not the tab', async () => {
      const { service, batches, prisma } = setup();
      await service.list('r', {
        tab: 'done',
        search: 'mateo',
        club_type_id: 2,
      });
      const listWhere = whereOf(batches.findMany);
      const decideWhere = whereOf(batches.aggregate);
      expect(json(decideWhere)).toContain('mateo');
      expect(json(decideWhere)).toContain('"club_type_id":2');
      expect(json(decideWhere)).toContain('"some":{"AND":[');
      expect(json(decideWhere)).not.toContain('"none"');
      expect(json(listWhere)).toContain('"none"');
      expect(whereOf(prisma.certificate_bulk_import_items.count).batch).toEqual(
        decideWhere,
      );
    });

    it('search matches member, honor/class of visible items and club, word by word', async () => {
      const { service, batches } = setup();
      await service.list('r', { search: 'mateo orion' });
      const text = json(whereOf(batches.findMany));
      for (const needle of [
        '"paternal_last_name":{"contains":"mateo"',
        '"maternal_last_name":{"contains":"orion"',
        '"email":{"contains":"mateo"',
        '"honor":{"name":{"contains":"orion"',
        '"class":{"name":{"contains":"mateo"',
        '"clubs":{"name":{"contains":"mateo"',
        '"status":"active"',
      ]) {
        expect(text).toContain(needle);
      }
    });

    it('club_type_id filters by the section of an active assignment', async () => {
      const { service, batches } = setup();
      await service.list('r', { club_type_id: 2 });
      expect(json(whereOf(batches.findMany))).toContain(
        '{"user":{"club_role_assignments":{"some":{"active":true,"status":"active","club_sections":{"club_type_id":2}}}}}',
      );
    });

    it('builds BatchSummary rows with item_counts, file_count and member_club', async () => {
      const { service, batches, prisma } = setup();
      batches.findMany.mockResolvedValue([
        {
          batch_id: 'b-1',
          submitted_at: new Date('2026-12-05T00:00:00Z'),
          reviewed_at: null,
          local_field: { local_field_id: 1, name: 'Campo' },
          user: { user_id: 'u-1', name: 'Mateo' },
          items: [
            { item_id: 'i-1', status: 'SUBMITTED' },
            { item_id: 'i-2', status: 'RESUBMITTED' },
            { item_id: 'i-3', status: 'APPROVED' },
          ],
          _count: { files: 3 },
        },
      ]);
      prisma.club_role_assignments.findMany.mockResolvedValue([
        {
          assignment_id: 'a-1',
          user_id: 'u-1',
          club_section_id: 3,
          club_sections: {
            club_type_id: 2,
            club_types: { club_type_id: 2, name: 'Conquistadores' },
            clubs: { club_id: 1, name: 'Club Orión' },
          },
        },
      ]);

      const { items } = await service.list('r', {});

      expect(items[0]).toMatchObject({
        batch_id: 'b-1',
        member_club: {
          club_id: 1,
          club_name: 'Club Orión',
          club_section_id: 3,
          club_type: { club_type_id: 2, name: 'Conquistadores' },
        },
        item_counts: {
          total: 3,
          open: 2,
          resubmitted: 1,
          approved: 1,
          rejected: 0,
        },
        file_count: 3,
      });
      expect(items[0]).not.toHaveProperty('_count');
      // one batched lookup for the whole page
      expect(prisma.club_role_assignments.findMany).toHaveBeenCalledTimes(1);
    });
  });
});
