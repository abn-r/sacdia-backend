import { ErrorCode } from '../common/errors/error-codes';
import { SYSTEM_CONFIG_CATALOG } from './system-config.catalog';
import {
  SYSTEM_CONFIG_AUDIT_ACTION,
  SYSTEM_CONFIG_AUDIT_ENTITY,
  SystemConfigService,
} from './system-config.service';

describe('SystemConfigService', () => {
  const tx = { system_config: { update: jest.fn() } };
  const prisma: any = {
    system_config: { findMany: jest.fn(), findUnique: jest.fn() },
    local_fields: { findMany: jest.fn() },
    $queryRaw: jest.fn(),
    $transaction: jest.fn(async (fn: (t: unknown) => unknown) => fn(tx)),
  };
  const auditLogs = { recordEventOrThrow: jest.fn() };
  let service: SystemConfigService;

  const row = (key: string, value: string) => ({
    config_key: key,
    config_value: value,
    description: 'd',
    config_type: 'integer',
    updated_at: new Date(),
  });

  beforeEach(() => {
    jest.clearAllMocks();
    tx.system_config.update.mockImplementation(({ where, data }) =>
      Promise.resolve(row(where.config_key, data.config_value)),
    );
    service = new SystemConfigService(prisma, auditLogs as any);
  });

  describe('updateByKey', () => {
    it('writes the value and ONE audit row with before/after and the actor', async () => {
      prisma.system_config.findUnique.mockResolvedValue(
        row('reports.auto_generate_day', '5'),
      );

      const result = await service.updateByKey(
        'reports.auto_generate_day',
        ' 10 ',
        'user-1',
      );

      expect(result.config_value).toBe('10');
      expect(auditLogs.recordEventOrThrow).toHaveBeenCalledTimes(1);
      expect(auditLogs.recordEventOrThrow).toHaveBeenCalledWith(
        expect.objectContaining({
          entity_type: SYSTEM_CONFIG_AUDIT_ENTITY,
          entity_id: 'reports.auto_generate_day',
          action: SYSTEM_CONFIG_AUDIT_ACTION,
          actor_user_id: 'user-1',
          source: 'service',
          changes: { before: '5', after: '10' },
        }),
        tx,
      );
    });

    it.each([
      ['reports.auto_generate_day', '0'],
      ['reports.auto_generate_day', '29'],
      ['reports.auto_generate_day', '5.5'],
      ['reports.auto_generate_day', 'abc'],
      ['investiture.min_approval_percentage', '101'],
      ['reports.auto_generate_enabled', 'TRUE'],
      ['reports.auto_generate_enabled', '1'],
      ['member_ranking.member_visibility', 'everyone'],
    ])(
      'rejects %s = %s with SYSTEM_CONFIG_INVALID_VALUE',
      async (key, value) => {
        prisma.system_config.findUnique.mockResolvedValue(row(key, '5'));
        await expect(
          service.updateByKey(key, value, 'user-1'),
        ).rejects.toMatchObject({
          code: ErrorCode.SYSTEM_CONFIG_INVALID_VALUE,
        });
        expect(auditLogs.recordEventOrThrow).not.toHaveBeenCalled();
        expect(tx.system_config.update).not.toHaveBeenCalled();
      },
    );

    it('accepts booleans and enums', async () => {
      prisma.system_config.findUnique.mockResolvedValue(row('k', 'x'));
      await expect(
        service.updateByKey('reports.auto_generate_enabled', 'false', 'u'),
      ).resolves.toMatchObject({ config_value: 'false' });
      await expect(
        service.updateByKey('member_ranking.member_visibility', 'hidden', 'u'),
      ).resolves.toMatchObject({ config_value: 'hidden' });
    });

    it('rejects keys outside the catalog with SYSTEM_CONFIG_UNKNOWN_KEY', async () => {
      await expect(
        service.updateByKey('made.up_key', '1', 'u'),
      ).rejects.toMatchObject({ code: ErrorCode.SYSTEM_CONFIG_UNKNOWN_KEY });
    });

    it('rejects keys owned by notifications with a 409', async () => {
      await expect(
        service.updateByKey('notifications.category_settings', '{}', 'u'),
      ).rejects.toMatchObject({
        code: ErrorCode.SYSTEM_CONFIG_MANAGED_ELSEWHERE,
        status: 409,
      });
    });

    it('404s a catalog key that has no row', async () => {
      prisma.system_config.findUnique.mockResolvedValue(null);
      await expect(
        service.updateByKey('reports.auto_generate_day', '5', 'u'),
      ).rejects.toMatchObject({ code: ErrorCode.SYSTEM_CONFIG_NOT_FOUND });
    });

    describe('field_list', () => {
      const KEY = 'field_payment_orders_v1';
      beforeEach(() => {
        prisma.system_config.findUnique.mockResolvedValue(row(KEY, '[]'));
      });

      it('stores comma-separated ids as a canonical JSON array (what the reader parses)', async () => {
        prisma.local_fields.findMany.mockResolvedValue([
          { local_field_id: 3 },
          { local_field_id: 1 },
        ]);
        const result = await service.updateByKey(KEY, '3, 1,3', 'u');
        expect(result.config_value).toBe('[1,3]');
        expect(prisma.local_fields.findMany).toHaveBeenCalledWith(
          expect.objectContaining({
            where: { local_field_id: { in: [1, 3] }, active: true },
          }),
        );
      });

      it('accepts a JSON array and the empty list', async () => {
        prisma.local_fields.findMany.mockResolvedValue([{ local_field_id: 2 }]);
        await expect(
          service.updateByKey(KEY, '[2]', 'u'),
        ).resolves.toMatchObject({ config_value: '[2]' });
        await expect(
          service.updateByKey(KEY, '[]', 'u'),
        ).resolves.toMatchObject({ config_value: '[]' });
      });

      it('rejects ids that are not active local fields', async () => {
        prisma.local_fields.findMany.mockResolvedValue([{ local_field_id: 1 }]);
        await expect(
          service.updateByKey(KEY, '1,99', 'u'),
        ).rejects.toMatchObject({
          code: ErrorCode.SYSTEM_CONFIG_INVALID_VALUE,
        });
      });

      it.each(['a,b', '[1,"x"]', '{"a":1}', '[1,'])(
        'rejects malformed list %s',
        async (value) => {
          await expect(
            service.updateByKey(KEY, value, 'u'),
          ).rejects.toMatchObject({
            code: ErrorCode.SYSTEM_CONFIG_INVALID_VALUE,
          });
        },
      );
    });
  });

  describe('findAll', () => {
    it('adds catalog meta (null when unknown) and last_change', async () => {
      prisma.system_config.findMany.mockResolvedValue([
        row('reports.auto_generate_day', '5'),
        row('legacy.key', '1'),
      ]);
      const at = new Date('2026-12-01T10:00:00Z');
      prisma.$queryRaw.mockResolvedValue([
        {
          entity_id: 'reports.auto_generate_day',
          created_at: at,
          actor_user_id: 'u1',
          changes: { before: '4', after: '5' },
          name: 'Ana',
          paternal_last_name: 'Pérez',
          change_count: 3,
        },
      ]);

      const result = await service.findAll();

      expect(result[0].meta).toBe(
        SYSTEM_CONFIG_CATALOG['reports.auto_generate_day'],
      );
      expect(result[0].last_change).toEqual({
        at,
        actor_user_id: 'u1',
        actor_name: 'Ana Pérez',
      });
      expect(result[1].meta).toBeNull();
      expect(result[1].last_change).toBeNull();
      expect(result[0].change_count).toBe(3);
      expect(result[1].change_count).toBe(0);
      expect(result[0].config_value).toBe('5');
    });
  });

  describe('getHistory', () => {
    it('maps audit rows to before/after, newest first as returned', async () => {
      prisma.system_config.findUnique.mockResolvedValue(row('k', '1'));
      const at = new Date('2026-12-02T00:00:00Z');
      prisma.$queryRaw.mockResolvedValue([
        {
          entity_id: 'k',
          created_at: at,
          actor_user_id: null,
          changes: { before: '1', after: '2' },
          name: null,
          paternal_last_name: null,
        },
      ]);
      await expect(service.getHistory('k')).resolves.toEqual([
        { at, actor_user_id: null, actor_name: null, before: '1', after: '2' },
      ]);
    });

    it('404s an unknown key', async () => {
      prisma.system_config.findUnique.mockResolvedValue(null);
      await expect(service.getHistory('nope')).rejects.toMatchObject({
        code: ErrorCode.SYSTEM_CONFIG_NOT_FOUND,
      });
    });
  });

  describe('catalog', () => {
    it('drops the removed keys and keeps notifications owned elsewhere', () => {
      expect(
        SYSTEM_CONFIG_CATALOG['investiture.min_monthly_reports'],
      ).toBeUndefined();
      expect(
        SYSTEM_CONFIG_CATALOG['ranking.finance_closing_deadline_day'],
      ).toBeUndefined();
      expect(
        SYSTEM_CONFIG_CATALOG['notifications.category_settings'].ownedBy,
      ).toBe('notifications');
    });
  });
});
