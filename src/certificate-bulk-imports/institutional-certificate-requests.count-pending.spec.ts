import { InstitutionalCertificateRequestsService } from './institutional-certificate-requests.service';

describe('InstitutionalCertificateRequestsService.countPendingReview', () => {
  const build = (roles: string[]) => {
    const prisma = {
      users: {
        findUnique: jest.fn().mockResolvedValue({
          users_roles: roles.map((role_name) => ({ roles: { role_name } })),
        }),
      },
      users_roles: {
        findFirst: jest
          .fn()
          .mockResolvedValue(roles.includes('super-admin') ? { id: 1 } : null),
        count: jest
          .fn()
          .mockResolvedValue(roles.includes('super-admin') ? 1 : 0),
      },
      institutional_certificate_requests: {
        findMany: jest.fn().mockResolvedValue([]),
        count: jest.fn().mockResolvedValue(3),
        groupBy: jest.fn().mockResolvedValue([]),
        aggregate: jest
          .fn()
          .mockResolvedValue({ _min: { created_at: new Date('2026-09-01') } }),
      },
    };
    return {
      prisma,
      service: new InstitutionalCertificateRequestsService(
        prisma as never,
        { resolveBatchStatus: jest.fn() } as never,
      ),
    };
  };

  it('counts what listForReview returns for status PENDING_REVIEW', async () => {
    const { service, prisma } = build(['super-admin']);

    await service.listForReview('actor-1', 1, 20, { status: 'PENDING_REVIEW' });
    const count = await service.countPendingReview('actor-1');

    const listWhere =
      prisma.institutional_certificate_requests.findMany.mock.calls[0][0].where;
    expect(
      prisma.institutional_certificate_requests.count,
    ).toHaveBeenLastCalledWith({ where: listWhere });
    expect(count).toBe(3);
  });

  it('oldestPendingReview aggregates over the same where as the count', async () => {
    const { service, prisma } = build(['super-admin']);

    await service.countPendingReview('actor-1');
    const oldest = await service.oldestPendingReview('actor-1');

    expect(
      prisma.institutional_certificate_requests.aggregate,
    ).toHaveBeenCalledWith({
      where:
        prisma.institutional_certificate_requests.count.mock.calls[0][0].where,
      _min: { created_at: true },
    });
    expect(oldest).toEqual(new Date('2026-09-01'));
  });
});
