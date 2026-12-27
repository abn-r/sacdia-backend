import { PaginationDto } from '../common/dto/pagination.dto';
import {
  AppBadRequestException,
  AppNotFoundException,
} from '../common/errors/app.exception';
import { ErrorCode } from '../common/errors/error-codes';
import { actorProfile } from '../common/testing/actor-scope.fixture';
import { GlobalRole } from '../common/authorization/roles';
import { ReviewerScopeService } from '../common/authorization/reviewer-scope.service';
import { ClubsService } from './clubs.service';
import {
  ClubListSignalsService,
  pendingSignalsOf,
  vacanciesOf,
} from './club-list-signals.service';
import type { ClubListSignalFilter } from './club-list-signals.types';

jest.mock('../investiture-requests/investiture-pastor-eligibility', () => ({
  pastorCanAuthorize: jest.fn().mockResolvedValue(true),
}));

const YEAR = {
  year_id: 10,
  start_date: new Date('2026-01-01T00:00:00Z'),
  end_date: new Date('2026-12-31T00:00:00Z'),
  active: true,
  modified_at: null,
};
const NEXT_YEAR = {
  year_id: 11,
  start_date: new Date('2027-01-01T00:00:00Z'),
  end_date: new Date('2027-12-31T00:00:00Z'),
  active: false,
  modified_at: null,
};

import {
  asg,
  emulateAggregatedSql,
  referenceFacts,
  staffed,
  type Asg,
} from './club-list-signals.testing';

type World = {
  clubs: { club_id: number; name: string }[];
  /** section id -> club id */
  sections: {
    id: number;
    club: number;
    type?: number;
    clubActive?: boolean;
  }[];
  assignments: Asg[];
  plans: {
    club_section_id: number;
    status: string;
    successor_user_id: string;
  }[];
  reports?: {
    month: { year: number; month: number } | null;
    bySection: Map<number, { state: string; days_late: number }>;
  };
  /** Active sections the actor does not cover: in the club, not in scope. */
  uncovered?: { id: number; club: number; type?: number }[];
  currentYear?: typeof YEAR | null;
  nextYear?: typeof NEXT_YEAR | null;
};

function build(world: World) {
  const calls: Record<string, jest.Mock> = {};
  const model = (name: string, impl: (args: any) => any) => {
    calls[name] = jest.fn(async (args: any) => impl(args));
    return calls[name];
  };

  const sectionRows = world.sections.map((s) => ({
    club_section_id: s.id,
    main_club_id: s.club,
    club_type_id: s.type ?? 2,
    created_at: new Date('2020-01-01T00:00:00Z'),
    club_types: { name: 'Conquistadores' },
    clubs: { active: s.clubActive ?? true },
  }));

  const prisma: any = {
    clubs: {
      findMany: model('clubs.findMany', (args) => {
        if (args.include) {
          const ids = args.where.club_id.in as number[];
          return world.clubs
            .filter((c) => ids.includes(c.club_id))
            .map((c) => ({
              ...c,
              churches: { name: 'Iglesia' },
              districts: { name: 'Distrito' },
              local_fields: { name: 'Campo' },
              club_sections: [...world.sections, ...(world.uncovered ?? [])]
                .filter((s) => s.club === c.club_id)
                .filter((s) => {
                  const only = args.include.club_sections?.where
                    ?.club_section_id?.in as number[] | undefined;
                  return !only || only.includes(s.id);
                })
                .map((s) => ({
                  club_section_id: s.id,
                  active: true,
                  club_type_id: s.type ?? 2,
                  club_types: { club_type_id: 2, name: 'Conquistadores' },
                })),
            }));
        }
        return world.clubs;
      }),
    },
    club_sections: {
      findMany: model('club_sections.findMany', () => sectionRows),
    },
    $queryRaw: model('$queryRaw', () =>
      emulateAggregatedSql(
        world.assignments,
        world.sections.map((s) => s.id),
      ),
    ),
    director_succession_plans: {
      findMany: model('director_succession_plans.findMany', () =>
        world.plans.map((p) => ({
          ...p,
          successor: {
            name: `Nombre ${p.successor_user_id}`,
            paternal_last_name: 'Apellido',
            maternal_last_name: null,
          },
        })),
      ),
    },
    districts: {
      findMany: model('districts.findMany', () => [
        { districlub_type_id: 7, name: 'Norte' },
        { districlub_type_id: 3, name: 'Sur' },
      ]),
    },
    local_fields: {
      findMany: model('local_fields.findMany', () => [
        { local_field_id: 2, name: 'Campo A' },
        { local_field_id: 5, name: 'Campo B' },
      ]),
    },
  };

  const ecclesiasticalYear = {
    getCurrentYear: jest.fn(async () => {
      if (world.currentYear === null) {
        throw new AppNotFoundException(ErrorCode.CLASS_ACTIVE_YEAR_NOT_FOUND);
      }
      return world.currentYear ?? YEAR;
    }),
    getNextYear: jest.fn(async () => {
      if (world.nextYear === null) {
        throw new AppBadRequestException(
          ErrorCode.CLUB_DIRECTOR_PLAN_YEAR_INVALID,
        );
      }
      return world.nextYear ?? NEXT_YEAR;
    }),
  };
  const reportsDelivery = {
    loadLatestCutMonthStates: jest.fn(
      async () => world.reports ?? { month: null, bySection: new Map() },
    ),
  };
  const service = new ClubListSignalsService(
    prisma,
    ecclesiasticalYear as never,
    reportsDelivery as never,
  );
  const totalPrismaCalls = () =>
    Object.values(calls).reduce((sum, fn) => sum + fn.mock.calls.length, 0);
  return {
    service,
    calls,
    ecclesiasticalYear,
    reportsDelivery,
    totalPrismaCalls,
  };
}

