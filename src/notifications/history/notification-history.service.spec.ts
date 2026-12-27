import { Prisma } from '@prisma/client';
import { ErrorCode } from '../../common/errors/error-codes';
import type { PrismaService } from '../../prisma/prisma.service';
import type {
  NotificationAudienceService,
  NotificationViewer,
} from '../audience/notification-audience.service';
import type { NotificationCategorySettingsService } from '../notification-category-settings.service';
import {
  ancestorPaths,
  buildDestPath,
  isAtOrBelow,
  levelOfPath,
  parseDestPath,
} from './destination-path';
import {
  addDays,
  isManualSendVisible,
  isValidAutoSource,
  manualVisibilitySql,
  NotificationHistoryService,
  pageDays,
} from './notification-history.service';
import { scopedUsersSql, type ScopedUsersSqlService } from './scoped-users.sql';

const VIEWER_ID = '22222222-2222-4222-8222-222222222222';

function viewer(rootPath: string, isSuperAdmin = false): NotificationViewer {
  return {
    userId: VIEWER_ID,
    isSuperAdmin,
    scope: isSuperAdmin
      ? { level: 'all' }
      : { level: 'union', unionId: 3, divisionId: 1 },
    rootPath,
    territory: { level: 'union', id: 3, name: 'U', path: rootPath },
    canSend: { user: true, territory_role: true, all: true },
  };
}

describe('destination paths', () => {
  it('builds, parses and climbs paths', () => {
    const path = buildDestPath({
      divisionId: 1,
      unionId: 3,
      localFieldId: 7,
      clubId: 20,
      sectionId: 55,
    });
    expect(path).toBe('/d:1/u:3/lf:7/c:20/s:55');
    expect(buildDestPath({})).toBe('/');
    expect(levelOfPath(path)).toBe('club_section');
    expect(levelOfPath('/')).toBe('system');
    expect(parseDestPath('/d:1/u:3')).toEqual([
      { level: 'division', id: 1 },
      { level: 'union', id: 3 },
    ]);
    expect(ancestorPaths('/d:1/u:3/lf:7')).toEqual(['/', '/d:1', '/d:1/u:3']);
    expect(ancestorPaths('/')).toEqual([]);
    expect(isAtOrBelow('/d:1/u:3/lf:7', '/d:1/u:3')).toBe(true);
    expect(isAtOrBelow('/d:1/u:31', '/d:1/u:3')).toBe(false);
    expect(isAtOrBelow('/d:1', '/')).toBe(true);
  });
});

describe('visibility of manual sends (§3.2)', () => {
  const union = viewer('/d:1/u:3');

  it.each([
    ['own send, any path', { sent_by: VIEWER_ID, dest_path: '/d:2' }, true],
    ['own send, null path', { sent_by: VIEWER_ID, dest_path: null }, true],
    ['the root itself', { sent_by: 'x', dest_path: '/d:1/u:3' }, true],
    ['descendant', { sent_by: 'x', dest_path: '/d:1/u:3/lf:7/c:9' }, true],
    ['ancestor (division)', { sent_by: 'x', dest_path: '/d:1' }, true],
    ['ancestor (system)', { sent_by: 'x', dest_path: '/' }, true],
    ['sibling union', { sent_by: 'x', dest_path: '/d:1/u:4' }, false],
    ['prefix look-alike', { sent_by: 'x', dest_path: '/d:1/u:31' }, false],
    ['null path of someone else', { sent_by: 'x', dest_path: null }, false],
  ])('%s', (_label, log, expected) => {
    expect(isManualSendVisible(union, log)).toBe(expected);
  });

  it('super-admin sees everything, null path included', () => {
    expect(
      isManualSendVisible(viewer('/', true), {
        sent_by: null,
        dest_path: null,
      }),
    ).toBe(true);
  });

  it('builds the same rule as SQL with the ancestors bound', () => {
    const sql = manualVisibilitySql(union);
    expect(sql.sql).toContain('l.sent_by = ');
    expect(sql.sql).toContain('l.dest_path LIKE');
    expect(sql.values).toEqual(
      expect.arrayContaining([
        VIEWER_ID,
        '/d:1/u:3',
        '/d:1/u:3/%',
        '/',
        '/d:1',
      ]),
    );
    expect(manualVisibilitySql(viewer('/', true)).sql).toBe('TRUE');
  });
});

