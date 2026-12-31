import {
  INSURANCE_DEADLINE_SECTION_ROLES,
  INSURANCE_DEADLINE_SUMMARY_SOURCE,
  InsuranceDeadlineReminderService,
  buildLocalFieldSummaryBody,
  buildSectionReminderBody,
  insuranceDeadlineMoment,
  insuranceDeadlineReminderSource,
  resolveCycleTimeZone,
} from './insurance-deadline-reminder.service';
import { BackgroundJobName } from '../background-jobs/background-jobs.types';
import { getCategoryForSource } from '../notifications/notification-source-map.constants';

const DEADLINE = new Date('2027-03-31T00:00:00.000Z');
const MX = 'America/Mexico_City';
// 10:00 in Mexico City (UTC-6, no DST) on each moment's date.
const AT = {
  d30: new Date('2027-03-01T16:00:00.000Z'),
  d7: new Date('2027-03-24T16:00:00.000Z'),
  d0: new Date('2027-03-31T16:00:00.000Z'),
  after: new Date('2027-04-01T16:00:00.000Z'),
};
const YEAR = {
  year_id: 9,
  start_date: new Date('2027-01-01T00:00:00.000Z'),
  end_date: new Date('2027-12-31T00:00:00.000Z'),
};

describe('InsuranceDeadlineReminderService', () => {
  const mockPrisma = {
    insurance_cycle_configs: { findMany: jest.fn() },
    club_sections: { findMany: jest.fn() },
    notification_logs: { findMany: jest.fn() },
    users_roles: { findMany: jest.fn() },
  };
  const mockNotifications = {
    sendToSectionRole: jest.fn(),
    notifySafe: jest.fn(),
  };
  const mockCoverage = {
    getCurrentYear: jest.fn(),
    classifySections: jest.fn(),
    getFreeCoveragesForSections: jest.fn(),
  };
  const mockLock = { tryAcquire: jest.fn(), release: jest.fn() };
  const mockCronLogger = { track: jest.fn(), trackSkipped: jest.fn() };
  const mockQueue = { add: jest.fn() };

  const cycle = (
    id: number,
    overrides: Partial<{
      local_field_id: number;
      club_type_id: number;
      purchase_deadline: Date;
      timezone: string;
    }> = {},
  ) => ({
    insurance_cycle_config_id: id,
    local_field_id: 1,
    club_type_id: 2,
    purchase_deadline: DEADLINE,
    timezone: MX,
    ...overrides,
  });

  const section = (id: number, club: string, type: string, clubId = id) => ({
    club_section_id: id,
    main_club_id: clubId,
    clubs: { name: club },
    club_types: { name: type },
  });

  /** Statuses per section: `uninsured` people plus `inProcess` with live orders. */
  let statuses: Map<number, { uninsured: number; inProcess?: number }>;
  let freeBySection: Map<number, number>;

  const build = (queue: unknown = null) =>
    new InsuranceDeadlineReminderService(
      mockPrisma as any,
      mockNotifications as any,
      mockCoverage as any,
      mockLock as any,
      mockCronLogger as any,
      queue as any,
    );

  const sentSections = () =>
    mockNotifications.sendToSectionRole.mock.calls.map((c) => c[0]);

  beforeEach(() => {
    jest.resetAllMocks();
    statuses = new Map();
    freeBySection = new Map();
    mockCronLogger.track.mockImplementation(
      async (_key: string, fn: () => Promise<unknown>) => fn(),
    );
    mockLock.tryAcquire.mockResolvedValue(true);
    mockCoverage.getCurrentYear.mockResolvedValue(YEAR);
    mockCoverage.classifySections.mockImplementation(
      async (_db: unknown, ids: number[]) =>
        new Map(
          ids.map((id) => {
            const s = statuses.get(id) ?? { uninsured: 0 };
            return [
              id,
              [
                ...Array.from({ length: s.uninsured }, () => ({
                  status: 'uninsured',
                })),
                ...Array.from({ length: s.inProcess ?? 0 }, (_, i) => ({
                  status: ['in_order', 'in_review', 'proof_rejected'][i % 3],
                })),
                { status: 'covered' },
              ],
            ];
          }),
        ),
    );
    mockCoverage.getFreeCoveragesForSections.mockImplementation(
      async (_db: unknown, _year: unknown, sectionClubs: Map<number, number>) =>
        [...sectionClubs.keys()].flatMap((id) =>
          Array.from({ length: freeBySection.get(id) ?? 0 }, () => ({
            club_section_id: id,
          })),
        ),
    );
    mockPrisma.notification_logs.findMany.mockResolvedValue([]);
    mockPrisma.users_roles.findMany.mockResolvedValue([]);
    mockNotifications.sendToSectionRole.mockResolvedValue(undefined);
    mockNotifications.notifySafe.mockResolvedValue(undefined);
  });

  describe('insuranceDeadlineMoment', () => {
    it.each([
      ['d30', AT.d30],
      ['d7', AT.d7],
      ['d0', AT.d0],
      ['after', AT.after],
    ])('detects %s at 10:00 Mexico City', (moment, at) => {
      expect(insuranceDeadlineMoment(at, DEADLINE, MX)).toBe(moment);
    });

    it('returns null outside 10:00 local or on any other date', () => {
      expect(
        insuranceDeadlineMoment(new Date('2027-03-24T17:00:00Z'), DEADLINE, MX),
      ).toBeNull();
      expect(
        insuranceDeadlineMoment(new Date('2027-03-24T15:00:00Z'), DEADLINE, MX),
      ).toBeNull();
      expect(
        insuranceDeadlineMoment(new Date('2027-03-25T16:00:00Z'), DEADLINE, MX),
      ).toBeNull();
      expect(
        insuranceDeadlineMoment(new Date('2027-04-02T16:00:00Z'), DEADLINE, MX),
      ).toBeNull();
    });

    it("uses the cycle's time zone (DST and a local date ahead of UTC)", () => {
      // Tijuana is on PDT (UTC-7) on 24 March: 10:00 local is 17:00 UTC.
      expect(
        insuranceDeadlineMoment(
          new Date('2027-03-24T17:00:00Z'),
          DEADLINE,
          'America/Tijuana',
        ),
      ).toBe('d7');
      expect(
        insuranceDeadlineMoment(AT.d7, DEADLINE, 'America/Tijuana'),
      ).toBeNull();
      // Auckland (UTC+13): 10:00 on 24 March is still 23 March in UTC.
      expect(
        insuranceDeadlineMoment(
          new Date('2027-03-23T21:00:00Z'),
          DEADLINE,
          'Pacific/Auckland',
        ),
      ).toBe('d7');
    });

    it('falls back to Mexico City for a missing or invalid time zone', () => {
      expect(resolveCycleTimeZone(null)).toBe(MX);
      expect(resolveCycleTimeZone('')).toBe(MX);
      expect(resolveCycleTimeZone('Not/AZone')).toBe(MX);
      expect(resolveCycleTimeZone('America/Tijuana')).toBe('America/Tijuana');
    });
  });

  describe('message bodies', () => {
    const base = {
      clubName: 'Club Orión',
      clubTypeName: 'Conquistadores',
      deadline: DEADLINE,
    };

    it('d30: plural members and the deadline, never free coverages', () => {
      expect(
        buildSectionReminderBody({
          ...base,
          moment: 'd30',
          uninsured: 6,
          freeCoverages: 2,
        }),
      ).toBe(
        'Club Orión · Conquistadores tiene 6 miembros sin seguro. Fecha límite: 31 de marzo.',
      );
    });

    it('d7: adds free coverages only when there are some (plural / singular)', () => {
      expect(
        buildSectionReminderBody({
          ...base,
          moment: 'd7',
          uninsured: 6,
          freeCoverages: 2,
        }),
      ).toBe(
        'Club Orión · Conquistadores tiene 6 miembros sin seguro. Fecha límite: 31 de marzo. Hay 2 coberturas libres para reasignar.',
      );
      expect(
        buildSectionReminderBody({
          ...base,
          moment: 'd7',
          uninsured: 1,
          freeCoverages: 1,
        }),
      ).toBe(
        'Club Orión · Conquistadores tiene 1 miembro sin seguro. Fecha límite: 31 de marzo. Hay 1 cobertura libre para reasignar.',
      );
      expect(
        buildSectionReminderBody({
          ...base,
          moment: 'd7',
          uninsured: 3,
          freeCoverages: 0,
        }),
      ).toBe(
        'Club Orión · Conquistadores tiene 3 miembros sin seguro. Fecha límite: 31 de marzo.',
      );
    });

    it('d0 and after: extraordinary purchases, never free coverages', () => {
      expect(
        buildSectionReminderBody({
          ...base,
          moment: 'd0',
          uninsured: 1,
          freeCoverages: 4,
        }),
      ).toBe(
        'Club Orión · Conquistadores tiene 1 miembro sin seguro. Desde mañana, las compras serán extraordinarias.',
      );
      expect(
        buildSectionReminderBody({
          ...base,
          moment: 'after',
          uninsured: 2,
          freeCoverages: 4,
        }),
      ).toBe(
        'Club Orión · Conquistadores tiene 2 miembros sin seguro. Las compras ahora son extraordinarias.',
      );
    });

    it('Local Field summary: plural and singular forms', () => {
      expect(
        buildLocalFieldSummaryBody({
          sections: 3,
          uninsured: 14,
          deadline: DEADLINE,
        }),
      ).toBe(
        '3 secciones de tu Campo Local tienen 14 miembros sin seguro. Fecha límite: 31 de marzo.',
      );
      expect(
        buildLocalFieldSummaryBody({
          sections: 1,
          uninsured: 1,
          deadline: DEADLINE,
        }),
      ).toBe(
        '1 sección de tu Campo Local tiene 1 miembro sin seguro. Fecha límite: 31 de marzo.',
      );
    });
  });

  describe('runDeadlineReminders', () => {
    it('sends nothing when no cycle is at 10:00 local (other time zone)', async () => {
      mockPrisma.insurance_cycle_configs.findMany.mockResolvedValue([
        cycle(1, { timezone: 'America/Tijuana' }),
      ]);

      await expect(build().runDeadlineReminders(AT.d7)).resolves.toEqual({
        itemsProcessed: 0,
      });
      expect(mockPrisma.club_sections.findMany).not.toHaveBeenCalled();
      expect(mockNotifications.sendToSectionRole).not.toHaveBeenCalled();
    });

    it('reads active cycles of the current year with an active product', async () => {
      mockPrisma.insurance_cycle_configs.findMany.mockResolvedValue([]);

      await build().runDeadlineReminders(AT.d7);

      expect(mockCoverage.getCurrentYear).toHaveBeenCalledWith(
        mockPrisma,
        AT.d7,
      );
      expect(
        mockPrisma.insurance_cycle_configs.findMany.mock.calls[0][0].where,
      ).toEqual({
        ecclesiastical_year_id: 9,
        active: true,
        product: { active: true },
      });
    });

    it('targets active sections of active clubs of the Local Field and club type', async () => {
      mockPrisma.insurance_cycle_configs.findMany.mockResolvedValue([
        cycle(1, { local_field_id: 7, club_type_id: 3 }),
      ]);
      mockPrisma.club_sections.findMany.mockResolvedValue([]);

      await build().runDeadlineReminders(AT.d30);

      expect(mockPrisma.club_sections.findMany.mock.calls[0][0].where).toEqual({
        active: true,
        main_club_id: { not: null },
        club_type_id: 3,
        clubs: { is: { active: true, local_field_id: 7 } },
      });
    });

    it('sends the d7 reminder to the section leadership with the exact contract', async () => {
      mockPrisma.insurance_cycle_configs.findMany.mockResolvedValue([cycle(1)]);
      mockPrisma.club_sections.findMany.mockResolvedValue([
        section(163, 'Club Orión', 'Conquistadores', 40),
      ]);
      statuses.set(163, { uninsured: 6, inProcess: 3 });
      freeBySection.set(163, 2);

      await build().runDeadlineReminders(AT.d7);

      expect(mockNotifications.sendToSectionRole).toHaveBeenCalledWith(
        163,
        ['director', 'secretary', 'treasurer', 'secretary-treasurer'],
        'Seguros: faltan 7 días',
        'Club Orión · Conquistadores tiene 6 miembros sin seguro. Fecha límite: 31 de marzo. Hay 2 coberturas libres para reasignar.',
        {
          type: 'insurance_deadline_reminder',
          club_section_id: '163',
          year: '9',
          moment: 'd7',
        },
        'insurance:deadline_reminder:d7',
      );
      expect([...INSURANCE_DEADLINE_SECTION_ROLES]).toHaveLength(4);
      expect(mockCoverage.getFreeCoveragesForSections.mock.calls[0][2]).toEqual(
        new Map([[163, 40]]),
      );
    });

    it.each([
      ['d30', 'Seguros: faltan 30 días'],
      ['d0', 'Seguros: hoy vence el plazo'],
      ['after', 'Seguros: venció el plazo'],
    ] as const)(
      '%s uses its title and source and skips the free-coverage lookup',
      async (moment, title) => {
        mockPrisma.insurance_cycle_configs.findMany.mockResolvedValue([
          cycle(1),
        ]);
        mockPrisma.club_sections.findMany.mockResolvedValue([
          section(163, 'Club Orión', 'Conquistadores'),
        ]);
        statuses.set(163, { uninsured: 1 });

        await build().runDeadlineReminders(AT[moment]);

        const call = mockNotifications.sendToSectionRole.mock.calls[0];
        expect(call[2]).toBe(title);
        expect(call[4]).toEqual(expect.objectContaining({ moment }));
        expect(call[5]).toBe(`insurance:deadline_reminder:${moment}`);
        expect(mockCoverage.getFreeCoveragesForSections).not.toHaveBeenCalled();
        expect(mockNotifications.notifySafe).not.toHaveBeenCalled();
      },
    );

    it('skips sections with no uninsured member (members in process do not count)', async () => {
      mockPrisma.insurance_cycle_configs.findMany.mockResolvedValue([cycle(1)]);
      mockPrisma.club_sections.findMany.mockResolvedValue([
        section(163, 'A', 'Conquistadores'),
        section(166, 'B', 'Conquistadores'),
        section(170, 'C', 'Conquistadores'),
      ]);
      statuses.set(163, { uninsured: 0, inProcess: 4 });
      statuses.set(166, { uninsured: 2, inProcess: 4 });

      const result = await build().runDeadlineReminders(AT.d30);

      expect(result).toEqual({ itemsProcessed: 1 });
      expect(sentSections()).toEqual([166]);
      expect(mockNotifications.sendToSectionRole.mock.calls[0][3]).toContain(
        'tiene 2 miembros sin seguro',
      );
      expect(mockCoverage.classifySections).toHaveBeenCalledWith(
        mockPrisma,
        [163, 166, 170],
        YEAR,
        { detailed: false },
      );
    });

    it('is idempotent: a section that already got this moment is skipped', async () => {
      mockPrisma.insurance_cycle_configs.findMany.mockResolvedValue([cycle(1)]);
      mockPrisma.club_sections.findMany.mockResolvedValue([
        section(163, 'A', 'Conquistadores'),
        section(170, 'C', 'Conquistadores'),
      ]);
      statuses.set(163, { uninsured: 2 });
      statuses.set(170, { uninsured: 3 });
      mockPrisma.notification_logs.findMany.mockResolvedValue([
        { target_id: '163' },
      ]);

      const result = await build().runDeadlineReminders(AT.d0);

      expect(result).toEqual({ itemsProcessed: 1 });
      expect(sentSections()).toEqual([170]);
      expect(mockPrisma.notification_logs.findMany).toHaveBeenCalledWith({
        where: {
          source: 'insurance:deadline_reminder:d0',
          target_type: 'section_role',
          target_id: { in: ['163', '170'] },
          created_at: { gte: new Date('2027-02-19T00:00:00.000Z') },
        },
        select: { target_id: true },
        distinct: ['target_id'],
      });
    });

    it('uses only the first active cycle of a Local Field and club type', async () => {
      mockPrisma.insurance_cycle_configs.findMany.mockResolvedValue([
        cycle(1),
        cycle(2),
      ]);
      mockPrisma.club_sections.findMany.mockResolvedValue([
        section(163, 'A', 'Conquistadores'),
      ]);
      statuses.set(163, { uninsured: 1 });

      await build().runDeadlineReminders(AT.d30);

      expect(mockPrisma.club_sections.findMany).toHaveBeenCalledTimes(1);
      expect(sentSections()).toEqual([163]);
    });

    describe('Local Field summary', () => {
      const lfUser = (userId: string, fieldId: number) => ({
        users: { user_id: userId, local_field_id: fieldId },
      });

      beforeEach(() => {
        mockPrisma.insurance_cycle_configs.findMany.mockResolvedValue([
          cycle(1, { local_field_id: 7, club_type_id: 2 }),
          cycle(2, { local_field_id: 7, club_type_id: 3 }),
        ]);
        mockPrisma.club_sections.findMany
          .mockResolvedValueOnce([
            section(163, 'A', 'Conquistadores'),
            section(164, 'B', 'Conquistadores'),
          ])
          .mockResolvedValueOnce([section(200, 'A', 'Aventureros')]);
        statuses.set(163, { uninsured: 6 });
        statuses.set(164, { uninsured: 0, inProcess: 2 });
        statuses.set(200, { uninsured: 1 });
      });

      it('at d7 sends one summary per director-lf / assistant-lf of that Local Field', async () => {
        mockPrisma.users_roles.findMany.mockResolvedValue([
          lfUser('u-director', 7),
          lfUser('u-assistant', 7),
        ]);

        const result = await build().runDeadlineReminders(AT.d7);

        expect(mockPrisma.users_roles.findMany.mock.calls[0][0].where).toEqual({
          active: true,
          roles: {
            role_name: { in: ['director-lf', 'assistant-lf'] },
            role_category: 'GLOBAL',
            active: true,
          },
          users: { local_field_id: { in: [7] }, active: true },
        });
        expect(mockNotifications.notifySafe.mock.calls).toEqual(
          ['u-director', 'u-assistant'].map((userId) => [
            userId,
            'Seguros del campo: faltan 7 días',
            '2 secciones de tu Campo Local tienen 7 miembros sin seguro. Fecha límite: 31 de marzo.',
            {
              type: 'insurance_deadline_summary',
              local_field_id: '7',
              year: '9',
            },
            'insurance:deadline_summary',
          ]),
        );
        // 2 sections + 2 LF users.
        expect(result).toEqual({ itemsProcessed: 4 });
      });

      it('counts sections already reminded but skips LF users already summarised', async () => {
        mockPrisma.users_roles.findMany.mockResolvedValue([
          lfUser('u-director', 7),
          lfUser('u-assistant', 7),
        ]);
        mockPrisma.notification_logs.findMany.mockImplementation(
          async ({ where }: { where: { target_type: string } }) =>
            where.target_type === 'user'
              ? [{ target_id: 'u-director' }]
              : [{ target_id: '163' }, { target_id: '200' }],
        );

        await build().runDeadlineReminders(AT.d7);

        expect(mockNotifications.sendToSectionRole).not.toHaveBeenCalled();
        expect(mockNotifications.notifySafe).toHaveBeenCalledTimes(1);
        expect(mockNotifications.notifySafe.mock.calls[0][0]).toBe(
          'u-assistant',
        );
        expect(mockNotifications.notifySafe.mock.calls[0][2]).toBe(
          '2 secciones de tu Campo Local tienen 7 miembros sin seguro. Fecha límite: 31 de marzo.',
        );
        expect(mockPrisma.notification_logs.findMany).toHaveBeenCalledWith(
          expect.objectContaining({
            where: {
              source: 'insurance:deadline_summary',
              target_type: 'user',
              target_id: { in: ['u-director', 'u-assistant'] },
              created_at: { gte: new Date('2027-02-19T00:00:00.000Z') },
            },
          }),
        );
      });

      it('is not sent on any other moment', async () => {
        await build().runDeadlineReminders(AT.d30);

        expect(mockPrisma.users_roles.findMany).not.toHaveBeenCalled();
        expect(mockNotifications.notifySafe).not.toHaveBeenCalled();
      });

      it('is skipped when no section of the Local Field has uninsured members', async () => {
        statuses.set(163, { uninsured: 0 });
        statuses.set(200, { uninsured: 0 });

        await build().runDeadlineReminders(AT.d7);

        expect(mockPrisma.users_roles.findMany).not.toHaveBeenCalled();
        expect(mockNotifications.notifySafe).not.toHaveBeenCalled();
      });
    });

    it('runs inside the cron run logger', async () => {
      mockPrisma.insurance_cycle_configs.findMany.mockResolvedValue([]);

      await build().runDeadlineReminders(AT.d7);

      expect(mockCronLogger.track).toHaveBeenCalledWith(
        'insurance-deadline-reminder',
        expect.any(Function),
      );
    });

    it('does nothing without a current ecclesiastical year', async () => {
      mockCoverage.getCurrentYear.mockResolvedValue(null);

      await expect(build().runDeadlineReminders(AT.d7)).resolves.toEqual({
        itemsProcessed: 0,
      });
      expect(
        mockPrisma.insurance_cycle_configs.findMany,
      ).not.toHaveBeenCalled();
    });
  });

  describe('handleDeadlineReminders (cron)', () => {
    beforeEach(() => {
      jest.useFakeTimers().setSystemTime(new Date('2027-03-24T16:00:07Z'));
      mockPrisma.insurance_cycle_configs.findMany.mockResolvedValue([]);
    });
    afterEach(() => jest.useRealTimers());

    it('enqueues one job per UTC hour with retries when the queue exists', async () => {
      await build(mockQueue).handleDeadlineReminders();

      expect(mockQueue.add).toHaveBeenCalledWith(
        BackgroundJobName.INSURANCE_DEADLINE_REMINDER,
        { triggeredAt: '2027-03-24T16:00:07.000Z' },
        expect.objectContaining({
          jobId: 'insurance-deadline-reminder-2027-03-24T16',
          attempts: 3,
          backoff: { type: 'exponential', delay: 60_000 },
        }),
      );
      expect(mockQueue.add.mock.calls[0][2].jobId).not.toContain(':');
      expect(
        mockPrisma.insurance_cycle_configs.findMany,
      ).not.toHaveBeenCalled();
    });

    it('falls back to running inline under a lock when there is no queue', async () => {
      await build(null).handleDeadlineReminders();

      expect(mockLock.tryAcquire).toHaveBeenCalledWith(
        'cron:insurance-deadline-reminder',
        expect.any(Number),
      );
      expect(mockPrisma.insurance_cycle_configs.findMany).toHaveBeenCalled();
      expect(mockLock.release).toHaveBeenCalledWith(
        'cron:insurance-deadline-reminder',
      );
    });

    it('skips when another instance holds the lock', async () => {
      mockLock.tryAcquire.mockResolvedValue(false);

      await build(null).handleDeadlineReminders();

      expect(mockCronLogger.trackSkipped).toHaveBeenCalledWith(
        'insurance-deadline-reminder',
        'lock_not_acquired',
      );
      expect(
        mockPrisma.insurance_cycle_configs.findMany,
      ).not.toHaveBeenCalled();
    });
  });

  describe('registration', () => {
    it('every source is mapped to the reminders category', () => {
      for (const moment of ['d30', 'd7', 'd0', 'after'] as const) {
        expect(
          getCategoryForSource(insuranceDeadlineReminderSource(moment)),
        ).toBe('reminders');
      }
      expect(INSURANCE_DEADLINE_SUMMARY_SOURCE).toBe(
        'insurance:deadline_summary',
      );
      expect(getCategoryForSource(INSURANCE_DEADLINE_SUMMARY_SOURCE)).toBe(
        'reminders',
      );
    });
  });
});
