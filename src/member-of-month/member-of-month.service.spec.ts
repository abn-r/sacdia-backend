import { MemberOfMonthService } from './member-of-month.service';
import { ErrorCode } from '../common/errors/error-codes';
import { operatingTables } from '../reports/operating-sections.testing';
import { photoStorageStub } from '../common/testing/member-photo-storage.testing';

describe('MemberOfMonthService listForAdmin authorization', () => {
  const mockPrisma = {
    member_of_month: {
      count: jest.fn(),
      findMany: jest.fn(),
    },
  };

  const mockAuthorizationContext = {
    resolveUserAuthorization: jest.fn(),
  };

  const mockCoordinationService = {
    getEffectiveCoordinatorSectionIds: jest.fn(),
  };

  let service: MemberOfMonthService;

  const resolvedAuth = ({
    roles,
    localFieldId,
    unionId,
  }: {
    roles: string[];
    localFieldId?: number;
    unionId?: number;
  }) => ({
    authorization: {
      grants: {
        global_roles: roles.map((role_name) => ({
          role_name,
          permissions: ['mom:supervise'],
          scope: {},
        })),
        club_assignments: [],
      },
      active_assignment: { assignment_id: null },
      effective: {
        scope: {
          global: {
            ...(localFieldId === undefined
              ? {}
              : { local_field: { id: localFieldId, name: 'Campo Local' } }),
            ...(unionId === undefined
              ? {}
              : { union: { id: unionId, name: 'Union' } }),
          },
        },
      },
    },
  });

  beforeEach(() => {
    jest.clearAllMocks();
    service = new MemberOfMonthService(
      mockPrisma as any,
      {} as any,
      {} as any,
      mockAuthorizationContext as any,
      {} as any,
      mockCoordinationService as any,
      photoStorageStub() as never,
    );
    mockPrisma.member_of_month.count.mockResolvedValue(0);
    mockPrisma.member_of_month.findMany.mockResolvedValue([]);
  });

  it('rejects coordinator without assigned club sections', async () => {
    mockAuthorizationContext.resolveUserAuthorization.mockResolvedValue(
      resolvedAuth({ roles: ['coordinator'], localFieldId: 7 }),
    );
    mockCoordinationService.getEffectiveCoordinatorSectionIds.mockResolvedValue(
      [],
    );

    await expect(
      service.listForAdmin('coordinator-without-scope', { localFieldId: 99 }),
    ).rejects.toMatchObject({ code: ErrorCode.ADMIN_USER_SCOPE_MISSING });

    expect(mockPrisma.member_of_month.count).not.toHaveBeenCalled();
    expect(mockPrisma.member_of_month.findMany).not.toHaveBeenCalled();
  });

  it('scopes coordinator list to assigned sections and ignores local_field_id', async () => {
    mockAuthorizationContext.resolveUserAuthorization.mockResolvedValue(
      resolvedAuth({ roles: ['coordinator'], localFieldId: 7 }),
    );
    mockCoordinationService.getEffectiveCoordinatorSectionIds.mockResolvedValue(
      [20, 21],
    );

    await service.listForAdmin('coordinator-with-scope', { localFieldId: 99 });

    expect(
      mockCoordinationService.getEffectiveCoordinatorSectionIds,
    ).toHaveBeenCalledWith('coordinator-with-scope');
    expect(mockPrisma.member_of_month.count).toHaveBeenCalledWith({
      where: {
        club_section: {
          club_section_id: { in: [20, 21] },
          clubs: {},
        },
      },
    });
  });

  it('returns empty when coordinator filters a section outside assignments', async () => {
    mockAuthorizationContext.resolveUserAuthorization.mockResolvedValue(
      resolvedAuth({ roles: ['zone-coordinator'] }),
    );
    mockCoordinationService.getEffectiveCoordinatorSectionIds.mockResolvedValue(
      [20, 21],
    );

    await expect(
      service.listForAdmin('zone-coordinator-1', { sectionId: 99 }),
    ).resolves.toEqual({ total: 0, page: 1, limit: 20, items: [] });

    expect(mockPrisma.member_of_month.count).not.toHaveBeenCalled();
  });

  it('narrows coordinator list to an assigned section_id', async () => {
    mockAuthorizationContext.resolveUserAuthorization.mockResolvedValue(
      resolvedAuth({ roles: ['general-coordinator'] }),
    );
    mockCoordinationService.getEffectiveCoordinatorSectionIds.mockResolvedValue(
      [20, 21],
    );

    await service.listForAdmin('general-coordinator-1', { sectionId: 21 });

    expect(mockPrisma.member_of_month.count).toHaveBeenCalledWith({
      where: {
        club_section: {
          club_section_id: { in: [21] },
          clubs: {},
        },
      },
    });
  });

  it('allows super-admin to request an arbitrary local_field_id filter', async () => {
    mockAuthorizationContext.resolveUserAuthorization.mockResolvedValue(
      resolvedAuth({ roles: ['super-admin'] }),
    );

    await service.listForAdmin('super-admin-user', { localFieldId: 99 });

    expect(
      mockCoordinationService.getEffectiveCoordinatorSectionIds,
    ).not.toHaveBeenCalled();
    expect(mockPrisma.member_of_month.count).toHaveBeenCalledWith({
      where: {
        club_section: {
          clubs: { local_field_id: 99 },
        },
      },
    });
  });

  it('limits an admin to the clubs of its anchor union', async () => {
    mockAuthorizationContext.resolveUserAuthorization.mockResolvedValue(
      resolvedAuth({ roles: ['admin'], unionId: 5 }),
    );

    await service.listForAdmin('admin-user', { localFieldId: 99 });

    expect(mockPrisma.member_of_month.count).toHaveBeenCalledWith({
      where: {
        club_section: {
          clubs: {
            local_field_id: 99,
            AND: [{ local_fields: { union_id: 5 } }],
          },
        },
      },
    });
  });

  it('gives an assistant-admin without territory no reach', async () => {
    mockAuthorizationContext.resolveUserAuthorization.mockResolvedValue(
      resolvedAuth({ roles: ['assistant-admin'] }),
    );

    await expect(
      service.listForAdmin('assistant-admin-user', {}),
    ).rejects.toMatchObject({ code: ErrorCode.ADMIN_USER_SCOPE_MISSING });
    expect(mockPrisma.member_of_month.count).not.toHaveBeenCalled();
  });

  it('keeps a local field director inside their field: another field only narrows to nothing', async () => {
    mockAuthorizationContext.resolveUserAuthorization.mockResolvedValue(
      resolvedAuth({ roles: ['director-lf'], localFieldId: 7 }),
    );

    await service.listForAdmin('director-lf-user', { localFieldId: 99 });

    expect(
      mockCoordinationService.getEffectiveCoordinatorSectionIds,
    ).not.toHaveBeenCalled();
    expect(mockPrisma.member_of_month.count).toHaveBeenCalledWith({
      where: {
        club_section: {
          clubs: { local_field_id: 99, AND: [{ local_field_id: 7 }] },
        },
      },
    });
  });

  it('scopes a union director with no home field to their union', async () => {
    mockAuthorizationContext.resolveUserAuthorization.mockResolvedValue(
      resolvedAuth({ roles: ['director-union'], unionId: 5 }),
    );

    await service.listForAdmin('director-union-user', {});

    expect(mockPrisma.member_of_month.count).toHaveBeenCalledWith({
      where: {
        club_section: {
          clubs: { AND: [{ local_fields: { union_id: 5 } }] },
        },
      },
    });
  });

  it('gives a union director without a union no reach', async () => {
    mockAuthorizationContext.resolveUserAuthorization.mockResolvedValue(
      resolvedAuth({ roles: ['director-union'] }),
    );

    await expect(
      service.listForAdmin('director-union-user', {}),
    ).rejects.toMatchObject({ code: ErrorCode.ADMIN_USER_SCOPE_MISSING });
    expect(mockPrisma.member_of_month.count).not.toHaveBeenCalled();
  });
});