/** A territorial actor that reads club reports. */
function reportsActor() {
  const profile = actorProfile({
    globalRoles: [{ roleName: GlobalRole.DIRECTOR_LF, permissions: [] }],
  });
  (profile.authorization.effective as any).permissions = ['reports:read'];
  return profile;
}

/** A coordinator with no club section of its own: no periodic reports. */
const coordinatorActor = () =>
  actorProfile({
    globalRoles: [{ roleName: GlobalRole.COORDINATOR, permissions: [] }],
  });

const run = (
  w: ReturnType<typeof build>,
  signal: ClubListSignalFilter = 'all',
  opts: {
    resolved?: ReturnType<typeof actorProfile> | null;
    pagination?: PaginationDto;
    sectionWhere?: any;
    scopeWhere?: any;
    listScope?: 'covered' | 'all';
  } = {},
) =>
  w.service.list({
    where: {},
    scopeWhere: opts.scopeWhere ?? {},
    listScope: opts.listScope ?? (opts.sectionWhere ? 'covered' : 'all'),
    sectionWhere: opts.sectionWhere ?? null,
    resolved: opts.resolved === undefined ? reportsActor() : opts.resolved,
    pagination: opts.pagination ?? new PaginationDto(),
    signal,
    now: new Date('2026-12-15T12:00:00Z'),
  });

const ids = (result: { data: { club_id: number }[] }) =>
  result.data.map((c) => c.club_id);

/**
 * Six clubs, each with the worst step of one signal (club 1 is ready).
 * Names sort in club-id order, like the `orderBy name` of the query.
 */
function sixClubs(): World {
  return {
    clubs: [1, 2, 3, 4, 5, 6].map((id) => ({
      club_id: id,
      name: `Club ${id}`,
    })),
    sections: [11, 21, 31, 41, 51, 61].map((id) => ({
      id,
      club: Math.floor(id / 10),
    })),
    assignments: [
      // 11: ready (members: 3 staff + 2 members, one user holds two rows).
      ...staffed(11, 'u11', [
        asg(11, 'm1', 'member'),
        asg(11, 'm2', 'member'),
        asg(11, 'm2', 'counselor'),
      ]),
      // 21: no director.
      asg(21, 'u21-dep', 'deputy-director'),
      asg(21, 'u21-st', 'secretary-treasurer'),
      // 31: director, deputy and secretary but no treasurer, two to enroll.
      asg(31, 'u31', 'director'),
      asg(31, 'u31-dep', 'deputy-director'),
      asg(31, 'u31-s', 'secretary'),
      asg(31, 'i1', 'member', 'inactive'),
      asg(31, 'i2', 'member', 'inactive'),
      // 41: staffed; i3 to enroll, i4 already enrolled, u41 is the director.
      ...staffed(41, 'u41'),
      asg(41, 'i3', 'member', 'inactive'),
      asg(41, 'i4', 'member', 'inactive'),
      asg(41, 'i4', 'member', 'active'),
      asg(41, 'u41', 'member', 'inactive'),
      // 51: no deputy.
      asg(51, 'u51', 'director'),
      asg(51, 'u51-s', 'secretary'),
      asg(51, 'u51-t', 'treasurer'),
      // 61: staffed, report late.
      ...staffed(61, 'u61'),
    ],
    plans: [
      { club_section_id: 11, status: 'scheduled', successor_user_id: 'n11' },
      { club_section_id: 21, status: 'scheduled', successor_user_id: 'n21' },
      { club_section_id: 41, status: 'activated', successor_user_id: 'n41' },
      { club_section_id: 51, status: 'scheduled', successor_user_id: 'n51' },
      { club_section_id: 61, status: 'scheduled', successor_user_id: 'n61' },
    ],
    reports: {
      month: { year: 2026, month: 11 },
      bySection: new Map([
        [11, { state: 'delivered', days_late: 0 }],
        [61, { state: 'late', days_late: 6 }],
      ]),
    },
  };
}

