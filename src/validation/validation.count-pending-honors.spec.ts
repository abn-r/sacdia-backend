import { ACTOR_FIXTURES } from '../common/testing/actor-scope.fixture';
import { ActorSectionScopeService } from '../coordination/actor-section-scope.service';
import { ValidationService } from './validation.service';

type Persona = keyof typeof ACTOR_FIXTURES;

function setup(persona: Persona) {
  const profile = ACTOR_FIXTURES[persona]();
  const actorId = profile.profile.user_id;
  const prisma = {
    users_honors: {
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(5),
    },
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
  const service = new ValidationService(
    prisma as never,
    {} as never,
    {} as never,
    scope,
  );
  return { service, prisma, actorId };
}

describe('ValidationService.countPendingHonors', () => {
  it.each([
    'clubDirector',
    'localFieldDirector',
    'unionDirector',
    'coordinator',
    'superAdmin',
  ] as Persona[])(
    'counts with the exact where of GET /validation/pending (%s)',
    async (persona) => {
      const { service, prisma, actorId } = setup(persona);

      await service.getPendingReviews(actorId);
      const count = await service.countPendingHonors(actorId);

      const listWhere = prisma.users_honors.findMany.mock.calls[0][0].where;
      expect(listWhere.validation_status).toBe('PENDING_REVIEW');
      expect(prisma.users_honors.count).toHaveBeenCalledWith({
        where: listWhere,
      });
      expect(count).toBe(5);
    },
  );

  it('returns 0 without querying when the actor reviews nowhere (the list is empty too)', async () => {
    const { service, prisma, actorId } = setup('member');

    const listed = await service.getPendingReviews(actorId);
    const count = await service.countPendingHonors(actorId);

    expect(listed.honors).toEqual([]);
    expect(count).toBe(0);
    expect(prisma.users_honors.findMany).not.toHaveBeenCalled();
    expect(prisma.users_honors.count).not.toHaveBeenCalled();
  });
});
