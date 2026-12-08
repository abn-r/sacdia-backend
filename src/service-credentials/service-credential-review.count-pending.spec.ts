import { ServiceCredentialReviewService } from './service-credential-review.service';

function setup() {
  const prisma = {
    service_credentials: {
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(6),
      groupBy: jest.fn().mockResolvedValue([]),
    },
  };
  const scope = {
    resolveChannels: jest.fn().mockResolvedValue(['channel']),
    ownerInScopeWhere: jest.fn().mockResolvedValue({ user_id: { in: ['u'] } }),
  };
  const service = new ServiceCredentialReviewService(
    prisma as never,
    scope as never,
    {} as never,
    {} as never,
    {} as never,
    { now: () => new Date() },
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
});