describe('pure rules', () => {
  it('the secretary-treasurer covers both secretary and treasurer', () => {
    expect(
      vacanciesOf(
        new Set(['director', 'deputy-director', 'secretary-treasurer']),
      ),
    ).toEqual([]);
    expect(vacanciesOf(new Set(['secretary-treasurer']))).toEqual([
      'deputy_director',
    ]);
  });

  it('lists only the missing deputy, secretary and treasurer, never counselors', () => {
    expect(vacanciesOf(new Set(['director', 'counselor']))).toEqual([
      'deputy_director',
      'secretary',
      'treasurer',
    ]);
    expect(
      vacanciesOf(new Set(['deputy-director', 'secretary', 'counselor'])),
    ).toEqual(['treasurer']);
  });

  it('keeps the signals of a section in step urgency order', () => {
    expect(
      pendingSignalsOf({
        members: 0,
        director: null,
        next_year_director: { status: 'blocked' },
        to_enroll: 1,
        vacancies: ['secretary'],
        report: { year: 2026, month: 11, state: 'late', days_late: 3 },
      }),
    ).toEqual([
      'no_director',
      'no_director_next_year',
      'to_enroll',
      'vacancies',
      'late_report',
    ]);
  });
});

describe('ClubListSignalsService.list', () => {
  it('computes every signal per section and the step of each club', async () => {
    const w = build(sixClubs());

    const result = await run(w);

    const club = (id: number) => result.data.find((c) => c.club_id === id);
    expect(club(1).signals).toEqual({
      step: 'ready',
      step_section: null,
      more: 0,
      members: 5,
    });
    expect(club(2).signals).toMatchObject({ step: 'no_director', more: 0 });
    expect(club(3).signals).toMatchObject({
      step: 'no_director_next_year',
      more: 2,
      step_section: { club_section_id: 31, club_type_name: 'Conquistadores' },
    });
    expect(club(4).signals.step).toBe('to_enroll');
    expect(club(5).signals.step).toBe('vacancies');
    expect(club(6).signals.step).toBe('late_report');

    const section = (clubId: number, sectionId: number) =>
      club(clubId).club_sections.find(
        (s: any) => s.club_section_id === sectionId,
      ).signals;
    expect(section(1, 11)).toEqual({
      members: 5,
      director: { user_id: 'u11', name: 'Nombre u11 Apellido' },
      next_year_director: {
        status: 'scheduled',
        user_id: 'n11',
        name: 'Nombre n11 Apellido',
      },
      to_enroll: 0,
      vacancies: [],
      report: { year: 2026, month: 11, state: 'delivered', days_late: null },
    });
    expect(section(2, 21).director).toBeNull();
    expect(section(3, 31)).toMatchObject({
      next_year_director: { status: 'none' },
      to_enroll: 2,
      vacancies: ['treasurer'],
      report: null,
    });
    expect(section(5, 51).vacancies).toEqual(['deputy_director']);
    expect(section(6, 61).report).toEqual({
      year: 2026,
      month: 11,
      state: 'late',
      days_late: 6,
    });
  });

  it('to_enroll uses the current year base of listNotEnrolled', async () => {
    const w = build(sixClubs());

    const result = await run(w);

    // Section 41: i3 only. i4 is already enrolled this year and u41 is the
    // director. Historical and type-jump candidates of `listContinuations`
    // are NOT counted here (R1): the list shows the base figure.
    const section41 = result.data
      .find((c) => c.club_id === 4)
      .club_sections.find((s: any) => s.club_section_id === 41).signals;
    expect(section41.to_enroll).toBe(1);
    // One aggregated query, every value bound (never interpolated).
    expect(w.calls['$queryRaw']).toHaveBeenCalledTimes(1);
    const query = w.calls['$queryRaw'].mock.calls[0][0];
    expect(query.values).toEqual(
      expect.arrayContaining([YEAR.year_id, 11, 21, 31, 41, 51, 61]),
    );
    expect(query.values).toEqual(
      expect.arrayContaining(['active', 'inactive', 'director', 'member']),
    );
    expect(query.sql).not.toMatch(/'(active|inactive|director|member)'/);
    expect(query.sql).toContain('LEFT JOIN dependent_profiles');
    expect(query.sql).toContain(
      'dp.user_id IS NULL OR (dp.frozen_at IS NULL AND dp.purged_at IS NULL)',
    );
  });

  it('a member with two rows in a section is one member (R5)', async () => {
    const w = build(sixClubs());

    const result = await run(w);

    const club1 = result.data.find((c) => c.club_id === 1);
    // u11, u11-dep, u11-st, m1, m2 (m2 also counselor).
    expect(club1.signals.members).toBe(5);
  });

  it('sorts all by urgency then name, the ready clubs last', async () => {
    const result = await run(build(sixClubs()), 'all');

    expect(ids(result)).toEqual([2, 3, 4, 5, 6, 1]);
  });

  it('filters and orders needs_action and every signal tab', async () => {
    const world = sixClubs();
    // Club 3 also lacks a treasurer, club 5 lacks a deputy: more vacancies first.
    world.assignments = world.assignments.filter(
      (a) => !(a.club_section_id === 51 && a.roles.role_name === 'treasurer'),
    );
    const w = build(world);

    expect(ids(await run(w, 'needs_action'))).toEqual([2, 3, 4, 5, 6]);
    expect(ids(await run(w, 'no_director'))).toEqual([2]);
    expect(ids(await run(w, 'no_director_next_year'))).toEqual([3]);
    expect(ids(await run(w, 'to_enroll'))).toEqual([3, 4]);
    // Club 5 lacks two cargos (deputy, treasurer), club 3 one.
    expect(ids(await run(w, 'vacancies'))).toEqual([5, 3]);
    expect(ids(await run(w, 'late_report'))).toEqual([6]);
  });

  it('counts clubs over the whole scope while paginating', async () => {
    const w = build(sixClubs());

    const result = await run(w, 'vacancies', {
      pagination: Object.assign(new PaginationDto(), { page: 1, limit: 1 }),
    });

    expect(result.data).toHaveLength(1);
    expect(result.meta).toMatchObject({
      total: 2,
      totalPages: 2,
      page: 1,
      limit: 1,
    });
    expect(result.meta.signal_counts).toEqual({
      all: 6,
      needs_action: 5,
      no_director: 1,
      no_director_next_year: 1,
      to_enroll: 2,
      vacancies: 2,
      late_report: 1,
    });
    expect(result.meta.finding).toEqual({
      sections_no_director_next_year: 1,
      to_enroll_people: 3,
    });
    expect(result.meta.current_year).toEqual({ id: 10, label: '2026' });
    expect(result.meta.next_year).toEqual({ id: 11, label: '2027' });
    expect(result.meta.report_month).toEqual({ year: 2026, month: 11 });

    const page2 = await run(w, 'all', {
      pagination: Object.assign(new PaginationDto(), { page: 2, limit: 2 }),
    });
    expect(ids(page2)).toEqual([4, 5]);
    expect(page2.meta.signal_counts.all).toBe(6);
  });

  it('a blocked plan counts as pending and reports blocked', async () => {
    const world = sixClubs();
    world.plans = world.plans.map((p) =>
      p.club_section_id === 11 ? { ...p, status: 'blocked' } : p,
    );
    const w = build(world);

    const result = await run(w);

    const club1 = result.data.find((c) => c.club_id === 1);
    expect(club1.signals.step).toBe('no_director_next_year');
    expect(club1.club_sections[0].signals.next_year_director).toEqual({
      status: 'blocked',
      user_id: 'n11',
      name: 'Nombre n11 Apellido',
    });
    expect(result.meta.signal_counts.no_director_next_year).toBe(2);
  });

  it('a plan that holds the seat wins over a blocked one', async () => {
    const world = sixClubs();
    world.plans.push(
      { club_section_id: 31, status: 'blocked', successor_user_id: 'b31' },
      { club_section_id: 31, status: 'scheduled', successor_user_id: 's31' },
    );
    const w = build(world);

    const result = await run(w);

    const section = result.data
      .find((c) => c.club_id === 3)
      .club_sections.find((s: any) => s.club_section_id === 31);
    expect(section.signals.next_year_director.status).toBe('scheduled');
    expect(section.signals.next_year_director.user_id).toBe('s31');
  });

  it('without a next year the signal is unavailable and not computed', async () => {
    const world = { ...sixClubs(), nextYear: null };
    const w = build(world);

    const result = await run(w);

    expect(
      w.calls['director_succession_plans.findMany'],
    ).not.toHaveBeenCalled();
    expect(result.meta.next_year).toBeNull();
    expect(result.meta.signal_counts.no_director_next_year).toBe(0);
    expect(result.meta.finding.sections_no_director_next_year).toBe(0);
    const club3 = result.data.find((c) => c.club_id === 3);
    expect(club3.club_sections[0].signals.next_year_director).toEqual({
      status: 'unavailable',
    });
    // Club 3 falls to its next pending signal.
    expect(club3.signals.step).toBe('to_enroll');
  });

  it('without a current year nothing is reported pending', async () => {
    const w = build({ ...sixClubs(), currentYear: null });

    const result = await run(w);

    expect(result.meta.current_year).toBeNull();
    expect(result.meta.signal_counts.needs_action).toBe(0);
    expect(w.calls['$queryRaw']).not.toHaveBeenCalled();
  });

  it('a coordinator covering 1 of 3 active sections gets only that one', async () => {
    const world: World = {
      clubs: [{ club_id: 1, name: 'Club 1' }],
      // The database returns only the covered section 12 for the scope.
      sections: [{ id: 12, club: 1, type: 3 }],
      uncovered: [
        { id: 11, club: 1, type: 2 },
        { id: 13, club: 1, type: 4 },
      ],
      assignments: [],
      plans: [],
    };
    const w = build(world);
    const sectionWhere = { club_section_id: { in: [12] } };

    const result = await run(w, 'all', {
      resolved: coordinatorActor(),
      sectionWhere,
    });

    const sectionsArgs = w.calls['club_sections.findMany'].mock.calls[0][0];
    expect(sectionsArgs.where.AND).toEqual([sectionWhere]);
    const sections = result.data[0].club_sections;
    expect(sections.map((s: any) => s.club_section_id)).toEqual([12]);
    expect(sections[0].signals).toBeDefined();
    expect(result.data[0].sections_scope).toBe('covered');
    // Only section 12 counts: no director there.
    expect(result.data[0].signals.step).toBe('no_director');
    expect(result.data[0].signals.step_section.club_section_id).toBe(12);
    expect(result.meta.signal_counts.no_director).toBe(1);
  });

  it.each([
    ['admin', reportsActor()],
    ['local field', reportsActor()],
    ['coordinator', coordinatorActor()],
  ])(
    'every active section returned carries signals (%s)',
    async (_n, actor) => {
      const w = build(sixClubs());

      const result = await run(w, 'all', { resolved: actor });

      for (const club of result.data) {
        expect(club.sections_scope).toBe('all');
        for (const section of club.club_sections.filter((s: any) => s.active)) {
          expect(section.signals).toBeDefined();
        }
      }
    },
  );

  it('gives no report and no late_report to an actor without the capability', async () => {
    const w = build(sixClubs());

    const result = await run(w, 'all', { resolved: coordinatorActor() });

    expect(w.reportsDelivery.loadLatestCutMonthStates).not.toHaveBeenCalled();
    expect(result.meta.report_month).toBeNull();
    expect(result.meta.signal_counts.late_report).toBe(0);
    const club6 = result.data.find((c) => c.club_id === 6);
    expect(club6.signals.step).toBe('ready');
    expect(club6.club_sections[0].signals.report).toBeNull();
    expect(
      ids(await run(w, 'late_report', { resolved: coordinatorActor() })),
    ).toEqual([]);
  });

  it('the district pastor sees the reports', async () => {
    const w = build(sixClubs());
    const pastor = actorProfile({
      globalRoles: [{ roleName: GlobalRole.PASTOR, permissions: [] }],
    });

    const result = await run(w, 'late_report', { resolved: pastor });

    expect(ids(result)).toEqual([6]);
    expect(w.reportsDelivery.loadLatestCutMonthStates).toHaveBeenCalledWith(
      [11, 21, 31, 41, 51, 61].map((id) => ({
        club_section_id: id,
        created_at: expect.any(Date),
      })),
      expect.any(Date),
      YEAR,
    );
  });

  it('does not ask for the reports of sections of inactive clubs', async () => {
    const world = sixClubs();
    world.sections = world.sections.map((s) =>
      s.id === 61 ? { ...s, clubActive: false } : s,
    );
    const w = build(world);

    await run(w);

    const asked = w.reportsDelivery.loadLatestCutMonthStates.mock.calls[0][0];
    expect(asked.map((s: any) => s.club_section_id)).toEqual([
      11, 21, 31, 41, 51,
    ]);
  });

  it('a section that owes no month has no report', async () => {
    const world = sixClubs();
    world.reports!.bySection.delete(11);
    const result = await run(build(world));

    expect(
      result.data.find((c) => c.club_id === 1).club_sections[0].signals.report,
    ).toBeNull();
  });

  it('only the directors and the successors are named, with no email', async () => {
    const w = build(sixClubs());

    await run(w);

    // Names come from the aggregated SQL and the plans' successor relation:
    // only name columns, never an email, and no per-user lookup.
    expect(w.calls['users.findMany']).toBeUndefined();
    expect(w.calls['$queryRaw'].mock.calls[0][0].sql).not.toMatch(/email/i);
    const select =
      w.calls['director_succession_plans.findMany'].mock.calls[0][0].select;
    expect(Object.keys(select.successor.select).sort()).toEqual([
      'maternal_last_name',
      'name',
      'paternal_last_name',
    ]);
  });

  it('does not grow the number of queries with the number of clubs', async () => {
    const small = build(sixClubs());
    await run(small);

    const many: World = {
      clubs: Array.from({ length: 40 }, (_, i) => ({
        club_id: i + 1,
        name: `Club ${i + 1}`,
      })),
      sections: Array.from({ length: 40 }, (_, i) => ({
        id: i + 100,
        club: i + 1,
      })),
      assignments: Array.from({ length: 40 }, (_, i) =>
        asg(i + 100, `u${i}`, 'director'),
      ),
      plans: [],
      reports: { month: { year: 2026, month: 11 }, bySection: new Map() },
    };
    const big = build(many);
    await run(big);

    // Same fixed set of queries: clubs x2, districts, fields, sections,
    // assignments, plans.
    expect(big.totalPrismaCalls()).toBe(small.totalPrismaCalls());
    expect(small.totalPrismaCalls()).toBe(7);
    expect(big.reportsDelivery.loadLatestCutMonthStates).toHaveBeenCalledTimes(
      1,
    );
    expect(
      small.reportsDelivery.loadLatestCutMonthStates,
    ).toHaveBeenCalledTimes(1);
  });
});