describe('MemberOfMonthService notifications (club data recipients)', () => {
  const PENDING_TEEN = 'pending-teen';
  const ACTIVE_MEMBER = 'active-member';
  const DIRECTOR = 'director-1';

  const mockPrisma = {
    club_sections: {
      findUnique: jest.fn().mockResolvedValue({
        clubs: { club_id: 3, name: 'Club Sur' },
        club_types: { name: 'Conquistadores' },
      }),
    },
    club_role_assignments: {
      findMany: jest.fn().mockResolvedValue([{ user_id: DIRECTOR }]),
    },
    users: { findMany: jest.fn().mockResolvedValue([]) },
    member_of_month: { updateMany: jest.fn().mockResolvedValue({}) },
  };
  const mockNotifications = {
    notifySafe: jest.fn().mockResolvedValue(undefined),
  };
  const mockClubDataRecipients = {
    // Denies the pending teen only.
    filterClubDataRecipients: jest.fn((ids: string[]) =>
      Promise.resolve([...new Set(ids)].filter((id) => id !== PENDING_TEEN)),
    ),
  };

  const build = () =>
    new MemberOfMonthService(
      mockPrisma as any,
      mockNotifications as any,
      mockClubDataRecipients as any,
      {} as any,
      {} as any,
      {} as any,
      photoStorageStub() as never,
    );

  beforeEach(() => jest.clearAllMocks());

  it('congratulates an active member but not a pending teen, and does not mark the teen as notified', async () => {
    const winners = [
      { user_id: PENDING_TEEN, total_points: 10 },
      { user_id: ACTIVE_MEMBER, total_points: 10 },
    ];

    await (build() as any).sendMemberOfMonthNotifications(5, winners, 3, 2026);

    const notified = mockNotifications.notifySafe.mock.calls.map((c) => c[0]);
    expect(notified).toContain(ACTIVE_MEMBER);
    expect(notified).not.toContain(PENDING_TEEN);
    expect(mockPrisma.member_of_month.updateMany).toHaveBeenCalledTimes(1);
    expect(mockPrisma.member_of_month.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ user_id: ACTIVE_MEMBER }),
      }),
    );
  });

  it('filters the director recipients through the same gate', async () => {
    mockPrisma.club_role_assignments.findMany.mockResolvedValueOnce([
      { user_id: DIRECTOR },
      { user_id: PENDING_TEEN },
    ]);

    await (build() as any).sendMemberOfMonthNotifications(
      5,
      [{ user_id: ACTIVE_MEMBER, total_points: 10 }],
      3,
      2026,
    );

    const notified = mockNotifications.notifySafe.mock.calls.map((c) => c[0]);
    expect(notified).toContain(DIRECTOR);
    expect(notified).not.toContain(PENDING_TEEN);
  });
});

