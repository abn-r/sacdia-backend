import { Injectable, Logger } from '@nestjs/common';
import { firebaseAdmin } from '../config/firebase-admin.module';
import { PrismaService } from '../prisma/prisma.service';
import { chunkArray } from '../common/utils/notification.utils';
import { FcmTokensService } from './fcm-tokens.service';
import { NotificationPreferencesService } from './notification-preferences.service';
import { DependentPushRouterService } from './dependent-push-router.service';
import {
  classifySendResponse,
  FCM_MAX_BATCH_SIZE,
  sendToTargets,
  type FcmTargetRow,
} from './fcm-targets';
import type { BroadcastChunkJobData } from './notifications.processor';

export type ChunkDeliveryResult =
  | { skipped: true; reason: 'no-users' | 'invalid-log' | 'all-opted-out' }
  | {
      successCount: number;
      failureCount: number;
      deliveriesCreated: number;
      skippedPush: boolean;
    };

/**
 * Body of the `broadcast-chunk` job: inbox deliveries for one chunk of users
 * of an existing log, guardian pushes for dependents and the FCM push. The
 * worker runs it per job; without a queue (non-production only) the send
 * services run it inline. Preferences and the global category switch are
 * revalidated here because a chunk can wait in the queue.
 */
@Injectable()
export class NotificationChunkDeliveryService {
  private readonly logger = new Logger(NotificationChunkDeliveryService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly fcmTokensService: FcmTokensService,
    private readonly preferencesService: NotificationPreferencesService,
    private readonly dependentPushRouter: DependentPushRouterService,
  ) {}

  private isFcmConfigured(): boolean {
    return firebaseAdmin.getApps().length > 0;
  }

  async deliverChunk(
    chunk: BroadcastChunkJobData,
    context: string,
  ): Promise<ChunkDeliveryResult> {
    const { logId, userIds, title, body, data, source } = chunk;
    const uniqueUserIds = [...new Set(userIds)];

    if (uniqueUserIds.length === 0) {
      this.logger.debug(`deliverChunk: no userIds for ${context} — skipping`);
      return { skipped: true, reason: 'no-users' };
    }

    if (typeof logId !== 'number') {
      this.logger.warn(`deliverChunk: invalid logId for ${context} — skipping`);
      return { skipped: true, reason: 'invalid-log' };
    }

    const allowedSet = await this.preferencesService.filterAllowedUsers(
      uniqueUserIds,
      source,
    );
    const allowedUserIds = uniqueUserIds.filter((userId) =>
      allowedSet.has(userId),
    );
    if (allowedUserIds.length === 0) {
      return { skipped: true, reason: 'all-opted-out' };
    }

    // Step 1: inbox deliveries for this chunk.
    await this.prisma.notification_deliveries.createMany({
      data: allowedUserIds.map((uid) => ({ log_id: logId, user_id: uid })),
      skipDuplicates: true,
    });

    // Step 2: dependents in the chunk are expanded with ONE guardian query.
    if (this.isFcmConfigured()) {
      await this.dependentPushRouter.routeAndSend(
        allowedUserIds,
        { title, body, data, source },
        (tokens, pushTitle, pushBody, pushData) =>
          this.sendMulticast(tokens, pushTitle, pushBody, pushData),
        `deliverChunk ${context}`,
      );
    }
    const tokenRows = await this.prisma.user_fcm_tokens.findMany({
      where: { user_id: { in: allowedUserIds }, active: true },
      select: { token: true, kind: true },
    });

    if (tokenRows.length === 0 || !this.isFcmConfigured()) {
      this.logger.debug(
        `deliverChunk: ${tokenRows.length === 0 ? 'no active FCM tokens' : 'FCM not configured'} for log ${logId} — deliveries created, push skipped (${context})`,
      );
      return {
        successCount: 0,
        failureCount: 0,
        deliveriesCreated: allowedUserIds.length,
        skippedPush: true,
      };
    }

    let successCount = 0;
    let failureCount = 0;
    for (const batch of chunkArray(tokenRows, FCM_MAX_BATCH_SIZE)) {
      try {
        const result = await this.sendMulticast(batch, title, body, data);
        successCount += result.successCount;
        failureCount += result.failureCount;
      } catch (err) {
        this.logger.warn(
          `deliverChunk ${context} batch failed: ${(err as Error).message ?? String(err)}`,
        );
      }
    }

    await this.prisma.notification_logs
      .update({
        where: { log_id: logId },
        data: {
          tokens_sent: { increment: successCount },
          tokens_failed: { increment: failureCount },
        },
      })
      .catch((err: Error) => {
        this.logger.warn(
          `deliverChunk ${context}: failed to increment notification token counters for log ${logId}: ${err.message}`,
        );
      });

    return {
      successCount,
      failureCount,
      deliveriesCreated: allowedUserIds.length,
      skippedPush: false,
    };
  }

  /**
   * FCM multicast. Only permanent FCM error codes deactivate a token;
   * transient errors are logged.
   */
  private async sendMulticast(
    targets: FcmTargetRow[],
    title: string,
    body: string,
    data?: Record<string, string>,
  ): Promise<{ successCount: number; failureCount: number }> {
    const { response, ordered } = await sendToTargets(targets, {
      notification: { title, body },
      data,
    });

    if (response.failureCount > 0 || response.successCount > 0) {
      const { permanentlyFailed, transient, succeeded } = classifySendResponse(
        ordered,
        response,
      );

      for (const { row, code } of transient) {
        this.logger.warn(
          `Transient FCM error for ${row.kind === 'fid' ? 'fid' : 'token'} ${row.token}: ${code} — not deactivating`,
        );
      }

      if (permanentlyFailed.length > 0) {
        await this.prisma.user_fcm_tokens
          .updateMany({
            where: { token: { in: permanentlyFailed.map((r) => r.token) } },
            data: { active: false },
          })
          .catch((err: Error) => {
            this.logger.warn(
              `Failed to deactivate invalid tokens: ${err.message}`,
            );
          });
      }

      if (succeeded.length > 0) {
        this.fcmTokensService
          .updateLastUsed(succeeded.map((row) => row.token))
          .catch((err: Error) => {
            this.logger.warn(
              `Failed to update last_used for delivered tokens: ${err.message}`,
            );
          });
      }
    }

    return {
      successCount: response.successCount,
      failureCount: response.failureCount,
    };
  }
}