describe('aggregated SQL equals the row-by-row accumulator', () => {
  it('gives the same facts on a fixture with every edge case', async () => {
    const sectionIds = [11, 21, 31];
    const rows: Asg[] = [
      // 11: director also enrolled as member, a counselor with two rows,
      // a frozen dependent, a row of another year-less flag, an inactive role.
      asg(11, 'a-dir', 'director'),
      asg(11, 'a-dir', 'member'),
      asg(11, 'a-dir', 'member', 'inactive'),
      asg(11, 'a-dep', 'Deputy-Director'),
      asg(11, 'm1', 'member'),
      asg(11, 'm2', 'member', 'inactive'),
      asg(11, 'm2', 'counselor'),
      asg(11, 'm3', 'member', 'inactive', false),
      asg(11, 'm4', 'member', 'inactive'),
      { ...asg(11, 'frozen', 'member'), hidden: true },
      { ...asg(11, 'frozen2', 'member', 'inactive'), hidden: true },
      { ...asg(11, 'off', 'member', 'inactive'), cra_active: false },
      asg(11, 'ended', 'member', 'ended'),
      asg(99, 'other', 'director'),
      // 21: only people to enroll, nobody active.
      asg(21, 'x1', 'member', 'inactive'),
      asg(21, 'x2', 'member', 'inactive'),
      // 31: two secretary-treasurer rows, treasurer and no director.
      asg(31, 's1', 'secretary-treasurer'),
      asg(31, 's2', 'treasurer'),
    ];
    const w = build({
      clubs: [
        { club_id: 1, name: 'A' },
        { club_id: 2, name: 'B' },
        { club_id: 3, name: 'C' },
      ],
      sections: [
        { id: 11, club: 1 },
        { id: 21, club: 2 },
        { id: 31, club: 3 },
      ],
      assignments: rows,
      plans: [],
    });

    const result = await run(w);

    for (const id of sectionIds) {
      const reference = referenceFacts(rows, id);
      const section = result.data
        .flatMap((c) => c.club_sections)
        .find((s: any) => s.club_section_id === id).signals;
      expect(section.members).toBe(reference.members);
      expect(section.director?.user_id ?? null).toBe(reference.directorUserId);
      expect(section.to_enroll).toBe(reference.toEnroll);
      expect(section.vacancies).toEqual(vacanciesOf(reference.roles));
    }
    // Spot checks so the reference itself is pinned.
    const s11 = referenceFacts(rows, 11);
    expect(s11).toMatchObject({ members: 4, toEnroll: 2 });
    expect(referenceFacts(rows, 21).toEnroll).toBe(2);
  });
});

