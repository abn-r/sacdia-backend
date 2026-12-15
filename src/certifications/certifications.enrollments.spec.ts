import { Test } from '@nestjs/testing';
import { CertificationEnrollmentsService } from './enrollments/certification-enrollments.service';
import { PrismaService } from '../prisma/prisma.service';
import { MemberTerritoryScopeService } from '../common/authorization/member-territory-scope.service';
import { ErrorCode } from '../common/errors/error-codes';
import type { ResolvedAuthorizationProfile } from '../common/services/authorization-context.service';

const mockPrisma = {
  certifications: { findUnique: jest.fn() },
  local_fields: { findMany: jest.fn() },
  users_certifications: { findMany: jest.fn() },
  certification_versions: { findMany: jest.fn(), findFirst: jest.fn() },
  certification_modules: { findMany: jest.fn() },
  certification_section_progress: { findMany: jest.fn(), groupBy: jest.fn() },
  certification_review_events: { groupBy: jest.fn() },
};

const mockMemberScope = {
  effectiveAssignmentForScope: jest.fn(),
  effectiveAssignmentForLocalField: jest.fn(),
  memberInLocalFieldsWhere: jest.fn(),
};

type Territory = { division?: number; union?: number; local_field?: number };

function profile(role: string, territory: Territory = {}) {
  const node = (id?: number) => (id ? { id, name: `n${id}` } : null);
  return {
    profile: { user_id: 'actor-1' },
    authorization: {
      grants: { global_roles: [{ role_name: role }], club_assignments: [] },
      effective: {
        scope: {
          global: {
            division: node(territory.division),
            union: node(territory.union),
            local_field: node(territory.local_field),
          },
        },
      },
    },
  } as unknown as ResolvedAuthorizationProfile;
}

const NOW = Date.now();
const daysAgo = (n: number) => new Date(NOW - n * 24 * 60 * 60 * 1000);

const orion = {
  name: 'Orión',
  local_field_id: 5,
  local_fields: { local_field_id: 5, name: 'Campo Cinco' },
};

type RowOverrides = Partial<{
  enrollment_id: number;
  user_id: string;
  status: string;
  active: boolean;
  enrollment_date: Date;
  submitted_at: Date | null;
  approved_at: Date | null;
  modified_at: Date;
  name: string;
}>;

function row(o: RowOverrides = {}) {
  return {
    enrollment_id: o.enrollment_id ?? 1,
    user_id: o.user_id ?? 'u1',
    certification_version_id: 3,
    status: o.status ?? 'IN_PROGRESS',
    active: o.active ?? true,
    enrollment_date: o.enrollment_date ?? daysAgo(100),
    submitted_at: o.submitted_at ?? null,
    approved_at: o.approved_at ?? null,
    certified_at: null,
    expires_at: null,
    modified_at: o.modified_at ?? daysAgo(100),
    users: {
      name: o.name ?? 'Ana',
      paternal_last_name: 'Pérez',
      maternal_last_name: null,
      local_field_id: 5,
      local_fields: { local_field_id: 5, name: 'Campo Cinco' },
      club_role_assignments: [
        {
          club_sections: {
            clubs: { ...orion, local_field_id: 5 },
            club_types: { name: 'Conquistadores' },
          },
        },
      ],
    },
  };
}

const progress = (
  enrollment_id: number,
  section_id: number,
  status: string,
  o: { submitted?: Date; reviewed?: Date; modified?: Date } = {},
) => ({
  enrollment_id,
  section_id,
  status,
  submitted_at: o.submitted ?? null,
  reviewed_at: o.reviewed ?? null,
  modified_at: o.modified ?? daysAgo(90),
});

// Version 3: module 1 (sections 100 required, 101 required), module 2 (102 optional).
const versionTree = [
  {
    module_id: 2,
    certification_version_id: 3,
    sort_order: 2,
    certification_sections: [
      { section_id: 102, name: 'Opcional', required: false, sort_order: 1 },
    ],
  },
  {
    module_id: 1,
    certification_version_id: 3,
    sort_order: 1,
    certification_sections: [
      { section_id: 101, name: 'Segundo', required: true, sort_order: 2 },
      { section_id: 100, name: 'Primero', required: true, sort_order: 1 },
    ],
  },
];

