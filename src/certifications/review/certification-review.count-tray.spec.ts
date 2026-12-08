import { effectiveAssignmentAt } from '../../common/testing/effective-assignment.testing';
import { CertificationReviewService } from './certification-review.service';

function setup() {
  const prisma = {
    certification_section_progress: {
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(5),
    },
  };
  const memberScope = {
    effectiveAssignmentForLocalField: jest
      .fn()
      .mockResolvedValue(
        effectiveAssignmentAt(new Date('2026-05-01T00:00:00.000Z')),
      ),
  };
  const service = new CertificationReviewService(
    prisma as never,
    {} as never,
    memberScope as never,
  );
  return { service, prisma };
}

describe('CertificationReviewService.countTray', () => {
  it.each([
    ['national', { userId: 'a', globalAccess: true }],
    ['local field', { userId: 'a', localFieldId: 7, globalAccess: false }],
  ])('counts with the exact where of getTray (%s)', async (_n, actor) => {
    const { service, prisma } = setup();

    await service.getTray(actor);
    const count = await service.countTray(actor);

    const listWhere =
      prisma.certification_section_progress.findMany.mock.calls[0][0].where;
    expect(listWhere.status).toEqual({ in: ['SUBMITTED'] });
    expect(prisma.certification_section_progress.count).toHaveBeenCalledWith({
      where: listWhere,
    });
    expect(count).toBe(5);
  });

  it('is 0 without querying when the actor has no scope (the tray is empty)', async () => {
    const { service, prisma } = setup();
    const actor = { userId: 'a', globalAccess: false };

    await expect(service.getTray(actor)).resolves.toEqual([]);
    await expect(service.countTray(actor)).resolves.toBe(0);
    expect(prisma.certification_section_progress.count).not.toHaveBeenCalled();
  });
});
