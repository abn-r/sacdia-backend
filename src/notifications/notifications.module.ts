import { Module } from '@nestjs/common';
import {
  NotificationsController,
  FcmTokensController,
} from './notifications.controller';
import { UserNotificationPreferencesController } from './user-notification-preferences.controller';
import { NotificationsService } from './notifications.service';
import { NotificationPreferencesService } from './notification-preferences.service';
import { NotificationCategorySettingsService } from './notification-category-settings.service';
import { FcmTokensService } from './fcm-tokens.service';
import { DependentPushRouterService } from './dependent-push-router.service';
import { ClubDataRecipientsService } from './club-data-recipients.service';
import { NotificationChunkDeliveryService } from './notification-chunk-delivery.service';
import { NotificationAudienceService } from './audience/notification-audience.service';
import { ScopedUsersSqlService } from './history/scoped-users.sql';
import { NotificationHistoryService } from './history/notification-history.service';
import { AdminNotificationSendsService } from './sends/admin-notification-sends.service';
import {
  NotificationsProcessor,
  NOTIFICATIONS_QUEUE,
} from './notifications.processor';
import { PrismaModule } from '../prisma/prisma.module';
import { FamilyFeatureFlagsModule } from '../guardianships/family-feature-flags.module';
import { FirebaseAdminModule } from '../config/firebase-admin.module';
import { BullModule } from '@nestjs/bullmq';
import { isBullmqWorkerEnabled } from '../config/bullmq-workers.config';
import { isPlaceholderUrl } from '../config/bullmq.config';

/**
 * Checks whether a valid REDIS_URL is available in process.env.
 *
 * This function runs at file-load time (inside the @Module decorator body).
 * It works correctly only when dotenv has already been loaded before this
 * module file is imported. `main.ts` must have `import 'dotenv/config'` as
 * its first import to guarantee this ordering.
 */
function isRedisConfigured(): boolean {
  const rawUrl = process.env.REDIS_URL?.trim();
  if (!rawUrl || isPlaceholderUrl(rawUrl)) return false;
  try {
    new URL(rawUrl);
    return true;
  } catch {
    return false;
  }
}

@Module({
  imports: [
    PrismaModule,
    FamilyFeatureFlagsModule,
    FirebaseAdminModule,
    ...(isRedisConfigured()
      ? [BullModule.registerQueue({ name: NOTIFICATIONS_QUEUE })]
      : []),
  ],
  controllers: [
    NotificationsController,
    FcmTokensController,
    UserNotificationPreferencesController,
  ],
  providers: [
    NotificationsService,
    NotificationPreferencesService,
    NotificationCategorySettingsService,
    FcmTokensService,
    DependentPushRouterService,
    ClubDataRecipientsService,
    NotificationChunkDeliveryService,
    NotificationAudienceService,
    ScopedUsersSqlService,
    NotificationHistoryService,
    AdminNotificationSendsService,
    ...(isRedisConfigured() && isBullmqWorkerEnabled('notifications')
      ? [NotificationsProcessor]
      : []),
  ],
  exports: [
    NotificationsService,
    NotificationPreferencesService,
    NotificationCategorySettingsService,
    FcmTokensService,
    ClubDataRecipientsService,
    NotificationAudienceService,
    NotificationHistoryService,
    AdminNotificationSendsService,
  ],
})
export class NotificationsModule {}