describe('CertificationEnrollmentsService', () => {
  let service: CertificationEnrollmentsService;

  const scopeFields = [
    { local_field_id: 5, name: 'Campo Cinco' },
    { local_field_id: 6, name: 'Campo Seis' },
  ];

  function arrange(
    rows: object[],
    progressRows: ReturnType<typeof progress>[] = [],
    events: {
      enrollment_id: number;
      event_type: string;
      to_status: string | null;
      _max: { created_at: Date | null };
    }[] = [],
  ) {
    mockPrisma.users_certifications.findMany.mockResolvedValue(rows);
    mockPrisma.certification_modules.findMany.mockResolvedValue(versionTree);
    mockPrisma.certification_versions.findMany.mockResolvedValue([
      { certification_version_id: 3, version_number: 2 },
    ]);
    mockPrisma.certification_section_progress.findMany.mockResolvedValue(
      progressRows,
    );
    mockPrisma.certification_review_events.groupBy.mockResolvedValue(events);
  }

  beforeEach(async () => {
    jest.clearAllMocks();
    const module = await Test.createTestingModule({
      providers: [
        CertificationEnrollmentsService,
        { provide: PrismaService, useValue: mockPrisma },
        { provide: MemberTerritoryScopeService, useValue: mockMemberScope },
      ],
    }).compile();
    service = module.get(CertificationEnrollmentsService);

    mockPrisma.certifications.findUnique.mockResolvedValue({
      certification_id: 1,
    });
    mockPrisma.local_fields.findMany.mockResolvedValue(scopeFields);
    mockMemberScope.effectiveAssignmentForScope.mockResolvedValue({
      active: true,
    });
    mockMemberScope.effectiveAssignmentForLocalField.mockResolvedValue({
      active: true,
    });
    mockMemberScope.memberInLocalFieldsWhere.mockResolvedValue({
      local_field_id: 5,
    });
  });

  it('throws CERT_NOT_FOUND when the certification does not exist', async () => {
    mockPrisma.certifications.findUnique.mockResolvedValue(null);
    await expect(
      service.list(99, {}, profile('super-admin')),
    ).rejects.toMatchObject({ code: ErrorCode.CERT_NOT_FOUND });
    expect(mockPrisma.users_certifications.findMany).not.toHaveBeenCalled();
  });

  // ---------------------------------------------------------------------------
  // Scope by role
  // ---------------------------------------------------------------------------

  describe('scope by role', () => {
    const cases: [string, string, Territory, string, object][] = [
      [
        'director-lf',
        'director-lf',
        { local_field: 5, union: 2, division: 1 },
        'LOCAL_FIELD',
        { local_field_id: 5 },
      ],
      [
        'assistant-union',
        'assistant-union',
        { union: 2, division: 1 },
        'UNION',
        { union_id: 2 },
      ],
      [
        'director-dia',
        'director-dia',
        { division: 1 },
        'DIVISION',
        { unions: { division_id: 1 } },
      ],
      [
        'admin anchored to a union',
        'admin',
        { union: 2, local_field: 5 },
        'UNION',
        { union_id: 2 },
      ],
      [
        'assistant-admin anchored to a local field',
        'assistant-admin',
        { local_field: 5 },
        'LOCAL_FIELD',
        { local_field_id: 5 },
      ],
      [
        'admin anchored to a division',
        'admin',
        { division: 1 },
        'DIVISION',
        { unions: { division_id: 1 } },
      ],
    ];

    it.each(cases)(
      '%s sees its tier (%s)',
      async (_label, role, territory, type, localFieldsWhere) => {
        arrange([row()]);
        const result = await service.list(1, {}, profile(role, territory));

        expect(result.scope.type).toBe(type);
        expect(result.scope.local_fields).toEqual(scopeFields);
        expect(mockPrisma.local_fields.findMany).toHaveBeenCalledWith(
          expect.objectContaining({ where: localFieldsWhere }),
        );
        expect(mockMemberScope.effectiveAssignmentForScope).toHaveBeenCalled();
        expect(result.items).toHaveLength(1);
      },
    );

    it('super-admin sees everything (ALL) with no member predicate', async () => {
      arrange([row()]);
      const result = await service.list(1, {}, profile('super-admin'));

      expect(result.scope.type).toBe('ALL');
      expect(mockPrisma.local_fields.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: {} }),
      );
      const where =
        mockPrisma.users_certifications.findMany.mock.calls[0][0].where;
      expect(where.users).toEqual({});
      expect(
        mockMemberScope.effectiveAssignmentForLocalField,
      ).toHaveBeenCalledWith(5);
    });

    it('admin without an anchor gets an empty list and no error (NONE)', async () => {
      const result = await service.list(1, {}, profile('admin'));

      expect(result).toMatchObject({
        items: [],
        total: 0,
        scope: { type: 'NONE', local_fields: [] },
      });
      expect(result.counts.total).toBe(0);
      expect(mockPrisma.users_certifications.findMany).not.toHaveBeenCalled();
    });

    it('a union role without a union is NONE as well', async () => {
      const result = await service.list(1, {}, profile('director-union'));
      expect(result.scope.type).toBe('NONE');
      expect(result.items).toEqual([]);
    });

    it('local_field_id outside the scope → 403', async () => {
      await expect(
        service.list(
          1,
          { local_field_id: 99 },
          profile('director-union', { union: 2 }),
        ),
      ).rejects.toMatchObject({ code: ErrorCode.GUARD_PERMISSION_DENIED });
      expect(mockPrisma.users_certifications.findMany).not.toHaveBeenCalled();
    });

    it('local_field_id inside the scope narrows the member predicate', async () => {
      arrange([row()]);
      await service.list(
        1,
        { local_field_id: 6 },
        profile('director-union', { union: 2 }),
      );
      expect(mockMemberScope.memberInLocalFieldsWhere).toHaveBeenCalledWith([
        6,
      ]);
    });
  });

  // ---------------------------------------------------------------------------
  // Row shape
  // ---------------------------------------------------------------------------

  it('maps the contract fields of a row', async () => {
    arrange(
      [row({ enrollment_id: 7, user_id: 'u7' })],
      [
        progress(7, 100, 'APPROVED'),
        progress(7, 101, 'SUBMITTED', { submitted: daysAgo(4) }),
        progress(7, 102, 'DRAFT', { modified: daysAgo(2) }),
      ],
    );

    const result = await service.list(1, {}, profile('super-admin'));
    const item = result.items[0];

    expect(item).toMatchObject({
      enrollment_id: 7,
      user_id: 'u7',
      name: 'Ana',
      paternal_last_name: 'Pérez',
      club_name: 'Orión',
      section_name: 'Conquistadores',
      club_type: 'Conquistadores',
      local_field: { local_field_id: 5, name: 'Campo Cinco' },
      status: 'IN_PROGRESS',
      progress_percent: 50,
      version_number: 2,
      summary: {
        total: 2,
        approved: 1,
        submitted: 1,
        changes_requested: 0,
        draft: 0,
        not_started: 0,
      },
      submitted_requirements: [
        {
          section_id: 101,
          name: 'Segundo',
          submitted_at: daysAgo(4).toISOString(),
        },
      ],
      changes_requested_requirements: [],
      // First by module/section order that is neither APPROVED nor SUBMITTED.
      next_requirement: {
        section_id: 102,
        name: 'Opcional',
        status: 'DRAFT',
        draft_saved_at: daysAgo(2).toISOString(),
      },
      situation: 'revision',
      waiting_since: daysAgo(4).toISOString(),
    });
    expect(item.withdrawn_at).toBeNull();
    expect(typeof item.last_activity_at).toBe('string');
    expect(typeof item.ready_at).toBe('string');
  });

  it('next_requirement follows module and section sort_order', async () => {
    arrange([row()], []);
    const result = await service.list(1, {}, profile('super-admin'));
    expect(result.items[0].next_requirement).toMatchObject({
      section_id: 100,
      status: 'NOT_STARTED',
      draft_saved_at: null,
    });
    expect(result.items[0].summary).toMatchObject({ total: 2, not_started: 2 });
  });

  it('next_requirement is null when everything is approved or submitted', async () => {
    arrange(
      [row()],
      [
        progress(1, 100, 'APPROVED'),
        progress(1, 101, 'SUBMITTED', { submitted: daysAgo(1) }),
        progress(1, 102, 'APPROVED'),
      ],
    );
    const result = await service.list(1, {}, profile('super-admin'));
    expect(result.items[0].next_requirement).toBeNull();
  });

  // ---------------------------------------------------------------------------
  // Situation and waiting_since
  // ---------------------------------------------------------------------------

  describe('situation and waiting_since', () => {
    const first = async (
      r: ReturnType<typeof row>,
      p: ReturnType<typeof progress>[] = [],
      events: Parameters<typeof arrange>[2] = [],
    ) => {
      arrange([r], p, events);
      const result = await service.list(1, {}, profile('super-admin'));
      return result.items[0];
    };

    it.each(['CERTIFIED', 'WITHDRAWN', 'EXPIRED'])(
      '%s is cerrado, waiting since last activity',
      async (status) => {
        const item = await first(
          row({ status, active: status === 'CERTIFIED' }),
          [progress(1, 100, 'SUBMITTED', { submitted: daysAgo(3) })],
        );
        expect(item.situation).toBe('cerrado');
        expect(item.waiting_since).toBe(item.last_activity_at);
      },
    );

    it('final review waits since enrollment submitted_at', async () => {
      const item = await first(
        row({
          status: 'SUBMITTED_FOR_FINAL_REVIEW',
          submitted_at: daysAgo(6),
        }),
      );
      expect(item.situation).toBe('revision');
      expect(item.waiting_since).toBe(daysAgo(6).toISOString());
    });

    it('APPROVED waits since approved_at', async () => {
      const item = await first(
        row({ status: 'APPROVED', approved_at: daysAgo(2) }),
      );
      expect(item.situation).toBe('revision');
      expect(item.waiting_since).toBe(daysAgo(2).toISOString());
    });

    it('a submitted requirement waits since the OLDEST submitted_at', async () => {
      const item = await first(row(), [
        progress(1, 100, 'SUBMITTED', { submitted: daysAgo(3) }),
        progress(1, 101, 'SUBMITTED', { submitted: daysAgo(9) }),
      ]);
      expect(item.situation).toBe('revision');
      expect(item.waiting_since).toBe(daysAgo(9).toISOString());
    });

    it('revision wins over participante when both apply', async () => {
      const item = await first(row(), [
        progress(1, 100, 'SUBMITTED', { submitted: daysAgo(3) }),
        progress(1, 101, 'CHANGES_REQUESTED', { reviewed: daysAgo(5) }),
      ]);
      expect(item.situation).toBe('revision');
    });

    it('CHANGES_REQUESTED waits since the last returned closeout event', async () => {
      const item = await first(
        row({ status: 'CHANGES_REQUESTED' }),
        [],
        [
          {
            enrollment_id: 1,
            event_type: 'CLOSEOUT_CHANGES_REQUESTED',
            to_status: 'CHANGES_REQUESTED',
            _max: { created_at: daysAgo(8) },
          },
        ],
      );
      expect(item.situation).toBe('participante');
      expect(item.waiting_since).toBe(daysAgo(8).toISOString());
    });

    it('CHANGES_REQUESTED without an event falls back to modified_at', async () => {
      const item = await first(
        row({ status: 'CHANGES_REQUESTED', modified_at: daysAgo(12) }),
      );
      expect(item.waiting_since).toBe(daysAgo(12).toISOString());
    });

    it('READY_FOR_CLOSEOUT waits since the event to that status', async () => {
      const item = await first(
        row({ status: 'READY_FOR_CLOSEOUT' }),
        [],
        [
          {
            enrollment_id: 1,
            event_type: 'REQUIREMENT_APPROVED',
            to_status: 'READY_FOR_CLOSEOUT',
            _max: { created_at: daysAgo(7) },
          },
        ],
      );
      expect(item.situation).toBe('participante');
      expect(item.ready_at).toBe(daysAgo(7).toISOString());
      expect(item.waiting_since).toBe(daysAgo(7).toISOString());
    });

    it('READY_FOR_CLOSEOUT without an event uses modified_at for ready_at', async () => {
      const item = await first(
        row({ status: 'READY_FOR_CLOSEOUT', modified_at: daysAgo(15) }),
      );
      expect(item.ready_at).toBe(daysAgo(15).toISOString());
    });

    it('a requirement with changes waits since the oldest reviewed_at', async () => {
      const item = await first(row(), [
        progress(1, 100, 'CHANGES_REQUESTED', { reviewed: daysAgo(4) }),
        progress(1, 101, 'CHANGES_REQUESTED', { reviewed: daysAgo(11) }),
      ]);
      expect(item.situation).toBe('participante');
      expect(item.waiting_since).toBe(daysAgo(11).toISOString());
    });

    it('30 days or more without activity is parado', async () => {
      const item = await first(row({ enrollment_date: daysAgo(40) }), [
        progress(1, 100, 'DRAFT', { modified: daysAgo(31) }),
      ]);
      expect(item.situation).toBe('parado');
      expect(item.waiting_since).toBe(daysAgo(31).toISOString());
    });

    it('recent activity is avanzando', async () => {
      const item = await first(row(), [
        progress(1, 100, 'DRAFT', { modified: daysAgo(2) }),
      ]);
      expect(item.situation).toBe('avanzando');
    });

    it('last_activity_at is the max of events, progress dates and enrollment_date', async () => {
      const item = await first(
        row({ enrollment_date: daysAgo(100) }),
        [progress(1, 100, 'DRAFT', { modified: daysAgo(20) })],
        [
          {
            enrollment_id: 1,
            event_type: 'REQUIREMENT_SUBMITTED',
            to_status: 'SUBMITTED',
            _max: { created_at: daysAgo(10) },
          },
        ],
      );
      expect(item.last_activity_at).toBe(daysAgo(10).toISOString());
    });

    it('records withdrawn_at from the WITHDRAWN event', async () => {
      const item = await first(
        row({ status: 'WITHDRAWN', active: false }),
        [],
        [
          {
            enrollment_id: 1,
            event_type: 'WITHDRAWN',
            to_status: 'WITHDRAWN',
            _max: { created_at: daysAgo(5) },
          },
        ],
      );
      expect(item.withdrawn_at).toBe(daysAgo(5).toISOString());
    });
  });

  // ---------------------------------------------------------------------------
  // Rows per person, order, counts, filters, search
  // ---------------------------------------------------------------------------

  describe('rows, order, counts and filters', () => {
    const set = () => [
      row({
        enrollment_id: 1,
        user_id: 'rev-new',
        name: 'Zoe',
        status: 'SUBMITTED_FOR_FINAL_REVIEW',
        submitted_at: daysAgo(2),
      }),
      row({
        enrollment_id: 2,
        user_id: 'rev-old',
        name: 'Beto',
        status: 'SUBMITTED_FOR_FINAL_REVIEW',
        submitted_at: daysAgo(9),
      }),
      row({
        enrollment_id: 3,
        user_id: 'part',
        name: 'Carla',
        status: 'READY_FOR_CLOSEOUT',
        modified_at: daysAgo(3),
      }),
      row({
        enrollment_id: 4,
        user_id: 'stale',
        name: 'Dani',
        enrollment_date: daysAgo(50),
      }),
      row({
        enrollment_id: 5,
        user_id: 'moving',
        name: 'Eva',
        enrollment_date: daysAgo(2),
      }),
      row({
        enrollment_id: 6,
        user_id: 'cert-old',
        name: 'Fer',
        status: 'CERTIFIED',
        enrollment_date: daysAgo(300),
      }),
      row({
        enrollment_id: 7,
        user_id: 'cert-new',
        name: 'Gus',
        status: 'WITHDRAWN',
        active: false,
        enrollment_date: daysAgo(60),
      }),
    ];

    it('orders by situation, then longest wait first; closed by most recent activity', async () => {
      arrange(
        set(),
        [],
        [
          {
            enrollment_id: 6,
            event_type: 'CERTIFIED',
            to_status: 'CERTIFIED',
            _max: { created_at: daysAgo(120) },
          },
          {
            enrollment_id: 7,
            event_type: 'WITHDRAWN',
            to_status: 'WITHDRAWN',
            _max: { created_at: daysAgo(20) },
          },
        ],
      );

      const result = await service.list(1, {}, profile('super-admin'));

      expect(result.items.map((i) => i.user_id)).toEqual([
        'rev-old',
        'rev-new',
        'part',
        'stale',
        'moving',
        'cert-new',
        'cert-old',
      ]);
    });

    it('ties are broken by name', async () => {
      // Same enrollment_date => same last_activity_at.
      const sameDate = daysAgo(10);
      arrange([
        row({
          enrollment_id: 1,
          user_id: 'b',
          name: 'Beto',
          status: 'CERTIFIED',
          enrollment_date: sameDate,
        }),
        row({
          enrollment_id: 2,
          user_id: 'a',
          name: 'Ana',
          status: 'CERTIFIED',
          enrollment_date: sameDate,
        }),
      ]);
      const result = await service.list(1, {}, profile('super-admin'));
      expect(result.items.map((i) => i.user_id)).toEqual(['a', 'b']);
    });

    it('counts ignore the situation and status filters; items and total honour them', async () => {
      arrange(set());

      const result = await service.list(
        1,
        { situation: 'revision', status: 'SUBMITTED_FOR_FINAL_REVIEW' },
        profile('super-admin'),
      );

      expect(result.items.map((i) => i.user_id)).toEqual([
        'rev-old',
        'rev-new',
      ]);
      expect(result.total).toBe(2);
      expect(result.counts.total).toBe(7);
      expect(result.counts.by_situation).toEqual({
        revision: 2,
        participante: 1,
        parado: 1,
        avanzando: 1,
        cerrado: 2,
      });
      expect(result.counts.by_status).toMatchObject({
        SUBMITTED_FOR_FINAL_REVIEW: 2,
        READY_FOR_CLOSEOUT: 1,
        IN_PROGRESS: 2,
        CERTIFIED: 1,
        WITHDRAWN: 1,
        ENROLLED: 0,
        APPROVED: 0,
        CHANGES_REQUESTED: 0,
        EXPIRED: 0,
      });
    });

    it('filters by situation alone', async () => {
      arrange(set());
      const result = await service.list(
        1,
        { situation: 'cerrado' },
        profile('super-admin'),
      );
      expect(result.items.map((i) => i.user_id).sort()).toEqual([
        'cert-new',
        'cert-old',
      ]);
    });

    it('paginates the sorted list', async () => {
      arrange(set());
      const result = await service.list(
        1,
        { page: 2, limit: 3 },
        profile('super-admin'),
      );
      expect(result.total).toBe(7);
      expect(result.page).toBe(2);
      expect(result.limit).toBe(3);
      expect(result.items).toHaveLength(3);
      expect(result.items[0].user_id).toBe('stale');
    });

    it('keeps ONE row per person: the active enrollment beats an ended one', async () => {
      arrange([
        row({
          enrollment_id: 10,
          user_id: 'same',
          status: 'WITHDRAWN',
          active: false,
          enrollment_date: daysAgo(200),
        }),
        row({
          enrollment_id: 11,
          user_id: 'same',
          status: 'IN_PROGRESS',
          active: true,
          enrollment_date: daysAgo(10),
        }),
      ]);
      const result = await service.list(1, {}, profile('super-admin'));
      expect(result.items).toHaveLength(1);
      expect(result.items[0].enrollment_id).toBe(11);
    });

    it('without an active enrollment keeps the latest ended one', async () => {
      arrange([
        row({
          enrollment_id: 10,
          user_id: 'same',
          status: 'EXPIRED',
          active: false,
          enrollment_date: daysAgo(400),
        }),
        row({
          enrollment_id: 11,
          user_id: 'same',
          status: 'WITHDRAWN',
          active: false,
          enrollment_date: daysAgo(100),
        }),
      ]);
      const result = await service.list(1, {}, profile('super-admin'));
      expect(result.items).toHaveLength(1);
      expect(result.items[0]).toMatchObject({
        enrollment_id: 11,
        status: 'WITHDRAWN',
        situation: 'cerrado',
      });
    });

    it('only loads active enrollments or ended ones (withdrawn / expired)', async () => {
      arrange([row()]);
      await service.list(1, {}, profile('super-admin'));
      const where =
        mockPrisma.users_certifications.findMany.mock.calls[0][0].where;
      expect(where.certification_id).toBe(1);
      expect(where.OR).toEqual([
        { active: true },
        { status: { in: ['WITHDRAWN', 'EXPIRED'] } },
      ]);
    });

    it('loads aggregates once for the whole set (no per-row queries)', async () => {
      arrange(set());
      await service.list(1, {}, profile('super-admin'));
      expect(mockPrisma.users_certifications.findMany).toHaveBeenCalledTimes(1);
      expect(
        mockPrisma.certification_section_progress.findMany,
      ).toHaveBeenCalledTimes(1);
      expect(
        mockPrisma.certification_review_events.groupBy,
      ).toHaveBeenCalledTimes(1);
      expect(mockPrisma.certification_modules.findMany).toHaveBeenCalledTimes(
        1,
      );
    });
  });

  describe('search', () => {
    const people = () => [
      row({ enrollment_id: 1, user_id: 'u1', name: 'Ana' }),
      {
        ...row({ enrollment_id: 2, user_id: 'u2', name: 'José' }),
        users: {
          ...row().users,
          name: 'José',
          paternal_last_name: 'Muñoz',
          club_role_assignments: [
            {
              club_sections: {
                clubs: {
                  name: 'Estrella Polar',
                  local_field_id: 5,
                  local_fields: null,
                },
                club_types: { name: 'Aventureros' },
              },
            },
          ],
        },
      },
    ];

    it('matches by club name, ignoring case and accents', async () => {
      arrange(people());
      const result = await service.list(
        1,
        { search: 'ORION' },
        profile('super-admin'),
      );
      expect(result.items.map((i) => i.user_id)).toEqual(['u1']);
    });

    it('matches by section name', async () => {
      arrange(people());
      const result = await service.list(
        1,
        { search: 'aventur' },
        profile('super-admin'),
      );
      expect(result.items.map((i) => i.user_id)).toEqual(['u2']);
    });

    it('matches by name and surname without accents', async () => {
      arrange(people());
      const result = await service.list(
        1,
        { search: 'jose munoz' },
        profile('super-admin'),
      );
      expect(result.items.map((i) => i.user_id)).toEqual(['u2']);
    });

    it('every word must match (name + club across columns)', async () => {
      arrange(people());
      expect(
        (
          await service.list(
            1,
            { search: 'ana conquis' },
            profile('super-admin'),
          )
        ).items,
      ).toHaveLength(1);
      expect(
        (
          await service.list(
            1,
            { search: 'ana aventur' },
            profile('super-admin'),
          )
        ).items,
      ).toHaveLength(0);
    });

    it('counts follow the search (but not situation or status)', async () => {
      arrange(people());
      const result = await service.list(
        1,
        { search: 'ana', situation: 'cerrado' },
        profile('super-admin'),
      );
      expect(result.items).toEqual([]);
      expect(result.counts.total).toBe(1);
    });

    it('returns an empty list (with scope) when nobody matches', async () => {
      arrange(people());
      const result = await service.list(
        1,
        { search: 'nadie' },
        profile('director-lf', { local_field: 5 }),
      );
      expect(result.items).toEqual([]);
      expect(result.counts.total).toBe(0);
      expect(result.scope.type).toBe('LOCAL_FIELD');
    });

    it('displays only effective club roles of the actor territory', async () => {
      arrange([row()]);
      await service.list(1, {}, profile('director-lf', { local_field: 5 }));
      const select =
        mockPrisma.users_certifications.findMany.mock.calls[0][0].select.users
          .select;
      expect(select.club_role_assignments.where).toEqual({
        active: true,
        club_section_id: { not: null },
      });
    });
  });

  // ---------------------------------------------------------------------------
  // B2. requirement stats
  // ---------------------------------------------------------------------------

  describe('requirementStats', () => {
    it('counts requirements of active, non-closed enrollments in the published version', async () => {
      mockPrisma.certification_versions.findFirst.mockResolvedValue({
        certification_version_id: 3,
      });
      mockPrisma.certification_modules.findMany.mockResolvedValue(versionTree);
      mockPrisma.users_certifications.findMany.mockResolvedValue([
        { enrollment_id: 1 },
        { enrollment_id: 2 },
        { enrollment_id: 3 },
      ]);
      mockPrisma.certification_section_progress.groupBy.mockResolvedValue([
        { section_id: 100, status: 'APPROVED', _count: { _all: 1 } },
        { section_id: 100, status: 'SUBMITTED', _count: { _all: 1 } },
        { section_id: 101, status: 'CHANGES_REQUESTED', _count: { _all: 2 } },
        { section_id: 101, status: 'DRAFT', _count: { _all: 1 } },
      ]);
      // Enrollment 1 has both required sections of module 1 approved; 2 only one.
      mockPrisma.certification_section_progress.findMany.mockResolvedValue([
        { enrollment_id: 1, section_id: 100 },
        { enrollment_id: 1, section_id: 101 },
        { enrollment_id: 2, section_id: 100 },
      ]);

      const result = await service.requirementStats(
        1,
        {},
        profile('director-lf', { local_field: 5 }),
      );

      expect(result).toEqual({
        version_id: 3,
        enrollments: 3,
        sections: [
          {
            section_id: 100,
            module_id: 1,
            approved: 1,
            submitted: 1,
            changes_requested: 0,
            draft: 0,
            not_started: 1,
          },
          {
            section_id: 101,
            module_id: 1,
            approved: 0,
            submitted: 0,
            changes_requested: 2,
            draft: 1,
            not_started: 0,
          },
          {
            section_id: 102,
            module_id: 2,
            approved: 0,
            submitted: 0,
            changes_requested: 0,
            draft: 0,
            not_started: 3,
          },
        ],
        // Ordered by module sort_order; module 2 has no required section, so
        // every considered enrollment counts as complete.
        modules: [
          { module_id: 1, complete: 1 },
          { module_id: 2, complete: 3 },
        ],
      });
      const where =
        mockPrisma.users_certifications.findMany.mock.calls[0][0].where;
      expect(where).toMatchObject({
        certification_id: 1,
        certification_version_id: 3,
        active: true,
        status: { notIn: ['CERTIFIED', 'WITHDRAWN', 'EXPIRED'] },
        users: { OR: expect.any(Array) },
      });
    });

    it('is empty when there is no published version', async () => {
      mockPrisma.certification_versions.findFirst.mockResolvedValue(null);
      const result = await service.requirementStats(
        1,
        {},
        profile('super-admin'),
      );
      expect(result).toEqual({
        version_id: null,
        enrollments: 0,
        sections: [],
        modules: [],
      });
    });

    it('is empty (no error) for an actor without territory', async () => {
      mockPrisma.certification_versions.findFirst.mockResolvedValue({
        certification_version_id: 3,
      });
      mockPrisma.certification_modules.findMany.mockResolvedValue(versionTree);
      const result = await service.requirementStats(1, {}, profile('admin'));
      expect(result.enrollments).toBe(0);
      expect(mockPrisma.users_certifications.findMany).not.toHaveBeenCalled();
    });

    it('rejects a local_field_id outside the scope with 403', async () => {
      await expect(
        service.requirementStats(
          1,
          { local_field_id: 99 },
          profile('director-lf', { local_field: 5 }),
        ),
      ).rejects.toMatchObject({ code: ErrorCode.GUARD_PERMISSION_DENIED });
    });
  });
});