describe('day paging', () => {
  it('returns day_count days and resumes below the last one', () => {
    const days = ['2026-12-15', '2026-12-14', '2026-12-12', '2026-12-10'];
    expect(pageDays(days, 3)).toEqual({
      days: ['2026-12-15', '2026-12-14', '2026-12-12'],
      nextBefore: '2026-12-12',
    });
    expect(pageDays(days.slice(0, 3), 3)).toEqual({
      days: ['2026-12-15', '2026-12-14', '2026-12-12'],
      nextBefore: null,
    });
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
  });

  it('validates automatic sources', () => {
    expect(isValidAutoSource('activities:created')).toBe(true);
    expect(isValidAutoSource('club-enrollments:reviewed')).toBe(true);
    expect(isValidAutoSource('insurance:deadline_reminder:d30')).toBe(true);
    expect(isValidAutoSource('unknown')).toBe(true);
    expect(isValidAutoSource('admin:broadcast')).toBe(false);
    expect(isValidAutoSource('DROP TABLE')).toBe(false);
    expect(isValidAutoSource('nocolon')).toBe(false);
  });
});

describe('scopedUsersSql', () => {
  it('is TRUE for super-admin and joins effective club roles otherwise', () => {
    expect(scopedUsersSql({ level: 'all' }, null).sql).toBe('TRUE');
    const effective = Prisma.sql`cra.active = TRUE`;
    const lf = scopedUsersSql(
      { level: 'local_field', localFieldId: 7 },
      effective,
    );
    expect(lf.sql).toContain('u.local_field_id = ');
    expect(lf.sql).toContain('cra.active = TRUE');
    expect(lf.values).toEqual([7, 7]);
    // Unevaluable effectivity: the club path adds nobody.
    const closed = scopedUsersSql({ level: 'union', unionId: 3 }, null);
    expect(closed.sql).toContain('FALSE');
    expect(() => scopedUsersSql({ level: 'all' }, null, 'u; DROP')).toThrow(
      'Unsafe SQL user alias',
    );
  });
});

