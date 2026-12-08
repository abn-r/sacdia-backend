import { AppForbiddenException } from '../common/errors/app.exception';
import { ErrorCode } from '../common/errors/error-codes';
import { EvidenceReviewService } from './evidence-review.service';

function setup(scope: number[] | undefined | Error) {
  const prisma = {
    class_section_progress: {
      count: jest.fn().mockResolvedValue(2),
      findMany: jest.fn().mockResolvedValue([]),
    },
    users_honors: {
      count: jest.fn().mockResolvedValue(3),
      findMany: jest.fn().mockResolvedValue([]),
    },
    $queryRawUnsafe: jest.fn().mockResolvedValue([]),
    $queryRaw: jest.fn().mockResolvedValue([]),
  };
  const coordination = {
    resolveCoordinatorLikeSectionScope:
      scope instanceof Error
        ? jest.fn().mockRejectedValue(scope)
        : jest.fn().mockResolvedValue(scope),
  };
  const service = new EvidenceReviewService(
    prisma as never,
    {} as never,
    coordination as never,
    {} as never,
  );
  return { service, prisma, coordination };
}

describe('EvidenceReviewService.countPending', () => {
  it('equals the combined total of the pending list, same section scope', async () => {
    const { service, prisma, coordination } = setup([10, 11]);

    const list = await service.getPending('actor-1');
    prisma.class_section_progress.count.mockClear();
    prisma.users_honors.count.mockClear();
    const count = await service.countPending('actor-1');

    expect(
      coordination.resolveCoordinatorLikeSectionScope,
    ).toHaveBeenCalledWith('actor-1');
    expect(count).toBe(list.total);
    expect(count).toBe(5);
    expect(prisma.class_section_progress.count).toHaveBeenCalledTimes(1);
    expect(prisma.users_honors.count).toHaveBeenCalledTimes(1);
  });

  it('counts every section for a super-admin (no scope)', async () => {
    const { service } = setup(undefined);
    await expect(service.countPending('actor-1')).resolves.toBe(5);
  });

  it('is 0 for an empty scope, like the list', async () => {
    const { service, prisma } = setup([]);

    await expect(service.countPending('actor-1')).resolves.toBe(0);
    expect(prisma.users_honors.count).not.toHaveBeenCalled();
  });

  it('propagates the 403 of the scope resolver', async () => {
    const { service } = setup(
      new AppForbiddenException(ErrorCode.ADMIN_USER_SCOPE_MISSING),
    );
    await expect(service.countPending('actor-1')).rejects.toBeInstanceOf(
      AppForbiddenException,
    );
  });
});
