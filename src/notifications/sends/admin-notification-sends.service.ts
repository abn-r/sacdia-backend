import { Injectable } from '@nestjs/common';
import {
  AppForbiddenException,
  AppUnprocessableEntityException,
} from '../../common/errors/app.exception';
import { ErrorCode } from '../../common/errors/error-codes';
import {
  type AdminDispatchResult,
  NotificationsService,
} from '../notifications.service';
import {
  NotificationAudienceService,
  type NotificationViewer,
  type TerritoryLevel,
} from '../audience/notification-audience.service';
import type { NotificationAudience } from '../history/destination-path';

export const ADMIN_SOURCE = {
  user: 'admin:manual_send',
  territory: 'admin:territory_send',
  all: 'admin:broadcast',
} as const;

export type ComposeFields = {
  title: string;
  body: string;
  client_request_id?: string;
};

export type AdminSendResponse = {
  log_id: number;
  people: number;
  queued: boolean;
};

export function idempotencyKeyFor(
  clientRequestId?: string,
): string | undefined {
  return clientRequestId ? `admin:send:${clientRequestId}` : undefined;
}

/**
 * Manual sends of the panel (Notifications V2 §3.4): recipients are resolved
 * in the request, the log is created synchronously and the fan-out reuses the
 * `broadcast-chunk` job.
 */
@Injectable()
export class AdminNotificationSendsService {
  constructor(
    private readonly notifications: NotificationsService,
    private readonly audience: NotificationAudienceService,
  ) {}

  /** A repeated `client_request_id` returns the log it already created. */
  private async repeated(
    viewer: NotificationViewer,
    idempotencyKey: string | undefined,
  ): Promise<AdminDispatchResult | null> {
    if (!idempotencyKey) return null;
    const existing =
      await this.notifications.findAdminSendByIdempotencyKey(idempotencyKey);
    if (!existing) return null;
    if (existing.sent_by !== viewer.userId) {
      throw new AppForbiddenException(ErrorCode.NOTIF_SEND_FORBIDDEN);
    }
    return existing;
  }

  async sendToUser(
    viewer: NotificationViewer,
    dto: ComposeFields & { user_id: string },
  ): Promise<AdminDispatchResult> {
    const key = idempotencyKeyFor(dto.client_request_id);
    const repeat = await this.repeated(viewer, key);
    if (repeat) return repeat;

    await this.audience.assertUserRecipient(viewer, dto.user_id);
    return this.dispatch(viewer, {
      dto,
      key,
      type: 'USER',
      targetType: 'user',
      targetId: dto.user_id,
      source: ADMIN_SOURCE.user,
      destination: await this.audience.userDestination(dto.user_id),
      userIds: [dto.user_id],
    });
  }

  async sendToTerritory(
    viewer: NotificationViewer,
    dto: ComposeFields & {
      level: TerritoryLevel;
      id: number;
      club_type_id?: number;
      audience: NotificationAudience;
    },
  ): Promise<AdminDispatchResult> {
    const key = idempotencyKeyFor(dto.client_request_id);
    const repeat = await this.repeated(viewer, key);
    if (repeat) return repeat;

    const node = await this.audience.loadNodeInScope(viewer, dto.level, dto.id);
    const userIds = await this.audience.territoryRecipientIds(
      node,
      { level: dto.level, id: dto.id, clubTypeId: dto.club_type_id },
      dto.audience,
    );
    return this.dispatch(viewer, {
      dto,
      key,
      type: 'TERRITORY_ROLE',
      targetType: 'territory_role',
      targetId: `${dto.level}:${dto.id}`,
      source: ADMIN_SOURCE.territory,
      destination: {
        dest_level: dto.level,
        dest_path: node.path,
        audience: dto.audience,
        dest_club_type_id: dto.club_type_id ?? null,
      },
      userIds,
    });
  }

  async sendToAll(
    viewer: NotificationViewer,
    dto: ComposeFields,
  ): Promise<AdminDispatchResult> {
    const key = idempotencyKeyFor(dto.client_request_id);
    const repeat = await this.repeated(viewer, key);
    if (repeat) return repeat;

    const userIds = await this.audience.allRecipientIds(viewer);
    return this.dispatch(viewer, {
      dto,
      key,
      type: 'BROADCAST',
      targetType: 'all',
      targetId: null,
      source: ADMIN_SOURCE.all,
      destination: this.audience.allDestination(viewer),
      userIds,
    });
  }

  private async dispatch(
    viewer: NotificationViewer,
    input: {
      dto: ComposeFields;
      key: string | undefined;
      type: string;
      targetType: string;
      targetId: string | null;
      source: string;
      destination: Parameters<
        NotificationsService['dispatchAdminSend']
      >[0]['destination'];
      userIds: string[];
    },
  ): Promise<AdminDispatchResult> {
    if (input.userIds.length === 0) {
      throw new AppUnprocessableEntityException(ErrorCode.NOTIF_AUDIENCE_EMPTY);
    }
    return this.notifications.dispatchAdminSend({
      title: input.dto.title,
      body: input.dto.body,
      type: input.type,
      targetType: input.targetType,
      targetId: input.targetId,
      sentBy: viewer.userId,
      source: input.source,
      destination: input.destination,
      userIds: input.userIds,
      idempotencyKey: input.key,
    });
  }
}
