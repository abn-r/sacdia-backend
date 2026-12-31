import { YearEndOverviewService } from './year-end-overview.service';
import { createFakePrisma } from './fake-prisma.testing';
import { actorProfile } from '../common/testing/actor-scope.fixture';
import { GlobalRole } from '../common/authorization/roles';

const d = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

const section = (id: number, localFieldId: number, unionId: number) => ({
  club_section_id: id,
  main_club_id: id * 10,
  club_type_id: 1,
  created_at: d('2020-01-01'),
  club_types: { club_type_id: 1, name: 'Conquistadores' },
  clubs: {
    club_id: id * 10,
    name: `Club ${id}`,
    local_field_id: localFieldId,
    local_fields: {
      local_field_id: localFieldId,
      name: `Campo ${localFieldId}`,
      union_id: unionId,
      unions: {
        union_id: unionId,
        name: `Unión ${unionId}`,
        division_id: 1,
        divisions: { division_id: 1, name: 'DIA' },
      },
    },
  },
});

function build(seed: Record<string, Record<string, unknown>[]>) {
  const prisma = createFakePrisma({
    ecclesiastical_years: [
      {
        year_id: 1,
        start_date: d('2026-01-01'),
        end_date: d('2026-12-31'),
        active: true,
      },
      {
        year_id: 2,
        start_date: d('2027-01-01'),
        end_date: d('2027-12-31'),
        active: false,
      },
    ],
    club_sections: [section(1, 10, 100), section(2, 11, 100)],
    clubs: [
      { club_id: 10, active: true },
      { club_id: 20, active: true },
    ],
    club_enrollments: [
      {
        club_enrollment_id: 'e1',
        club_section_id: 1,
        ecclesiastical_year_id: 1,
        status: 'active',
      },
      {
        club_enrollment_id: 'e2',
        club_section_id: 2,
        ecclesiastical_year_id: 1,
        status: 'pending_validation',
      },
    ],
    system_config: [],
    ...seed,
  });
  const authorizationContext = {
    resolveUserAuthorization: jest.fn(async () =>
      actorProfile({
        globalRoles: [
          { roleName: GlobalRole.SUPER_ADMIN, permissions: ['reports:read'] },
        ],
      }),
    ),
  };
  return {
    prisma,
    service: new YearEndOverviewService(
      prisma as never,
      authorizationContext as never,
    ),
  };
}

describe('YearEndOverviewService', () => {
  it('an open year: countdown, next year, what is worth resolving before', async () => {
    const { service } = build({});

    const data = await service.getOverview(
      'u',
      undefined,
      new Date('2026-12-14T18:00:00.000Z'),
    );

    expect(data.state).toBe('open');
    expect(data.year).toMatchObject({ year_id: 1, end_date: '2026-12-31' });
    expect(data.closes_at).toBe('2027-01-01T06:00:00.000Z');
    expect(data.days_left).toBe(17);
    expect(data.next_year).toMatchObject({
      year_id: 2,
      start_date: '2027-01-01',
    });
    expect(data.scope).toEqual({ clubs: 2, local_fields: 2, unions: 1 });
    expect(data.preview).toMatchObject({
      enrollments: 2,
      active: 1,
      pending_review: 1,
      close_month_reports: {
        not_opened: 1,
        with_data: 0,
        without_data: 0,
        generated: 0,
      },
    });
    expect(data.blockers.map((blocker) => blocker.key)).toEqual(
      expect.arrayContaining(['not_opened', 'late', 'enrollments']),
    );
    expect(data.breakdown).toHaveLength(1);
    expect(data.breakdown[0].local_fields.map((field) => field.id)).toEqual([
      10, 11,
    ]);
    expect(data.closure).toBeNull();
  });

  it('a year that ended stays on screen as closing until its closing completes', async () => {
    const { service } = build({
      year_end_closures: [
        {
          year_id: 1,
          status: 'running',
          actor_kind: 'system',
          started_at: new Date('2027-01-01T06:00:00.000Z'),
          finished_at: null,
          steps: [],
          next_year_activated_at: null,
        },
      ],
    });

    const data = await service.getOverview(
      'u',
      undefined,
      new Date('2027-01-01T06:01:00.000Z'),
    );

    expect(data.state).toBe('closing');
    expect(data.year?.year_id).toBe(1);
    expect(data.days_left).toBe(0);
    expect(data.closure?.steps).toHaveLength(6);
  });

  it('lists the closings newest year first', async () => {
    const { service } = build({
      year_end_closures: [
        {
          year_id: 1,
          status: 'completed',
          actor_kind: 'system',
          finished_at: new Date('2027-01-01T06:10:00.000Z'),
          totals: {
            enrollments: 2,
            folders: 1,
            reports_delivered: 2,
            undelivered: 12,
          },
          year: {
            year_id: 1,
            start_date: d('2026-01-01'),
            end_date: d('2026-12-31'),
          },
        },
        {
          year_id: 0,
          status: 'completed',
          actor_kind: 'user',
          finished_at: new Date('2026-01-02T00:00:00.000Z'),
          totals: null,
          year: {
            year_id: 0,
            start_date: d('2025-01-01'),
            end_date: d('2025-12-31'),
          },
        },
      ],
    });

    const { items } = await service.listClosures();

    expect(items.map((item) => [item.year_id, item.actor_kind])).toEqual([
      [1, 'system'],
      [0, 'user'],
    ]);
    expect(items[1].totals).toEqual({
      enrollments: 0,
      folders: 0,
      reports_delivered: 0,
      undelivered: 0,
    });
  });
});
