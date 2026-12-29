import {
  memberInLocalFieldWhere,
  memberInUnionWhere,
} from '../common/authorization/actor-territory-scope';
import { effectiveAssignmentAt } from '../common/testing/effective-assignment.testing';
import { SupportService } from './support.service';
import { photoStorageStub } from '../common/testing/member-photo-storage.testing';
import { SupportReportStatus } from './dto/query-support-reports.dto';

describe('SupportService.listReports search escaping', () => {
  const findMany = jest.fn().mockResolvedValue([]);
  const count = jest.fn().mockResolvedValue(0);
  const prisma = {
    support_reports: { findMany, count },
    $transaction: jest.fn((ops: Promise<unknown>[]) => Promise.all(ops)),
  };
  const authorizationContext = {
    resolveUserAuthorization: jest.fn().mockResolvedValue({
      authorization: {
        grants: { global_roles: [{ role_name: 'super-admin' }] },
        effective: { scope: { global: {} } },
      },
    }),
  };
  const service = new SupportService(
    prisma as never,
    authorizationContext as never,
    {} as never,
    {} as never,
    photoStorageStub() as never,
  );

  beforeEach(() => jest.clearAllMocks());

  it('escapes LIKE wildcards in the free-text search', async () => {
    await service.listReports('actor', { search: ' 50%_off ' });

    const where = findMany.mock.calls[0][0].where;
    const or = where.AND[0].OR;
    const escaped = '50\\%\\_off';
    expect(or).toEqual(
      expect.arrayContaining([
        { title: { contains: escaped, mode: 'insensitive' } },
        { description: { contains: escaped, mode: 'insensitive' } },
        { user: { email: { contains: escaped, mode: 'insensitive' } } },
        { user: { name: { contains: escaped, mode: 'insensitive' } } },
        {
          user: {
            paternal_last_name: { contains: escaped, mode: 'insensitive' },
          },
        },
        {
          user: {
            maternal_last_name: { contains: escaped, mode: 'insensitive' },
          },
        },
      ]),
    );
    expect(or).toHaveLength(6);
  });
});

describe('SupportService.listReports local field scope', () => {
  const findMany = jest.fn().mockResolvedValue([]);
  const count = jest.fn().mockResolvedValue(0);
  const prisma = {
    support_reports: { findMany, count },
    $transaction: jest.fn((ops: Promise<unknown>[]) => Promise.all(ops)),
  };
  const authorizationContext = {
    resolveUserAuthorization: jest.fn().mockResolvedValue({
      authorization: {
        grants: { global_roles: [{ role_name: 'director-lf' }] },
        effective: { scope: { global: { local_field: { id: 7 } } } },
      },
    }),
  };
  const EFFECTIVE = effectiveAssignmentAt(new Date('2026-10-28T12:00:00.000Z'));
  const memberScope = {
    effectiveAssignmentForLocalField: jest.fn(async () => EFFECTIVE),
  };
  const service = new SupportService(
    prisma as never,
    authorizationContext as never,
    {} as never,
    memberScope as never,
    photoStorageStub() as never,
  );

  it('scopes reporters by users.local_field_id OR an EFFECTIVE (canonical policy) club role in the field', async () => {
    await service.listReports('actor', {});

    expect(JSON.stringify(findMany.mock.calls[0][0].where)).toContain(
      JSON.stringify({ user: memberInLocalFieldWhere(7, EFFECTIVE) }),
    );
  });
});

describe('SupportService.listReports admin territory', () => {
  const EFFECTIVE = effectiveAssignmentAt(new Date('2026-10-28T12:00:00.000Z'));
  const build = (role: string, global: Record<string, unknown>) => {
    const findMany = jest.fn().mockResolvedValue([]);
    const prisma = {
      support_reports: { findMany, count: jest.fn().mockResolvedValue(0) },
      $transaction: jest.fn((ops: Promise<unknown>[]) => Promise.all(ops)),
    };
    const authorizationContext = {
      resolveUserAuthorization: jest.fn().mockResolvedValue({
        authorization: {
          grants: { global_roles: [{ role_name: role }] },
          effective: { scope: { global } },
        },
      }),
    };
    const memberScope = {
      effectiveAssignmentForScope: jest.fn(async () => EFFECTIVE),
    };
    const service = new SupportService(
      prisma as never,
      authorizationContext as never,
      {} as never,
      memberScope as never,
      photoStorageStub() as never,
    );
    return { service, findMany };
  };

  it('limits an admin anchored to a union to reporters of that union', async () => {
    const { service, findMany } = build('admin', { union: { id: 4 } });
    await service.listReports('actor', {});
    expect(JSON.stringify(findMany.mock.calls[0][0].where)).toContain(
      JSON.stringify({ user: memberInUnionWhere(4, EFFECTIVE) }),
    );
  });

  it('gives an admin without territory no reach', async () => {
    const { service } = build('admin', {});
    await expect(service.listReports('actor', {})).rejects.toMatchObject({
      code: 'ADMIN_USER_SCOPE_MISSING',
    });
  });
});

describe('SupportService reporter photo', () => {
  const report = {
    id: 'r-1',
    user: {
      user_id: 'u-1',
      email: null,
      name: 'Ana',
      paternal_last_name: null,
      maternal_last_name: null,
      user_image: 'u-1.jpg',
    },
    created_at: new Date('2026-12-01T00:00:00.000Z'),
    updated_at: new Date('2026-12-01T00:00:00.000Z'),
  };
  const prisma = {
    support_reports: {
      findMany: jest.fn().mockResolvedValue([report]),
      findFirst: jest.fn().mockResolvedValue(report),
      update: jest.fn().mockResolvedValue(report),
      count: jest.fn().mockResolvedValue(1),
    },
    $transaction: jest.fn((ops: Promise<unknown>[]) => Promise.all(ops)),
  };
  const authorizationContext = {
    resolveUserAuthorization: jest.fn().mockResolvedValue({
      authorization: {
        grants: { global_roles: [{ role_name: 'super-admin' }] },
        effective: { scope: { global: {} } },
      },
    }),
  };
  const storage = photoStorageStub();
  const service = new SupportService(
    prisma as never,
    authorizationContext as never,
    {} as never,
    {} as never,
    storage as never,
  );

  beforeEach(() => jest.clearAllMocks());

  it('signs imageUrl in the list and the detail', async () => {
    const page = await service.listReports('actor', {});
    const detail = await service.getReport('actor', 'r-1');

    expect(page.items[0].user.imageUrl).toBe('signed:u-1.jpg');
    expect(detail.user.imageUrl).toBe('signed:u-1.jpg');
  });

  it('signs once on a status change', async () => {
    const updated = await service.updateReportStatus(
      'actor',
      'r-1',
      SupportReportStatus.RESOLVED,
    );

    expect(updated.user.imageUrl).toBe('signed:u-1.jpg');
    expect(storage.getSignedDownloadUrl).toHaveBeenCalledTimes(1);
  });
});