describe('meta.reports_visible', () => {
  it('is false for a coordinator, even with no clubs', async () => {
    const w = build({ clubs: [], sections: [], assignments: [], plans: [] });

    const result = await run(w, 'all', { resolved: coordinatorActor() });

    expect(result.meta.reports_visible).toBe(false);
    expect(result.meta.report_month).toBeNull();
  });

  it('is true for a union actor whose sections have no started month', async () => {
    const world = sixClubs();
    world.reports = { month: null, bySection: new Map() };

    const result = await run(build(world));

    expect(result.meta.reports_visible).toBe(true);
    expect(result.meta.report_month).toBeNull();
  });

  it('is true with the month when the sections have data', async () => {
    const result = await run(build(sixClubs()));

    expect(result.meta.reports_visible).toBe(true);
    expect(result.meta.report_month).toEqual({ year: 2026, month: 11 });
  });

  it('is true for a reports actor with zero clubs', async () => {
    const w = build({ clubs: [], sections: [], assignments: [], plans: [] });

    expect((await run(w)).meta.reports_visible).toBe(true);
  });
});

describe('meta.sections_scope', () => {
  it('is covered for a coordinator even with no covered clubs', async () => {
    const w = build({ clubs: [], sections: [], assignments: [], plans: [] });

    const result = await run(w, 'all', {
      resolved: coordinatorActor(),
      listScope: 'covered',
    });

    expect(result.data).toEqual([]);
    expect(result.meta.sections_scope).toBe('covered');
  });

  it('is all for an actor with no section scope', async () => {
    const result = await run(build(sixClubs()));

    expect(result.meta.sections_scope).toBe('all');
  });
});

