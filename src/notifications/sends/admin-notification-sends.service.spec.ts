import { ErrorCode } from '../../common/errors/error-codes';
import type { NotificationsService } from '../notifications.service';
import type {
  NotificationAudienceService,
  NotificationViewer,
} from '../audience/notification-audience.service';
import {
  AdminNotificationSendsService,
  idempotencyKeyFor,
} from './admin-notification-sends.service';

const SENDER = '33333333-3333-4333-8333-333333333333';
const TARGET = '44444444-4444-4444-8444-444444444444';
const REQUEST_ID = '55555555-5555-4555-8555-555555555555';

const viewer: NotificationViewer = {
  userId: SENDER,
  isSuperAdmin: false,
  scope: { level: 'union', unionId: 3 },
  rootPath: '/d:1/u:3',
  territory: { level: 'union', id: 3, name: 'Unión', path: '/d:1/u:3' },
  canSend: { user: true, territory_role: true, all: true },
};

function build() {
  const notifications = {
    findAdminSendByIdempotencyKey: jest.fn().mockResolvedValue(null),
    dispatchAdminSend: jest.fn(async (input: { userIds: string[] }) => ({
      log_id: 77,
      people: input.userIds.length,
      queued: true,
      repeated: false,
    })),
  };
  const node = {
    level: 'local_field' as const,
    id: 7,
    name: 'Campo',
    path: '/d:1/u:3/lf:7',
    parentName: 'Unión',
    localFieldId: 7,
  };
  const audience = {
    assertUserRecipient: jest.fn().mockResolvedValue(undefined),
    userDestination: jest
      .fn()
      .mockResolvedValue({ dest_level: 'user', dest_path: '/d:1/u:3/lf:7' }),
    allDestination: jest
      .fn()
      .mockReturnValue({ dest_level: 'union', dest_path: '/d:1/u:3' }),
    allRecipientIds: jest.fn().mockResolvedValue(['a', 'b', 'c']),
    loadNodeInScope: jest.fn().mockResolvedValue(node),
    territoryRecipientIds: jest.fn().mockResolvedValue(['p1', 'p2']),
  };
  const service = new AdminNotificationSendsService(
    notifications as unknown as NotificationsService,
    audience as unknown as NotificationAudienceService,
  );
  return { service, notifications, audience };
}

describe('AdminNotificationSendsService', () => {
  it('sends to one person after the territory check, with the user destination', async () => {
    const { service, notifications, audience } = build();

    const result = await service.sendToUser(viewer, {
      title: 'Hola',
      body: 'Mensaje',
      user_id: TARGET,
      client_request_id: REQUEST_ID,
    });

    expect(audience.assertUserRecipient).toHaveBeenCalledWith(viewer, TARGET);
    expect(notifications.dispatchAdminSend).toHaveBeenCalledWith({
      title: 'Hola',
      body: 'Mensaje',
      type: 'USER',
      targetType: 'user',
      targetId: TARGET,
      sentBy: SENDER,
      source: 'admin:manual_send',
      destination: { dest_level: 'user', dest_path: '/d:1/u:3/lf:7' },
      userIds: [TARGET],
      idempotencyKey: `admin:send:${REQUEST_ID}`,
    });
    expect(result).toEqual({
      log_id: 77,
      people: 1,
      queued: true,
      repeated: false,
    });
  });

  it('«Todos» goes to the sender territory only (S1)', async () => {
    const { service, notifications, audience } = build();

    await service.sendToAll(viewer, { title: 'T', body: 'B' });

    expect(audience.allRecipientIds).toHaveBeenCalledWith(viewer);
    expect(notifications.dispatchAdminSend).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'BROADCAST',
        targetType: 'all',
        targetId: null,
        source: 'admin:broadcast',
        destination: { dest_level: 'union', dest_path: '/d:1/u:3' },
        userIds: ['a', 'b', 'c'],
        idempotencyKey: undefined,
      }),
    );
  });

  it('«Por territorio y rol» stores node, audience and club type', async () => {
    const { service, notifications, audience } = build();

    await service.sendToTerritory(viewer, {
      title: 'T',
      body: 'B',
      level: 'local_field',
      id: 7,
      club_type_id: 2,
      audience: 'parents',
    });

    expect(audience.loadNodeInScope).toHaveBeenCalledWith(
      viewer,
      'local_field',
      7,
    );
    expect(audience.territoryRecipientIds).toHaveBeenCalledWith(
      expect.objectContaining({ path: '/d:1/u:3/lf:7' }),
      { level: 'local_field', id: 7, clubTypeId: 2 },
      'parents',
    );
    expect(notifications.dispatchAdminSend).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'TERRITORY_ROLE',
        targetType: 'territory_role',
        targetId: 'local_field:7',
        source: 'admin:territory_send',
        destination: {
          dest_level: 'local_field',
          dest_path: '/d:1/u:3/lf:7',
          audience: 'parents',
          dest_club_type_id: 2,
        },
        userIds: ['p1', 'p2'],
      }),
    );
  });

  it('nobody to notify is 422 NOTIF_AUDIENCE_EMPTY and writes no log', async () => {
    const { service, notifications, audience } = build();
    audience.territoryRecipientIds.mockResolvedValueOnce([]);

    await expect(
      service.sendToTerritory(viewer, {
        title: 'T',
        body: 'B',
        level: 'club',
        id: 9,
        audience: 'counselors',
      }),
    ).rejects.toMatchObject({ code: ErrorCode.NOTIF_AUDIENCE_EMPTY });
    expect(notifications.dispatchAdminSend).not.toHaveBeenCalled();
  });

  it('a repeated client_request_id returns the existing log without resolving again', async () => {
    const { service, notifications, audience } = build();
    notifications.findAdminSendByIdempotencyKey.mockResolvedValueOnce({
      log_id: 5,
      people: 40,
      queued: false,
      repeated: true,
      sent_by: SENDER,
    });

    const result = await service.sendToAll(viewer, {
      title: 'T',
      body: 'B',
      client_request_id: REQUEST_ID,
    });

    expect(notifications.findAdminSendByIdempotencyKey).toHaveBeenCalledWith(
      `admin:send:${REQUEST_ID}`,
    );
    expect(result).toMatchObject({ log_id: 5, people: 40, repeated: true });
    expect(audience.allRecipientIds).not.toHaveBeenCalled();
    expect(notifications.dispatchAdminSend).not.toHaveBeenCalled();
  });

  it("never hands out another sender's log for a reused request id", async () => {
    const { service, notifications } = build();
    notifications.findAdminSendByIdempotencyKey.mockResolvedValueOnce({
      log_id: 5,
      people: 1,
      queued: false,
      repeated: true,
      sent_by: 'someone-else',
    });

    await expect(
      service.sendToAll(viewer, {
        title: 'T',
        body: 'B',
        client_request_id: REQUEST_ID,
      }),
    ).rejects.toMatchObject({ code: ErrorCode.NOTIF_SEND_FORBIDDEN });
  });

  it('builds the idempotency key from the client request id', () => {
    expect(idempotencyKeyFor(undefined)).toBeUndefined();
    expect(idempotencyKeyFor(REQUEST_ID)).toBe(`admin:send:${REQUEST_ID}`);
  });
});
