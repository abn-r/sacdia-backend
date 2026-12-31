import { ClubsController } from './clubs.controller';
import { ClubsService } from './clubs.service';
import { ReviewerScopeService } from '../common/authorization/reviewer-scope.service';
import { ErrorCode } from '../common/errors/error-codes';
import {
  actorProfile,
  TERRITORIAL_PERMISSIONS,
} from '../common/testing/actor-scope.fixture';

jest.mock('../investiture-requests/investiture-pastor-eligibility', () => ({
  pastorCanAuthorize: jest.fn().mockResolvedValue(true),
}));

/**
 * `GET /clubs?scope=managed` (admin panel list). `GET /clubs` is
 * `@SkipPermissions` because post-registration lists every club; the managed
 * list must not: an actor without a territorial tier (coordinators, pastor,
 * club roles) sees only the clubs it covers, and nothing when it covers none.
 *
 * Real code under test: ClubsService.findAll + coveredClubsWhere and
 * ReviewerScopeService channels. Doubles: Prisma, authorization context,
 * coordination.
 */

const ACTOR = '22222222-2222-4222-8222-222222222222';

type TestClub = { club_id: number; district: number; sections: number[] };
const CLUBS: TestClub[] = [
  { club_id: 1, district: 10, sections: [11, 12] },
  { club_id: 2, district: 20, sections: [21] },
  { club_id: 3, district: 30, sections: [31] },
];

type Where = Record<string, any>;

/** Evaluates the subset of `clubsWhereInput` the managed list builds. */
function matches(where: Where, club: TestClub): boolean {
  return Object.entries(where).every(([key, value]) => {
    switch (key) {
      case 'AND':
        return (value as Where[]).every((w) => matches(w, club));
      case 'OR':
        return (value as Where[]).some((w) => matches(w, club));
      case 'club_id':
        return (value.in as number[]).includes(club.club_id);
      case 'districlub_type_id':
        return (value.in as number[]).includes(club.district);
      case 'club_sections':
        return club.sections.some((id) =>
          (value.some.club_section_id.in as number[]).includes(id),
        );
      default:
        throw new Error(`Unsupported clubs filter in test: ${key}`);
    }
  });
}

const CLUBS_READ = ['clubs:read'];