describe('ClubsService listScope', () => {
  const ACTOR = '22222222-2222-4222-8222-222222222222';
  const scopeOf = async (
    profile: ReturnType<typeof actorProfile>,
    coordinatorSections: number[] = [],
    everywhere = false,
  ) => {
    const prisma = {
      district_investiture_pastors: { findMany: jest.fn(async () => []) },
      districts: { findMany: jest.fn(async () => []) },
      local_fields: { findMany: jest.fn(async () => []) },
      churches: { findMany: jest.fn(async () => []) },
      clubs: { findMany: jest.fn(async () => []) },
    };
    const authorizationContext = {
      resolveUserAuthorization: jest.fn(async () => profile),
    };
    const reviewerScope = new ReviewerScopeService(
      prisma as never,
      authorizationContext as never,
      {
        getEffectiveCoordinatorSectionIds: jest.fn(
          async () => coordinatorSections,
        ),
      } as never,
      { getCurrentYear: jest.fn() } as never,
    );
    if (everywhere) {
      jest
        .spyOn(reviewerScope, 'resolveReviewerChannels')
        .mockResolvedValue([{ role: 'x', scope: { all: true } }] as never);
    }
    const list = jest.fn().mockResolvedValue({ data: [], meta: {} });
    const service = new (ClubsService as any)(
      prisma,
      undefined,
      authorizationContext,
      ...new Array(8).fill(undefined),
      reviewerScope,
      undefined, // scopeCache
      { list },
    );
    await service.findAllWithSignals({}, undefined, ACTOR, 'all');
    return list.mock.calls[0][0];
  };

  it('a coordinator with no coverage is covered, matching no club', async () => {
    const params = await scopeOf(
      actorProfile({
        userId: ACTOR,
        globalRoles: [{ roleName: 'coordinator', permissions: ['clubs:read'] }],
      }),
    );

    expect(params.listScope).toBe('covered');
    expect(params.sectionWhere).toBeNull();
    expect(params.scopeWhere).toEqual({ club_id: { in: [] } });
  });

  it('a coordinator with sections is covered', async () => {
    const params = await scopeOf(
      actorProfile({
        userId: ACTOR,
        globalRoles: [{ roleName: 'coordinator', permissions: ['clubs:read'] }],
      }),
      [21],
    );

    expect(params.listScope).toBe('covered');
  });

  it('a territorial actor is all', async () => {
    const params = await scopeOf(
      actorProfile({
        userId: ACTOR,
        globalRoles: [{ roleName: GlobalRole.SUPER_ADMIN, permissions: [] }],
      }),
    );

    expect(params.listScope).toBe('all');
  });

  it('an open actor whose channel covers everything (scope.all) is all', async () => {
    const params = await scopeOf(
      actorProfile({
        userId: ACTOR,
        globalRoles: [
          { roleName: 'zone-coordinator', permissions: ['clubs:read'] },
        ],
      }),
      [],
      true,
    );

    expect(params.listScope).toBe('all');
    expect(params.sectionWhere).toBeNull();
  });
});