describe('MemberOfMonthService runEvaluation re-run', () => {
  const sendSpy = jest.fn();
  const tx = {
    member_of_month: {
      findMany: jest.fn(),
      deleteMany: jest.fn(),
      createMany: jest.fn(),
    },
    member_of_month_evaluations: { upsert: jest.fn() },
  };
  const mockPrisma = {
    $queryRaw: jest.fn(),
    $transaction: jest.fn((fn: (t: typeof tx) => unknown) => fn(tx)),
    member_of_month: { deleteMany: jest.fn() },
  };
  const mockAchievements = {
    emitEvent: jest.fn().mockResolvedValue(undefined),
  };

  const build = () => {
    const service = new MemberOfMonthService(
      mockPrisma as any,
      {} as any,
      {} as any,
      {} as any,
      mockAchievements as any,
      {} as any,
      photoStorageStub() as never,
    );
    (service as any).sendMemberOfMonthNotifications = sendSpy;
    return service;
  };

  beforeEach(() => {
    jest.clearAllMocks();
    sendSpy.mockResolvedValue(undefined);
    mockPrisma.$queryRaw.mockResolvedValue([
      { user_id: 'u1', total_points: 10 },
      { user_id: 'u2', total_points: 10 },
    ]);
  });

  it('notifies every winner the first time', async () => {
    tx.member_of_month.findMany.mockResolvedValue([]);

    await build().runEvaluation(5, 3, 2026);

    expect(tx.member_of_month.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({ user_id: 'u1', notified: false }),
        expect.objectContaining({ user_id: 'u2', notified: false }),
      ],
    });
    expect(sendSpy).toHaveBeenCalledTimes(1);
    expect(sendSpy.mock.calls[0][4]).toEqual(new Set());
  });

  it('keeps notified=true and sends nothing when a re-run elects the same winners', async () => {
    tx.member_of_month.findMany.mockResolvedValue([
      { user_id: 'u1' },
      { user_id: 'u2' },
    ]);

    await build().runEvaluation(5, 3, 2026);

    expect(tx.member_of_month.findMany).toHaveBeenCalledWith({
      where: { club_section_id: 5, month: 3, year: 2026, notified: true },
      select: { user_id: true },
    });
    expect(tx.member_of_month.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({ user_id: 'u1', notified: true }),
        expect.objectContaining({ user_id: 'u2', notified: true }),
      ],
    });
    expect(sendSpy).not.toHaveBeenCalled();
  });

  it('only notifies the winner who was not already notified', async () => {
    tx.member_of_month.findMany.mockResolvedValue([{ user_id: 'u1' }]);

    await build().runEvaluation(5, 3, 2026);

    expect(tx.member_of_month.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({ user_id: 'u1', notified: true }),
        expect.objectContaining({ user_id: 'u2', notified: false }),
      ],
    });
    expect(sendSpy).toHaveBeenCalledTimes(1);
    expect(sendSpy.mock.calls[0][4]).toEqual(new Set(['u1']));
  });

  it('records the evaluation (auto by default) with the winners count and top points', async () => {
    tx.member_of_month.findMany.mockResolvedValue([]);

    await build().runEvaluation(5, 3, 2026);

    expect(tx.member_of_month_evaluations.upsert).toHaveBeenCalledWith({
      where: {
        club_section_id_year_month: {
          club_section_id: 5,
          year: 2026,
          month: 3,
        },
      },
      create: expect.objectContaining({
        club_section_id: 5,
        year: 2026,
        month: 3,
        source: 'auto',
        evaluated_by: null,
        winners_count: 2,
        top_points: 10,
      }),
      update: expect.objectContaining({ source: 'auto', winners_count: 2 }),
    });
  });

  it('records a manual evaluation with the person who asked for it', async () => {
    tx.member_of_month.findMany.mockResolvedValue([]);

    await build().runEvaluation(5, 3, 2026, {
      source: 'manual',
      evaluatedBy: 'director-1',
    });

    expect(tx.member_of_month_evaluations.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        update: expect.objectContaining({
          source: 'manual',
          evaluated_by: 'director-1',
        }),
      }),
    );
  });

  it('records an evaluation with no winners (none) and clears old winners', async () => {
    mockPrisma.$queryRaw.mockResolvedValue([]);

    const result = await build().runEvaluation(5, 3, 2026, {
      source: 'year_end',
    });

    expect(result.winners).toEqual([]);
    expect(tx.member_of_month.deleteMany).toHaveBeenCalledWith({
      where: { club_section_id: 5, month: 3, year: 2026 },
    });
    expect(tx.member_of_month_evaluations.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          source: 'year_end',
          winners_count: 0,
          top_points: null,
        }),
      }),
    );
    expect(sendSpy).not.toHaveBeenCalled();
  });
});

