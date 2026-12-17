import { ZonedBusinessTimeService } from '../common/clock/zoned-business-time.service';
import { ServiceCredentialReviewService } from './service-credential-review.service';

function setup() {
  const prisma = {
    service_credentials: {
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(6),
      findFirst: jest.fn().mockResolvedValue(null),
      aggregate: jest
        .fn()
        .mockResolvedValue({ _min: { created_at: new Date('2026-11-01') } }),
      groupBy: jest.fn().mockResolvedValue([]),
    },
    local_fields: { findMany: jest.fn().mockResolvedValue([]) },
  };
  const scope = {
    resolveChannels: jest.fn().mockResolvedValue(['channel']),
    ownerInScopeWhere: jest.fn().mockResolvedValue({ user_id: { in: ['u'] } }),
    sectionsWhere: jest.fn().mockReturnValue({}),
  };
  const service = new ServiceCredentialReviewService(
    prisma as never,
    scope as never,
    {} as never,
    {} as never,
    {} as never,
    { now: () => new Date() },
    new ZonedBusinessTimeService(),
    {} as never,
  );
  return { service, prisma, scope };
}

describe('ServiceCredentialReviewService.countPending', () => {
  it('counts with the exact where of the pending list', async () => {
    const { service, prisma, scope } = setup();

    await service.list('actor-1', {});
    const count = await service.countPending('actor-1');

    const listWhere =
      prisma.service_credentials.findMany.mock.calls[0][0].where;
    expect(prisma.service_credentials.count).toHaveBeenLastCalledWith({
      where: listWhere,
    });
    expect(listWhere.AND[1]).toEqual({ status: 'PENDING_REVIEW' });
    expect(scope.resolveChannels).toHaveBeenCalledWith('actor-1');
    expect(count).toBe(6);
  });

  it('oldestPending aggregates over the same where as the count', async () => {
    const { service, prisma } = setup();

    await service.countPending('actor-1');
    const oldest = await service.oldestPending('actor-1');

    expect(prisma.service_credentials.aggregate).toHaveBeenCalledWith({
      where: prisma.service_credentials.count.mock.calls[0][0].where,
      _min: { created_at: true },
    });
    expect(oldest).toEqual(new Date('2026-11-01'));
  });
});
