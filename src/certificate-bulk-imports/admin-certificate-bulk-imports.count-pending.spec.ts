import { AdminCertificateBulkImportsService } from './admin-certificate-bulk-imports.service';

function setup(
  reviewer: {
    local_field_id: number | null;
    roles: string[];
  } | null,
) {
  const prisma = {
    users: {
      findUnique: jest.fn().mockResolvedValue(
        reviewer
          ? {
              local_field_id: reviewer.local_field_id,
              users_roles: reviewer.roles.map((role_name) => ({
                roles: { role_name },
              })),
            }
          : null,
      ),
    },
    users_pr: { findMany: jest.fn().mockResolvedValue([]) },
    club_role_assignments: { findMany: jest.fn().mockResolvedValue([]) },
    local_fields: {
      findMany: jest.fn().mockResolvedValue([]),
      findUnique: jest.fn().mockResolvedValue(null),
    },
    certificate_bulk_import_items: { count: jest.fn().mockResolvedValue(0) },
    certificate_bulk_import_batches: {
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(2),
      aggregate: jest
        .fn()
        .mockResolvedValue({ _min: { submitted_at: new Date('2026-08-01') } }),
    },
  };
  const service = new AdminCertificateBulkImportsService(
    prisma as never,
    {} as never,
    {} as never,
  );
  return { service, prisma };
}

describe('AdminCertificateBulkImportsService.countPending', () => {
  it.each([
    ['super-admin', { local_field_id: null, roles: ['super-admin'] }],
    ['local field admin', { local_field_id: 7, roles: ['admin'] }],
  ])(
    'counts with the exact where of the decide tab (%s)',
    async (_n, reviewer) => {
      const { service, prisma } = setup(reviewer);

      await service.list('actor-1', { tab: 'decide' });
      const count = await service.countPending('actor-1');

      const listWhere =
        prisma.certificate_bulk_import_batches.findMany.mock.calls[0][0].where;
      expect(prisma.certificate_bulk_import_batches.count).toHaveBeenCalledWith(
        { where: listWhere },
      );
      expect(count).toBe(2);
    },
  );

  it('refuses a reviewer without scope, like the list', async () => {
    const { service, prisma } = setup({
      local_field_id: null,
      roles: ['user'],
    });

    await expect(service.countPending('actor-1')).rejects.toMatchObject({
      status: 403,
    });
    expect(prisma.certificate_bulk_import_batches.count).not.toHaveBeenCalled();
  });

  it('oldestPending aggregates over the same where as the count', async () => {
    const { service, prisma } = setup({
      local_field_id: 7,
      roles: ['admin'],
    });

    await service.countPending('actor-1');
    const oldest = await service.oldestPending('actor-1');

    expect(
      prisma.certificate_bulk_import_batches.aggregate,
    ).toHaveBeenCalledWith({
      where:
        prisma.certificate_bulk_import_batches.count.mock.calls[0][0].where,
      _min: { submitted_at: true },
    });
    expect(oldest).toEqual(new Date('2026-08-01'));
  });
});