describe('MemberOfMonthService runEvaluation achievement events', () => {
  const tx = {
    member_of_month: {
      findMany: jest.fn().mockResolvedValue([]),
      deleteMany: jest.fn(),
      createMany: jest.fn(),
    },
    member_of_month_evaluations: { upsert: jest.fn() },
  };
  const mockPrisma = {
    $queryRaw: jest.fn(),
    $transaction: jest.fn((fn: (t: typeof tx) => unknown) => fn(tx)),
    member_of_month: { deleteMany: jest.fn() },
  };
  // Mirrors the durable-event contract of AchievementsService.emitEvent:
  // one event_log row (and one queue job) per idempotency key.
  const eventLog = new Map<string, number>();
  const mockAchievements = {
    emitEvent: jest.fn(async (dto: { idempotencyKey?: string }) => {
      const key = dto.idempotencyKey ?? `anon-${eventLog.size}`;
      if (!eventLog.has(key)) eventLog.set(key, eventLog.size + 1);
      return { eventLogId: eventLog.get(key), queued: true };
    }),
  };

  const build = () => {
    const service = new MemberOfMonthService(
      mockPrisma as any,
      {} as any,
      {} as any,
      {} as any,
      mockAchievements as any,
      {} as any,
      photoStorageStub() as never,
    );
    (service as any).sendMemberOfMonthNotifications = jest
      .fn()
      .mockResolvedValue(undefined);
    return service;
  };

  const keysEmitted = () =>
    mockAchievements.emitEvent.mock.calls.map((c) => c[0].idempotencyKey);

  beforeEach(() => {
    jest.clearAllMocks();
    eventLog.clear();
  });

  it('emits one keyed event per winner on the first run', async () => {
    mockPrisma.$queryRaw.mockResolvedValue([
      { user_id: 'u1', total_points: 10 },
      { user_id: 'u2', total_points: 10 },
    ]);

    await build().runEvaluation(5, 3, 2026);

    expect(keysEmitted()).toEqual([
      'member-of-month:5:2026-3:u1',
      'member-of-month:5:2026-3:u2',
    ]);
    expect(eventLog.size).toBe(2);
  });

  it('a re-run with the same winners creates no new event log rows', async () => {
    mockPrisma.$queryRaw.mockResolvedValue([
      { user_id: 'u1', total_points: 10 },
      { user_id: 'u2', total_points: 10 },
    ]);
    const service = build();

    await service.runEvaluation(5, 3, 2026);
    await service.runEvaluation(5, 3, 2026);

    expect(mockAchievements.emitEvent).toHaveBeenCalledTimes(4);
    expect(new Set(keysEmitted()).size).toBe(2);
    expect(eventLog.size).toBe(2);
  });

  it('a re-run with a changed winner only adds an event for the new one', async () => {
    const service = build();
    mockPrisma.$queryRaw.mockResolvedValueOnce([
      { user_id: 'u1', total_points: 10 },
    ]);
    await service.runEvaluation(5, 3, 2026);

    mockPrisma.$queryRaw.mockResolvedValueOnce([
      { user_id: 'u2', total_points: 12 },
    ]);
    await service.runEvaluation(5, 3, 2026);

    expect([...eventLog.keys()]).toEqual([
      'member-of-month:5:2026-3:u1',
      'member-of-month:5:2026-3:u2',
    ]);
  });

  it('the same user winning another month gets a new event', async () => {
    mockPrisma.$queryRaw.mockResolvedValue([
      { user_id: 'u1', total_points: 10 },
    ]);
    const service = build();

    await service.runEvaluation(5, 3, 2026);
    await service.runEvaluation(5, 4, 2026);

    expect(eventLog.size).toBe(2);
  });
});

