import { ArgumentMetadata, ValidationPipe } from '@nestjs/common';
import { ErrorCode } from '../common/errors/error-codes';
import {
  AUTHORIZATION_RESOURCE_KEY,
  PERMISSIONS_KEY,
} from '../common/decorators';
import { SKIP_PERMISSIONS_KEY } from '../common/decorators/skip-permissions.decorator';
import type { AuditLogsService } from '../audit-logs/audit-logs.service';
import { NotificationCategorySettingsService } from '../notifications/notification-category-settings.service';
import type { NotificationAudienceService } from '../notifications/audience/notification-audience.service';
import type { NotificationHistoryService } from '../notifications/history/notification-history.service';
import type { AdminNotificationSendsService } from '../notifications/sends/admin-notification-sends.service';
import { PrismaService } from '../prisma/prisma.service';
import { AdminNotificationsController } from './admin-notifications.controller';
import { AdminNotificationsService } from './admin-notifications.service';
import {
  AdminNotificationCategoryImpactQueryDto,
  AdminNotificationSendsQueryDto,
  AdminSendToTerritoryDto,
  PatchNotificationCategorySettingDto,
} from './dto';

const ACTOR = '77777777-7777-4777-8777-777777777777';

describe('AdminNotificationsController', () => {
  const prisma = {
    system_config: {
      findUnique: jest.fn(),
      upsert: jest.fn(),
    },
    $queryRaw: jest.fn(),
    $transaction: jest.fn(),
  };
  const auditLogs = { recordEventOrThrow: jest.fn() };
  const validationPipe = new ValidationPipe({
    whitelist: true,
    transform: true,
    forbidNonWhitelisted: true,
  });
  const bodyMetadata: ArgumentMetadata = {
    type: 'body',
    metatype: PatchNotificationCategorySettingDto,
  };
  const req = { user: { sub: ACTOR } };

  let controller: AdminNotificationsController;

  beforeEach(() => {
    jest.clearAllMocks();
    prisma.system_config.findUnique.mockResolvedValue(null);
    prisma.system_config.upsert.mockResolvedValue({});
    prisma.$transaction.mockImplementation(
      async (fn: (tx: typeof prisma) => unknown) => fn(prisma),
    );
    prisma.$queryRaw
      .mockResolvedValueOnce([{ count: 50 }])
      .mockResolvedValueOnce([{ category: 'activities', off: 5, on: 0 }]);
    auditLogs.recordEventOrThrow.mockResolvedValue(undefined);

    const categorySettings = new NotificationCategorySettingsService(
      prisma as unknown as PrismaService,
    );
    controller = new AdminNotificationsController(
      new AdminNotificationsService(
        prisma as unknown as PrismaService,
        categorySettings,
        auditLogs as unknown as AuditLogsService,
      ),
      categorySettings,
      {} as NotificationAudienceService,
      {} as NotificationHistoryService,
      {} as AdminNotificationSendsService,
    );
  });

  async function validateBody(
    body: Record<string, unknown>,
  ): Promise<PatchNotificationCategorySettingDto> {
    return validationPipe.transform(body, bodyMetadata);
  }

  it('returns NOTIF_INVALID_CATEGORY for an unknown category', async () => {
    const dto = await validateBody({
      category: 'unknown',
      mobileEnabled: false,
    });

    await expect(
      controller.patchCategorySetting(dto, req),
    ).rejects.toMatchObject({
      code: ErrorCode.NOTIF_INVALID_CATEGORY,
    });
  });

  it('returns NOTIF_INVALID_CATEGORY when category is not a string', async () => {
    const dto = await validateBody({ category: 42, mobileEnabled: false });

    await expect(
      controller.patchCategorySetting(dto, req),
    ).rejects.toMatchObject({
      code: ErrorCode.NOTIF_INVALID_CATEGORY,
    });
  });

  it('returns SYSTEM_CONFIG_VALUE_REQUIRED when no setting flag is present', async () => {
    const dto = await validateBody({ category: 'activities' });

    await expect(
      controller.patchCategorySetting(dto, req),
    ).rejects.toMatchObject({
      code: ErrorCode.SYSTEM_CONFIG_VALUE_REQUIRED,
    });
  });

  it('rejects null setting flags instead of persisting a non-boolean value', async () => {
    await expect(
      validateBody({ category: 'activities', mobileEnabled: null }),
    ).rejects.toMatchObject({ status: 400 });
  });

  it('PATCH writes exactly one audit row inside the switch transaction (S4)', async () => {
    const dto = await validateBody({
      category: 'activities',
      mobileEnabled: false,
    });

    const result = await controller.patchCategorySetting(dto, req);

    expect(result).toContainEqual({
      id: 'activities',
      mobileEnabled: false,
      defaultEnabled: true,
      mobileAppVisible: true,
    });
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(auditLogs.recordEventOrThrow).toHaveBeenCalledTimes(1);
    expect(auditLogs.recordEventOrThrow).toHaveBeenCalledWith(
      {
        entity_type: 'notification_category_settings',
        entity_id: 'activities',
        action: 'UPDATED',
        actor_user_id: ACTOR,
        source: 'service',
        summary: 'activities: mobileEnabled true → false',
        changes: {
          before: { mobileEnabled: true, defaultEnabled: true },
          after: { mobileEnabled: false, defaultEnabled: true },
          affected_people: 45,
        },
      },
      // Same client as the switch write: the transaction.
      prisma,
    );
  });

  it('a failed audit insert fails the PATCH', async () => {
    auditLogs.recordEventOrThrow.mockRejectedValueOnce(new Error('db down'));
    const dto = await validateBody({
      category: 'activities',
      mobileEnabled: false,
    });

    await expect(controller.patchCategorySetting(dto, req)).rejects.toThrow(
      'db down',
    );
  });

  describe('route metadata', () => {
    const proto = AdminNotificationsController.prototype;
    const perms = (handler: (...args: never[]) => unknown) =>
      Reflect.getMetadata(PERMISSIONS_KEY, handler);

    it.each([
      ['getStats', 'notifications:read_history'],
      ['listSends', 'notifications:read_history'],
      ['sendsSummary', 'notifications:read_history'],
      ['getSend', 'notifications:read_history'],
      ['getSendRecipients', 'notifications:read_history'],
      ['getAutoGroup', 'notifications:read_history'],
      ['audiencePreview', 'notifications:broadcast'],
      ['destinations', 'notifications:broadcast'],
      ['people', 'notifications:send'],
      ['sendToUser', 'notifications:send'],
      ['sendToTerritory', 'notifications:broadcast'],
      ['sendToAll', 'notifications:broadcast'],
    ] as const)('%s requires %s on a global resource', (name, permission) => {
      const handler = proto[name] as (...args: never[]) => unknown;
      expect(perms(handler)).toEqual({
        mode: 'all',
        permissions: [permission],
      });
      expect(Reflect.getMetadata(AUTHORIZATION_RESOURCE_KEY, handler)).toEqual({
        type: 'global',
      });
    });

    it.each([
      'listCategorySettings',
      'categoryImpact',
      'categoryHistory',
      'patchCategorySetting',
    ] as const)('%s keeps the global-role gate only', (name) => {
      const handler = proto[name] as (...args: never[]) => unknown;
      expect(Reflect.getMetadata(SKIP_PERMISSIONS_KEY, handler)).toBe(true);
    });

    it('the class no longer skips permissions', () => {
      expect(
        Reflect.getMetadata(SKIP_PERMISSIONS_KEY, AdminNotificationsController),
      ).toBeUndefined();
    });
  });

  describe('DTOs', () => {
    const query = (metatype: new () => object): ArgumentMetadata => ({
      type: 'query',
      metatype,
    });

    it('defaults nothing and rejects unknown query params', async () => {
      await expect(
        validationPipe.transform(
          { origin: 'manual', days: '7', day_count: '5', before: '2026-12-15' },
          query(AdminNotificationSendsQueryDto),
        ),
      ).resolves.toMatchObject({ days: 7, day_count: 5 });
      await expect(
        validationPipe.transform(
          { days: '14' },
          query(AdminNotificationSendsQueryDto),
        ),
      ).rejects.toMatchObject({ status: 400 });
      await expect(
        validationPipe.transform(
          { extra: '1' },
          query(AdminNotificationSendsQueryDto),
        ),
      ).rejects.toMatchObject({ status: 400 });
    });

    it('parses the impact boolean strictly', async () => {
      await expect(
        validationPipe.transform(
          { field: 'mobileEnabled', value: 'false' },
          query(AdminNotificationCategoryImpactQueryDto),
        ),
      ).resolves.toMatchObject({ value: false });
      await expect(
        validationPipe.transform(
          { field: 'mobileEnabled', value: 'nope' },
          query(AdminNotificationCategoryImpactQueryDto),
        ),
      ).rejects.toMatchObject({ status: 400 });
    });

    it('caps title at 255 and body at 500, trimmed', async () => {
      const metadata: ArgumentMetadata = {
        type: 'body',
        metatype: AdminSendToTerritoryDto,
      };
      const base = {
        level: 'union',
        id: 3,
        audience: 'board',
        body: 'ok',
      };
      await expect(
        validationPipe.transform({ ...base, title: 'x'.repeat(256) }, metadata),
      ).rejects.toMatchObject({ status: 400 });
      await expect(
        validationPipe.transform(
          { ...base, title: 'ok', body: 'x'.repeat(501) },
          metadata,
        ),
      ).rejects.toMatchObject({ status: 400 });
      await expect(
        validationPipe.transform({ ...base, title: '   ' }, metadata),
      ).rejects.toMatchObject({ status: 400 });
      await expect(
        validationPipe.transform({ ...base, title: '  Hola ' }, metadata),
      ).resolves.toMatchObject({ title: 'Hola' });
    });
  });
});
