import { Test, TestingModule } from '@nestjs/testing';
import { getQueueToken } from '@nestjs/bullmq';
import { ErrorCode } from '../common/errors/error-codes';
import { NotificationsService } from './notifications.service';
import { PrismaService } from '../prisma/prisma.service';
import { FcmTokensService } from './fcm-tokens.service';
import { NotificationPreferencesService } from './notification-preferences.service';
import { DependentPushRouterService } from './dependent-push-router.service';
import { NotificationChunkDeliveryService } from './notification-chunk-delivery.service';
import { ClubDataRecipientsService } from './club-data-recipients.service';
import { FamilyFeatureFlagsService } from '../guardianships/family-feature-flags.service';
import {
  CountryAgePolicyService,
  DEFAULT_COUNTRY_AGE_POLICY,
} from '../common/age/country-age-policy.service';
import { AuthorizationContextService } from '../common/services/authorization-context.service';
import { buildAuthorizationSnapshot } from '../../test/helpers/rbac-test-helpers';
import {
  BROADCAST_CHUNK_JOB,
  NOTIFICATIONS_QUEUE,
} from './notifications.processor';

// ---------------------------------------------------------------------------
// Mock firebase-admin module BEFORE importing the service under test.
// jest.mock is hoisted to the top of the file, so the factory cannot reference
// variables declared with `const`/`let`. We create the mock functions inline
// and retrieve them via jest.requireMock() in beforeEach.
// ---------------------------------------------------------------------------
jest.mock('../config/firebase-admin.module', () => ({
  firebaseAdmin: {
    getApps: jest.fn(() => ['mock-app']),
    getMessaging: jest.fn(() => ({
      sendEachForMulticast: jest.fn(),
    })),
  },
}));

const SENT_BY = '00000000-0000-0000-0000-000000000001';

