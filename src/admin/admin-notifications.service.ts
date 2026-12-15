import { Injectable } from '@nestjs/common';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import {
  NOTIFICATION_CATEGORY_AUDIT_ENTITY,
  NotificationCategorySettingsService,
  type NotificationCategorySettingView,
} from '../notifications/notification-category-settings.service';
@Injectable()
export class AdminNotificationsService {
  constructor(
    private readonly categorySettings: NotificationCategorySettingsService,
    private readonly auditLogs: AuditLogsService,
  ) {}

  /**
   * Switches a category (S4). The audit row (who, when, what, how many
   * people) is written in the same serializable transaction as the switch:
   * if it fails, the switch is rolled back. The service-source row is marked
   * explicit, so the HTTP interceptor adds no second generic row.
   */
  async patchCategorySetting(
    actorUserId: string,
    category: string,
    patch: { mobileEnabled?: boolean; defaultEnabled?: boolean },
  ): Promise<NotificationCategorySettingView[]> {
    return this.categorySettings.updateCategorySetting(
      category,
      patch,
      async (tx, change) => {
        const changed = (['mobileEnabled', 'defaultEnabled'] as const)
          .filter((field) => change.before[field] !== change.after[field])
          .map(
            (field) =>
              `${field} ${String(change.before[field])} → ${String(change.after[field])}`,
          );
        await this.auditLogs.recordEventOrThrow(
          {
            entity_type: NOTIFICATION_CATEGORY_AUDIT_ENTITY,
            entity_id: change.category,
            action: 'UPDATED',
            actor_user_id: actorUserId,
            source: 'service',
            summary: `${change.category}: ${changed.length > 0 ? changed.join(', ') : 'no change'}`,
            changes: {
              before: change.before,
              after: change.after,
              affected_people: change.affectedPeople,
            },
          },
          tx,
        );
      },
    );
  }
}