describe('MemberOfMonthService notifications skip already-notified winners', () => {
  const mockPrisma = {
    club_sections: {
      findUnique: jest.fn().mockResolvedValue({
        clubs: { club_id: 3, name: 'Club Sur' },
        club_types: { name: 'Conquistadores' },
      }),
    },
    club_role_assignments: { findMany: jest.fn().mockResolvedValue([]) },
    users: { findMany: jest.fn().mockResolvedValue([]) },
    member_of_month: { updateMany: jest.fn().mockResolvedValue({}) },
  };
  const mockNotifications = {
    notifySafe: jest.fn().mockResolvedValue(undefined),
  };
  const mockClubDataRecipients = {
    filterClubDataRecipients: jest.fn((ids: string[]) => Promise.resolve(ids)),
  };

  it('does not congratulate (nor re-mark) a winner already notified', async () => {
    jest.clearAllMocks();
    const service = new MemberOfMonthService(
      mockPrisma as any,
      mockNotifications as any,
      mockClubDataRecipients as any,
      {} as any,
      {} as any,
      {} as any,
      photoStorageStub() as never,
    );

    await (service as any).sendMemberOfMonthNotifications(
      5,
      [
        { user_id: 'old', total_points: 10 },
        { user_id: 'new', total_points: 10 },
      ],
      3,
      2026,
      new Set(['old']),
    );

    const notified = mockNotifications.notifySafe.mock.calls.map((c) => c[0]);
    expect(notified).toContain('new');
    expect(notified).not.toContain('old');
    expect(mockPrisma.member_of_month.updateMany).toHaveBeenCalledTimes(1);
  });
});

