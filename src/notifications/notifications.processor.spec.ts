// =============================================================================
// notifications.processor.spec.ts
// Tests for NotificationsProcessor — focused on the realtime.invalidate path.
// T1.6 unit tests + T1.7 integration test (mock Firebase Admin).
// =============================================================================

// ---------------------------------------------------------------------------
// Mock firebase-admin module BEFORE any import that references it.
// ---------------------------------------------------------------------------
jest.mock('../config/firebase-admin.module', () => ({
  firebaseAdmin: {
    getApps: jest.fn(() => ['mock-app']),
    getMessaging: jest.fn(() => ({
      sendEachForMulticast: jest.fn(),
    })),
  },
}));

import { NotificationChunkDeliveryService } from './notification-chunk-delivery.service';
import { Test, TestingModule } from '@nestjs/testing';
import { Job } from 'bullmq';
import {
  NotificationsProcessor,
  BROADCAST_CHUNK_JOB,
  REALTIME_INVALIDATE_JOB,
  RealtimeInvalidatePayload,
  SectionRealtimeInvalidatePayload,
  UserRealtimeInvalidatePayload,
  silentPushData,
  SendToClubMembersJobData,
  BroadcastChunkJobData,
} from './notifications.processor';
import { PrismaService } from '../prisma/prisma.service';
import { FcmTokensService } from './fcm-tokens.service';
import { NotificationPreferencesService } from './notification-preferences.service';
import { DependentPushRouterService } from './dependent-push-router.service';
import { ClubDataRecipientsService } from './club-data-recipients.service';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const ACTOR_ID = '00000000-0000-0000-0000-000000000001';
const MEMBER_ID_A = '00000000-0000-0000-0000-000000000002';
const MEMBER_ID_B = '00000000-0000-0000-0000-000000000003';

function makeJob<T extends RealtimeInvalidatePayload>(
  data: T,
  id = 'job-test-1',
): Job<T> {
  return {
    id,
    name: REALTIME_INVALIDATE_JOB,
    data,
  } as unknown as Job<T>;
}

