import { ErrorCode } from '../common/errors/error-codes';
import type { PrismaService } from '../prisma/prisma.service';
import {
  NOTIFICATION_CATEGORY_SETTINGS_KEY,
  NotificationCategorySettingsService,
  reachFor,
  type ReachCounts,
  sourcesForCategory,
} from './notification-category-settings.service';

const counts: ReachCounts = {
  activeUsers: 100,
  perCategory: new Map([['activities', { off: 10, on: 4 }]]),
};

describe('reachFor (mirrors isAllowedForUser)', () => {
  it('switch off → nobody', () => {
    expect(
      reachFor(
        { mobileEnabled: false, defaultEnabled: true },
        counts,
        'activities',
      ),
    ).toBe(0);
  });

  it('enabled by default → active users minus opt-outs', () => {
    expect(
      reachFor(
        { mobileEnabled: true, defaultEnabled: true },
        counts,
        'activities',
      ),
    ).toBe(90);
  });

  it('disabled by default → explicit opt-ins only', () => {
    expect(
      reachFor(
        { mobileEnabled: true, defaultEnabled: false },
        counts,
        'activities',
      ),
    ).toBe(4);
    expect(
      reachFor(
        { mobileEnabled: true, defaultEnabled: false },
        counts,
        'reminders',
      ),
    ).toBe(0);
  });

  it('lists the sources mapped to a category', () => {
    expect(sourcesForCategory('activities')).toEqual([
      'activities:created',
      'activities:reminder',
    ]);
    expect(sourcesForCategory('investiture')).toEqual([]);
  });
});

describe('NotificationCategorySettingsService V2', () => {
  function build(stored: Record<string, unknown> | null = null) {
    const prisma = {
      system_config: {
        findUnique: jest
          .fn()
          .mockResolvedValue(
            stored ? { config_value: JSON.stringify(stored) } : null,
          ),
        upsert: jest.fn().mockResolvedValue({}),
      },
      $queryRaw: jest
        .fn()
        // active users
        .mockResolvedValueOnce([{ count: 100 }])
        // preference rows
        .mockResolvedValueOnce([{ category: 'activities', off: 10, on: 4 }]),
      $transaction: jest.fn(),
      audit_logs: { findMany: jest.fn() },
      users: { findMany: jest.fn().mockResolvedValue([]) },
    };
    prisma.$transaction.mockImplementation(
      async (fn: (tx: typeof prisma) => unknown) => fn(prisma),
    );
    const service = new NotificationCategorySettingsService(
      prisma as unknown as PrismaService,
    );
    return { service, prisma };
  }

  it('impact of turning mobileEnabled off: everyone who receives it stops', async () => {
    const { service } = build();
    await expect(
      service.impact('activities', 'mobileEnabled', false),
    ).resolves.toEqual({ current_reach: 90, next_reach: 0, delta: -90 });
  });

  it('impact of turning defaultEnabled off: only explicit opt-ins keep it', async () => {
    const { service } = build();
    await expect(
      service.impact('activities', 'defaultEnabled', false),
    ).resolves.toEqual({ current_reach: 90, next_reach: 4, delta: -86 });
  });

  it('impact of turning defaultEnabled back on from a stored off state', async () => {
    const { service } = build({
      activities: { mobileEnabled: true, defaultEnabled: false },
    });
    await expect(
      service.impact('activities', 'defaultEnabled', true),
    ).resolves.toEqual({ current_reach: 4, next_reach: 90, delta: 86 });
  });

  it('impact rejects an unknown category', async () => {
    const { service } = build();
    await expect(
      service.impact('nope', 'mobileEnabled', false),
    ).rejects.toMatchObject({ code: ErrorCode.NOTIF_INVALID_CATEGORY });
  });

  it('PATCH hands the change and affected people to onWrite inside the transaction', async () => {
    const { service, prisma } = build();
    const onWrite = jest.fn().mockResolvedValue(undefined);

    await service.updateCategorySetting(
      'activities',
      { mobileEnabled: false },
      onWrite,
    );

    expect(prisma.system_config.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { config_key: NOTIFICATION_CATEGORY_SETTINGS_KEY },
      }),
    );
    expect(onWrite).toHaveBeenCalledTimes(1);
    expect(onWrite).toHaveBeenCalledWith(prisma, {
      category: 'activities',
      before: { mobileEnabled: true, defaultEnabled: true },
      after: { mobileEnabled: false, defaultEnabled: true },
      affectedPeople: 90,
    });
  });

  it('a failing onWrite rolls the switch back (error surfaces)', async () => {
    const { service } = build();
    await expect(
      service.updateCategorySetting(
        'activities',
        { mobileEnabled: false },
        () => Promise.reject(new Error('audit insert failed')),
      ),
    ).rejects.toThrow('audit insert failed');
  });
});
