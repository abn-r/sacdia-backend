import { ACTOR_FIXTURES } from '../common/testing/actor-scope.fixture';
import { ActorSectionScopeService } from '../coordination/actor-section-scope.service';
import { RequestsService } from './requests.service';

type Persona = keyof typeof ACTOR_FIXTURES;

function setup(persona: Persona) {
  const profile = ACTOR_FIXTURES[persona]();
  const actorId = profile.profile.user_id;
  const prisma = {
    role_assignment_requests: {
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(4),
      aggregate: jest
        .fn()
        .mockResolvedValue({ _min: { created_at: new Date('2026-01-02') } }),
    },
    club_transfer_requests: {
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(3),
      aggregate: jest
        .fn()
        .mockResolvedValue({ _min: { created_at: new Date('2026-01-01') } }),
    },
    club_sections: { count: jest.fn().mockResolvedValue(0) },
  };
  const authorizationContext = {
    resolveUserAuthorization: jest.fn().mockResolvedValue(profile),
  };
  const coordination = {
    getEffectiveCoordinatorSectionIds: jest.fn().mockResolvedValue([10]),
  };
  const scope = new ActorSectionScopeService(
    prisma as never,
    authorizationContext as never,
    coordination as never,
  );
  const service = new RequestsService(
    prisma as never,
    {} as never,
    authorizationContext as never,
    {} as never,
    scope,
  );
  return { service, prisma, actorId };
}

describe('RequestsService.countPendingVisible', () => {
  it.each([
    'member',
    'clubDirector',
    'localFieldDirector',
    'unionDirector',
    'coordinator',
    'superAdmin',
  ] as Persona[])(
    'counts with the exact where of both pending lists (%s)',
    async (persona) => {
      const { service, prisma, actorId } = setup(persona);

      await service.getTransferRequests({ userId: actorId, status: 'pending' });
      await service.getAssignmentRequests({ actorId, status: 'pending' });
      const counts = await service.countPendingVisible(actorId);

      const transferListWhere =
        prisma.club_transfer_requests.findMany.mock.calls[0][0].where;
      const assignmentListWhere =
        prisma.role_assignment_requests.findMany.mock.calls[0][0].where;
      expect(prisma.club_transfer_requests.count).toHaveBeenCalledWith({
        where: transferListWhere,
      });
      expect(prisma.role_assignment_requests.count).toHaveBeenCalledWith({
        where: assignmentListWhere,
      });
      expect(transferListWhere.status).toBe('pending');
      expect(assignmentListWhere.status).toBe('pending');
      expect(counts).toEqual({ transfers: 3, role_assignments: 4 });
    },
  );

  it('oldestPendingVisible aggregates over the same where as the counts', async () => {
    const { service, prisma, actorId } = setup('clubDirector');

    await service.countPendingVisible(actorId);
    const oldest = await service.oldestPendingVisible(actorId);

    const transferCount = prisma.club_transfer_requests.count.mock.calls[0][0];
    const assignmentCount =
      prisma.role_assignment_requests.count.mock.calls[0][0];
    expect(prisma.club_transfer_requests.aggregate).toHaveBeenCalledWith({
      where: transferCount.where,
      _min: { created_at: true },
    });
    expect(prisma.role_assignment_requests.aggregate).toHaveBeenCalledWith({
      where: assignmentCount.where,
      _min: { created_at: true },
    });
    expect(oldest).toEqual({
      transfers: new Date('2026-01-01'),
      role_assignments: new Date('2026-01-02'),
    });
  });
});