function makePayload(
  overrides: Partial<SectionRealtimeInvalidatePayload> = {},
): SectionRealtimeInvalidatePayload {
  return {
    sectionId: 10,
    resource: 'activities',
    action: 'CREATED',
    entityId: 42,
    actorId: ACTOR_ID,
    timestamp: new Date().toISOString(),
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

const mockPrismaService = {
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
  },
  notification_deliveries: {
    create: jest.fn(),
    createMany: jest.fn(),
  },
  $transaction: jest.fn(),
};

const mockFcmTokensService = {
  updateLastUsed: jest.fn().mockResolvedValue(undefined),
};

const mockPreferencesService = {
  filterAllowedUsers: jest.fn(),
};

const mockDependentPushRouter = {
  routeAndSend: jest
    .fn()
    .mockResolvedValue({ successCount: 0, failureCount: 0 }),
};

// Club-data gate: passes everyone through unless a test denies some ids.
const mockClubDataRecipients = {
  filterClubDataRecipients: jest.fn(),
};
const passThroughClubData = () =>
  mockClubDataRecipients.filterClubDataRecipients.mockImplementation(
    (ids: string[]) => Promise.resolve([...new Set(ids)]),
  );
passThroughClubData();

describe('NotificationsProcessor — realtime.invalidate', () => {
  let processor: NotificationsProcessor;
  let mockSendEachForMulticast: jest.Mock;
  let firebaseAdminMock: any;

  beforeEach(async () => {
    firebaseAdminMock = jest.requireMock(
      '../config/firebase-admin.module',
    ).firebaseAdmin;
    mockSendEachForMulticast = jest.fn();
    (firebaseAdminMock.getMessaging as jest.Mock).mockReturnValue({
      sendEachForMulticast: mockSendEachForMulticast,
    });

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        NotificationsProcessor,
        { provide: PrismaService, useValue: mockPrismaService },
        { provide: FcmTokensService, useValue: mockFcmTokensService },
        {
          provide: NotificationPreferencesService,
          useValue: mockPreferencesService,
        },
        {
          provide: DependentPushRouterService,
          useValue: mockDependentPushRouter,
        },
        {
          provide: ClubDataRecipientsService,
          useValue: mockClubDataRecipients,
        },
        NotificationChunkDeliveryService,
      ],
    }).compile();

    processor = module.get<NotificationsProcessor>(NotificationsProcessor);
  });

  afterEach(() => {
    jest.clearAllMocks();
    (firebaseAdminMock.getApps as jest.Mock).mockReturnValue(['mock-app']);
  });

  // ---------------------------------------------------------------------------
  // T1.6 — unit: actor excluded
  // ---------------------------------------------------------------------------
  it('should query FCM tokens excluding the actor via user filter', async () => {
    mockPrismaService.user_fcm_tokens.findMany.mockResolvedValue([
      { token: 'token-member-a' },
      { token: 'token-member-b' },
    ]);
    mockSendEachForMulticast.mockResolvedValue({
      successCount: 2,
      failureCount: 0,
      responses: [{ success: true }, { success: true }],
    });

    const job = makeJob(makePayload({ actorId: ACTOR_ID }));
    await processor.process(job as any);

    expect(mockPrismaService.user_fcm_tokens.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          users: expect.objectContaining({
            user_id: { not: ACTOR_ID },
          }),
        }),
      }),
    );
  });

  it('does not filter on a non-uuid system actor (it made Prisma throw)', async () => {
    mockPrismaService.user_fcm_tokens.findMany.mockResolvedValue([]);

    const job = makeJob(makePayload({ actorId: 'system' }));
    await processor.process(job as any);

    const where = mockPrismaService.user_fcm_tokens.findMany.mock.calls[0][0]
      .where as { users: Record<string, unknown> };
    expect(where.users).not.toHaveProperty('user_id');
    expect(where.users).toHaveProperty('club_role_assignments');
  });

  // ---------------------------------------------------------------------------
  // T1.6 — unit: empty recipient list short-circuits (no FCM call)
  // ---------------------------------------------------------------------------
  it('should not call sendEachForMulticast when there are no recipients', async () => {
    mockPrismaService.user_fcm_tokens.findMany.mockResolvedValue([]);

    const job = makeJob(makePayload());
    const result = await processor.process(job as any);

    expect(mockSendEachForMulticast).not.toHaveBeenCalled();
    expect(result).toMatchObject({ recipientCount: 0, skipped: true });
  });

  // ---------------------------------------------------------------------------
  // T1.6 — unit: expired tokens are revoked in DB
  // ---------------------------------------------------------------------------
  it('should revoke permanently invalid tokens when FCM returns registration-token-not-registered', async () => {
    mockPrismaService.user_fcm_tokens.findMany.mockResolvedValue([
      { token: 'token-good' },
      { token: 'token-dead' },
    ]);
    mockPrismaService.user_fcm_tokens.updateMany.mockResolvedValue({
      count: 1,
    });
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

    const job = makeJob(makePayload());
    await processor.process(job as any);

    expect(mockPrismaService.user_fcm_tokens.updateMany).toHaveBeenCalledWith({
      where: { token: { in: ['token-dead'] } },
      data: { active: false },
    });
  });

  // ---------------------------------------------------------------------------
  // T1.6 — unit: transient errors do NOT revoke tokens
  // ---------------------------------------------------------------------------
  it('should NOT revoke tokens on transient FCM errors', async () => {
    mockPrismaService.user_fcm_tokens.findMany.mockResolvedValue([
      { token: 'token-a' },
    ]);
    mockSendEachForMulticast.mockResolvedValue({
      successCount: 0,
      failureCount: 1,
      responses: [
        { success: false, error: { code: 'messaging/quota-exceeded' } },
      ],
    });

    const job = makeJob(makePayload());
    await processor.process(job as any);

    expect(mockPrismaService.user_fcm_tokens.updateMany).not.toHaveBeenCalled();
  });

  // ---------------------------------------------------------------------------
  // T1.7 — integration: FCM payload must NOT contain a notification key
  // ---------------------------------------------------------------------------
  it('T1.7 — sendEachForMulticast is called with data-only payload (no notification key)', async () => {
    mockPrismaService.user_fcm_tokens.findMany.mockResolvedValue([
      { token: 'token-peer' },
    ]);
    mockSendEachForMulticast.mockResolvedValue({
      successCount: 1,
      failureCount: 0,
      responses: [{ success: true }],
    });

    const payload = makePayload({
      sectionId: 7,
      resource: 'activities',
      action: 'UPDATED',
      entityId: 99,
    });
    const job = makeJob(payload);
    await processor.process(job as any);

    expect(mockSendEachForMulticast).toHaveBeenCalledTimes(1);
    const callArg = mockSendEachForMulticast.mock.calls[0][0];

    // CRITICAL: no notification key — this is what makes it a silent push
    expect(callArg).not.toHaveProperty('notification');

    // Must have data key with stringified values
    expect(callArg).toHaveProperty('data');
    expect(callArg.data).toMatchObject({
      type: 'cache_invalidate',
      sectionId: '7',
      resource: 'activities',
      action: 'UPDATED',
      entityId: '99',
    });

    // APNS content-available for iOS background wake-up
    expect(callArg).toHaveProperty('apns');
    expect(callArg.apns.payload.aps['content-available']).toBe(1);

    // Android high priority
    expect(callArg.android.priority).toBe('high');
  });

  // ---------------------------------------------------------------------------
  // T1.7 — integration: correct structured log output
  // ---------------------------------------------------------------------------
  it('should log structured outcome with job_id, counts, and action', async () => {
    mockPrismaService.user_fcm_tokens.findMany.mockResolvedValue([
      { token: 'tok-1' },
      { token: 'tok-2' },
    ]);
    mockSendEachForMulticast.mockResolvedValue({
      successCount: 2,
      failureCount: 0,
      responses: [{ success: true }, { success: true }],
    });

    const logSpy = jest.spyOn((processor as any).logger, 'log');
    const job = makeJob(
      makePayload({ action: 'DELETED', entityId: 55 }),
      'job-42',
    );
    const result = await processor.process(job as any);

    expect(result).toMatchObject({
      recipientCount: 2,
      successCount: 2,
      failureCount: 0,
    });

    // Verify at least one log call contained the structured data
    const loggedWithJobId = logSpy.mock.calls.some((args) => {
      const msg = typeof args[0] === 'string' ? args[0] : '';
      return msg.includes('job-42') && msg.includes('DELETED');
    });
    expect(loggedWithJobId).toBe(true);
  });

  // ---------------------------------------------------------------------------
  // FCM tokens + FIDs: one payload, responses mapped back per kind
  // ---------------------------------------------------------------------------
  describe('tokens and FIDs', () => {
    // Rows deliberately interleaved: FCM answers tokens first, then FIDs.
    const mixedRows = [
      { user_id: MEMBER_ID_A, token: 'fid-1', kind: 'fid' },
      { user_id: MEMBER_ID_A, token: 'tok-1', kind: 'token' },
      { user_id: MEMBER_ID_B, token: 'fid-2', kind: 'fid' },
      { user_id: MEMBER_ID_B, token: 'tok-2', kind: 'token' },
    ];

    it('silent push splits rows into tokens and fids', async () => {
      mockPrismaService.user_fcm_tokens.findMany.mockResolvedValue(mixedRows);
      mockSendEachForMulticast.mockResolvedValue({
        successCount: 4,
        failureCount: 0,
        responses: [
          { success: true },
          { success: true },
          { success: true },
          { success: true },
        ],
      });

      await processor.process(makeJob(makePayload()) as any);

      const arg = mockSendEachForMulticast.mock.calls[0][0];
      expect(arg.tokens).toEqual(['tok-1', 'tok-2']);
      expect(arg.fids).toEqual(['fid-1', 'fid-2']);
      expect(mockPrismaService.user_fcm_tokens.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          select: { user_id: true, token: true, kind: true },
        }),
      );
    });

    it('silent push omits fids when every row is a registration token', async () => {
      mockPrismaService.user_fcm_tokens.findMany.mockResolvedValue([
        { user_id: MEMBER_ID_A, token: 'tok-1', kind: 'token' },
      ]);
      mockSendEachForMulticast.mockResolvedValue({
        successCount: 1,
        failureCount: 0,
        responses: [{ success: true }],
      });

      await processor.process(makeJob(makePayload()) as any);

      const arg = mockSendEachForMulticast.mock.calls[0][0];
      expect(arg.tokens).toEqual(['tok-1']);
      expect(arg).not.toHaveProperty('fids');
    });

    it('silent push: a failure on a FID response deactivates that FID, not a token', async () => {
      mockPrismaService.user_fcm_tokens.findMany.mockResolvedValue(mixedRows);
      // Response order: tok-1, tok-2, fid-1, fid-2
      mockSendEachForMulticast.mockResolvedValue({
        successCount: 3,
        failureCount: 1,
        responses: [
          { success: true },
          { success: true },
          { success: true },
          {
            success: false,
            error: { code: 'messaging/installation-id-not-registered' },
          },
        ],
      });
      mockPrismaService.user_fcm_tokens.updateMany.mockResolvedValue({
        count: 1,
      });

      await processor.process(makeJob(makePayload()) as any);

      expect(mockPrismaService.user_fcm_tokens.updateMany).toHaveBeenCalledWith(
        {
          where: { token: { in: ['fid-2'] } },
          data: { active: false },
        },
      );
    });

    it('sendMulticast: a failure on a token response deactivates that token, not a FID', async () => {
      // Response order: tok-1, tok-2, fid-1, fid-2
      mockSendEachForMulticast.mockResolvedValue({
        successCount: 3,
        failureCount: 1,
        responses: [
          { success: true },
          {
            success: false,
            error: { code: 'messaging/registration-token-not-registered' },
          },
          { success: true },
          { success: true },
        ],
      });
      mockPrismaService.user_fcm_tokens.updateMany.mockResolvedValue({
        count: 1,
      });

      const result = await processor.sendMulticast(mixedRows, 'T', 'B');

      expect(result).toEqual({ successCount: 3, failureCount: 1 });
      expect(mockPrismaService.user_fcm_tokens.updateMany).toHaveBeenCalledWith(
        {
          where: { token: { in: ['tok-2'] } },
          data: { active: false },
        },
      );
      expect(mockFcmTokensService.updateLastUsed).toHaveBeenCalledWith([
        'tok-1',
        'fid-1',
        'fid-2',
      ]);
    });

    it('sendMulticast: installation-id-not-registered is permanent for a FID', async () => {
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

      await processor.sendMulticast(
        [{ token: 'fid-dead', kind: 'fid' }],
        'T',
        'B',
      );

      expect(mockSendEachForMulticast.mock.calls[0][0]).toEqual({
        fids: ['fid-dead'],
        notification: { title: 'T', body: 'B' },
        data: undefined,
      });
      expect(mockPrismaService.user_fcm_tokens.updateMany).toHaveBeenCalledWith(
        {
          where: { token: { in: ['fid-dead'] } },
          data: { active: false },
        },
      );
    });

    it('sendMulticast: a transient FID error keeps the row active', async () => {
      mockSendEachForMulticast.mockResolvedValue({
        successCount: 0,
        failureCount: 1,
        responses: [
          { success: false, error: { code: 'messaging/server-unavailable' } },
        ],
      });

      await processor.sendMulticast(
        [{ token: 'fid-ok', kind: 'fid' }],
        'T',
        'B',
      );

      expect(
        mockPrismaService.user_fcm_tokens.updateMany,
      ).not.toHaveBeenCalled();
    });
  });

  // ---------------------------------------------------------------------------
  // process() dispatch — unknown job type still handled gracefully
  // ---------------------------------------------------------------------------
  it('should warn and not throw for unknown job names', async () => {
    const warnSpy = jest.spyOn((processor as any).logger, 'warn');
    const unknownJob = {
      id: 'job-x',
      name: 'unknown.job',
      data: {},
    } as unknown as Job;
    await expect(processor.process(unknownJob as any)).resolves.toBeUndefined();
    expect(warnSpy).toHaveBeenCalled();
  });
});

