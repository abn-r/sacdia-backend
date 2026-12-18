import { Test, TestingModule } from '@nestjs/testing';
import { AUDIT_OPTIONS_KEY } from '../common/decorators/audit.decorator';
import { AUTHORIZATION_RESOURCE_KEY } from '../common/decorators/authorization-resource.decorator';
import { GLOBAL_ROLES_KEY } from '../common/decorators/global-roles.decorator';
import { PERMISSIONS_KEY } from '../common/decorators/permissions.decorator';
import {
  GlobalRolesGuard,
  JwtAuthGuard,
  PermissionsGuard,
} from '../common/guards';
import { AdminAuditLogsController } from './admin-audit-logs.controller';
import { AuditLogsService } from './audit-logs.service';

describe('AdminAuditLogsController', () => {
  let controller: AdminAuditLogsController;

  const mockAuditLogs = {
    listAdmin: jest.fn(),
    countsAdmin: jest.fn(),
    listActorsAdmin: jest.fn(),
    getById: jest.fn(),
    recordEvent: jest.fn(),
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [AdminAuditLogsController],
      providers: [{ provide: AuditLogsService, useValue: mockAuditLogs }],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({ canActivate: jest.fn().mockReturnValue(true) })
      .overrideGuard(GlobalRolesGuard)
      .useValue({ canActivate: jest.fn().mockReturnValue(true) })
      .overrideGuard(PermissionsGuard)
      .useValue({ canActivate: jest.fn().mockReturnValue(true) })
      .compile();

    controller = module.get<AdminAuditLogsController>(AdminAuditLogsController);
  });

  afterEach(() => jest.clearAllMocks());

  it('requires super-admin, audit:read, global resource, and skips HTTP audit', () => {
    expect(
      Reflect.getMetadata(GLOBAL_ROLES_KEY, AdminAuditLogsController),
    ).toEqual(['super-admin']);
    expect(
      Reflect.getMetadata(PERMISSIONS_KEY, AdminAuditLogsController),
    ).toEqual({ permissions: ['audit:read'], mode: 'all' });
    expect(
      Reflect.getMetadata(AUTHORIZATION_RESOURCE_KEY, AdminAuditLogsController),
    ).toEqual({ type: 'global' });
    expect(
      Reflect.getMetadata(AUDIT_OPTIONS_KEY, AdminAuditLogsController),
    ).toEqual({ skip: true });
  });

  it('list and counts bind the optional club_id filter to the actor scope', () => {
    const resource = {
      type: 'global',
      bind: [
        { kind: 'club', source: 'query', field: 'club_id', optional: true },
      ],
    };
    for (const handler of [
      AdminAuditLogsController.prototype.list,
      AdminAuditLogsController.prototype.counts,
    ]) {
      expect(Reflect.getMetadata(AUTHORIZATION_RESOURCE_KEY, handler)).toEqual(
        resource,
      );
    }
  });

  it('lists through the service and wraps the page', async () => {
    const page = { items: [], next_cursor: null };
    mockAuditLogs.listAdmin.mockResolvedValue(page);

    const result = await controller.list({ limit: 50 });

    expect(mockAuditLogs.listAdmin).toHaveBeenCalledWith({ limit: 50 });
    expect(mockAuditLogs.recordEvent).not.toHaveBeenCalled();
    expect(result).toEqual({ status: 'success', data: page });
  });

  it('returns one row through the service', async () => {
    const item = { audit_log_id: '9', changes: null, request_context: null };
    mockAuditLogs.getById.mockResolvedValue(item);

    const result = await controller.getById('9');

    expect(mockAuditLogs.getById).toHaveBeenCalledWith('9');
    expect(mockAuditLogs.recordEvent).not.toHaveBeenCalled();
    expect(result).toEqual({ status: 'success', data: item });
  });

  it('serves counts and actors through the service, wrapped, without writing', async () => {
    const counts = { changes: 1, failed: 0, sessions: 2, all: 3 };
    const actors = { items: [], none_count: 4 };
    mockAuditLogs.countsAdmin.mockResolvedValue(counts);
    mockAuditLogs.listActorsAdmin.mockResolvedValue(actors);

    await expect(controller.counts({ entity_type: 'club' })).resolves.toEqual({
      status: 'success',
      data: counts,
    });
    await expect(controller.actors({ from: '2026-12-01' })).resolves.toEqual({
      status: 'success',
      data: actors,
    });

    expect(mockAuditLogs.countsAdmin).toHaveBeenCalledWith({
      entity_type: 'club',
    });
    expect(mockAuditLogs.listActorsAdmin).toHaveBeenCalledWith({
      from: '2026-12-01',
    });
    expect(mockAuditLogs.recordEvent).not.toHaveBeenCalled();
  });

  it('new routes inherit the class guards and skip HTTP audit (reads leave no row)', () => {
    // Guards / roles / permissions / @Audit({ skip }) are class-level metadata,
    // so every handler, new ones included, runs behind them.
    expect(Reflect.getMetadata('__guards__', AdminAuditLogsController)).toEqual(
      [JwtAuthGuard, GlobalRolesGuard, PermissionsGuard],
    );
    for (const handler of ['counts', 'actors', 'getById', 'list'] as const) {
      expect(
        Reflect.getMetadata(
          AUDIT_OPTIONS_KEY,
          AdminAuditLogsController.prototype[handler],
        ) ?? Reflect.getMetadata(AUDIT_OPTIONS_KEY, AdminAuditLogsController),
      ).toEqual({ skip: true });
      // No handler overrides the class-level super-admin / permission metadata.
      expect(
        Reflect.getMetadata(
          GLOBAL_ROLES_KEY,
          AdminAuditLogsController.prototype[handler],
        ),
      ).toBeUndefined();
      expect(
        Reflect.getMetadata(
          PERMISSIONS_KEY,
          AdminAuditLogsController.prototype[handler],
        ),
      ).toBeUndefined();
    }
  });

  it('declares the static routes before `:id` so they are never read as an id', () => {
    const paths = ['list', 'counts', 'actors', 'getById'].map((name) => ({
      name,
      path: Reflect.getMetadata(
        'path',
        AdminAuditLogsController.prototype[
          name as keyof AdminAuditLogsController
        ],
      ),
    }));
    expect(paths).toEqual([
      { name: 'list', path: '/' },
      { name: 'counts', path: 'counts' },
      { name: 'actors', path: 'actors' },
      { name: 'getById', path: ':id' },
    ]);
    const order = Object.getOwnPropertyNames(
      AdminAuditLogsController.prototype,
    ).filter((n) => n !== 'constructor');
    expect(order.indexOf('counts')).toBeLessThan(order.indexOf('getById'));
    expect(order.indexOf('actors')).toBeLessThan(order.indexOf('getById'));
  });
});