describe('MemberOfMonthService candidate query', () => {
  it('includes captain/secretary and excludes counselors', async () => {
    const $queryRaw = jest.fn().mockResolvedValue([]);
    const tx = {
      member_of_month: { deleteMany: jest.fn() },
      member_of_month_evaluations: { upsert: jest.fn() },
    };
    const prisma = {
      $queryRaw,
      $transaction: jest.fn((fn: (t: typeof tx) => unknown) => fn(tx)),
    };
    const service = new MemberOfMonthService(
      prisma as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      photoStorageStub() as never,
    );

    await service.runEvaluation(10, 5, 2026);

    const sql = ($queryRaw.mock.calls[0][0] as string[]).join('?');
    expect(sql).toContain('captain_id');
    expect(sql).toContain('secretary_id');
    expect(sql).toContain('IS DISTINCT FROM u.advisor_id');
    expect(sql).toContain('IS DISTINCT FROM u.substitute_advisor_id');
  });
});

describe('MemberOfMonthService evaluateMemberOfMonth universe', () => {
  const YEAR_2026 = {
    year_id: 37,
    start_date: new Date('2026-01-01T00:00:00Z'),
    end_date: new Date('2026-12-31T00:00:00Z'),
  };

  const build = (
    data: Parameters<typeof operatingTables>[0],
  ): { service: MemberOfMonthService; runSpy: jest.Mock } => {
    const tables = operatingTables(data);
    const prisma = {
      club_sections: {
        findUnique: jest.fn().mockResolvedValue({ main_club_id: 9 }),
      },
      club_role_assignments: {
        findFirst: jest.fn().mockResolvedValue({ assignment_id: 'a-1' }),
      },
      ecclesiastical_years: {
        findMany: jest.fn().mockResolvedValue([YEAR_2026]),
      },
      club_enrollments: tables.club_enrollments,
      monthly_reports: tables.monthly_reports,
    };
    const service = new MemberOfMonthService(
      prisma as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      photoStorageStub() as never,
    );
    const runSpy = jest.fn().mockResolvedValue({ winners: [] });
    (service as any).runEvaluation = runSpy;
    return { service, runSpy };
  };

  it('evaluates a section that operates the month (owing enrollment)', async () => {
    const { service, runSpy } = build({
      enrollments: [
        { club_section_id: 5, ecclesiastical_year_id: 37, status: 'active' },
      ],
    });

    await service.evaluateMemberOfMonth(9, 5, 3, 2026, 'director-1');

    expect(runSpy).toHaveBeenCalledWith(5, 3, 2026, {
      source: 'manual',
      evaluatedBy: 'director-1',
    });
  });

  it('evaluates a section with a monthly report of the month whatever its enrollment status', async () => {
    const { service, runSpy } = build({
      enrollments: [
        { club_section_id: 5, ecclesiastical_year_id: 37, status: 'pending' },
      ],
      reports: [{ club_section_id: 5, year: 2026, month: 3 }],
    });

    await service.evaluateMemberOfMonth(9, 5, 3, 2026, 'director-1');

    expect(runSpy).toHaveBeenCalled();
  });

  it('rejects a section that does not operate the month and writes nothing', async () => {
    const { service, runSpy } = build({
      enrollments: [
        { club_section_id: 5, ecclesiastical_year_id: 37, status: 'pending' },
      ],
    });

    await expect(
      service.evaluateMemberOfMonth(9, 5, 3, 2026, 'director-1'),
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'MOM_SECTION_NOT_OPERATING',
      }),
    });
    expect(runSpy).not.toHaveBeenCalled();
  });
});