// =============================================================================
// send-to-club-members job — producer + worker unit tests
// =============================================================================

function makeClubMembersJob(
  data: Partial<SendToClubMembersJobData> = {},
  id = 'job-club-1',
): Job<SendToClubMembersJobData> {
  return {
    id,
    name: 'send-to-club-members',
    data: {
      clubSectionId: 5,
      title: 'Test title',
      body: 'Test body',
      sentBy: ACTOR_ID,
      source: 'activities:created',
      ...data,
    },
  } as unknown as Job<SendToClubMembersJobData>;
}

describe('NotificationsProcessor — realtime.invalidate (authorization, per user)', () => {
  let processor: NotificationsProcessor;
  let mockSendEachForMulticast: jest.Mock;
  let firebaseAdminMock: any;

  const USER_ID = '00000000-0000-0000-0000-0000000000aa';
  const authorizationPayload = (
    overrides: Partial<UserRealtimeInvalidatePayload> = {},
  ): UserRealtimeInvalidatePayload => ({
    userId: USER_ID,
    resource: 'authorization',
    action: 'UPDATED',
    timestamp: '2026-11-04T10:00:00.000Z',
    ...overrides,
  });

  beforeEach(async () => {
    firebaseAdminMock = jest.requireMock(
      '../config/firebase-admin.module',
    ).firebaseAdmin;
    mockSendEachForMulticast = jest.fn();
    (firebaseAdminMock.getMessaging as jest.Mock).mockReturnValue({
      sendEachForMulticast: mockSendEachForMulticast,
    });
    passThroughClubData();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        NotificationsProcessor,
        { provide: PrismaService, useValue: mockPrismaService },
        { provide: FcmTokensService, useValue: mockFcmTokensService },
        {
          provide: NotificationPreferencesService,
          useValue: mockPreferencesService,
        },
        {
          provide: DependentPushRouterService,
          useValue: mockDependentPushRouter,
        },
        {
          provide: ClubDataRecipientsService,
          useValue: mockClubDataRecipients,
        },
        NotificationChunkDeliveryService,
      ],
    }).compile();

    processor = module.get<NotificationsProcessor>(NotificationsProcessor);
  });

  afterEach(() => {
    jest.clearAllMocks();
    (firebaseAdminMock.getApps as jest.Mock).mockReturnValue(['mock-app']);
  });

  it('looks tokens up by user_id only: no section membership, no actor exclusion, no club-data gate', async () => {
    mockPrismaService.user_fcm_tokens.findMany.mockResolvedValue([
      { user_id: USER_ID, token: 'tok-phone', kind: 'token' },
      { user_id: USER_ID, token: 'tok-tablet', kind: 'token' },
    ]);
    mockSendEachForMulticast.mockResolvedValue({
      successCount: 2,
      failureCount: 0,
      responses: [{ success: true }, { success: true }],
    });

    const result = await processor.process(
      makeJob(authorizationPayload()) as any,
    );

    expect(mockPrismaService.user_fcm_tokens.findMany).toHaveBeenCalledWith({
      where: { active: true, user_id: USER_ID },
      select: { user_id: true, token: true, kind: true },
    });
    expect(
      mockClubDataRecipients.filterClubDataRecipients,
    ).not.toHaveBeenCalled();
    expect(mockDependentPushRouter.routeAndSend).not.toHaveBeenCalled();
    expect(result).toEqual({
      recipientCount: 2,
      successCount: 2,
      failureCount: 0,
    });
  });

  it('sends a data-only cache_invalidate push with resource authorization', async () => {
    mockPrismaService.user_fcm_tokens.findMany.mockResolvedValue([
      { user_id: USER_ID, token: 'tok-phone', kind: 'token' },
    ]);
    mockSendEachForMulticast.mockResolvedValue({
      successCount: 1,
      failureCount: 0,
      responses: [{ success: true }],
    });

    await processor.process(makeJob(authorizationPayload()) as any);

    expect(mockSendEachForMulticast).toHaveBeenCalledTimes(1);
    const message = mockSendEachForMulticast.mock.calls[0][0];
    expect(message.tokens).toEqual(['tok-phone']);
    expect(message.notification).toBeUndefined();
    expect(message.data).toEqual({
      type: 'cache_invalidate',
      resource: 'authorization',
      action: 'UPDATED',
      userId: USER_ID,
      entityId: USER_ID,
      timestamp: '2026-11-04T10:00:00.000Z',
    });
    expect(message.apns).toEqual({
      headers: { 'apns-priority': '5' },
      payload: { aps: { 'content-available': 1 } },
    });
    expect(message.android).toEqual({ priority: 'high' });
  });

  it('skips without calling FCM when the user has no active device', async () => {
    mockPrismaService.user_fcm_tokens.findMany.mockResolvedValue([]);

    const result = await processor.process(
      makeJob(authorizationPayload()) as any,
    );

    expect(mockSendEachForMulticast).not.toHaveBeenCalled();
    expect(result).toEqual({
      recipientCount: 0,
      successCount: 0,
      failureCount: 0,
      skipped: true,
    });
  });

  it('revokes permanently invalid tokens like the section path', async () => {
    mockPrismaService.user_fcm_tokens.findMany.mockResolvedValue([
      { user_id: USER_ID, token: 'tok-dead', kind: 'token' },
    ]);
    mockPrismaService.user_fcm_tokens.updateMany.mockResolvedValue({
      count: 1,
    });
    mockSendEachForMulticast.mockResolvedValue({
      successCount: 0,
      failureCount: 1,
      responses: [
        {
          success: false,
          error: { code: 'messaging/registration-token-not-registered' },
        },
      ],
    });

    await processor.process(makeJob(authorizationPayload()) as any);

    expect(mockPrismaService.user_fcm_tokens.updateMany).toHaveBeenCalledWith({
      where: { token: { in: ['tok-dead'] } },
      data: { active: false },
    });
  });

  it('silentPushData keeps the section contract unchanged and omits absent keys', () => {
    expect(
      silentPushData(
        makePayload({ entityId: 42, timestamp: '2026-11-04T10:00:00.000Z' }),
      ),
    ).toEqual({
      type: 'cache_invalidate',
      sectionId: '10',
      resource: 'activities',
      action: 'CREATED',
      entityId: '42',
      actorId: ACTOR_ID,
      timestamp: '2026-11-04T10:00:00.000Z',
    });
    expect(silentPushData(authorizationPayload({ actorId: ACTOR_ID }))).toEqual(
      {
        type: 'cache_invalidate',
        resource: 'authorization',
        action: 'UPDATED',
        userId: USER_ID,
        entityId: USER_ID,
        actorId: ACTOR_ID,
        timestamp: '2026-11-04T10:00:00.000Z',
      },
    );
    expect(silentPushData(authorizationPayload())).not.toHaveProperty(
      'sectionId',
    );
  });
});

