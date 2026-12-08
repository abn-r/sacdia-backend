import { Test, TestingModule } from '@nestjs/testing';
import { ErrorCode } from '../common/errors/error-codes';
import {
  AppForbiddenException,
  AppNotFoundException,
} from '../common/errors/app.exception';
import { PrismaService } from '../prisma/prisma.service';
import { BetterAuthService } from '../better-auth/better-auth.service';
import { AdminAuthService } from './admin-auth.service';
import { AdminUsersService } from './admin-users.service';
import { LinkedDeviceRevocation } from '../auth/device/linked-device-revocation';
import { TokenBlacklistService } from '../common/services/token-blacklist.service';
import { AuditLogsService } from '../audit-logs/audit-logs.service';

describe('AdminAuthService', () => {
  let service: AdminAuthService;

  const mockPrismaService = {
    users: {
      findUnique: jest.fn(),
    },
    session: {
      findMany: jest.fn(),
      findFirst: jest.fn(),
      delete: jest.fn(),
      deleteMany: jest.fn(),
    },
    verification: {
      deleteMany: jest.fn(),
    },
    linked_devices: {
      findMany: jest.fn(),
    },
    account: {
      findFirst: jest.fn(),
    },
  };

  const mockDeviceRevocation = {
    markMissingSessionsRevoked: jest.fn(),
  };

  const mockBetterAuthService = {
    hasTotpEnabled: jest.fn(),
    updatePasswordById: jest.fn(),
  };

  const mockAuditLogs = { recordEvent: jest.fn() };

  const mockAdminUsersService = {
    assertUserInActorScope: jest.fn(),
    assertCanManageUserAccount: jest.fn(),
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AdminAuthService,
        { provide: PrismaService, useValue: mockPrismaService },
        { provide: BetterAuthService, useValue: mockBetterAuthService },
        { provide: AdminUsersService, useValue: mockAdminUsersService },
        { provide: LinkedDeviceRevocation, useValue: mockDeviceRevocation },
        { provide: AuditLogsService, useValue: mockAuditLogs },
        {
          provide: TokenBlacklistService,
          useValue: {
            blacklistSession: jest.fn().mockResolvedValue(undefined),
            blacklistAllUserTokens: jest.fn().mockResolvedValue(undefined),
          },
        },
      ],
    }).compile();

    mockAuditLogs.recordEvent.mockResolvedValue(undefined);
    mockPrismaService.linked_devices.findMany.mockResolvedValue([]);
    mockPrismaService.account.findFirst.mockResolvedValue({ id: 'cred-1' });
    mockDeviceRevocation.markMissingSessionsRevoked.mockResolvedValue([]);
    service = module.get<AdminAuthService>(AdminAuthService);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  describe('listUserSessions', () => {
    it('lists sessions after asserting the target is in the actor scope', async () => {
      mockAdminUsersService.assertUserInActorScope.mockResolvedValue(undefined);
      mockPrismaService.session.findMany.mockResolvedValue([
        {
          id: 'sess-1',
          userId: 'target-1',
          createdAt: new Date('2026-09-01T10:00:00.000Z'),
          expiresAt: new Date('2026-09-08T10:00:00.000Z'),
          ipAddress: '1.2.3.4',
          userAgent: 'Mozilla/5.0',
        },
      ]);

      const result = await service.listUserSessions('actor-lf', 'target-1');

      expect(mockAdminUsersService.assertUserInActorScope).toHaveBeenCalledWith(
        'actor-lf',
        'target-1',
      );
      expect(mockPrismaService.users.findUnique).not.toHaveBeenCalled();
      expect(result).toEqual({
        userId: 'target-1',
        totalSessions: 1,
        sessions: [
          {
            sessionId: 'sess-1',
            userId: 'target-1',
            createdAt: new Date('2026-09-01T10:00:00.000Z'),
            expiresAt: new Date('2026-09-08T10:00:00.000Z'),
            ipAddress: '1.2.3.4',
            userAgent: 'Mozilla/5.0',
            kind: 'user',
            linkedDeviceId: null,
          },
        ],
      });
    });

    it('labels the session of a linked device with kind device and its id (3b)', async () => {
      mockAdminUsersService.assertUserInActorScope.mockResolvedValue(undefined);
      const base = {
        userId: 'child-1',
        createdAt: new Date('2026-09-01T10:00:00.000Z'),
        expiresAt: new Date('2026-09-08T10:00:00.000Z'),
        ipAddress: null,
        userAgent: null,
      };
      mockPrismaService.session.findMany.mockResolvedValue([
        { id: 'sess-device', ...base },
        { id: 'sess-user', ...base },
      ]);
      mockPrismaService.linked_devices.findMany.mockResolvedValue([
        { session_id: 'sess-device', linked_device_id: 'dev-1' },
      ]);

      const result = await service.listUserSessions('actor-lf', 'child-1');

      expect(
        result.sessions.map((s) => [s.sessionId, s.kind, s.linkedDeviceId]),
      ).toEqual([
        ['sess-device', 'device', 'dev-1'],
        ['sess-user', 'user', null],
      ]);
    });

    it('does not list sessions when the target is outside the actor scope', async () => {
      mockAdminUsersService.assertUserInActorScope.mockRejectedValue(
        new AppNotFoundException(ErrorCode.ADMIN_USER_NOT_FOUND),
      );

      await expect(
        service.listUserSessions('actor-lf', 'outside-user'),
      ).rejects.toMatchObject({ code: ErrorCode.ADMIN_USER_NOT_FOUND });

      expect(mockPrismaService.session.findMany).not.toHaveBeenCalled();
    });
  });

  describe('revokeUserSession', () => {
    it('revokes after the actor passes the account gate (scope + tier)', async () => {
      mockAdminUsersService.assertCanManageUserAccount.mockResolvedValue({
        email: null,
        active: true,
      });
      mockPrismaService.session.findFirst.mockResolvedValue({ id: 'sess-1' });
      mockPrismaService.session.delete.mockResolvedValue({ id: 'sess-1' });

      await service.revokeUserSession('actor-lf', 'target-1', 'sess-1');

      expect(
        mockAdminUsersService.assertCanManageUserAccount,
      ).toHaveBeenCalledWith('actor-lf', 'target-1');
      expect(mockPrismaService.session.delete).toHaveBeenCalledWith({
        where: { id: 'sess-1' },
      });
      // A device whose session an admin deleted is recorded as revoked, by the admin.
      expect(
        mockDeviceRevocation.markMissingSessionsRevoked,
      ).toHaveBeenCalledWith('target-1', 'actor-lf');
      expect(mockAuditLogs.recordEvent).toHaveBeenCalledWith({
        entity_type: 'user',
        entity_id: 'target-1',
        action: 'USER_SESSION_REVOKED',
        actor_user_id: 'actor-lf',
        target_user_id: 'target-1',
      });
    });

    it('refuses with 403 an equal or higher tier target and deletes nothing', async () => {
      mockAdminUsersService.assertCanManageUserAccount.mockRejectedValue(
        new AppForbiddenException(ErrorCode.GUARD_PERMISSION_DENIED),
      );

      await expect(
        service.revokeUserSession('actor-lf', 'admin-target', 'sess-1'),
      ).rejects.toMatchObject({ code: ErrorCode.GUARD_PERMISSION_DENIED });
      expect(mockPrismaService.session.findFirst).not.toHaveBeenCalled();
      expect(mockPrismaService.session.delete).not.toHaveBeenCalled();
      expect(mockAuditLogs.recordEvent).not.toHaveBeenCalled();
    });

    it('refuses with 404 a target outside the actor scope', async () => {
      mockAdminUsersService.assertCanManageUserAccount.mockRejectedValue(
        new AppNotFoundException(ErrorCode.ADMIN_USER_NOT_FOUND),
      );

      await expect(
        service.revokeUserSession('actor-lf', 'outside', 'sess-1'),
      ).rejects.toMatchObject({ code: ErrorCode.ADMIN_USER_NOT_FOUND });
      expect(mockPrismaService.session.delete).not.toHaveBeenCalled();
    });
  });

  describe('revokeAllUserSessions', () => {
    it('revokes all after the actor passes the account gate (scope + tier)', async () => {
      mockAdminUsersService.assertCanManageUserAccount.mockResolvedValue({
        email: null,
        active: true,
      });
      mockPrismaService.session.deleteMany.mockResolvedValue({ count: 2 });

      const count = await service.revokeAllUserSessions('actor-lf', 'target-1');

      expect(
        mockAdminUsersService.assertCanManageUserAccount,
      ).toHaveBeenCalledWith('actor-lf', 'target-1');
      expect(count).toBe(2);
      expect(
        mockDeviceRevocation.markMissingSessionsRevoked,
      ).toHaveBeenCalledWith('target-1', 'actor-lf');
      expect(mockAuditLogs.recordEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'USER_SESSIONS_REVOKED_ALL',
          changes: { count: 2 },
        }),
      );
    });

    it('refuses with 403 an equal or higher tier target and deletes nothing', async () => {
      mockAdminUsersService.assertCanManageUserAccount.mockRejectedValue(
        new AppForbiddenException(ErrorCode.GUARD_PERMISSION_DENIED),
      );

      await expect(
        service.revokeAllUserSessions('actor-lf', 'admin-target'),
      ).rejects.toMatchObject({ code: ErrorCode.GUARD_PERMISSION_DENIED });
      expect(mockPrismaService.session.deleteMany).not.toHaveBeenCalled();
    });
  });

  describe('MFA and password (target gate)', () => {
    const outranked = () =>
      new AppForbiddenException(ErrorCode.GUARD_PERMISSION_DENIED);

    it('reads MFA status only inside the actor territory', async () => {
      mockAdminUsersService.assertUserInActorScope.mockResolvedValue(undefined);
      mockBetterAuthService.hasTotpEnabled.mockResolvedValue({ enabled: true });

      await expect(
        service.getUserMfaStatus('actor-1', 'target-1'),
      ).resolves.toEqual({ userId: 'target-1', mfaEnabled: true });
      expect(mockAdminUsersService.assertUserInActorScope).toHaveBeenCalledWith(
        'actor-1',
        'target-1',
      );
    });

    it('resets MFA after the actor passes the account gate', async () => {
      mockAdminUsersService.assertCanManageUserAccount.mockResolvedValue({
        email: 'x@y.z',
        active: true,
      });
      mockBetterAuthService.hasTotpEnabled.mockResolvedValue({ enabled: true });
      mockPrismaService.verification.deleteMany.mockResolvedValue({ count: 1 });

      await service.resetUserMfa('actor-1', 'target-1');

      expect(
        mockAdminUsersService.assertCanManageUserAccount,
      ).toHaveBeenCalledWith('actor-1', 'target-1');
      expect(mockPrismaService.verification.deleteMany).toHaveBeenCalled();
    });

    it('never touches MFA of a target the actor does not outrank', async () => {
      mockAdminUsersService.assertCanManageUserAccount.mockRejectedValue(
        outranked(),
      );

      await expect(
        service.resetUserMfa('admin-1', 'super-admin-1'),
      ).rejects.toMatchObject({ code: ErrorCode.GUARD_PERMISSION_DENIED });
      expect(mockBetterAuthService.hasTotpEnabled).not.toHaveBeenCalled();
      expect(mockPrismaService.verification.deleteMany).not.toHaveBeenCalled();
    });

    it('sets the password after the actor passes the account gate', async () => {
      mockAdminUsersService.assertCanManageUserAccount.mockResolvedValue({
        email: 'x@y.z',
        active: true,
      });

      await service.setUserPassword('actor-1', 'target-1', 'N3w-Password!');

      expect(
        mockAdminUsersService.assertCanManageUserAccount,
      ).toHaveBeenCalledWith('actor-1', 'target-1');
      expect(mockBetterAuthService.updatePasswordById).toHaveBeenCalledWith(
        'target-1',
        'N3w-Password!',
      );
    });

    it('never sets the password of a target outside the gate', async () => {
      mockAdminUsersService.assertCanManageUserAccount.mockRejectedValue(
        new AppNotFoundException(ErrorCode.ADMIN_USER_NOT_FOUND),
      );

      await expect(
        service.setUserPassword('actor-lf', 'outside-user', 'N3w-Password!'),
      ).rejects.toMatchObject({ code: ErrorCode.ADMIN_USER_NOT_FOUND });
      expect(mockBetterAuthService.updatePasswordById).not.toHaveBeenCalled();
    });

    it('refuses with 409 when the account has no password (Google/Apple only)', async () => {
      mockAdminUsersService.assertCanManageUserAccount.mockResolvedValue({
        email: 'mateo.herrera@example.com',
        active: true,
      });
      mockPrismaService.account.findFirst.mockResolvedValue(null);

      await expect(
        service.setUserPassword('actor-1', 'social-only', 'N3w-Password!'),
      ).rejects.toMatchObject({
        code: ErrorCode.ADMIN_USER_PASSWORD_NOT_SET,
        status: 409,
      });
      expect(mockPrismaService.account.findFirst).toHaveBeenCalledWith({
        where: { userId: 'social-only', providerId: 'credential' },
        select: { id: true },
      });
      expect(mockBetterAuthService.updatePasswordById).not.toHaveBeenCalled();
    });
  });
});