describe('NotificationsService', () => {
  let service: NotificationsService;
  let mockSendEachForMulticast: jest.Mock;

  let firebaseAdminMock: any;

  const mockFcmTokensService = {
    updateLastUsed: jest.fn().mockResolvedValue(undefined),
  };

  const mockPreferencesService = {
    isAllowedForUser: jest.fn().mockResolvedValue(true),
    filterAllowedUsers: jest
      .fn()
      .mockImplementation((userIds: string[]) =>
        Promise.resolve(new Set(userIds)),
      ),
  };

  const mockNotificationsQueue = {
    add: jest.fn().mockResolvedValue({ id: 'job-broadcast' }),
  };

  const mockDependentPushRouter = {
    routeAndSend: jest
      .fn()
      .mockResolvedValue({ successCount: 0, failureCount: 0 }),
  };

  const mockCountryAgePolicy = {
    getPolicy: jest.fn().mockResolvedValue({ ...DEFAULT_COUNTRY_AGE_POLICY }),
  };

  const mockAuthorizationContextService = {
    hasAnyGlobalRole: jest.fn().mockResolvedValue(false),
    resolveUserAuthorization: jest.fn(),
  };

  const mockPrismaService = {
    users: {
      findMany: jest.fn(),
    },
    club_sections: {
      findMany: jest.fn(),
      findFirst: jest.fn(),
    },
    user_fcm_tokens: {
      findMany: jest.fn(),
      updateMany: jest.fn(),
    },
    club_role_assignments: {
      findMany: jest.fn(),
    },
    notification_logs: {
      create: jest.fn(),
      update: jest.fn(),
      findMany: jest.fn(),
      count: jest.fn(),
    },
    notification_deliveries: {
      findMany: jest.fn(),
      findFirst: jest.fn(),
      create: jest.fn(),
      createMany: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
      count: jest.fn(),
    },
    // $transaction: callback style — executes the callback with `this` as the tx
    $transaction: jest.fn(),
  };

  const buildService = async (hasQueue = false) => {
    const providers: any[] = [
      NotificationsService,
      { provide: PrismaService, useValue: mockPrismaService },
      { provide: FcmTokensService, useValue: mockFcmTokensService },
      {
        provide: NotificationPreferencesService,
        useValue: mockPreferencesService,
      },
      {
        provide: AuthorizationContextService,
        useValue: mockAuthorizationContextService,
      },
      {
        provide: DependentPushRouterService,
        useValue: mockDependentPushRouter,
      },
      // The REAL gate over the mocked prisma: the pending-teen rules are
      // exercised end to end through the send paths.
      ClubDataRecipientsService,
      // The REAL chunk body (inline fallback of the V2 manual sends).
      NotificationChunkDeliveryService,
      {
        provide: CountryAgePolicyService,
        useValue: mockCountryAgePolicy,
      },
      // Phase 4: the recipients gate reads the majority-release flag (off here).
      {
        provide: FamilyFeatureFlagsService,
        useValue: { isEnabled: () => false },
      },
    ];

    if (hasQueue) {
      providers.push({
        provide: getQueueToken(NOTIFICATIONS_QUEUE),
        useValue: mockNotificationsQueue,
      });
    }

    const module: TestingModule = await Test.createTestingModule({
      providers,
    }).compile();

    return module.get<NotificationsService>(NotificationsService);
  };

  beforeEach(async () => {
    // Retrieve the mocked module so we can control sendEachForMulticast per test
    firebaseAdminMock = jest.requireMock(
      '../config/firebase-admin.module',
    ).firebaseAdmin;
    mockSendEachForMulticast = jest.fn();
    (firebaseAdminMock.getMessaging as jest.Mock).mockReturnValue({
      sendEachForMulticast: mockSendEachForMulticast,
    });
    mockPrismaService.users.findMany.mockResolvedValue([]);
    mockPrismaService.club_sections.findMany.mockResolvedValue([]);
    mockPrismaService.club_sections.findFirst.mockResolvedValue({
      club_section_id: 42,
      club_type_id: 1,
      club_types: { name: 'Aventureros' },
    });
    mockPrismaService.notification_logs.create.mockResolvedValue({ log_id: 1 });
    mockPrismaService.notification_logs.update.mockResolvedValue({});
    mockPrismaService.notification_deliveries.create.mockResolvedValue({});
    mockPrismaService.notification_deliveries.createMany.mockResolvedValue({
      count: 1,
    });
    mockPrismaService.notification_deliveries.count.mockResolvedValue(0);
    mockAuthorizationContextService.resolveUserAuthorization.mockResolvedValue({
      profile: { user_id: SENT_BY },
      authorization: buildAuthorizationSnapshot({
        assignmentId: 'assignment-1',
        activePermissions: ['notifications:club'],
        clubSectionId: 42,
        clubId: 7,
        clubTypeName: 'adventurers',
        localFieldId: 10,
        unionId: 20,
        countryId: 30,
      }),
    } as any);

    // $transaction: simulate the interactive callback style — run callback with prisma mock as tx
    mockPrismaService.$transaction.mockImplementation((cbOrArray: unknown) => {
      if (typeof cbOrArray === 'function') {
        return cbOrArray(mockPrismaService);
      }
      return Promise.resolve([]);
    });

    service = await buildService();
  });

  afterEach(() => {
    jest.clearAllMocks();
    (firebaseAdminMock.getApps as jest.Mock).mockReturnValue(['mock-app']);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('getAuthorizedClubTargets', () => {
    it('returns only the active assignment target mapped to club instance shape', async () => {
      mockAuthorizationContextService.resolveUserAuthorization.mockResolvedValue(
        {
          profile: { user_id: SENT_BY },
          authorization: buildAuthorizationSnapshot({
            assignmentId: 'assignment-1',
            activePermissions: ['notifications:club'],
            clubSectionId: 42,
            clubId: 7,
            clubName: 'Club Sur',
            clubTypeName: 'Conquistadores',
          }),
        } as any,
      );
      mockPrismaService.club_sections.findMany.mockResolvedValue([
        {
          club_section_id: 42,
          club_type_id: 2,
          clubs: { club_id: 7, name: 'Club Sur' },
          club_types: { name: 'Conquistadores' },
        },
      ]);

      const result = await service.getAuthorizedClubTargets(SENT_BY);

      expect(result).toEqual({
        data: [
          {
            clubId: 7,
            clubName: 'Club Sur',
            sectionId: 42,
            sectionName: 'Conquistadores',
            instanceType: 'pathfinders',
            instanceId: 42,
            label: 'Club Sur · Conquistadores',
          },
        ],
      });
      expect(mockPrismaService.club_sections.findMany).toHaveBeenCalledWith({
        where: {
          club_section_id: {
            in: [42],
          },
          active: true,
        },
        select: {
          club_section_id: true,
          club_type_id: true,
          clubs: {
            select: {
              club_id: true,
              name: true,
            },
          },
          club_types: {
            select: {
              name: true,
            },
          },
        },
      });
    });

    it('returns empty data when actor has no active assignment scope', async () => {
      mockAuthorizationContextService.resolveUserAuthorization.mockResolvedValue(
        {
          profile: { user_id: SENT_BY },
          authorization: buildAuthorizationSnapshot({
            assignmentId: null,
            activePermissions: ['notifications:club'],
          }),
        } as any,
      );

      const result = await service.getAuthorizedClubTargets(SENT_BY);

      expect(result).toEqual({ data: [] });
      expect(mockPrismaService.club_sections.findMany).not.toHaveBeenCalled();
    });

    it('omits active assignment target when club type cannot be mapped safely', async () => {
      mockAuthorizationContextService.resolveUserAuthorization.mockResolvedValue(
        {
          profile: { user_id: SENT_BY },
          authorization: buildAuthorizationSnapshot({
            assignmentId: 'assignment-unknown',
            activePermissions: ['notifications:club'],
            clubSectionId: 55,
            clubId: 9,
            clubName: 'Club Experimental',
            clubTypeName: 'Experimental',
          }),
        } as any,
      );
      mockPrismaService.club_sections.findMany.mockResolvedValue([
        {
          club_section_id: 55,
          club_type_id: 99,
          name: 'Experimental',
          clubs: { club_id: 9, name: 'Club Experimental' },
          club_types: { name: 'Experimental' },
        },
      ]);

      const result = await service.getAuthorizedClubTargets(SENT_BY);

      expect(result).toEqual({ data: [] });
    });

    it('maps club target instance type from club type name before numeric id fallback', async () => {
      mockAuthorizationContextService.resolveUserAuthorization.mockResolvedValue(
        {
          profile: { user_id: SENT_BY },
          authorization: buildAuthorizationSnapshot({
            assignmentId: 'assignment-master',
            activePermissions: ['notifications:club'],
            clubSectionId: 77,
            clubId: 12,
            clubName: 'Club Norte',
            clubTypeName: 'Guías Mayores',
          }),
        } as any,
      );
      mockPrismaService.club_sections.findMany.mockResolvedValue([
        {
          club_section_id: 77,
          club_type_id: 99,
          name: null,
          clubs: { club_id: 12, name: 'Club Norte' },
          club_types: { name: 'Guías Mayores' },
        },
      ]);

      const result = await service.getAuthorizedClubTargets(SENT_BY);

      expect(result.data).toEqual([
        expect.objectContaining({
          sectionId: 77,
          sectionName: 'Guías Mayores',
          instanceType: 'master_guilds',
          instanceId: 77,
        }),
      ]);
    });
  });

  // ---------------------------------------------------------------------------
  // sendToUser
  // ---------------------------------------------------------------------------
  describe('sendToUser', () => {
    const dto = {
      userId: 'user-1',
      title: 'Hola',
      body: 'Mensaje de prueba',
    };

    it('should create delivery and return success even when user has no FCM tokens (regression: inbox must not depend on tokens)', async () => {
      // This is the exact scenario that was silently broken: admin sends to a
      // user who has never logged in from mobile (no registered FCM tokens).
      // Expected: delivery row created, success: true, push skipped gracefully.
      mockPrismaService.user_fcm_tokens.findMany.mockResolvedValue([]);

      const result = await service.sendToUser(dto, SENT_BY);

      // Must succeed — the inbox is the source of truth
      expect(result).toMatchObject({ success: true, skippedPush: true });
      // FCM multicast must NOT have been called
      expect(mockSendEachForMulticast).not.toHaveBeenCalled();
      // Delivery + log must have been persisted
      expect(mockPrismaService.$transaction).toHaveBeenCalled();
      expect(
        mockPrismaService.notification_deliveries.create,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ user_id: dto.userId }),
        }),
      );
    });

    it('should send notification and return success counts', async () => {
      mockPrismaService.user_fcm_tokens.findMany.mockResolvedValue([
        { token: 'token-a' },
        { token: 'token-b' },
      ]);
      mockSendEachForMulticast.mockResolvedValue({
        successCount: 2,
        failureCount: 0,
        responses: [{ success: true }, { success: true }],
      });

      const result = await service.sendToUser(dto, SENT_BY);

      expect(mockSendEachForMulticast).toHaveBeenCalledWith(
        expect.objectContaining({
          tokens: ['token-a', 'token-b'],
          notification: { title: dto.title, body: dto.body },
        }),
      );
      expect(result).toMatchObject({
        success: true,
        successCount: 2,
        failureCount: 0,
      });
      expect(mockPrismaService.notification_logs.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ type: 'USER', sent_by: SENT_BY }),
        }),
      );
      expect(mockPrismaService.notification_logs.update).toHaveBeenCalledWith({
        where: { log_id: 1 },
        data: { tokens_sent: 2, tokens_failed: 0 },
      });
    });

    it('should deactivate invalid tokens on FCM failure', async () => {
      mockPrismaService.user_fcm_tokens.findMany.mockResolvedValue([
        { token: 'token-good' },
        { token: 'token-bad' },
      ]);
      mockSendEachForMulticast.mockResolvedValue({
        successCount: 1,
        failureCount: 1,
        responses: [
          { success: true },
          {
            success: false,
            error: { code: 'messaging/registration-token-not-registered' },
          },
        ],
      });
      mockPrismaService.user_fcm_tokens.updateMany.mockResolvedValue({
        count: 1,
      });

      const result = await service.sendToUser(dto, SENT_BY);

      expect(mockPrismaService.user_fcm_tokens.updateMany).toHaveBeenCalledWith(
        {
          where: { token: { in: ['token-bad'] } },
          data: { active: false },
        },
      );
      expect(result).toMatchObject({
        success: true,
        successCount: 1,
        failureCount: 1,
      });
    });

    it('sends tokens and fids in one payload and maps failures back per kind', async () => {
      mockPrismaService.user_fcm_tokens.findMany.mockResolvedValue([
        { token: 'fid-a', kind: 'fid' },
        { token: 'tok-a', kind: 'token' },
        { token: 'fid-b', kind: 'fid' },
        { token: 'tok-b', kind: 'token' },
      ]);
      // Response order: tok-a, tok-b, fid-a, fid-b
      mockSendEachForMulticast.mockResolvedValue({
        successCount: 2,
        failureCount: 2,
        responses: [
          { success: true },
          {
            success: false,
            error: { code: 'messaging/registration-token-not-registered' },
          },
          {
            success: false,
            error: { code: 'messaging/installation-id-not-registered' },
          },
          { success: true },
        ],
      });
      mockPrismaService.user_fcm_tokens.updateMany.mockResolvedValue({
        count: 2,
      });

      await service.sendToUser(dto, SENT_BY);

      expect(mockSendEachForMulticast).toHaveBeenCalledWith(
        expect.objectContaining({
          tokens: ['tok-a', 'tok-b'],
          fids: ['fid-a', 'fid-b'],
        }),
      );
      expect(mockPrismaService.user_fcm_tokens.updateMany).toHaveBeenCalledWith(
        {
          where: { token: { in: ['tok-b', 'fid-a'] } },
          data: { active: false },
        },
      );
    });

    it('treats installation-id-not-registered as permanent for a FID-only user', async () => {
      mockPrismaService.user_fcm_tokens.findMany.mockResolvedValue([
        { token: 'fid-dead', kind: 'fid' },
      ]);
      mockSendEachForMulticast.mockResolvedValue({
        successCount: 0,
        failureCount: 1,
        responses: [
          {
            success: false,
            error: { code: 'messaging/installation-id-not-registered' },
          },
        ],
      });
      mockPrismaService.user_fcm_tokens.updateMany.mockResolvedValue({
        count: 1,
      });

      await service.sendToUser(dto, SENT_BY);

      const arg = mockSendEachForMulticast.mock.calls[0][0];
      expect(arg.fids).toEqual(['fid-dead']);
      expect(arg).not.toHaveProperty('tokens');
      expect(mockPrismaService.user_fcm_tokens.updateMany).toHaveBeenCalledWith(
        {
          where: { token: { in: ['fid-dead'] } },
          data: { active: false },
        },
      );
    });

    it('should not call updateMany when all tokens succeed', async () => {
      mockPrismaService.user_fcm_tokens.findMany.mockResolvedValue([
        { token: 'token-a' },
      ]);
      mockSendEachForMulticast.mockResolvedValue({
        successCount: 1,
        failureCount: 0,
        responses: [{ success: true }],
      });

      await service.sendToUser(dto, SENT_BY);

      expect(
        mockPrismaService.user_fcm_tokens.updateMany,
      ).not.toHaveBeenCalled();
    });

    it('should still create inbox delivery when Firebase has no initialized apps', async () => {
      (firebaseAdminMock.getApps as jest.Mock).mockReturnValue([]);
      mockPrismaService.user_fcm_tokens.findMany.mockResolvedValue([
        { token: 'token-a' },
      ]);

      const result = await service.sendToUser(dto, SENT_BY);

      expect(result).toMatchObject({
        success: true,
        successCount: 0,
        failureCount: 0,
        skippedPush: true,
      });
      expect(mockSendEachForMulticast).not.toHaveBeenCalled();
      expect(mockPrismaService.notification_logs.create).toHaveBeenCalled();
      expect(
        mockPrismaService.notification_deliveries.create,
      ).toHaveBeenCalled();
    });
  });

  // ---------------------------------------------------------------------------
  // broadcast
  // ---------------------------------------------------------------------------
  describe('broadcast', () => {
    const dto = { title: 'Aviso', body: 'Mensaje global' };

    it('should return failure when no active users exist', async () => {
      mockPrismaService.users.findMany.mockResolvedValue([]);

      const result = await service.broadcast(dto, SENT_BY);

      expect(result).toEqual({ success: false, message: 'No active users' });
      expect(mockPrismaService.user_fcm_tokens.findMany).not.toHaveBeenCalled();
      expect(mockSendEachForMulticast).not.toHaveBeenCalled();
    });

    it('should create deliveries for all active users even when none have FCM tokens', async () => {
      // Regression: broadcast to users with no registered devices must still
      // create delivery rows so the inbox is populated.
      mockPrismaService.users.findMany.mockResolvedValue([
        { user_id: 'user-1' },
        { user_id: 'user-2' },
      ]);
      mockPrismaService.user_fcm_tokens.findMany.mockResolvedValue([]);

      const result = await service.broadcast(dto, SENT_BY);

      expect(result).toMatchObject({
        success: true,
        skippedPush: true,
        deliveriesCreated: 2,
      });
      expect(mockSendEachForMulticast).not.toHaveBeenCalled();
      expect(mockPrismaService.$transaction).toHaveBeenCalled();
      expect(
        mockPrismaService.notification_deliveries.createMany,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.arrayContaining([
            expect.objectContaining({ user_id: 'user-1' }),
            expect.objectContaining({ user_id: 'user-2' }),
          ]),
        }),
      );
    });

    it('should broadcast to all active users and push to those with tokens', async () => {
      mockPrismaService.users.findMany.mockResolvedValue([
        { user_id: 'user-1' },
        { user_id: 'user-2' },
      ]);
      mockPrismaService.user_fcm_tokens.findMany.mockResolvedValue([
        { token: 'tok-1' },
        { token: 'tok-2' },
      ]);
      mockSendEachForMulticast.mockResolvedValue({
        successCount: 2,
        failureCount: 0,
        responses: [],
      });

      const result = await service.broadcast(dto, SENT_BY);

      expect(mockSendEachForMulticast).toHaveBeenCalledTimes(1);
      expect(result).toMatchObject({
        success: true,
        successCount: 2,
        failureCount: 0,
      });
      expect(mockPrismaService.notification_logs.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            type: 'BROADCAST',
            sent_by: SENT_BY,
          }),
        }),
      );
    });

    it('should send in multiple batches when tokens exceed 500', async () => {
      // 510 users, 510 tokens → 2 batches (500 + 10)
      const users = Array.from({ length: 510 }, (_, i) => ({
        user_id: `user-${i}`,
      }));
      const tokens = Array.from({ length: 510 }, (_, i) => ({
        token: `tok-${i}`,
      }));
      mockPrismaService.users.findMany.mockResolvedValue(users);
      mockPrismaService.user_fcm_tokens.findMany.mockResolvedValue(tokens);
      mockSendEachForMulticast
        .mockResolvedValueOnce({
          successCount: 500,
          failureCount: 0,
          responses: [],
        })
        .mockResolvedValueOnce({
          successCount: 10,
          failureCount: 0,
          responses: [],
        });

      const result = await service.broadcast(dto, SENT_BY);

      expect(mockSendEachForMulticast).toHaveBeenCalledTimes(2);
      expect(result).toMatchObject({
        success: true,
        successCount: 510,
        failureCount: 0,
      });
    });

    it('should create broadcast deliveries when Firebase has no initialized apps', async () => {
      (firebaseAdminMock.getApps as jest.Mock).mockReturnValue([]);
      mockPrismaService.users.findMany.mockResolvedValue([
        { user_id: 'user-1' },
        { user_id: 'user-2' },
      ]);
      mockPrismaService.user_fcm_tokens.findMany.mockResolvedValue([
        { token: 'tok-1' },
      ]);

      const result = await service.broadcast(dto, SENT_BY);

      expect(result).toMatchObject({
        success: true,
        successCount: 0,
        failureCount: 0,
        deliveriesCreated: 2,
        skippedPush: true,
      });
      expect(mockSendEachForMulticast).not.toHaveBeenCalled();
      expect(mockPrismaService.notification_logs.create).toHaveBeenCalled();
      expect(
        mockPrismaService.notification_deliveries.createMany,
      ).toHaveBeenCalled();
    });

    it('should create one notification log and enqueue broadcast chunk jobs in queue mode', async () => {
      mockPrismaService.users.findMany
        .mockResolvedValueOnce([
          { user_id: 'user-1' },
          { user_id: 'user-2' },
          { user_id: 'user-3' },
        ])
        .mockResolvedValueOnce([]);

      mockPrismaService.notification_logs.create.mockResolvedValue({
        log_id: 321,
      });

      service = await buildService(true);

      const result = await service.broadcast(dto, SENT_BY, 'admin:broadcast');

      expect(mockPrismaService.notification_logs.create).toHaveBeenCalledTimes(
        1,
      );
      expect(mockPrismaService.notification_logs.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            type: 'BROADCAST',
            target_type: 'all',
            sent_by: SENT_BY,
          }),
        }),
      );

      expect(mockNotificationsQueue.add).toHaveBeenCalledTimes(1);
      expect(mockNotificationsQueue.add).toHaveBeenCalledWith(
        BROADCAST_CHUNK_JOB,
        expect.objectContaining({
          logId: 321,
          userIds: ['user-1', 'user-2', 'user-3'],
        }),
        expect.anything(),
      );

      expect(result).toMatchObject({
        success: true,
        queued: true,
        logId: 321,
        deliveriesCreated: 3,
      });
    });

    it('should chunk large broadcast targets into multiple chunk jobs with the same logId', async () => {
      const bigUsers = Array.from({ length: 1200 }, (_, i) => ({
        user_id: `user-${i}`,
      }));

      mockPrismaService.users.findMany
        .mockResolvedValueOnce(bigUsers)
        .mockResolvedValueOnce([]);
      mockPrismaService.notification_logs.create.mockResolvedValue({
        log_id: 777,
      });

      service = await buildService(true);
      const result = await service.broadcast(dto, SENT_BY, 'admin:broadcast');

      expect(mockNotificationsQueue.add).toHaveBeenCalledTimes(3);
      for (const call of mockNotificationsQueue.add.mock.calls) {
        expect(call[0]).toBe(BROADCAST_CHUNK_JOB);
        expect(call[1].logId).toBe(777);
      }

      const chunkSizes = mockNotificationsQueue.add.mock.calls.map(
        (call) => call[1].userIds.length,
      );
      expect(chunkSizes).toEqual([500, 500, 200]);

      expect(result.deliveriesCreated).toBe(1200);
    });

    it('should reject queue-backed broadcast in production when queue is not available', async () => {
      const previousNodeEnv = process.env.NODE_ENV;
      process.env.NODE_ENV = 'production';

      mockPrismaService.users.findMany.mockResolvedValue([
        { user_id: 'user-1' },
        { user_id: 'user-2' },
      ]);

      await expect(
        service.broadcast(dto, SENT_BY, 'admin:broadcast'),
      ).rejects.toMatchObject({
        code: ErrorCode.NOTIF_BROADCAST_QUEUE_UNAVAILABLE,
      });

      process.env.NODE_ENV = previousNodeEnv;
    });
  });

  // ---------------------------------------------------------------------------
  // sendToClubMembers
  // ---------------------------------------------------------------------------
  describe('sendToClubMembers', () => {
    const clubSectionId = 42;
    const dto = { title: 'Club', body: 'Reunión hoy' };

    it('should reject club sends when the active assignment does not match the target section', async () => {
      mockPrismaService.club_role_assignments.findMany.mockResolvedValue([
        { user_id: 'user-1' },
      ]);
      mockPrismaService.user_fcm_tokens.findMany.mockResolvedValue([]);
      mockAuthorizationContextService.resolveUserAuthorization.mockResolvedValueOnce(
        {
          profile: { user_id: SENT_BY },
          authorization: buildAuthorizationSnapshot({
            assignmentId: 'assignment-1',
            activePermissions: ['notifications:club'],
            clubSectionId: 11,
            clubId: 7,
            clubTypeName: 'adventurers',
            localFieldId: 10,
            unionId: 20,
            countryId: 30,
          }),
        } as any,
      );

      await expect(
        service.sendToClubMembers(clubSectionId, dto, SENT_BY),
      ).rejects.toMatchObject({ code: ErrorCode.NOTIF_SEND_FORBIDDEN });

      expect(
        mockPrismaService.club_role_assignments.findMany,
      ).not.toHaveBeenCalled();
      expect(mockPrismaService.notification_logs.create).not.toHaveBeenCalled();
    });

    it('should reject club sends when route instance type does not match the target section type', async () => {
      mockPrismaService.club_sections.findFirst.mockResolvedValue({
        club_section_id: clubSectionId,
        club_type_id: 2,
        club_types: { name: 'Conquistadores' },
      });

      await expect(
        service.sendToClubMembers(
          clubSectionId,
          dto,
          SENT_BY,
          'admin:club_send',
          'adventurers',
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.NOTIF_TARGET_TYPE_MISMATCH,
      });

      expect(
        mockPrismaService.club_role_assignments.findMany,
      ).not.toHaveBeenCalled();
      expect(mockPrismaService.notification_logs.create).not.toHaveBeenCalled();
    });

    it('should allow club sends when route instance type matches the target section type', async () => {
      mockPrismaService.club_sections.findFirst.mockResolvedValue({
        club_section_id: clubSectionId,
        club_type_id: 2,
        club_types: { name: 'Conquistadores' },
      });
      mockPrismaService.club_role_assignments.findMany.mockResolvedValue([]);

      const result = await service.sendToClubMembers(
        clubSectionId,
        dto,
        SENT_BY,
        'admin:club_send',
        'pathfinders',
      );

      expect(result).toEqual({ success: false, message: 'No members found' });
      expect(mockPrismaService.club_sections.findFirst).toHaveBeenCalledWith({
        where: { club_section_id: clubSectionId, active: true },
        select: {
          club_section_id: true,
          club_type_id: true,
          club_types: {
            select: {
              name: true,
            },
          },
        },
      });
      expect(
        mockPrismaService.club_role_assignments.findMany,
      ).toHaveBeenCalled();
    });

    it('should not resolve system callers through user authorization and should still send to club members', async () => {
      mockPrismaService.club_role_assignments.findMany.mockResolvedValue([
        { user_id: 'user-1' },
      ]);
      mockPrismaService.user_fcm_tokens.findMany.mockResolvedValue([]);
      mockAuthorizationContextService.resolveUserAuthorization.mockImplementation(
        async (userId: string) => {
          if (userId === 'system') {
            throw new Error('system user must not be resolved');
          }

          return {
            profile: { user_id: userId },
            authorization: buildAuthorizationSnapshot({
              assignmentId: 'assignment-1',
              activePermissions: ['notifications:club'],
              clubSectionId,
              clubId: 7,
              clubTypeName: 'adventurers',
              localFieldId: 10,
              unionId: 20,
              countryId: 30,
            }),
          } as any;
        },
      );

      const result = await service.sendToClubMembers(
        clubSectionId,
        dto,
        'system',
      );

      expect(result).toMatchObject({
        success: true,
        skippedPush: true,
        memberCount: 1,
      });
      expect(
        mockAuthorizationContextService.resolveUserAuthorization,
      ).not.toHaveBeenCalledWith('system');
      expect(
        mockPrismaService.club_role_assignments.findMany,
      ).toHaveBeenCalled();
    });

    it('should return failure when club section has no active members', async () => {
      mockPrismaService.club_role_assignments.findMany.mockResolvedValue([]);

      const result = await service.sendToClubMembers(
        clubSectionId,
        dto,
        SENT_BY,
      );

      expect(result).toEqual({ success: false, message: 'No members found' });
      expect(mockPrismaService.user_fcm_tokens.findMany).not.toHaveBeenCalled();
    });

    it('should create deliveries and return success when members have no active FCM tokens', async () => {
      // Regression: club members without registered devices must still get
      // delivery rows so their inbox is populated when they open the app.
      mockPrismaService.club_role_assignments.findMany.mockResolvedValue([
        { user_id: 'user-1' },
        { user_id: 'user-2' },
      ]);
      mockPrismaService.user_fcm_tokens.findMany.mockResolvedValue([]);

      const result = await service.sendToClubMembers(
        clubSectionId,
        dto,
        SENT_BY,
      );

      expect(result).toMatchObject({
        success: true,
        skippedPush: true,
        memberCount: 2,
      });
      expect(mockSendEachForMulticast).not.toHaveBeenCalled();
      expect(mockPrismaService.$transaction).toHaveBeenCalled();
      expect(
        mockPrismaService.notification_deliveries.createMany,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.arrayContaining([
            expect.objectContaining({ user_id: 'user-1' }),
            expect.objectContaining({ user_id: 'user-2' }),
          ]),
        }),
      );
    });

    it('should send notifications to all club members with active tokens', async () => {
      mockPrismaService.club_role_assignments.findMany.mockResolvedValue([
        { user_id: 'user-1' },
        { user_id: 'user-2' },
      ]);
      mockPrismaService.user_fcm_tokens.findMany.mockResolvedValue([
        { token: 'tok-1' },
        { token: 'tok-2' },
        { token: 'tok-3' },
      ]);
      mockSendEachForMulticast.mockResolvedValue({
        successCount: 3,
        failureCount: 0,
        responses: [],
      });

      const result = await service.sendToClubMembers(
        clubSectionId,
        dto,
        SENT_BY,
      );

      expect(
        mockPrismaService.club_role_assignments.findMany,
      ).toHaveBeenCalledWith({
        where: {
          club_section_id: clubSectionId,
          active: true,
          status: 'active',
        },
        select: { user_id: true },
      });
      expect(mockPrismaService.user_fcm_tokens.findMany).toHaveBeenCalledWith({
        where: { user_id: { in: ['user-1', 'user-2'] }, active: true },
        select: { token: true, kind: true },
      });
      expect(result).toMatchObject({
        success: true,
        successCount: 3,
        failureCount: 0,
        memberCount: 2,
      });
      expect(mockPrismaService.notification_logs.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            type: 'CLUB',
            sent_by: SENT_BY,
            tokens_sent: 0,
          }),
        }),
      );
    });

    it('should send in batches when club has more than 500 tokens', async () => {
      const members = Array.from({ length: 5 }, (_, i) => ({
        user_id: `user-${i}`,
      }));
      const tokens = Array.from({ length: 510 }, (_, i) => ({
        token: `tok-${i}`,
      }));

      mockPrismaService.club_role_assignments.findMany.mockResolvedValue(
        members,
      );
      mockPrismaService.user_fcm_tokens.findMany.mockResolvedValue(tokens);
      mockSendEachForMulticast
        .mockResolvedValueOnce({
          successCount: 500,
          failureCount: 0,
          responses: [],
        })
        .mockResolvedValueOnce({
          successCount: 10,
          failureCount: 0,
          responses: [],
        });

      const result = await service.sendToClubMembers(
        clubSectionId,
        dto,
        SENT_BY,
      );

      expect(mockSendEachForMulticast).toHaveBeenCalledTimes(2);
      expect(result).toMatchObject({
        success: true,
        successCount: 510,
        failureCount: 0,
        memberCount: 5,
      });
    });

    it('should create club deliveries when Firebase has no initialized apps', async () => {
      (firebaseAdminMock.getApps as jest.Mock).mockReturnValue([]);
      mockPrismaService.club_role_assignments.findMany.mockResolvedValue([
        { user_id: 'user-1' },
      ]);
      mockPrismaService.user_fcm_tokens.findMany.mockResolvedValue([
        { token: 'tok-1' },
      ]);

      const result = await service.sendToClubMembers(
        clubSectionId,
        dto,
        SENT_BY,
      );

      expect(result).toMatchObject({
        success: true,
        successCount: 0,
        failureCount: 0,
        memberCount: 1,
        skippedPush: true,
      });
      expect(mockSendEachForMulticast).not.toHaveBeenCalled();
      expect(mockPrismaService.notification_logs.create).toHaveBeenCalled();
      expect(
        mockPrismaService.notification_deliveries.createMany,
      ).toHaveBeenCalled();
    });
  });

  // ---------------------------------------------------------------------------
  // getNotificationHistory
  // ---------------------------------------------------------------------------
  describe('getNotificationHistory', () => {
    const CALLER_ID = '00000000-0000-0000-0000-000000000099';
    const DELIVERY_ID = '00000000-0000-0000-0000-000000000088';

    it('regular user: should query notification_deliveries (not notification_logs)', async () => {
      mockAuthorizationContextService.hasAnyGlobalRole.mockResolvedValue(false);

      const mockDeliveries = [
        {
          delivery_id: DELIVERY_ID,
          log_id: 1,
          user_id: CALLER_ID,
          read_at: null,
          created_at: new Date(),
          notification_log: {
            log_id: 1,
            title: 'Test',
            body: 'Body',
            type: 'SECTION_ROLE',
            target_type: 'section_role',
            source: null,
            created_at: new Date(),
          },
        },
      ];
      mockPrismaService.notification_deliveries.findMany.mockResolvedValue(
        mockDeliveries,
      );
      mockPrismaService.notification_deliveries.count.mockResolvedValue(1);

      const result = await service.getNotificationHistory(CALLER_ID, 1, 20);

      expect(
        mockAuthorizationContextService.hasAnyGlobalRole,
      ).toHaveBeenCalledWith(CALLER_ID, [
        'admin',
        'super-admin',
        'assistant-admin',
      ]);
      // Must NOT query notification_logs directly for regular users
      expect(
        mockPrismaService.notification_logs.findMany,
      ).not.toHaveBeenCalled();
      expect(
        mockPrismaService.notification_deliveries.findMany,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { user_id: CALLER_ID },
          include: { notification_log: true },
          orderBy: { created_at: 'desc' },
        }),
      );
      expect(result.data[0]).toMatchObject({
        delivery_id: DELIVERY_ID,
        read_at: null,
        title: 'Test',
        type: 'SECTION_ROLE',
      });
      expect(result.total).toBe(1);
    });

    describe('regular user inbox target_id', () => {
      const delivery = (
        target_type: string,
        target_id: string | null,
        log_id = 1,
      ) => ({
        delivery_id: `delivery-${log_id}`,
        log_id,
        user_id: CALLER_ID,
        read_at: null,
        created_at: new Date('2026-10-28T15:04:00.000Z'),
        notification_log: {
          log_id,
          title: 'T',
          body: 'B',
          type: 'X',
          target_type,
          target_id,
          source: 'membership_requests:new_request',
          created_at: new Date(),
        },
      });

      const history = async (rows: ReturnType<typeof delivery>[]) => {
        mockAuthorizationContextService.hasAnyGlobalRole.mockResolvedValue(
          false,
        );
        mockPrismaService.notification_deliveries.findMany.mockResolvedValue(
          rows,
        );
        mockPrismaService.notification_deliveries.count.mockResolvedValue(
          rows.length,
        );
        return service.getNotificationHistory(CALLER_ID, 1, 20);
      };

      it('exposes the club section id for section_role and club_section, next to the unchanged fields', async () => {
        const result = await history([
          delivery('section_role', '166', 1),
          delivery('club_section', '42', 2),
        ]);

        expect(result.data[0]).toEqual({
          delivery_id: 'delivery-1',
          read_at: null,
          created_at: new Date('2026-10-28T15:04:00.000Z'),
          log_id: 1,
          title: 'T',
          body: 'B',
          type: 'X',
          target_type: 'section_role',
          target_id: '166',
          source: 'membership_requests:new_request',
        });
        expect(result.data[1]).toMatchObject({
          target_type: 'club_section',
          target_id: '42',
        });
      });

      it('exposes the recipient own user id, and drops any other user id', async () => {
        const result = await history([
          delivery('user', CALLER_ID, 1),
          delivery('user', '00000000-0000-0000-0000-0000000000ff', 2),
        ]);

        expect(result.data[0].target_id).toBe(CALLER_ID);
        expect(result.data[1].target_id).toBeNull();
      });

      it('nulls target_id for all, global_role, unknown types and missing ids', async () => {
        const result = await history([
          delivery('all', null, 1),
          delivery('global_role', '7', 2),
          delivery('something_new', '9', 3),
          delivery('section_role', null, 4),
        ]);

        expect(result.data.map((item) => item.target_id)).toEqual([
          null,
          null,
          null,
          null,
        ]);
      });
    });

    it('admin user with local-field scope should include system logs delivered to that territory and exclude others', async () => {
      mockAuthorizationContextService.hasAnyGlobalRole.mockResolvedValue(true);
      mockAuthorizationContextService.resolveUserAuthorization.mockResolvedValue(
        {
          profile: { user_id: CALLER_ID, local_field_id: 10 },
          authorization: buildAuthorizationSnapshot({
            globalPermissions: ['notifications:club'],
            globalRoleName: 'admin',
            localFieldId: 10,
            countryId: 30,
          }),
        } as any,
      );

      const logs = [
        {
          log_id: 7,
          title: 'Local field alert',
          body: 'Allowed',
          type: 'BROADCAST',
          target_type: 'club_section',
          target_id: '42',
          sent_by: null,
          tokens_sent: 3,
          tokens_failed: 0,
          created_at: new Date(),
          deliveries: [
            {
              user: {
                user_id: CALLER_ID,
                local_field_id: 10,
                name: 'Admin',
                paternal_last_name: null,
                email: 'local@test.com',
              },
            },
          ],
        },
        {
          log_id: 8,
          title: 'Other field alert',
          body: 'Should stay hidden',
          type: 'BROADCAST',
          target_type: 'club_section',
          target_id: '99',
          sent_by: null,
          tokens_sent: 2,
          tokens_failed: 0,
          created_at: new Date(),
          deliveries: [
            {
              user: {
                user_id: '00000000-0000-0000-0000-000000000777',
                local_field_id: 99,
                name: 'Other Admin',
                paternal_last_name: null,
                email: 'other@test.com',
              },
            },
          ],
        },
      ];

      mockPrismaService.notification_logs.findMany.mockImplementation(
        async ({ where }) =>
          logs.filter((log) =>
            log.deliveries?.some(
              (delivery) =>
                delivery.user?.local_field_id ===
                where?.deliveries?.some?.user?.local_field_id,
            ),
          ),
      );
      mockPrismaService.notification_logs.count.mockImplementation(
        async ({ where }) =>
          logs.filter((log) =>
            log.deliveries?.some(
              (delivery) =>
                delivery.user?.local_field_id ===
                where?.deliveries?.some?.user?.local_field_id,
            ),
          ).length,
      );

      const result = await service.getNotificationHistory(CALLER_ID, 1, 20);

      expect(mockPrismaService.notification_logs.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            deliveries: {
              some: {
                user: {
                  local_field_id: 10,
                },
              },
            },
          },
        }),
      );
      expect(result.data).toHaveLength(1);
      expect(result.data[0]).toMatchObject({
        log_id: 7,
        title: 'Local field alert',
      });
      expect(result.total).toBe(1);
    });

    it('admin user with broader union scope should not be narrowed to local-field and should include system logs from that union', async () => {
      mockAuthorizationContextService.hasAnyGlobalRole.mockResolvedValue(true);
      mockAuthorizationContextService.resolveUserAuthorization.mockResolvedValue(
        {
          profile: { user_id: CALLER_ID, local_field_id: 10, union_id: 20 },
          authorization: buildAuthorizationSnapshot({
            globalPermissions: ['notifications:club'],
            globalRoleName: 'admin',
            localFieldId: 10,
            unionId: 20,
            countryId: 30,
          }),
        } as any,
      );

      const logs = [
        {
          log_id: 11,
          title: 'Union system alert',
          body: 'Allowed for union',
          type: 'CLUB',
          target_type: 'club_section',
          target_id: '88',
          sent_by: null,
          tokens_sent: 1,
          tokens_failed: 0,
          created_at: new Date(),
          deliveries: [
            {
              user: { user_id: 'user-union', union_id: 20, local_field_id: 11 },
            },
          ],
        },
        {
          log_id: 12,
          title: 'Local field only alert',
          body: 'Should be hidden for union scope when it belongs to another field',
          type: 'CLUB',
          target_type: 'club_section',
          target_id: '99',
          sent_by: null,
          tokens_sent: 1,
          tokens_failed: 0,
          created_at: new Date(),
          deliveries: [
            {
              user: {
                user_id: 'user-local',
                union_id: 999,
                local_field_id: 10,
              },
            },
          ],
        },
      ];

      mockPrismaService.notification_logs.findMany.mockImplementation(
        async ({ where }) =>
          logs.filter(
            (log) =>
              log.deliveries?.some(
                (delivery) =>
                  delivery.user?.union_id ===
                  where?.deliveries?.some?.user?.union_id,
              ) ||
              log.deliveries?.some(
                (delivery) =>
                  delivery.user?.local_field_id ===
                  where?.deliveries?.some?.user?.local_field_id,
              ),
          ),
      );
      mockPrismaService.notification_logs.count.mockImplementation(
        async ({ where }) =>
          logs.filter(
            (log) =>
              log.deliveries?.some(
                (delivery) =>
                  delivery.user?.union_id ===
                  where?.deliveries?.some?.user?.union_id,
              ) ||
              log.deliveries?.some(
                (delivery) =>
                  delivery.user?.local_field_id ===
                  where?.deliveries?.some?.user?.local_field_id,
              ),
          ).length,
      );

      const result = await service.getNotificationHistory(CALLER_ID, 1, 20);

      expect(mockPrismaService.notification_logs.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            deliveries: {
              some: {
                user: {
                  union_id: 20,
                },
              },
            },
          },
        }),
      );
      expect(result.data).toHaveLength(1);
      expect(result.data[0]).toMatchObject({
        log_id: 11,
        title: 'Union system alert',
      });
      expect(result.total).toBe(1);
    });

    it('admin user: should return all logs with user relation included', async () => {
      mockAuthorizationContextService.hasAnyGlobalRole.mockResolvedValue(true);
      mockAuthorizationContextService.resolveUserAuthorization.mockResolvedValue(
        {
          profile: { user_id: SENT_BY },
          authorization: buildAuthorizationSnapshot({
            globalPermissions: ['notifications:club'],
            globalRoleName: 'super-admin',
            countryId: 30,
          }),
        } as any,
      );

      const mockLogs = [
        {
          log_id: 2,
          title: 'Broadcast',
          body: 'Global',
          type: 'BROADCAST',
          target_type: 'all',
          target_id: null,
          sent_by: SENT_BY,
          tokens_sent: 10,
          tokens_failed: 0,
          created_at: new Date(),
          users: {
            user_id: SENT_BY,
            name: 'Admin',
            paternal_last_name: null,
            email: 'a@b.com',
          },
        },
      ];
      mockPrismaService.notification_logs.findMany.mockResolvedValue(mockLogs);
      mockPrismaService.notification_logs.count.mockResolvedValue(1);

      const result = await service.getNotificationHistory(SENT_BY, 1, 20);

      expect(mockPrismaService.notification_logs.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {},
          include: expect.objectContaining({ users: expect.any(Object) }),
        }),
      );
      // Admin path should NOT touch notification_deliveries
      expect(
        mockPrismaService.notification_deliveries.findMany,
      ).not.toHaveBeenCalled();
      expect(result).toEqual({
        data: mockLogs,
        total: 1,
        page: 1,
        limit: 20,
        totalPages: 1,
      });
    });
  });

  // ---------------------------------------------------------------------------
  // sendToSectionRole — delivery creation
  // ---------------------------------------------------------------------------
  describe('sendToSectionRole delivery creation', () => {
    const clubSectionId = 10;
    const roleNames = ['director'];
    const title = 'Alerta';
    const body = 'Reunión de directores';

    it('should create deliveries for each resolved user', async () => {
      mockPrismaService.club_role_assignments.findMany.mockResolvedValue([
        { user_id: 'user-1' },
        { user_id: 'user-2' },
      ]);
      mockPrismaService.user_fcm_tokens.findMany.mockResolvedValue([
        { token: 'tok-1' },
      ]);
      mockSendEachForMulticast.mockResolvedValue({
        successCount: 1,
        failureCount: 0,
        responses: [{ success: true }],
      });

      await service.sendToSectionRole(clubSectionId, roleNames, title, body);

      expect(mockPrismaService.$transaction).toHaveBeenCalled();
      expect(
        mockPrismaService.notification_deliveries.createMany,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.arrayContaining([
            expect.objectContaining({ user_id: 'user-1' }),
            expect.objectContaining({ user_id: 'user-2' }),
          ]),
          skipDuplicates: true,
        }),
      );
    });

    it('should not create deliveries when no users match the role', async () => {
      mockPrismaService.club_role_assignments.findMany.mockResolvedValue([]);

      await service.sendToSectionRole(clubSectionId, roleNames, title, body);

      expect(mockPrismaService.$transaction).not.toHaveBeenCalled();
      expect(
        mockPrismaService.notification_deliveries.createMany,
      ).not.toHaveBeenCalled();
    });

    it('should create deliveries even when resolved users have no FCM tokens', async () => {
      // Regression: role-based notification to users without registered devices
      // must still populate the inbox.
      mockPrismaService.club_role_assignments.findMany.mockResolvedValue([
        { user_id: 'user-1' },
        { user_id: 'user-2' },
      ]);
      mockPrismaService.user_fcm_tokens.findMany.mockResolvedValue([]);

      await service.sendToSectionRole(clubSectionId, roleNames, title, body);

      expect(mockPrismaService.$transaction).toHaveBeenCalled();
      expect(
        mockPrismaService.notification_deliveries.createMany,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.arrayContaining([
            expect.objectContaining({ user_id: 'user-1' }),
            expect.objectContaining({ user_id: 'user-2' }),
          ]),
          skipDuplicates: true,
        }),
      );
      expect(mockSendEachForMulticast).not.toHaveBeenCalled();
    });
  });

  // ---------------------------------------------------------------------------
  // FP3-03: no club data for a teen without a verified guardian / unknown age
  // ---------------------------------------------------------------------------
  describe('club data recipients (pending teen / unknown age)', () => {
    const ADULT_ID = '00000000-0000-0000-0000-0000000000a1';
    const ACTIVE_TEEN_ID = '00000000-0000-0000-0000-0000000000a2';
    const PENDING_TEEN_ID = '00000000-0000-0000-0000-0000000000a3';
    const UNKNOWN_AGE_ID = '00000000-0000-0000-0000-0000000000a4';
    const SECTION_ID = 42;

    const born = (years: number) =>
      new Date(Date.UTC(new Date().getUTCFullYear() - years, 5, 15));

    const userRow = (
      userId: string,
      facts: {
        birthday: Date | null;
        verifiedGuardian?: boolean;
        postRegistrationComplete?: boolean;
      },
    ) => ({
      user_id: userId,
      birthday: facts.birthday,
      country_id: null,
      supervised_login: null,
      dependent_profile: null,
      guardianships_as_dependent: facts.verifiedGuardian
        ? [{ guardianship_id: 'g-1' }]
        : [],
      access_panel: false,
      users_pr:
        facts.postRegistrationComplete === undefined
          ? null
          : { complete: facts.postRegistrationComplete },
      users_roles: [],
      account: [{ id: 'acc-1' }],
    });

    beforeEach(() => {
      mockPrismaService.users.findMany.mockResolvedValue([
        userRow(ADULT_ID, { birthday: born(30) }),
        userRow(ACTIVE_TEEN_ID, { birthday: born(15), verifiedGuardian: true }),
        userRow(PENDING_TEEN_ID, { birthday: born(15) }),
        userRow(UNKNOWN_AGE_ID, {
          birthday: null,
          postRegistrationComplete: false,
        }),
      ]);
      mockPrismaService.user_fcm_tokens.findMany.mockResolvedValue([]);
    });

    const assignments = [
      { user_id: ADULT_ID },
      { user_id: ACTIVE_TEEN_ID },
      { user_id: PENDING_TEEN_ID },
      { user_id: UNKNOWN_AGE_ID },
    ];

    it('club broadcast: includes an adult and an active teen, excludes a pending teen and an unknown-age account', async () => {
      mockPrismaService.club_role_assignments.findMany.mockResolvedValue(
        assignments,
      );

      const result = await service.sendToClubMembers(
        SECTION_ID,
        { title: 'Club', body: 'Reunión hoy' },
        SENT_BY,
      );

      expect(
        mockPrismaService.notification_deliveries.createMany,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          data: [
            { log_id: 1, user_id: ADULT_ID },
            { log_id: 1, user_id: ACTIVE_TEEN_ID },
          ],
        }),
      );
      expect(result).toMatchObject({ success: true, memberCount: 2 });
      expect(mockPreferencesService.filterAllowedUsers).toHaveBeenCalledWith(
        [ADULT_ID, ACTIVE_TEEN_ID],
        undefined,
      );
      // ONE gate query for the whole send, not one per recipient.
      expect(mockPrismaService.users.findMany).toHaveBeenCalledTimes(1);
    });

    it('club broadcast: a pending teen is not even a push target', async () => {
      mockPrismaService.club_role_assignments.findMany.mockResolvedValue(
        assignments,
      );

      await service.sendToClubMembers(
        SECTION_ID,
        { title: 'Club', body: 'Reunión hoy' },
        SENT_BY,
      );

      for (const [args] of mockPrismaService.user_fcm_tokens.findMany.mock
        .calls) {
        expect(args.where.user_id.in).not.toContain(PENDING_TEEN_ID);
        expect(args.where.user_id.in).not.toContain(UNKNOWN_AGE_ID);
      }
      expect(mockDependentPushRouter.routeAndSend.mock.calls[0][0]).toEqual([
        ADULT_ID,
        ACTIVE_TEEN_ID,
      ]);
    });

    it('club broadcast: only pending teens as members means nobody is notified', async () => {
      mockPrismaService.club_role_assignments.findMany.mockResolvedValue([
        { user_id: PENDING_TEEN_ID },
      ]);

      const result = await service.sendToClubMembers(
        SECTION_ID,
        { title: 'Club', body: 'Reunión hoy' },
        SENT_BY,
      );

      expect(result).toEqual({ success: false, message: 'No members found' });
      expect(mockPrismaService.notification_logs.create).not.toHaveBeenCalled();
    });

    it('section-role fan-out: a pending teen with the role is excluded', async () => {
      mockPrismaService.club_role_assignments.findMany.mockResolvedValue(
        assignments,
      );

      await service.sendToSectionRole(
        SECTION_ID,
        ['member'],
        'Alerta',
        'Cuerpo',
      );

      expect(
        mockPrismaService.notification_deliveries.createMany,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          data: [
            { log_id: 1, user_id: ADULT_ID },
            { log_id: 1, user_id: ACTIVE_TEEN_ID },
          ],
        }),
      );
    });

    it('personal family notices still reach a pending teen (sendToUser is not gated)', async () => {
      mockPrismaService.user_fcm_tokens.findMany.mockResolvedValue([
        { token: 'teen-token' },
      ]);
      mockSendEachForMulticast.mockResolvedValue({
        successCount: 1,
        failureCount: 0,
        responses: [{ success: true }],
      });

      await service.sendToUser(
        {
          userId: PENDING_TEEN_ID,
          title: 'Falta tu tutor',
          body: 'Vincula a un tutor',
        },
        'system',
        'family:pending_teen_reminder',
      );

      expect(
        mockPrismaService.notification_deliveries.create,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ user_id: PENDING_TEEN_ID }),
        }),
      );
      expect(mockSendEachForMulticast).toHaveBeenCalled();
      // No gate lookup happened for a personal notice.
      expect(mockPrismaService.users.findMany).not.toHaveBeenCalled();
    });

    it('guardian fan-out for a plain dependent (no account) is not filtered', async () => {
      const DEPENDENT_ID = '00000000-0000-0000-0000-0000000000a5';
      mockPrismaService.users.findMany.mockResolvedValue([
        { ...userRow(DEPENDENT_ID, { birthday: born(9) }), account: [] },
      ]);
      mockPrismaService.club_role_assignments.findMany.mockResolvedValue([
        { user_id: DEPENDENT_ID },
      ]);

      await service.sendToClubMembers(
        SECTION_ID,
        { title: 'Club', body: 'Reunión hoy' },
        SENT_BY,
      );

      expect(mockDependentPushRouter.routeAndSend.mock.calls[0][0]).toEqual([
        DEPENDENT_ID,
      ]);
      expect(
        mockPrismaService.notification_deliveries.createMany,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          data: [{ log_id: 1, user_id: DEPENDENT_ID }],
        }),
      );
    });
  });

  // ---------------------------------------------------------------------------
  // getUnreadCount
  // ---------------------------------------------------------------------------
  describe('getUnreadCount', () => {
    it('should return count of unread deliveries', async () => {
      mockPrismaService.notification_deliveries.count.mockResolvedValue(7);

      const result = await service.getUnreadCount('user-1');

      expect(
        mockPrismaService.notification_deliveries.count,
      ).toHaveBeenCalledWith({
        where: { user_id: 'user-1', read_at: null },
      });
      expect(result).toEqual({ count: 7 });
    });
  });

  // ---------------------------------------------------------------------------
  // markDeliveryRead
  // ---------------------------------------------------------------------------
  describe('markDeliveryRead', () => {
    const deliveryId = '00000000-0000-0000-0000-000000000001';
    const callerId = '00000000-0000-0000-0000-000000000002';

    it('should update read_at when delivery belongs to caller', async () => {
      const existingDelivery = {
        delivery_id: deliveryId,
        user_id: callerId,
        read_at: null,
      };
      mockPrismaService.notification_deliveries.findFirst.mockResolvedValue(
        existingDelivery,
      );
      mockPrismaService.notification_deliveries.update.mockResolvedValue({
        ...existingDelivery,
        read_at: new Date(),
      });

      const result = await service.markDeliveryRead(deliveryId, callerId);

      expect(
        mockPrismaService.notification_deliveries.findFirst,
      ).toHaveBeenCalledWith({
        where: { delivery_id: deliveryId, user_id: callerId },
      });
      expect(
        mockPrismaService.notification_deliveries.update,
      ).toHaveBeenCalledWith({
        where: { delivery_id: deliveryId },
        data: { read_at: expect.any(Date) },
      });
      expect(result.read_at).toBeTruthy();
    });

    it('should throw NotFoundException when delivery not found or belongs to another user', async () => {
      mockPrismaService.notification_deliveries.findFirst.mockResolvedValue(
        null,
      );

      await expect(
        service.markDeliveryRead(deliveryId, 'other-user'),
      ).rejects.toMatchObject({ code: ErrorCode.NOTIF_NOT_FOUND });
    });
  });

  // ---------------------------------------------------------------------------
  // markAllDeliveriesRead
  // ---------------------------------------------------------------------------
  describe('markAllDeliveriesRead', () => {
    it('should bulk update all unread deliveries and return count', async () => {
      mockPrismaService.notification_deliveries.updateMany.mockResolvedValue({
        count: 4,
      });

      const result = await service.markAllDeliveriesRead('user-1');

      expect(
        mockPrismaService.notification_deliveries.updateMany,
      ).toHaveBeenCalledWith({
        where: { user_id: 'user-1', read_at: null },
        data: { read_at: expect.any(Date) },
      });
      expect(result).toEqual({ updated: 4 });
    });
  });

  // ---------------------------------------------------------------------------
  // sendSilentToSection — T1.6
  // ---------------------------------------------------------------------------
  describe('sendSilentToSection', () => {
    const ACTOR_ID = '00000000-0000-0000-0000-000000000010';

    const payload = {
      sectionId: 5,
      resource: 'activities' as const,
      action: 'CREATED' as const,
      entityId: 42,
      actorId: ACTOR_ID,
      timestamp: new Date().toISOString(),
    };

    it('should enqueue a realtime.invalidate job with the correct name and payload when queue is ready', async () => {
      // Arrange: inject a mock queue
      const mockAdd = jest.fn().mockResolvedValue({ id: 'job-1' });
      const mockQueue = { add: mockAdd };
      // Access private property via reflection
      (service as any).queue = mockQueue;

      await service.sendSilentToSection(payload);

      expect(mockAdd).toHaveBeenCalledWith(
        'realtime.invalidate',
        payload,
        expect.objectContaining({ attempts: 2 }),
      );
    });

    it('should not throw when queue.add rejects', async () => {
      const mockQueue = {
        add: jest.fn().mockRejectedValue(new Error('Redis connection lost')),
      };
      (service as any).queue = mockQueue;

      await expect(
        service.sendSilentToSection(payload),
      ).resolves.toBeUndefined();
    });

    it('should silently skip (no enqueue) when queue is not available', async () => {
      // Ensure queue is undefined (simulates no-Redis environment)
      (service as any).queue = undefined;

      await expect(
        service.sendSilentToSection(payload),
      ).resolves.toBeUndefined();
    });
  });

  // ---------------------------------------------------------------------------
  // sendSilentToUser — per-user authorization invalidation
  // ---------------------------------------------------------------------------
  describe('sendSilentToUser', () => {
    const USER_ID = '00000000-0000-0000-0000-000000000011';
    const payload = {
      userId: USER_ID,
      resource: 'authorization' as const,
      action: 'UPDATED' as const,
      timestamp: '2026-11-04T10:00:00.000Z',
    };

    it('enqueues one realtime.invalidate job for the user, without a sectionId', async () => {
      const mockAdd = jest.fn().mockResolvedValue({ id: 'job-authz' });
      (service as any).queue = { add: mockAdd };

      await service.sendSilentToUser(payload);

      expect(mockAdd).toHaveBeenCalledTimes(1);
      expect(mockAdd).toHaveBeenCalledWith(
        'realtime.invalidate',
        payload,
        expect.objectContaining({ attempts: 2 }),
      );
      expect(mockAdd.mock.calls[0][1]).not.toHaveProperty('sectionId');
    });

    it('never throws when queue.add rejects', async () => {
      (service as any).queue = {
        add: jest.fn().mockRejectedValue(new Error('Redis connection lost')),
      };

      await expect(service.sendSilentToUser(payload)).resolves.toBeUndefined();
    });

    it('silently skips when the queue is not available', async () => {
      (service as any).queue = undefined;

      await expect(service.sendSilentToUser(payload)).resolves.toBeUndefined();
    });
  });

  describe('dependent push routing', () => {
    const DEPENDENT = '00000000-0000-0000-0000-0000000000d1';

    beforeEach(() => {
      mockDependentPushRouter.routeAndSend.mockClear();
      mockPrismaService.user_fcm_tokens.findMany.mockResolvedValue([]);
      mockPreferencesService.isAllowedForUser.mockResolvedValue(true);
    });

    it('pushBestEffort routes to guardians even when the dependent has no tokens', async () => {
      await service.pushBestEffort(
        {
          userId: DEPENDENT,
          title: 'Insignia',
          body: 'Ganaste una insignia',
          data: { type: 'badge' },
        },
        'achievements:unlock',
      );

      expect(mockDependentPushRouter.routeAndSend).toHaveBeenCalledWith(
        [DEPENDENT],
        {
          title: 'Insignia',
          body: 'Ganaste una insignia',
          data: { type: 'badge' },
          source: 'achievements:unlock',
        },
        expect.any(Function),
        expect.stringContaining('pushBestEffort'),
      );
    });

    it('pushBestEffort does not route when the user opted out of the source', async () => {
      mockPreferencesService.isAllowedForUser.mockResolvedValue(false);
      await service.pushBestEffort(
        { userId: DEPENDENT, title: 'T', body: 'B' },
        'achievements:unlock',
      );
      expect(mockDependentPushRouter.routeAndSend).not.toHaveBeenCalled();
    });

    it('pushBestEffort does not route when FCM is not configured', async () => {
      (firebaseAdminMock.getApps as jest.Mock).mockReturnValue([]);
      await service.pushBestEffort({
        userId: DEPENDENT,
        title: 'T',
        body: 'B',
      });
      expect(mockDependentPushRouter.routeAndSend).not.toHaveBeenCalled();
    });

    it('the synchronous sendToUser path routes to guardians and keeps the inbox on the dependent', async () => {
      mockPrismaService.$transaction.mockImplementation(
        (fn: (tx: any) => Promise<any>) => fn(mockPrismaService),
      );

      await service.sendToUser(
        { userId: DEPENDENT, title: 'Hola', body: 'Mundo' },
        SENT_BY,
        'activities:created',
      );

      expect(
        mockPrismaService.notification_deliveries.create,
      ).toHaveBeenCalledWith({ data: { log_id: 1, user_id: DEPENDENT } });
      expect(mockDependentPushRouter.routeAndSend).toHaveBeenCalledWith(
        [DEPENDENT],
        expect.objectContaining({
          title: 'Hola',
          source: 'activities:created',
        }),
        expect.any(Function),
        expect.stringContaining('sendToUserSync'),
      );
    });

    it('a device-paired child gets its OWN push on the device token AND the guardians still get the labeled copy (3b, decision 4)', async () => {
      mockPrismaService.$transaction.mockImplementation(
        (fn: (tx: any) => Promise<any>) => fn(mockPrismaService),
      );
      // The device registered a token for the child (the child has no account).
      mockPrismaService.user_fcm_tokens.findMany.mockResolvedValue([
        { token: 'device-token', fcm_token_id: 'tok-1' },
      ]);
      mockSendEachForMulticast.mockResolvedValue({
        successCount: 1,
        failureCount: 0,
        responses: [{ success: true }],
      });

      await service.sendToUser(
        { userId: DEPENDENT, title: 'Campamento', body: 'Este sábado' },
        SENT_BY,
        'activities:created',
      );

      // 1) the device push, to the child's own token only
      expect(mockSendEachForMulticast).toHaveBeenCalledTimes(1);
      expect(mockSendEachForMulticast.mock.calls[0][0].tokens).toEqual([
        'device-token',
      ]);
      // 2) the guardian copies, through the router (labeled there)
      expect(mockDependentPushRouter.routeAndSend).toHaveBeenCalledTimes(1);
      expect(mockDependentPushRouter.routeAndSend.mock.calls[0][0]).toEqual([
        DEPENDENT,
      ]);
    });

    it('a revoked device leaves no token behind: the child push has nothing to send but the guardian copy still goes', async () => {
      mockPrismaService.$transaction.mockImplementation(
        (fn: (tx: any) => Promise<any>) => fn(mockPrismaService),
      );
      // Revoke deactivated the token: the active-token query returns nothing.
      mockPrismaService.user_fcm_tokens.findMany.mockResolvedValue([]);

      await service.sendToUser(
        { userId: DEPENDENT, title: 'Campamento', body: 'Este sábado' },
        SENT_BY,
        'activities:created',
      );

      expect(mockSendEachForMulticast).not.toHaveBeenCalled();
      expect(mockDependentPushRouter.routeAndSend).toHaveBeenCalledTimes(1);
      expect(
        mockPrismaService.user_fcm_tokens.findMany.mock.calls[0][0].where,
      ).toMatchObject({ user_id: DEPENDENT, active: true });
    });

    it('silent realtime pushes are never routed', async () => {
      (service as any).queue = undefined;
      await service.sendSilentToSection({
        sectionId: 1,
        resource: 'activities',
        action: 'CREATED',
        entityId: 1,
        actorId: SENT_BY,
        timestamp: new Date().toISOString(),
      });
      expect(mockDependentPushRouter.routeAndSend).not.toHaveBeenCalled();
    });
  });
});