describe('NotificationsProcessor — send-to-club-members', () => {
  let processor: NotificationsProcessor;
  let mockSendEachForMulticast: jest.Mock;
  let firebaseAdminMock: any;

  beforeEach(async () => {
    firebaseAdminMock = jest.requireMock(
      '../config/firebase-admin.module',
    ).firebaseAdmin;
    mockSendEachForMulticast = jest.fn();
    (firebaseAdminMock.getMessaging as jest.Mock).mockReturnValue({
      sendEachForMulticast: mockSendEachForMulticast,
    });

    // Reset all mocks
    jest.clearAllMocks();
    (firebaseAdminMock.getApps as jest.Mock).mockReturnValue(['mock-app']);

    // Setup $transaction to invoke the callback immediately
    mockPrismaService.$transaction.mockImplementation(
      (fn: (tx: any) => Promise<any>) => fn(mockPrismaService),
    );
    mockPrismaService.notification_logs.create.mockResolvedValue({
      log_id: 99,
    });
    mockPrismaService.notification_logs.update.mockResolvedValue({});
    mockPrismaService.notification_deliveries.createMany.mockResolvedValue({
      count: 1,
    });

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        NotificationsProcessor,
        { provide: PrismaService, useValue: mockPrismaService },
        { provide: FcmTokensService, useValue: mockFcmTokensService },
        {
          provide: NotificationPreferencesService,
          useValue: mockPreferencesService,
        },
        {
          provide: DependentPushRouterService,
          useValue: mockDependentPushRouter,
        },
        {
          provide: ClubDataRecipientsService,
          useValue: mockClubDataRecipients,
        },
        NotificationChunkDeliveryService,
      ],
    }).compile();

    processor = module.get<NotificationsProcessor>(NotificationsProcessor);
  });

  afterEach(() => {
    jest.clearAllMocks();
    (firebaseAdminMock.getApps as jest.Mock).mockReturnValue(['mock-app']);
  });

  it('skips when section has no active members', async () => {
    mockPrismaService.club_role_assignments.findMany.mockResolvedValue([]);

    const job = makeClubMembersJob({ clubSectionId: 99 });
    const result = await processor.process(job as any);

    expect(result).toMatchObject({ skipped: true, reason: 'no-members' });
    expect(mockSendEachForMulticast).not.toHaveBeenCalled();
  });

  it('skips when all members have opted out', async () => {
    mockPrismaService.club_role_assignments.findMany.mockResolvedValue([
      { user_id: MEMBER_ID_A },
    ]);
    mockPreferencesService.filterAllowedUsers.mockResolvedValue(new Set()); // all opted out

    const job = makeClubMembersJob();
    const result = await processor.process(job as any);

    expect(result).toMatchObject({ skipped: true, reason: 'all-opted-out' });
    expect(mockSendEachForMulticast).not.toHaveBeenCalled();
  });

  it('creates log + deliveries before FCM push', async () => {
    mockPrismaService.club_role_assignments.findMany.mockResolvedValue([
      { user_id: MEMBER_ID_A },
    ]);
    mockPreferencesService.filterAllowedUsers.mockResolvedValue(
      new Set([MEMBER_ID_A]),
    );
    mockPrismaService.user_fcm_tokens.findMany.mockResolvedValue([
      { token: 'token-a' },
    ]);
    mockSendEachForMulticast.mockResolvedValue({
      successCount: 1,
      failureCount: 0,
      responses: [{ success: true }],
    });

    const job = makeClubMembersJob({ clubSectionId: 5 });
    await processor.process(job as any);

    expect(mockPrismaService.$transaction).toHaveBeenCalled();
    expect(mockPrismaService.notification_logs.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          type: 'CLUB',
          target_type: 'club_section',
          target_id: '5',
        }),
      }),
    );
    expect(
      mockPrismaService.notification_deliveries.createMany,
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        data: [{ log_id: 99, user_id: MEMBER_ID_A }],
        skipDuplicates: true,
      }),
    );
  });

  it('sends FCM push to member tokens and returns counts', async () => {
    mockPrismaService.club_role_assignments.findMany.mockResolvedValue([
      { user_id: MEMBER_ID_A },
      { user_id: MEMBER_ID_B },
    ]);
    mockPreferencesService.filterAllowedUsers.mockResolvedValue(
      new Set([MEMBER_ID_A, MEMBER_ID_B]),
    );
    mockPrismaService.user_fcm_tokens.findMany.mockResolvedValue([
      { token: 'token-a' },
      { token: 'token-b' },
    ]);
    mockSendEachForMulticast.mockResolvedValue({
      successCount: 2,
      failureCount: 0,
      responses: [{ success: true }, { success: true }],
    });

    const job = makeClubMembersJob();
    const result = await processor.process(job as any);

    expect(result).toMatchObject({
      successCount: 2,
      failureCount: 0,
      memberCount: 2,
      skippedPush: false,
    });
    expect(mockSendEachForMulticast).toHaveBeenCalledTimes(1);
    expect(mockSendEachForMulticast).toHaveBeenCalledWith(
      expect.objectContaining({
        tokens: ['token-a', 'token-b'],
        notification: { title: 'Test title', body: 'Test body' },
      }),
    );
  });

  it('creates deliveries even when no FCM tokens exist (inbox-first)', async () => {
    mockPrismaService.club_role_assignments.findMany.mockResolvedValue([
      { user_id: MEMBER_ID_A },
    ]);
    mockPreferencesService.filterAllowedUsers.mockResolvedValue(
      new Set([MEMBER_ID_A]),
    );
    mockPrismaService.user_fcm_tokens.findMany.mockResolvedValue([]); // no tokens

    const job = makeClubMembersJob();
    const result = await processor.process(job as any);

    expect(result).toMatchObject({
      successCount: 0,
      failureCount: 0,
      skippedPush: true,
    });
    // Inbox delivery still created
    expect(mockPrismaService.$transaction).toHaveBeenCalled();
    expect(mockSendEachForMulticast).not.toHaveBeenCalled();
  });

  it('deduplicates user_ids from role assignments before processing', async () => {
    // Same user appears twice (multiple role assignments)
    mockPrismaService.club_role_assignments.findMany.mockResolvedValue([
      { user_id: MEMBER_ID_A },
      { user_id: MEMBER_ID_A },
    ]);
    mockPreferencesService.filterAllowedUsers.mockResolvedValue(
      new Set([MEMBER_ID_A]),
    );
    mockPrismaService.user_fcm_tokens.findMany.mockResolvedValue([]);

    const job = makeClubMembersJob();
    const result = await processor.process(job as any);

    // memberCount must be 1 after dedup
    expect(result).toMatchObject({ memberCount: 1 });
    // filterAllowedUsers should receive deduped list
    expect(mockPreferencesService.filterAllowedUsers).toHaveBeenCalledWith(
      [MEMBER_ID_A],
      'activities:created',
    );
  });
});