describe('MemberOfMonthService section directors', () => {
  const ROLES = ['director', 'deputy-director'];

  it('lets the director or deputy director trigger the manual evaluation', async () => {
    const findFirst = jest.fn().mockResolvedValue({ assignment_id: 'a-1' });
    const service = new MemberOfMonthService(
      { club_role_assignments: { findFirst } } as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      photoStorageStub() as never,
    );

    await (service as any).assertIsDirector('deputy-1', 5);

    expect(findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          user_id: 'deputy-1',
          club_section_id: 5,
          roles: { role_name: { in: ROLES } },
        }),
      }),
    );
  });

  it('rejects anyone without a director or deputy director assignment', async () => {
    const service = new MemberOfMonthService(
      {
        club_role_assignments: { findFirst: jest.fn().mockResolvedValue(null) },
      } as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      photoStorageStub() as never,
    );

    await expect(
      (service as any).assertIsDirector('secretary-1', 5),
    ).rejects.toMatchObject({ code: ErrorCode.MOM_FORBIDDEN });
  });

  it('tells the director and the deputy director about the winners', async () => {
    const findMany = jest.fn().mockResolvedValue([]);
    const service = new MemberOfMonthService(
      {
        club_sections: {
          findUnique: jest.fn().mockResolvedValue({
            clubs: { club_id: 3, name: 'Club Sur' },
            club_types: { name: 'Conquistadores' },
          }),
        },
        club_role_assignments: { findMany },
        users: { findMany: jest.fn().mockResolvedValue([]) },
        member_of_month: { updateMany: jest.fn().mockResolvedValue({}) },
      } as any,
      { notifySafe: jest.fn().mockResolvedValue(undefined) } as any,
      {
        filterClubDataRecipients: jest.fn((ids: string[]) =>
          Promise.resolve(ids),
        ),
      } as any,
      {} as any,
      {} as any,
      {} as any,
      photoStorageStub() as never,
    );

    await (service as any).sendMemberOfMonthNotifications(
      5,
      [{ user_id: 'u1', total_points: 10 }],
      3,
      2026,
    );

    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          club_section_id: 5,
          roles: { role_name: { in: ROLES } },
        }),
      }),
    );
  });
});

describe('MemberOfMonthService member photos', () => {
  const entry = {
    user_id: 'u1',
    month: 11,
    year: 2026,
    total_points: 10,
    users: { name: 'Ana', paternal_last_name: 'Lopez', user_image: 'u1.jpg' },
    club_section: { club_types: null, clubs: null },
  };
  const prisma = {
    club_sections: {
      findUnique: jest
        .fn()
        .mockResolvedValue({ club_section_id: 21, main_club_id: 9 }),
    },
    member_of_month: {
      findMany: jest.fn().mockResolvedValue([entry]),
      count: jest.fn().mockResolvedValue(1),
    },
    $queryRaw: jest
      .fn()
      .mockResolvedValueOnce([{ year: 2026, month: 11 }])
      .mockResolvedValueOnce([{ count: 1n }]),
  };
  const authorizationContext = {
    resolveUserAuthorization: jest.fn().mockResolvedValue({
      authorization: {
        grants: { global_roles: [{ role_name: 'super-admin' }] },
      },
    }),
  };
  const service = new MemberOfMonthService(
    prisma as any,
    {} as any,
    {} as any,
    authorizationContext as any,
    {} as any,
    {} as any,
    photoStorageStub() as never,
  );

  it('signs the winners of the current month', async () => {
    const result = await service.getCurrentMemberOfMonth(9, 21);

    expect(result.members?.[0].photo_url).toBe('signed:u1.jpg');
  });

  it('signs the winners of the history', async () => {
    const result = await service.getMemberOfMonthHistory(9, 21);

    expect(result.data[0].members[0].photo_url).toBe('signed:u1.jpg');
  });

  it('signs the photos of the admin list', async () => {
    const result = await service.listForAdmin('admin-1', {});

    expect(result.items[0].user_image).toBe('signed:u1.jpg');
  });
});