describe('scope totals and districts', () => {
  it('totals cover the whole scope, ignoring signal and pagination', async () => {
    const w = build(sixClubs());
    const page = Object.assign(new PaginationDto(), { page: 1, limit: 1 });

    const filtered = await run(w, 'late_report', { pagination: page });
    const all = await run(w, 'all');

    const expected = { clubs: 6, sections: 6, members: 5 + 2 + 3 + 4 + 3 + 3 };
    expect(filtered.meta.scope_totals).toEqual(expected);
    expect(all.meta.scope_totals).toEqual(expected);
  });

  it('counts only the covered sections of a coordinator', async () => {
    const w = build({
      clubs: [{ club_id: 1, name: 'Club 1' }],
      sections: [{ id: 12, club: 1, type: 3 }],
      assignments: [asg(12, 'u1', 'director'), asg(12, 'u2', 'member')],
      plans: [],
    });

    const result = await run(w, 'all', {
      resolved: coordinatorActor(),
      sectionWhere: { club_section_id: { in: [12] } },
    });

    expect(result.meta.scope_totals).toEqual({
      clubs: 1,
      sections: 1,
      members: 2,
    });
  });

  it('lists the districts of the territory, ignoring the client filters', async () => {
    const w = build(sixClubs());
    const scopeWhere = { local_field_id: 5 };

    const result = await run(w, 'all', { scopeWhere });

    expect(result.meta.districts).toEqual([
      { district_id: 7, name: 'Norte' },
      { district_id: 3, name: 'Sur' },
    ]);
    expect(w.calls['districts.findMany'].mock.calls[0][0]).toMatchObject({
      where: { clubs: { some: scopeWhere } },
      orderBy: { name: 'asc' },
    });
  });

  it('lists the local fields of the territory, ignoring the client filters', async () => {
    const w = build(sixClubs());
    const scopeWhere = { local_field_id: 5 };

    const result = await run(w, 'all', { scopeWhere });

    expect(result.meta.local_fields).toEqual([
      { local_field_id: 2, name: 'Campo A' },
      { local_field_id: 5, name: 'Campo B' },
    ]);
    expect(w.calls['local_fields.findMany'].mock.calls[0][0]).toMatchObject({
      where: { clubs: { some: scopeWhere } },
      orderBy: { name: 'asc' },
    });
  });

  it('ClubsService hands the signals list the scope without districtId/search', async () => {
    const ACTOR = '22222222-2222-4222-8222-222222222222';
    const profile = actorProfile({
      userId: ACTOR,
      globalRoles: [
        { roleName: 'zone-coordinator', permissions: ['clubs:read'] },
      ],
    });
    const prisma = {
      district_investiture_pastors: { findMany: jest.fn() },
      $queryRaw: jest.fn(async () => [{ club_id: 77 }]),
    };
    const authorizationContext = {
      resolveUserAuthorization: jest.fn(async () => profile),
    };
    const reviewerScope = new ReviewerScopeService(
      prisma as never,
      authorizationContext as never,
      { getEffectiveCoordinatorSectionIds: jest.fn(async () => [21]) } as never,
      { getCurrentYear: jest.fn() } as never,
    );
    const list = jest.fn().mockResolvedValue({ data: [], meta: {} });
    const service = new (ClubsService as any)(
      prisma,
      undefined,
      authorizationContext,
      ...new Array(8).fill(undefined),
      reviewerScope,
      undefined, // scopeCache
      { list },
    );

    await service.findAllWithSignals(
      { search: 'norte', active: true },
      undefined,
      ACTOR,
      'all',
    );

    const params = list.mock.calls[0][0];
    expect(params.scopeWhere).toEqual({
      club_sections: { some: { club_section_id: { in: [21] } } },
    });
    expect(JSON.stringify(params.where)).toContain('"club_id":{"in":[77]}');
    expect(JSON.stringify(params.scopeWhere)).not.toContain('77');
  });
});