describe('NotificationHistoryService', () => {
  function build() {
    const prisma = {
      $queryRaw: jest.fn(),
      notification_logs: { findUnique: jest.fn() },
      notification_deliveries: { count: jest.fn(), findMany: jest.fn() },
      users: { count: jest.fn(), findMany: jest.fn().mockResolvedValue([]) },
      divisions: { findMany: jest.fn().mockResolvedValue([]) },
      unions: { findMany: jest.fn().mockResolvedValue([]) },
      local_fields: { findMany: jest.fn().mockResolvedValue([]) },
      clubs: { findMany: jest.fn().mockResolvedValue([]) },
      club_sections: { findMany: jest.fn().mockResolvedValue([]) },
      club_types: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const scopedUsers = {
      predicate: jest.fn().mockResolvedValue(Prisma.sql`TRUE`),
      effectiveSql: jest.fn().mockResolvedValue(null),
    };
    const audience = { viewerUsersWhere: jest.fn().mockResolvedValue({}) };
    const service = new NotificationHistoryService(
      prisma as unknown as PrismaService,
      scopedUsers as unknown as ScopedUsersSqlService,
      audience as unknown as NotificationAudienceService,
      {} as NotificationCategorySettingsService,
    );
    return { service, prisma };
  }

  it('pages manual sends by day with next_before and remaining_days', async () => {
    const { service, prisma } = build();
    prisma.$queryRaw
      // days: 2 requested + 1 extra
      .mockResolvedValueOnce([
        { day: '2026-12-15' },
        { day: '2026-12-14' },
        { day: '2026-12-10' },
      ])
      // remaining days below 2026-12-14
      .mockResolvedValueOnce([{ count: 4 }])
      // manual rows
      .mockResolvedValueOnce([
        {
          log_id: 9,
          created_at: new Date('2026-12-15T18:00:00Z'),
          title: 'Aviso',
          body: 'Texto',
          source: 'admin:territory_send',
          target_type: 'territory_role',
          target_id: 'union:3',
          sent_by: VIEWER_ID,
          dest_level: 'union',
          dest_path: '/d:1/u:3',
          audience: 'board',
          dest_club_type_id: null,
          recipient_count: 12,
          day: '2026-12-15',
        },
      ])
      // counts
      .mockResolvedValueOnce([
        { log_id: 9, people: 10, read: 4, delivered: 11 },
      ]);
    prisma.unions.findMany.mockResolvedValue([
      { union_id: 3, name: 'Unión Cordillera' },
    ]);
    prisma.divisions.findMany.mockResolvedValue([
      { division_id: 1, name: 'División' },
    ]);
    prisma.users.findMany.mockResolvedValue([
      { user_id: VIEWER_ID, name: 'Mateo', paternal_last_name: 'Herrera' },
    ]);

    const result = await service.listSends(viewer('/d:1/u:3'), {
      day_count: 2,
    });

    expect(result.next_before).toBe('2026-12-14');
    expect(result.remaining_days).toBe(4);
    expect(result.days.map((d) => d.day)).toEqual(['2026-12-15', '2026-12-14']);
    expect(result.days[0].items).toEqual([
      expect.objectContaining({
        kind: 'manual',
        log_id: 9,
        people: 10,
        read: 4,
        unread: 6,
        queued: 1,
        sent_by: { user_id: VIEWER_ID, name: 'Mateo Herrera' },
        dest: {
          kind: 'territory_role',
          level: 'union',
          path: '/d:1/u:3',
          name: 'Unión Cordillera',
          context: 'División',
          audience: 'board',
          club_type: null,
          user_id: null,
        },
      }),
    ]);
    expect(result.days[1].items).toEqual([]);
    expect(result.viewer.tier).toBe('union');
    // The manual predicate is a literal so the partial indexes match.
    const firstQuery = prisma.$queryRaw.mock.calls[0][0] as Prisma.Sql;
    expect(firstQuery.sql).toContain("l.source LIKE 'admin:%'");
    // The year-end notices share the prefix but the system sends them.
    expect(firstQuery.sql).toContain(
      "NOT starts_with(l.source, 'admin:year_')",
    );
  });

  it('returns no remaining days when the window is exhausted', async () => {
    const { service, prisma } = build();
    prisma.$queryRaw.mockResolvedValueOnce([]);

    const result = await service.listSends(viewer('/d:1/u:3'), {});
    expect(result).toEqual(
      expect.objectContaining({
        days: [],
        next_before: null,
        remaining_days: 0,
      }),
    );
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
  });

  it('404s a manual send the viewer cannot see, or an automatic log', async () => {
    const { service, prisma } = build();
    prisma.notification_logs.findUnique.mockResolvedValueOnce({
      log_id: 1,
      source: 'admin:broadcast',
      sent_by: 'someone',
      dest_path: '/d:1/u:4',
    });
    await expect(service.getSend(viewer('/d:1/u:3'), 1)).rejects.toMatchObject({
      code: ErrorCode.NOTIF_NOT_FOUND,
    });

    prisma.notification_logs.findUnique.mockResolvedValueOnce({
      log_id: 2,
      source: 'activities:created',
      sent_by: null,
      dest_path: null,
    });
    await expect(service.getSend(viewer('/', true), 2)).rejects.toMatchObject({
      code: ErrorCode.NOTIF_NOT_FOUND,
    });
  });

  it('rejects an invalid automatic source with NOTIF_SOURCE_INVALID', async () => {
    const { service } = build();
    await expect(
      service.autoGroup(viewer('/d:1/u:3'), '2026-12-15', 'admin:broadcast'),
    ).rejects.toMatchObject({ code: ErrorCode.NOTIF_SOURCE_INVALID });
  });
});
