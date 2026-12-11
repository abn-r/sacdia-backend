import { AppForbiddenException } from '../common/errors/app.exception';
import { InvestitureAuthorizationRequestService } from './investiture-authorization-requests.service';

const YEAR = 2026;

const snapshot = (roles: string[], localFieldId?: number) =>
  ({
    grants: {
      global_roles: roles.map((role_name) => ({ role_name, permissions: [] })),
      club_assignments: [],
      direct_permissions: [],
    },
    effective: {
      permissions: [],
      scope: {
        global: localFieldId ? { local_field: { id: localFieldId } } : {},
        club: null,
      },
    },
  }) as never;

function setup() {
  const prisma = {
    investiture_authorization_requests: {
      findMany: jest.fn().mockResolvedValue([]),
      aggregate: jest
        .fn()
        .mockResolvedValue({ _min: { created_at: new Date('2026-07-01') } }),
    },
    investiture_authorization_people: {
      count: jest.fn().mockResolvedValue(6),
    },
    club_sections: {
      findMany: jest
        .fn()
        .mockResolvedValue([{ club_section_id: 11 }, { club_section_id: 12 }]),
    },
    district_investiture_pastors: { findMany: jest.fn().mockResolvedValue([]) },
  };
  const service = new InvestitureAuthorizationRequestService(
    prisma as never,
    {} as never,
    {} as never,
  );
  return { service, prisma };
}

describe('InvestitureAuthorizationRequestService.countPendingPeople', () => {
  it('counts PENDING people inside the same year and section scope as listForAuthorizer', async () => {
    const { service, prisma } = setup();
    const authorization = snapshot(['director-lf'], 7);

    await service.listForAuthorizer(authorization, 'actor-1', YEAR);
    const count = await service.countPendingPeople(
      authorization,
      'actor-1',
      YEAR,
    );

    const listWhere =
      prisma.investiture_authorization_requests.findMany.mock.calls[0][0].where;
    const countWhere =
      prisma.investiture_authorization_people.count.mock.calls[0][0].where;
    expect(countWhere.status).toBe('PENDING');
    expect(countWhere.request).toEqual({
      ecclesiastical_year_id: listWhere.ecclesiastical_year_id,
      club_section_id: listWhere.club_section_id,
    });
    expect(countWhere.request.club_section_id).toEqual({ in: [11, 12] });
    // The list always includes requests that have PENDING people.
    expect(listWhere.OR[0]).toEqual({
      people: { some: { status: 'PENDING' } },
    });
    expect(count).toBe(6);
  });

  it('applies no section limit to a super-admin', async () => {
    const { service, prisma } = setup();

    await service.countPendingPeople(
      snapshot(['super-admin']),
      'actor-1',
      YEAR,
    );

    expect(prisma.investiture_authorization_people.count).toHaveBeenCalledWith({
      where: { status: 'PENDING', request: { ecclesiastical_year_id: YEAR } },
    });
    expect(prisma.club_sections.findMany).not.toHaveBeenCalled();
  });

  it('is forbidden when the actor authorizes no section (the list refuses too)', async () => {
    const { service, prisma } = setup();

    await expect(
      service.countPendingPeople(snapshot(['user']), 'actor-1', YEAR),
    ).rejects.toBeInstanceOf(AppForbiddenException);
    expect(
      prisma.investiture_authorization_people.count,
    ).not.toHaveBeenCalled();
  });

  it('oldestPendingRequest aggregates the requests with PENDING people over the same year and section scope as the count', async () => {
    const { service, prisma } = setup();
    const authorization = snapshot(['director-lf'], 7);

    await service.countPendingPeople(authorization, 'actor-1', YEAR);
    const oldest = await service.oldestPendingRequest(
      authorization,
      'actor-1',
      YEAR,
    );

    const countWhere =
      prisma.investiture_authorization_people.count.mock.calls[0][0].where;
    expect(
      prisma.investiture_authorization_requests.aggregate,
    ).toHaveBeenCalledWith({
      where: { ...countWhere.request, people: { some: { status: 'PENDING' } } },
      _min: { created_at: true },
    });
    expect(oldest).toEqual(new Date('2026-07-01'));
  });

  it('oldestPendingRequest is forbidden when the actor authorizes no section', async () => {
    const { service, prisma } = setup();

    await expect(
      service.oldestPendingRequest(snapshot(['user']), 'actor-1', YEAR),
    ).rejects.toBeInstanceOf(AppForbiddenException);
    expect(
      prisma.investiture_authorization_requests.aggregate,
    ).not.toHaveBeenCalled();
  });
});