describe('ClubsService.findAll managed scope', () => {
  let profile: ReturnType<typeof actorProfile>;
  let coordinatorSections: number[];
  let pastorDistricts: number[];
  let prisma: any;
  let service: ClubsService;

  beforeEach(() => {
    coordinatorSections = [];
    pastorDistricts = [];
    prisma = {
      clubs: {
        findMany: jest.fn().mockResolvedValue([]),
        count: jest.fn().mockResolvedValue(0),
      },
      district_investiture_pastors: {
        findMany: jest.fn(async () =>
          pastorDistricts.map((id) => ({ districlub_type_id: id })),
        ),
      },
    };
    const authorizationContext = {
      resolveUserAuthorization: jest.fn(async () => profile),
    };
    const reviewerScope = new ReviewerScopeService(
      prisma,
      authorizationContext as never,
      {
        getEffectiveCoordinatorSectionIds: jest.fn(
          async () => coordinatorSections,
        ),
      } as never,
      { getCurrentYear: jest.fn() } as never,
    );
    service = new ClubsService(
      prisma,
      undefined as never, // fileStorage
      authorizationContext as never,
      // notifications … roleRequirements: unused by findAll
      ...(new Array(8).fill(undefined) as never[]),
      reviewerScope,
      undefined as never, // scopeCache
    );
  });

  const lastWhere = (): Where =>
    prisma.clubs.findMany.mock.calls.at(-1)[0].where;
  const visibleClubIds = () =>
    CLUBS.filter((club) => matches(lastWhere(), club)).map((c) => c.club_id);

  it('a coordinator lists only the clubs of its assigned sections', async () => {
    profile = actorProfile({
      userId: ACTOR,
      globalRoles: [{ roleName: 'zone-coordinator', permissions: CLUBS_READ }],
    });
    coordinatorSections = [21];

    await service.findAll({}, undefined, ACTOR, 'managed');

    expect(visibleClubIds()).toEqual([2]);
    expect(prisma.clubs.count.mock.calls[0][0].where).toEqual(lastWhere());
  });

  it('the directory mode keeps listing every club for the same coordinator', async () => {
    profile = actorProfile({
      userId: ACTOR,
      globalRoles: [{ roleName: 'coordinator', permissions: CLUBS_READ }],
    });
    coordinatorSections = [21];

    await service.findAll({}, undefined, ACTOR);

    expect(visibleClubIds()).toEqual([1, 2, 3]);
  });

  it('a pastor lists only the clubs of its districts', async () => {
    profile = actorProfile({
      userId: ACTOR,
      globalRoles: [{ roleName: 'pastor', permissions: CLUBS_READ }],
    });
    pastorDistricts = [30];

    await service.findAll({}, undefined, ACTOR, 'managed');

    expect(visibleClubIds()).toEqual([3]);
  });

  it('a club director lists only the club of its operational assignment', async () => {
    profile = actorProfile({
      userId: ACTOR,
      clubGrants: [
        { sectionId: 12, roleName: 'director', permissions: CLUBS_READ },
      ],
    });

    await service.findAll({}, undefined, ACTOR, 'managed');

    expect(visibleClubIds()).toEqual([1]);
  });

  it('coverage from several channels is merged', async () => {
    profile = actorProfile({
      userId: ACTOR,
      globalRoles: [{ roleName: 'coordinator', permissions: CLUBS_READ }],
      clubGrants: [
        { sectionId: 31, roleName: 'secretary', permissions: CLUBS_READ },
      ],
    });
    coordinatorSections = [21];

    await service.findAll({}, undefined, ACTOR, 'managed');

    expect(visibleClubIds()).toEqual([2, 3]);
  });

  it.each([
    [
      'a coordinator role without clubs:read',
      () =>
        actorProfile({
          userId: ACTOR,
          globalRoles: [{ roleName: 'coordinator', permissions: [] }],
        }),
      [21],
    ],
    ['a plain user', () => actorProfile({ userId: ACTOR }), []],
    [
      'a club member without clubs:read',
      () =>
        actorProfile({
          userId: ACTOR,
          clubGrants: [{ sectionId: 11, roleName: 'member', permissions: [] }],
        }),
      [],
    ],
  ] as const)('%s lists no club', async (_label, actor, sections) => {
    profile = actor();
    coordinatorSections = [...sections];

    await service.findAll({}, undefined, ACTOR, 'managed');

    expect(visibleClubIds()).toEqual([]);
  });

  it('a territorial actor gets the same list in both modes', async () => {
    profile = actorProfile({
      userId: ACTOR,
      globalRoles: [
        { roleName: 'director-union', permissions: TERRITORIAL_PERMISSIONS },
      ],
      territory: { union: { id: 3 }, division: { id: 1 } },
    });

    await service.findAll({}, undefined, ACTOR);
    const directoryWhere = lastWhere();
    await service.findAll({}, undefined, ACTOR, 'managed');

    expect(lastWhere()).toEqual(directoryWhere);
    expect(prisma.district_investiture_pastors.findMany).not.toHaveBeenCalled();
  });
});

describe('ClubsController.findAll scope query', () => {
  const build = () => {
    const findAll = jest.fn().mockResolvedValue({ data: [] });
    const controller = new ClubsController(
      { findAll } as never,
      {} as never,
      {} as never,
    );
    return { controller, findAll };
  };
  const call = (controller: ClubsController, scope?: string) =>
    controller.findAll(
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      scope,
      { sub: ACTOR },
    );

  it('passes managed through', async () => {
    const { controller, findAll } = build();

    await call(controller, 'managed');

    expect(findAll.mock.calls[0][3]).toBe('managed');
  });

  it('defaults to the directory', async () => {
    const { controller, findAll } = build();

    await call(controller);

    expect(findAll.mock.calls[0][3]).toBe('directory');
  });

  it('rejects any other scope with 400 VALIDATION_FAILED', async () => {
    const { controller, findAll } = build();

    await expect(call(controller, 'all')).rejects.toMatchObject({
      status: 400,
      code: ErrorCode.VALIDATION_FAILED,
    });
    expect(findAll).not.toHaveBeenCalled();
  });
});
