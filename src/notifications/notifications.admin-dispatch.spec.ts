jest.mock('../config/firebase-admin.module', () => ({
  firebaseAdmin: {
    getApps: jest.fn(() => []),
    getMessaging: jest.fn(),
  },
}));

import type { Queue } from 'bullmq';
import { ErrorCode } from '../common/errors/error-codes';
import type { PrismaService } from '../prisma/prisma.service';
import type { FcmTokensService } from './fcm-tokens.service';
import type { NotificationPreferencesService } from './notification-preferences.service';
import type { AuthorizationContextService } from '../common/services/authorization-context.service';
import type { DependentPushRouterService } from './dependent-push-router.service';
import type { ClubDataRecipientsService } from './club-data-recipients.service';
import type { NotificationChunkDeliveryService } from './notification-chunk-delivery.service';
import {
  type AdminDispatchInput,
  NotificationsService,
} from './notifications.service';
import { BROADCAST_CHUNK_JOB } from './notifications.processor';

const SENDER = '66666666-6666-4666-8666-666666666666';

function build(withQueue: boolean) {
  const prisma = {
    notification_logs: {
      create: jest.fn().mockResolvedValue({ log_id: 41 }),
      findUnique: jest.fn(),
      update: jest.fn().mockResolvedValue({}),
    },
    users: { findMany: jest.fn() },
    notification_deliveries: { createMany: jest.fn() },
    user_fcm_tokens: { findMany: jest.fn().mockResolvedValue([]) },
  };
  const queue = { add: jest.fn().mockResolvedValue({}) };
  const chunkDelivery = { deliverChunk: jest.fn().mockResolvedValue({}) };
  const preferences = {
    filterAllowedUsers: jest.fn(async (ids: string[]) => new Set(ids)),
  };
  const service = new NotificationsService(
    prisma as unknown as PrismaService,
    {} as FcmTokensService,
    preferences as unknown as NotificationPreferencesService,
    {} as AuthorizationContextService,
    { routeAndSend: jest.fn() } as unknown as DependentPushRouterService,
    {} as ClubDataRecipientsService,
    chunkDelivery as unknown as NotificationChunkDeliveryService,
    withQueue ? (queue as unknown as Queue) : undefined,
  );
  return { service, prisma, queue, chunkDelivery };
}

const input = (userIds: string[]): AdminDispatchInput => ({
  title: 'T',
  body: 'B',
  type: 'TERRITORY_ROLE',
  targetType: 'territory_role',
  targetId: 'union:3',
  sentBy: SENDER,
  source: 'admin:territory_send',
  destination: {
    dest_level: 'union',
    dest_path: '/d:1/u:3',
    audience: 'board',
    dest_club_type_id: null,
  },
  userIds,
  idempotencyKey: 'admin:send:abc',
});

describe('NotificationsService.dispatchAdminSend', () => {
  const env = process.env.NODE_ENV;
  afterEach(() => {
    process.env.NODE_ENV = env;
  });

  it('creates the log synchronously and queues chunks of 500', async () => {
    const { service, prisma, queue } = build(true);
    const ids = Array.from({ length: 1001 }, (_, i) => `u-${i}`);

    const result = await service.dispatchAdminSend(input([...ids, 'u-0']));

    expect(prisma.notification_logs.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        source: 'admin:territory_send',
        target_type: 'territory_role',
        target_id: 'union:3',
        sent_by: SENDER,
        idempotency_key: 'admin:send:abc',
        dest_level: 'union',
        dest_path: '/d:1/u:3',
        audience: 'board',
        recipient_count: 1001,
      }),
      select: { log_id: true },
    });
    expect(queue.add).toHaveBeenCalledTimes(3);
    expect(queue.add.mock.calls.map((call) => call[0])).toEqual([
      BROADCAST_CHUNK_JOB,
      BROADCAST_CHUNK_JOB,
      BROADCAST_CHUNK_JOB,
    ]);
    expect(queue.add.mock.calls[0][1]).toMatchObject({ logId: 41 });
    expect(queue.add.mock.calls[0][1].userIds).toHaveLength(500);
    expect(queue.add.mock.calls[2][1].userIds).toHaveLength(1);
    expect(result).toEqual({
      log_id: 41,
      people: 1001,
      queued: true,
      repeated: false,
    });
  });

  it('runs the chunk body inline without a queue outside production', async () => {
    process.env.NODE_ENV = 'development';
    const { service, chunkDelivery } = build(false);

    const result = await service.dispatchAdminSend(input(['a', 'b']));

    expect(chunkDelivery.deliverChunk).toHaveBeenCalledWith(
      expect.objectContaining({ logId: 41, userIds: ['a', 'b'] }),
      'inline log 41',
    );
    expect(result.queued).toBe(false);
  });

  it('is 503 in production without a queue, before writing anything', async () => {
    process.env.NODE_ENV = 'production';
    const { service, prisma } = build(false);

    await expect(service.dispatchAdminSend(input(['a']))).rejects.toMatchObject(
      {
        code: ErrorCode.NOTIF_BROADCAST_QUEUE_UNAVAILABLE,
        status: 503,
      },
    );
    expect(prisma.notification_logs.create).not.toHaveBeenCalled();
  });

  it('a racing duplicate request id returns the existing log (idempotent)', async () => {
    const { service, prisma, queue } = build(true);
    prisma.notification_logs.create.mockRejectedValueOnce({ code: 'P2002' });
    prisma.notification_logs.findUnique.mockResolvedValueOnce({
      log_id: 12,
      sent_by: SENDER,
      recipient_count: 3,
      _count: { deliveries: 3 },
    });

    const result = await service.dispatchAdminSend(input(['a', 'b', 'c']));

    expect(result).toMatchObject({
      log_id: 12,
      people: 3,
      queued: false,
      repeated: true,
    });
    expect(queue.add).not.toHaveBeenCalled();
  });
});

describe('NotificationsService.broadcast — S1 cut on the legacy route', () => {
  it('pages only active users of the sender territory and stores the destination', async () => {
    const { service, prisma, queue } = build(true);
    const cut = { local_field_id: 7 };
    prisma.users.findMany
      .mockResolvedValueOnce([{ user_id: 'a' }, { user_id: 'b' }])
      .mockResolvedValueOnce([]);

    const result = await service.broadcast(
      { title: 'T', body: 'B' },
      SENDER,
      'admin:broadcast',
      {
        usersWhere: cut,
        destination: { dest_level: 'local_field', dest_path: '/d:1/u:3/lf:7' },
      },
    );

    expect(prisma.users.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { AND: [{ active: true }, cut] } }),
    );
    expect(prisma.notification_logs.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        source: 'admin:broadcast',
        dest_level: 'local_field',
        dest_path: '/d:1/u:3/lf:7',
      }),
    });
    expect(prisma.notification_logs.update).toHaveBeenCalledWith({
      where: { log_id: 41 },
      data: { recipient_count: 2 },
    });
    expect(queue.add).toHaveBeenCalledWith(
      BROADCAST_CHUNK_JOB,
      expect.objectContaining({ userIds: ['a', 'b'] }),
      expect.any(Object),
    );
    expect(result).toMatchObject({ success: true, deliveriesCreated: 2 });
  });

  it('keeps every active user when no cut is given (super-admin)', async () => {
    const { service, prisma } = build(true);
    prisma.users.findMany.mockResolvedValueOnce([]);

    await service.broadcast(
      { title: 'T', body: 'B' },
      SENDER,
      'admin:broadcast',
    );

    expect(prisma.users.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { active: true } }),
    );
  });
});
