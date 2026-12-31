import { effectiveAssignmentAt } from '../common/testing/effective-assignment.testing';
import { HonorInstructorProposalsService } from './honor-instructor-proposals.service';

function setup(reviewer: { local_field_id: number | null; roles: string[] }) {
  const prisma = {
    users: {
      findUnique: jest.fn().mockResolvedValue({
        local_field_id: reviewer.local_field_id,
        users_roles: reviewer.roles.map((role_name) => ({
          roles: { role_name },
        })),
      }),
    },
    honor_instructor_proposals: {
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(4),
      aggregate: jest
        .fn()
        .mockResolvedValue({ _min: { created_at: new Date('2026-06-01') } }),
    },
  };
  const memberScope = {
    effectiveAssignmentForLocalField: jest
      .fn()
      .mockResolvedValue(
        effectiveAssignmentAt(new Date('2026-05-01T00:00:00.000Z')),
      ),
  };
  const service = new HonorInstructorProposalsService(
    prisma as never,
    {} as never,
    memberScope as never,
  );
  return { service, prisma };
}

describe('HonorInstructorProposalsService.countPending', () => {
  it.each([
    ['super-admin', { local_field_id: null, roles: ['super-admin'] }],
    ['local field director', { local_field_id: 7, roles: ['director-lf'] }],
  ])('counts with the exact where of the pending queue (%s)', async (_n, r) => {
    const { service, prisma } = setup(r);

    await service.list('actor-1', {} as never);
    const count = await service.countPending('actor-1');

    const listWhere =
      prisma.honor_instructor_proposals.findMany.mock.calls[0][0].where;
    expect(listWhere.status).toBe('PENDING');
    expect(prisma.honor_instructor_proposals.count).toHaveBeenLastCalledWith({
      where: listWhere,
    });
    expect(count).toBe(4);
  });

  it('refuses a reviewer without scope, like the list', async () => {
    const { service, prisma } = setup({
      local_field_id: null,
      roles: ['user'],
    });

    await expect(service.countPending('actor-1')).rejects.toMatchObject({
      status: 403,
    });
    expect(prisma.honor_instructor_proposals.count).not.toHaveBeenCalled();
  });

  it('oldestPending aggregates over the same where as the count', async () => {
    const { service, prisma } = setup({
      local_field_id: 7,
      roles: ['director-lf'],
    });

    await service.countPending('actor-1');
    const oldest = await service.oldestPending('actor-1');

    expect(prisma.honor_instructor_proposals.aggregate).toHaveBeenCalledWith({
      where: prisma.honor_instructor_proposals.count.mock.calls[0][0].where,
      _min: { created_at: true },
    });
    expect(oldest).toEqual(new Date('2026-06-01'));
  });
});