// =============================================================================
// broadcast-chunk job — worker-level fan-out
// =============================================================================

function makeBroadcastChunkJob(
  data: BroadcastChunkJobData,
  id = 'job-broadcast-chunk-1',
): Job<BroadcastChunkJobData> {
  return {
    id,
    name: BROADCAST_CHUNK_JOB,
    data,
  } as unknown as Job<BroadcastChunkJobData>;
}

describe('NotificationsProcessor — broadcast-chunk', () => {
  let processor: NotificationsProcessor;
  let mockSendEachForMulticast: jest.Mock;
  let firebaseAdminMock: any;

  beforeEach(async () => {
    firebaseAdminMock = jest.requireMock(
      '../config/firebase-admin.module',
    ).firebaseAdmin;
    mockSendEachForMulticast = jest.fn();
    (firebaseAdminMock.getMessaging as jest.Mock).mockReturnValue({
      sendEachForMulticast: mockSendEachForMulticast,
    });

    jest.clearAllMocks();
    (firebaseAdminMock.getApps as jest.Mock).mockReturnValue(['mock-app']);

    mockPrismaService.notification_logs.update.mockResolvedValue({});
    mockPrismaService.notification_deliveries.createMany.mockResolvedValue({
      count: 1,
    });
    mockPrismaService.user_fcm_tokens.updateMany.mockResolvedValue({
      count: 0,
    });
    mockPreferencesService.filterAllowedUsers.mockImplementation(
      async (userIds: string[]) => new Set(userIds),
    );

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        NotificationsProcessor,
        { provide: PrismaService, useValue: mockPrismaService },
        { provide: FcmTokensService, useValue: mockFcmTokensService },
        {
          provide: NotificationPreferencesService,
          useValue: mockPreferencesService,
        },
        {
          provide: DependentPushRouterService,
          useValue: mockDependentPushRouter,
        },
        {
          provide: ClubDataRecipientsService,
          useValue: mockClubDataRecipients,
        },
        NotificationChunkDeliveryService,
      ],
    }).compile();

    processor = module.get<NotificationsProcessor>(NotificationsProcessor);
  });

  afterEach(() => {
    jest.clearAllMocks();
    (firebaseAdminMock.getApps as jest.Mock).mockReturnValue(['mock-app']);
  });

  it('creates inbox deliveries for the chunk and sends tokens in FCM batches of 500', async () => {
    const userIds = Array.from({ length: 600 }, (_, idx) => `u-${idx}`);
    const tokens = Array.from({ length: 600 }, (_, idx) => `t-${idx}`);

    mockPrismaService.user_fcm_tokens.findMany.mockResolvedValue(
      tokens.map((token) => ({ token })),
    );
    mockSendEachForMulticast
      .mockResolvedValueOnce({
        successCount: 500,
        failureCount: 0,
        responses: tokens.slice(0, 500).map(() => ({ success: true })),
      })
      .mockResolvedValueOnce({
        successCount: 100,
        failureCount: 0,
        responses: tokens.slice(500).map(() => ({ success: true })),
      });

    const job = makeBroadcastChunkJob({
      logId: 123,
      userIds,
      title: 'Broadcast',
      body: 'Bulk',
    });

    const result = await processor.process(job as any);

    expect(
      mockPrismaService.notification_deliveries.createMany,
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.arrayContaining([
          { log_id: 123, user_id: 'u-0' },
          { log_id: 123, user_id: 'u-599' },
        ]),
        skipDuplicates: true,
      }),
    );

    // 600 tokens should be sent in 500 + 100 batches
    expect(mockSendEachForMulticast).toHaveBeenCalledTimes(2);
    expect(result).toMatchObject({
      successCount: 600,
      failureCount: 0,
      skippedPush: false,
      deliveriesCreated: 600,
    });

    expect(mockPrismaService.notification_logs.update).toHaveBeenCalledWith({
      where: { log_id: 123 },
      data: {
        tokens_sent: { increment: 600 },
        tokens_failed: { increment: 0 },
      },
    });
  });

  it('deduplicates user ids before creating deliveries and resolving tokens', async () => {
    const userIds = ['u-1', 'u-1', 'u-2'];

    mockPrismaService.user_fcm_tokens.findMany.mockResolvedValue([
      { token: 'tok-1' },
    ]);
    mockSendEachForMulticast.mockResolvedValue({
      successCount: 1,
      failureCount: 0,
      responses: [{ success: true }],
    });

    const job = makeBroadcastChunkJob({
      logId: 456,
      userIds,
      title: 'Broadcast',
      body: 'Bulk',
    });

    await processor.process(job as any);

    expect(
      mockPrismaService.notification_deliveries.createMany,
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.arrayContaining([
          { log_id: 456, user_id: 'u-1' },
          { log_id: 456, user_id: 'u-2' },
        ]),
      }),
    );
    expect(mockPrismaService.user_fcm_tokens.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { user_id: { in: ['u-1', 'u-2'] }, active: true },
      }),
    );
  });

  it('revalidates category policy before creating delayed chunk deliveries', async () => {
    mockPreferencesService.filterAllowedUsers.mockResolvedValue(new Set());
    mockPrismaService.user_fcm_tokens.findMany.mockResolvedValue([]);

    const job = makeBroadcastChunkJob({
      logId: 789,
      userIds: ['u-1', 'u-2'],
      title: 'Broadcast',
      body: 'Bulk',
      source: 'activities:created',
      sentBy: 'system',
    });

    const result = await processor.process(job as any);

    expect(mockPreferencesService.filterAllowedUsers).toHaveBeenCalledWith(
      ['u-1', 'u-2'],
      'activities:created',
    );
    expect(result).toEqual({ skipped: true, reason: 'all-opted-out' });
    expect(
      mockPrismaService.notification_deliveries.createMany,
    ).not.toHaveBeenCalled();
    expect(mockPrismaService.user_fcm_tokens.findMany).not.toHaveBeenCalled();
    expect(mockSendEachForMulticast).not.toHaveBeenCalled();
  });
});