describe('ClubsService.findAllWithSignals scope', () => {
  const ACTOR = '22222222-2222-4222-8222-222222222222';

  it('narrows a coordinator to its covered sections and lets a club-wide scope through', async () => {
    const profile = actorProfile({
      userId: ACTOR,
      globalRoles: [
        { roleName: 'zone-coordinator', permissions: ['clubs:read'] },
      ],
    });
    const prisma = {
      clubs: { findMany: jest.fn(), count: jest.fn() },
      district_investiture_pastors: { findMany: jest.fn(async () => []) },
    };
    const authorizationContext = {
      resolveUserAuthorization: jest.fn(async () => profile),
    };
    const reviewerScope = new ReviewerScopeService(
      prisma as never,
      authorizationContext as never,
      { getEffectiveCoordinatorSectionIds: jest.fn(async () => [21]) } as never,
      { getCurrentYear: jest.fn() } as never,
    );
    const list = jest.fn().mockResolvedValue({ data: [], meta: {} });
    const service = new (ClubsService as any)(
      prisma,
      undefined,
      authorizationContext,
      ...(new Array(8).fill(undefined) as never[]),
      reviewerScope,
      undefined, // scopeCache
      { list },
    );

    await service.findAllWithSignals({}, undefined, ACTOR, 'needs_action');

    const params = list.mock.calls[0][0];
    expect(params.signal).toBe('needs_action');
    expect(params.sectionWhere).toEqual({ club_section_id: { in: [21] } });
    expect(params.where).toEqual({
      AND: [{ club_sections: { some: { club_section_id: { in: [21] } } } }, {}],
    });
    expect(prisma.clubs.findMany).not.toHaveBeenCalled();
  });
});
