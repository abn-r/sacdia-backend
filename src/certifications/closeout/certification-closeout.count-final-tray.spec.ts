import { effectiveAssignmentAt } from '../../common/testing/effective-assignment.testing';
import { CertificationCloseoutService } from './certification-closeout.service';

function setup() {
  const prisma = {
    users_certifications: {
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(2),
      aggregate: jest
        .fn()
        .mockResolvedValue({ _min: { submitted_at: new Date('2026-10-05') } }),
    },
  };
  const memberScope = {
    effectiveAssignmentForLocalField: jest
      .fn()
      .mockResolvedValue(
        effectiveAssignmentAt(new Date('2026-05-01T00:00:00.000Z')),
      ),
  };
  const service = new CertificationCloseoutService(
    prisma as never,
    {} as never,
    memberScope as never,
  );
  return { service, prisma };
}

describe('CertificationCloseoutService.countFinalTray', () => {
  it.each([
    ['national', { userId: 'a', globalAccess: true }],
    ['local field', { userId: 'a', localFieldId: 7, globalAccess: false }],
  ])('counts with the exact where of getFinalTray (%s)', async (_n, actor) => {
    const { service, prisma } = setup();

    await service.getFinalTray(actor);
    const count = await service.countFinalTray(actor);

    const listWhere =
      prisma.users_certifications.findMany.mock.calls[0][0].where;
    expect(listWhere.status).toEqual({
      in: ['SUBMITTED_FOR_FINAL_REVIEW', 'APPROVED'],
    });
    expect(prisma.users_certifications.count).toHaveBeenCalledWith({
      where: listWhere,
    });
    expect(count).toBe(2);
  });

  it('is 0 without querying when the actor has no scope', async () => {
    const { service, prisma } = setup();

    await expect(
      service.countFinalTray({ userId: 'a', globalAccess: false }),
    ).resolves.toBe(0);
    expect(prisma.users_certifications.count).not.toHaveBeenCalled();
  });

  it('oldestFinalTray aggregates over the same where as the count', async () => {
    const { service, prisma } = setup();
    const actor = { userId: 'a', localFieldId: 7, globalAccess: false };

    await service.countFinalTray(actor);
    const oldest = await service.oldestFinalTray(actor);

    expect(prisma.users_certifications.aggregate).toHaveBeenCalledWith({
      where: prisma.users_certifications.count.mock.calls[0][0].where,
      _min: { submitted_at: true },
    });
    expect(oldest).toEqual(new Date('2026-10-05'));
  });

  it('oldestFinalTray is null without querying when the actor has no scope', async () => {
    const { service, prisma } = setup();

    await expect(
      service.oldestFinalTray({ userId: 'a', globalAccess: false }),
    ).resolves.toBeNull();
    expect(prisma.users_certifications.aggregate).not.toHaveBeenCalled();
  });
});