// =============================================================================
// Dependent push routing (family profiles): pushes to a minor go to guardians
// =============================================================================

describe('NotificationsProcessor — dependent push routing', () => {
  let processor: NotificationsProcessor;
  let mockSendEachForMulticast: jest.Mock;
  let firebaseAdminMock: any;

  const DEPENDENT_ID = '00000000-0000-0000-0000-0000000000d1';

  beforeEach(async () => {
    firebaseAdminMock = jest.requireMock(
      '../config/firebase-admin.module',
    ).firebaseAdmin;
    mockSendEachForMulticast = jest.fn().mockResolvedValue({
      successCount: 0,
      failureCount: 0,
      responses: [],
    });
    (firebaseAdminMock.getMessaging as jest.Mock).mockReturnValue({
      sendEachForMulticast: mockSendEachForMulticast,
    });

    jest.clearAllMocks();
    (firebaseAdminMock.getApps as jest.Mock).mockReturnValue(['mock-app']);

    mockPrismaService.$transaction.mockImplementation(
      (fn: (tx: any) => Promise<any>) => fn(mockPrismaService),
    );
    mockPrismaService.notification_logs.create.mockResolvedValue({
      log_id: 99,
    });
    mockPrismaService.notification_logs.update.mockResolvedValue({});
    mockPrismaService.notification_deliveries.createMany.mockResolvedValue({
      count: 1,
    });
    // A dependent has NO tokens of its own.
    mockPrismaService.user_fcm_tokens.findMany.mockResolvedValue([]);
    mockPreferencesService.isAllowedForUser = jest.fn().mockResolvedValue(true);
    mockPreferencesService.filterAllowedUsers.mockImplementation(
      async (userIds: string[]) => new Set(userIds),
    );

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        NotificationsProcessor,
        { provide: PrismaService, useValue: mockPrismaService },
        { provide: FcmTokensService, useValue: mockFcmTokensService },
        {
          provide: NotificationPreferencesService,
          useValue: mockPreferencesService,
        },
        {
          provide: DependentPushRouterService,
          useValue: mockDependentPushRouter,
        },
        {
          provide: ClubDataRecipientsService,
          useValue: mockClubDataRecipients,
        },
        NotificationChunkDeliveryService,
      ],
    }).compile();

    processor = module.get<NotificationsProcessor>(NotificationsProcessor);
  });

  afterEach(() => {
    jest.clearAllMocks();
    (firebaseAdminMock.getApps as jest.Mock).mockReturnValue(['mock-app']);
  });

  it('send-to-user: routes to guardians even though the dependent has no tokens, inbox untouched', async () => {
    const result = await processor.process({
      id: 'job-user',
      name: 'send-to-user',
      data: {
        userId: DEPENDENT_ID,
        title: 'Clase aprobada',
        body: 'Buen trabajo',
        data: { type: 'x' },
        sentBy: ACTOR_ID,
        source: 'validation:honor_approved',
      },
    } as any);

    // The inbox delivery stays on the dependent.
    expect(
      mockPrismaService.notification_deliveries.create,
    ).toHaveBeenCalledWith({
      data: { log_id: 99, user_id: DEPENDENT_ID },
    });
    expect(mockDependentPushRouter.routeAndSend).toHaveBeenCalledWith(
      [DEPENDENT_ID],
      {
        title: 'Clase aprobada',
        body: 'Buen trabajo',
        data: { type: 'x' },
        source: 'validation:honor_approved',
      },
      expect.any(Function),
      expect.stringContaining('handleSendToUser'),
    );
    expect(result).toMatchObject({ skippedPush: true });
  });

  it('the sender handed to the router is the processor multicast (token cleanup preserved)', async () => {
    mockSendEachForMulticast.mockResolvedValue({
      successCount: 1,
      failureCount: 0,
      responses: [{ success: true }],
    });
    mockDependentPushRouter.routeAndSend.mockImplementationOnce(
      async (_ids: string[], payload: any, send: any) =>
        send(
          [{ token: 'guardian-token', kind: 'token' }],
          `Ana · ${payload.title}`,
          payload.body,
          {
            dependent_user_id: DEPENDENT_ID,
          },
        ),
    );

    await processor.process({
      id: 'job-user-2',
      name: 'send-to-user',
      data: {
        userId: DEPENDENT_ID,
        title: 'Hola',
        body: 'Mundo',
        sentBy: ACTOR_ID,
        source: 'activities:created',
      },
    } as any);

    expect(mockSendEachForMulticast).toHaveBeenCalledWith({
      tokens: ['guardian-token'],
      notification: { title: 'Ana · Hola', body: 'Mundo' },
      data: { dependent_user_id: DEPENDENT_ID },
    });
  });

  it('does not route when FCM is not configured', async () => {
    (firebaseAdminMock.getApps as jest.Mock).mockReturnValue([]);
    await processor.process({
      id: 'job-user-3',
      name: 'send-to-user',
      data: {
        userId: DEPENDENT_ID,
        title: 'T',
        body: 'B',
        sentBy: ACTOR_ID,
      },
    } as any);
    expect(mockDependentPushRouter.routeAndSend).not.toHaveBeenCalled();
  });

  it('send-to-club-members: routes the allowed members once', async () => {
    mockPrismaService.club_role_assignments.findMany.mockResolvedValue([
      { user_id: DEPENDENT_ID },
      { user_id: MEMBER_ID_A },
    ]);

    await processor.process(makeClubMembersJob() as any);

    expect(mockDependentPushRouter.routeAndSend).toHaveBeenCalledTimes(1);
    expect(mockDependentPushRouter.routeAndSend.mock.calls[0][0]).toEqual([
      DEPENDENT_ID,
      MEMBER_ID_A,
    ]);
  });

  it('send-to-section-role: routes the allowed role holders', async () => {
    mockPrismaService.club_role_assignments.findMany.mockResolvedValue([
      { user_id: DEPENDENT_ID },
    ]);

    await processor.process({
      id: 'job-role',
      name: 'send-to-section-role',
      data: {
        clubSectionId: 5,
        roleNames: ['member'],
        title: 'T',
        body: 'B',
        source: 'activities:created',
      },
    } as any);

    expect(mockDependentPushRouter.routeAndSend).toHaveBeenCalledWith(
      [DEPENDENT_ID],
      expect.objectContaining({ title: 'T', source: 'activities:created' }),
      expect.any(Function),
      expect.stringContaining('handleSendToSectionRole'),
    );
  });

  it('send-to-section-role: whoever caused the event is left out', async () => {
    mockPrismaService.club_role_assignments.findMany.mockResolvedValue([]);

    await processor.process({
      id: 'job-role-self',
      name: 'send-to-section-role',
      data: {
        clubSectionId: 5,
        roleNames: ['director'],
        title: 'T',
        body: 'B',
        source: 'validation:honor_submitted',
        excludeUserId: 'submitter',
      },
    } as any);

    expect(
      mockPrismaService.club_role_assignments.findMany,
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ user_id: { not: 'submitter' } }),
      }),
    );
  });

  it('broadcast-chunk: ONE router call for the whole chunk (batched guardian query)', async () => {
    const userIds = Array.from({ length: 50 }, (_, idx) => `u-${idx}`);

    await processor.process(
      makeBroadcastChunkJob({
        logId: 7,
        userIds,
        title: 'Aviso',
        body: 'Para todos',
      }) as any,
    );

    expect(mockDependentPushRouter.routeAndSend).toHaveBeenCalledTimes(1);
    expect(mockDependentPushRouter.routeAndSend.mock.calls[0][0]).toHaveLength(
      50,
    );
  });

  it('silent realtime invalidation is NEVER routed to guardians', async () => {
    mockPrismaService.user_fcm_tokens.findMany.mockResolvedValue([
      { token: 'member-token' },
    ]);
    mockSendEachForMulticast.mockResolvedValue({
      successCount: 1,
      failureCount: 0,
      responses: [{ success: true }],
    });

    await processor.process(makeJob(makePayload()) as any);

    expect(mockDependentPushRouter.routeAndSend).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// FP3-03: no club data for a teen without a verified guardian / unknown age
// ---------------------------------------------------------------------------
describe('NotificationsProcessor — club data recipients gate', () => {
  let processor: NotificationsProcessor;
  let mockSendEachForMulticast: jest.Mock;
  let firebaseAdminMock: any;

  const PENDING_TEEN_ID = '00000000-0000-0000-0000-0000000000f1';

  beforeEach(async () => {
    firebaseAdminMock = jest.requireMock(
      '../config/firebase-admin.module',
    ).firebaseAdmin;
    mockSendEachForMulticast = jest.fn().mockResolvedValue({
      successCount: 1,
      failureCount: 0,
      responses: [{ success: true }],
    });
    (firebaseAdminMock.getMessaging as jest.Mock).mockReturnValue({
      sendEachForMulticast: mockSendEachForMulticast,
    });

    jest.clearAllMocks();
    (firebaseAdminMock.getApps as jest.Mock).mockReturnValue(['mock-app']);

    mockPrismaService.$transaction.mockImplementation(
      (fn: (tx: any) => Promise<any>) => fn(mockPrismaService),
    );
    mockPrismaService.notification_logs.create.mockResolvedValue({
      log_id: 99,
    });
    mockPrismaService.notification_logs.update.mockResolvedValue({});
    mockPrismaService.notification_deliveries.createMany.mockResolvedValue({
      count: 1,
    });
    mockPrismaService.user_fcm_tokens.findMany.mockResolvedValue([]);
    mockPreferencesService.filterAllowedUsers.mockImplementation(
      async (userIds: string[]) => new Set(userIds),
    );
    // The gate denies the pending teen only.
    mockClubDataRecipients.filterClubDataRecipients.mockImplementation(
      (ids: string[]) =>
        Promise.resolve(
          [...new Set(ids)].filter((id) => id !== PENDING_TEEN_ID),
        ),
    );

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        NotificationsProcessor,
        { provide: PrismaService, useValue: mockPrismaService },
        { provide: FcmTokensService, useValue: mockFcmTokensService },
        {
          provide: NotificationPreferencesService,
          useValue: mockPreferencesService,
        },
        {
          provide: DependentPushRouterService,
          useValue: mockDependentPushRouter,
        },
        {
          provide: ClubDataRecipientsService,
          useValue: mockClubDataRecipients,
        },
        NotificationChunkDeliveryService,
      ],
    }).compile();

    processor = module.get<NotificationsProcessor>(NotificationsProcessor);
  });

  afterEach(() => {
    passThroughClubData();
    jest.clearAllMocks();
    (firebaseAdminMock.getApps as jest.Mock).mockReturnValue(['mock-app']);
  });

  it('send-to-club-members: a pending teen gets neither inbox row nor push', async () => {
    mockPrismaService.club_role_assignments.findMany.mockResolvedValue([
      { user_id: PENDING_TEEN_ID },
      { user_id: MEMBER_ID_A },
    ]);

    const result = await processor.process(makeClubMembersJob() as any);

    expect(
      mockPrismaService.notification_deliveries.createMany,
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        data: [{ log_id: 99, user_id: MEMBER_ID_A }],
      }),
    );
    expect(mockPrismaService.user_fcm_tokens.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          user_id: { in: [MEMBER_ID_A] },
        }),
      }),
    );
    expect(mockDependentPushRouter.routeAndSend.mock.calls[0][0]).toEqual([
      MEMBER_ID_A,
    ]);
    expect(result).toMatchObject({ memberCount: 1 });
  });

  it('send-to-club-members: skips the job when only pending teens are members', async () => {
    mockPrismaService.club_role_assignments.findMany.mockResolvedValue([
      { user_id: PENDING_TEEN_ID },
    ]);

    const result = await processor.process(makeClubMembersJob() as any);

    expect(result).toMatchObject({ skipped: true, reason: 'no-members' });
    expect(mockPrismaService.notification_logs.create).not.toHaveBeenCalled();
  });

  it('send-to-section-role: a pending teen holding the role is excluded', async () => {
    mockPrismaService.club_role_assignments.findMany.mockResolvedValue([
      { user_id: PENDING_TEEN_ID },
      { user_id: MEMBER_ID_A },
    ]);

    await processor.process({
      id: 'job-role',
      name: 'send-to-section-role',
      data: {
        clubSectionId: 5,
        roleNames: ['member'],
        title: 'T',
        body: 'B',
        source: 'activities:created',
      },
    } as any);

    expect(
      mockPrismaService.notification_deliveries.createMany,
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        data: [{ log_id: 99, user_id: MEMBER_ID_A }],
      }),
    );
  });

  it('realtime.invalidate: no silent push (section, resource, entity ids) to a pending teen device', async () => {
    mockPrismaService.user_fcm_tokens.findMany.mockResolvedValue([
      { user_id: PENDING_TEEN_ID, token: 'teen-token' },
      { user_id: MEMBER_ID_A, token: 'member-token' },
    ]);

    const result = await processor.process(makeJob(makePayload()) as any);

    expect(result).toMatchObject({ recipientCount: 1, successCount: 1 });
    expect(mockSendEachForMulticast).toHaveBeenCalledWith(
      expect.objectContaining({ tokens: ['member-token'] }),
    );
  });

  it('realtime.invalidate: skips when the only devices belong to pending teens', async () => {
    mockPrismaService.user_fcm_tokens.findMany.mockResolvedValue([
      { user_id: PENDING_TEEN_ID, token: 'teen-token' },
    ]);

    const result = await processor.process(makeJob(makePayload()) as any);

    expect(result).toMatchObject({ recipientCount: 0, skipped: true });
    expect(mockSendEachForMulticast).not.toHaveBeenCalled();
  });
});
