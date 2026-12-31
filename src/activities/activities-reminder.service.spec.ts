import { ActivitiesReminderService } from './activities-reminder.service';

const PENDING_TEEN = 'pending-teen';
const ENROLLED_MEMBER = 'enrolled-member';
const BOARD_MEMBER = 'board-member';

describe('ActivitiesReminderService class reminder (club data recipients)', () => {
  const mockPrisma = {
    ecclesiastical_years: {
      findFirst: jest.fn().mockResolvedValue({ year_id: 1 }),
    },
    club_role_assignments: { findMany: jest.fn() },
    enrollments: { findMany: jest.fn() },
  };
  const mockNotifications = {
    sendToUser: jest.fn().mockResolvedValue(undefined),
  };
  const mockClubDataRecipients = {
    // Denies the pending teen only.
    filterClubDataRecipients: jest.fn((ids: string[]) =>
      Promise.resolve([...new Set(ids)].filter((id) => id !== PENDING_TEEN)),
    ),
  };

  const payload = {
    title: 'Tu actividad está por comenzar',
    body: 'Clase empieza a las 10:00',
    data: { type: 'activity', entity_id: '9', action: 'reminder' },
  };

  beforeEach(() => {
    jest.clearAllMocks();
    mockPrisma.club_role_assignments.findMany
      // members of the section
      .mockResolvedValueOnce([
        { user_id: PENDING_TEEN },
        { user_id: ENROLLED_MEMBER },
        { user_id: BOARD_MEMBER },
      ])
      // board members
      .mockResolvedValueOnce([{ user_id: BOARD_MEMBER }]);
    mockPrisma.enrollments.findMany.mockResolvedValue([
      { user_id: PENDING_TEEN },
      { user_id: ENROLLED_MEMBER },
    ]);
  });

  it('reminds enrolled members and the board but not a pending teen, with ONE gate call', async () => {
    const service = new ActivitiesReminderService(
      mockPrisma as any,
      mockNotifications as any,
      mockClubDataRecipients as any,
      {} as any,
      {} as any,
    );

    await (service as any).sendClassReminder(5, [11], payload);

    const notified = mockNotifications.sendToUser.mock.calls.map(
      (c) => c[0].userId,
    );
    expect(notified.sort()).toEqual([BOARD_MEMBER, ENROLLED_MEMBER].sort());
    expect(
      mockClubDataRecipients.filterClubDataRecipients,
    ).toHaveBeenCalledTimes(1);
  });
});

describe('ActivitiesReminderService reminder hour', () => {
  const MEXICO = 'America/Mexico_City';

  const activity = (over: object = {}, timezone: string | null = MEXICO) => ({
    activity_id: 9,
    name: 'Reunión',
    activity_date: new Date('2027-01-16T00:00:00.000Z'),
    activity_time: '16:00',
    club_section_id: 5,
    audience: 'all',
    classes: null,
    club_sections: { clubs: { local_fields: { timezone } } },
    ...over,
  });

  /** Runs the cron at `now` and returns how many reminders went out. */
  const runAt = async (now: string, row = activity(), minutes = '60') => {
    jest.useFakeTimers({ now: new Date(now) });
    const prisma = {
      system_config: {
        findUnique: jest.fn().mockResolvedValue({ config_value: minutes }),
      },
      activities: {
        // Applies the date filter, as the database does.
        findMany: jest.fn(({ where }) =>
          Promise.resolve(
            [row].filter(
              ({ activity_date: day }) =>
                day >= where.activity_date.gte &&
                day <= where.activity_date.lte,
            ),
          ),
        ),
        update: jest.fn().mockResolvedValue({}),
      },
    };
    const notifications = { sendToClubMembers: jest.fn() };
    const service = new ActivitiesReminderService(
      prisma as any,
      notifications as any,
      {} as any,
      {
        tryAcquire: jest.fn().mockResolvedValue(true),
        release: jest.fn(),
      } as any,
      { track: (_name: string, run: () => unknown) => run() } as any,
    );
    try {
      await service.handleActivityReminders();
    } finally {
      jest.useRealTimers();
    }
    const sent = notifications.sendToClubMembers.mock.calls.length;
    expect(prisma.activities.update).toHaveBeenCalledTimes(sent);
    return sent;
  };

  // 16:00 in Mexico City is 22:00 UTC.
  it.each([
    ['six hours early, at the same UTC hour', '2027-01-16T15:15:00.000Z', 0],
    ['61 minutes before', '2027-01-16T20:59:00.000Z', 0],
    ['60 minutes before', '2027-01-16T21:00:00.000Z', 1],
    ['15 minutes before', '2027-01-16T21:45:00.000Z', 1],
    ['when it starts', '2027-01-16T22:00:00.000Z', 0],
    ['the day before at that hour', '2027-01-15T21:15:00.000Z', 0],
  ])('%s', async (_when, now, sent) => {
    expect(await runAt(now)).toBe(sent);
  });

  it('reminds an evening activity whose UTC day is already the next one', async () => {
    const evening = activity({ activity_time: '20:00' });
    expect(await runAt('2027-01-17T01:15:00.000Z', evening)).toBe(1);
  });

  it('reminds the night before an activity that starts after midnight', async () => {
    const early = activity({ activity_time: '00:30' });
    expect(await runAt('2027-01-16T05:45:00.000Z', early)).toBe(1);
  });

  it('uses the time zone of the local field', async () => {
    // 16:00 in Tijuana is 00:00 UTC of the next day in winter.
    const tijuana = activity({}, 'America/Tijuana');
    expect(await runAt('2027-01-16T21:15:00.000Z', tijuana)).toBe(0);
    expect(await runAt('2027-01-16T23:15:00.000Z', tijuana)).toBe(1);
  });

  it.each([null, 'not-a-zone'])(
    'falls back to Mexico City when the zone is %s',
    async (zone) => {
      const row = activity({}, zone);
      expect(await runAt('2027-01-16T21:15:00.000Z', row)).toBe(1);
    },
  );

  it('skips an activity with an unreadable time', async () => {
    const row = activity({ activity_time: 'noche' });
    expect(await runAt('2027-01-16T21:15:00.000Z', row)).toBe(0);
  });
});
