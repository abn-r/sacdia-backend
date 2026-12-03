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
  };

  const mockDeviceRevocation = {
    markMissingSessionsRevoked: jest.fn(),
  };

  const mockBetterAuthService = {
    hasTotpEnabled: jest.fn(),
    updatePasswordById: jest.fn(),
  };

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
        {
          provide: TokenBlacklistService,
          useValue: {
            blacklistSession: jest.fn().mockResolvedValue(undefined),
            blacklistAllUserTokens: jest.fn().mockResolvedValue(undefined),
          },
        },
      ],
    }).compile();

    mockPrismaService.linked_devices.findMany.mockResolvedValue([]);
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
    it('revokes after asserting actor scope', async () => {
      mockAdminUsersService.assertUserInActorScope.mockResolvedValue(undefined);
      mockPrismaService.session.findFirst.mockResolvedValue({ id: 'sess-1' });
      mockPrismaService.session.delete.mockResolvedValue({ id: 'sess-1' });

      await service.revokeUserSession('actor-lf', 'target-1', 'sess-1');

      expect(mockAdminUsersService.assertUserInActorScope).toHaveBeenCalledWith(
        'actor-lf',
        'target-1',
      );
      expect(mockPrismaService.session.delete).toHaveBeenCalledWith({
        where: { id: 'sess-1' },
      });
      // A device whose session an admin deleted is recorded as revoked, by the admin.
      expect(
        mockDeviceRevocation.markMissingSessionsRevoked,
      ).toHaveBeenCalledWith('target-1', 'actor-lf');
    });
  });

  describe('revokeAllUserSessions', () => {
    it('revokes all after asserting actor scope', async () => {
      mockAdminUsersService.assertUserInActorScope.mockResolvedValue(undefined);
      mockPrismaService.session.deleteMany.mockResolvedValue({ count: 2 });

      const count = await service.revokeAllUserSessions('actor-lf', 'target-1');

      expect(mockAdminUsersService.assertUserInActorScope).toHaveBeenCalledWith(
        'actor-lf',
        'target-1',
      );
      expect(count).toBe(2);
      expect(
        mockDeviceRevocation.markMissingSessionsRevoked,
      ).toHaveBeenCalledWith('target-1', 'actor-lf');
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
  });
});
