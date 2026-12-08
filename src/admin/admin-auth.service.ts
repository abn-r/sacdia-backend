import { Injectable, Logger } from '@nestjs/common';
import {
  AppBadRequestException,
  AppConflictException,
  AppNotFoundException,
} from '../common/errors/app.exception';
import { ErrorCode } from '../common/errors/error-codes';
import { PrismaService } from '../prisma/prisma.service';
import { BetterAuthService } from '../better-auth/better-auth.service';
import { AdminUsersService } from './admin-users.service';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { TokenBlacklistService } from '../common/services/token-blacklist.service';
import { LinkedDeviceRevocation } from '../auth/device/linked-device-revocation';

// ---------------------------------------------------------------------------
// Response shapes
// ---------------------------------------------------------------------------

export interface AdminSessionDto {
  sessionId: string;
  userId: string;
  createdAt: Date;
  expiresAt: Date;
  ipAddress: string | null;
  userAgent: string | null;
  /** `device` for a child's paired phone (3b). */
  kind: 'user' | 'device';
  linkedDeviceId: string | null;
}

export interface AdminSessionListDto {
  userId: string;
  totalSessions: number;
  sessions: AdminSessionDto[];
}

export interface AdminMfaStatusDto {
  userId: string;
  mfaEnabled: boolean;
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

/**
 * AdminAuthService — Admin-scoped session and MFA management.
 *
 * This service operates on OTHER users' sessions and MFA — not the caller's own.
 *
 * Session list and MFA status assert the target is in the actor territory
 * (`AdminUsersService.assertUserInActorScope`). Session revoke, MFA reset and
 * password set also need the actor to outrank the target
 * (`AdminUsersService.assertCanManageUserAccount`).
 *
 * Session data is read/written directly from the Prisma `session` table.
 * MFA (TOTP) data lives in the `verification` table via BetterAuthService.
 * Password updates go through BetterAuthService.updatePasswordById() which
 * writes directly to the `account` table — no BA admin plugin required.
 *
 * NOTE: The Better Auth admin() plugin is NOT needed here. The entire auth
 * stack bypasses BA for CRUD operations and operates directly on Prisma.
 * See better-auth.config.ts and better-auth.service.ts for context.
 */
@Injectable()
export class AdminAuthService {
  private readonly logger = new Logger(AdminAuthService.name);

  // TOTP identifier format matches totpIdentifier() in better-auth.service.ts
  private readonly TOTP_IDENTIFIER_PREFIX = 'totp:';

  constructor(
    private readonly prisma: PrismaService,
    private readonly betterAuthService: BetterAuthService,
    private readonly adminUsersService: AdminUsersService,
    private readonly deviceRevocation: LinkedDeviceRevocation,
    private readonly tokenBlacklist: TokenBlacklistService,
    private readonly auditLogs: AuditLogsService,
  ) {}

  // ---------------------------------------------------------------------------
  // Session management
  // ---------------------------------------------------------------------------

  /**
   * Lists all active (non-expired) sessions for a target user.
   */
  async listUserSessions(
    actorUserId: string,
    targetUserId: string,
  ): Promise<AdminSessionListDto> {
    await this.adminUsersService.assertUserInActorScope(
      actorUserId,
      targetUserId,
    );

    const sessions = await this.prisma.session.findMany({
      where: {
        userId: targetUserId,
        expiresAt: { gt: new Date() },
      },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        userId: true,
        createdAt: true,
        expiresAt: true,
        ipAddress: true,
        userAgent: true,
      },
    });

    // A session is a device session only if a linked_devices row names it.
    const devices =
      sessions.length === 0
        ? []
        : await this.prisma.linked_devices.findMany({
            where: { session_id: { in: sessions.map((s) => s.id) } },
            select: { session_id: true, linked_device_id: true },
          });
    const deviceBySession = new Map(
      devices.map((d) => [d.session_id, d.linked_device_id]),
    );

    const mapped: AdminSessionDto[] = sessions.map((s) => ({
      sessionId: s.id,
      userId: s.userId,
      createdAt: s.createdAt,
      expiresAt: s.expiresAt,
      ipAddress: s.ipAddress ?? null,
      userAgent: s.userAgent ?? null,
      kind: deviceBySession.has(s.id) ? ('device' as const) : ('user' as const),
      linkedDeviceId: deviceBySession.get(s.id) ?? null,
    }));

    this.logger.log(
      `Admin listed ${mapped.length} sessions for user ${targetUserId}`,
    );

    return {
      userId: targetUserId,
      totalSessions: mapped.length,
      sessions: mapped,
    };
  }

  /**
   * Revokes a specific session for a target user.
   *
   * @param targetUserId - UUID of the user who owns the session.
   * @param sessionId    - ID of the session to revoke.
   */
  async revokeUserSession(
    actorUserId: string,
    targetUserId: string,
    sessionId: string,
  ): Promise<void> {
    await this.adminUsersService.assertCanManageUserAccount(
      actorUserId,
      targetUserId,
    );

    // Verify the session belongs to this user before deletion
    const session = await this.prisma.session.findFirst({
      where: { id: sessionId, userId: targetUserId },
      select: { id: true },
    });

    if (!session) {
      throw new AppNotFoundException(ErrorCode.ADMIN_SESSION_NOT_FOUND, {
        sessionId,
        userId: targetUserId,
      });
    }

    await this.prisma.session.delete({ where: { id: sessionId } });
    await this.tokenBlacklist
      .blacklistSession(sessionId, 28_800)
      .catch((error: unknown) =>
        this.logger.error(
          `Could not blacklist revoked session ${sessionId}: ${error instanceof Error ? error.message : String(error)}`,
        ),
      );
    // A paired phone whose session an admin deleted is unlinked, and says why.
    await this.deviceRevocation.markMissingSessionsRevoked(
      targetUserId,
      actorUserId,
    );

    await this.recordUserEvent(
      'USER_SESSION_REVOKED',
      actorUserId,
      targetUserId,
    );
    this.logger.log(
      `Admin revoked session ${sessionId} for user ${targetUserId}`,
    );
  }

  /**
   * Revokes ALL sessions for a target user (force logout from all devices).
   *
   * @param targetUserId - UUID of the user whose sessions to revoke.
   * @returns Number of sessions revoked.
   */
  async revokeAllUserSessions(
    actorUserId: string,
    targetUserId: string,
  ): Promise<number> {
    await this.adminUsersService.assertCanManageUserAccount(
      actorUserId,
      targetUserId,
    );

    const result = await this.prisma.session.deleteMany({
      where: { userId: targetUserId },
    });
    await this.tokenBlacklist
      .blacklistAllUserTokens(targetUserId, 28_800, {
        includeCurrentSecond: true,
      })
      .catch((error: unknown) =>
        this.logger.error(
          `Could not blacklist JWTs of user ${targetUserId}: ${error instanceof Error ? error.message : String(error)}`,
        ),
      );
    await this.deviceRevocation.markMissingSessionsRevoked(
      targetUserId,
      actorUserId,
    );

    await this.recordUserEvent(
      'USER_SESSIONS_REVOKED_ALL',
      actorUserId,
      targetUserId,
      { count: result.count },
    );
    this.logger.log(
      `Admin revoked ${result.count} sessions for user ${targetUserId}`,
    );

    return result.count;
  }

  // ---------------------------------------------------------------------------
  // MFA management
  // ---------------------------------------------------------------------------

  /**
   * Returns the MFA (TOTP) enrollment status for a target user.
   *
   * @param targetUserId - UUID of the user to check.
   */
  async getUserMfaStatus(
    actorUserId: string,
    targetUserId: string,
  ): Promise<AdminMfaStatusDto> {
    await this.adminUsersService.assertUserInActorScope(
      actorUserId,
      targetUserId,
    );

    const { enabled } =
      await this.betterAuthService.hasTotpEnabled(targetUserId);

    this.logger.log(
      `Admin checked MFA status for user ${targetUserId}: ${enabled}`,
    );

    return { userId: targetUserId, mfaEnabled: enabled };
  }

  /**
   * Disables (resets) MFA for a target user without requiring their password.
   *
   * This is an admin override — no password confirmation needed.
   * It deletes the TOTP record from the verification table.
   *
   * Target gate: AdminUsersService.assertCanManageUserAccount (territory +
   * role tier), so an admin cannot strip another admin's or a super-admin's MFA.
   *
   * @param actorUserId  - UUID of the admin performing the reset.
   * @param targetUserId - UUID of the user whose MFA to reset.
   */
  async resetUserMfa(actorUserId: string, targetUserId: string): Promise<void> {
    await this.adminUsersService.assertCanManageUserAccount(
      actorUserId,
      targetUserId,
    );

    const { enabled } =
      await this.betterAuthService.hasTotpEnabled(targetUserId);

    if (!enabled) {
      throw new AppBadRequestException(ErrorCode.ADMIN_USER_MFA_NOT_ENABLED, {
        userId: targetUserId,
      });
    }

    // Delete directly — admin override, no password check
    const identifier = `${this.TOTP_IDENTIFIER_PREFIX}${targetUserId}`;
    await this.prisma.verification.deleteMany({ where: { identifier } });

    await this.recordUserEvent('USER_MFA_RESET', actorUserId, targetUserId);
    this.logger.log(`Admin reset MFA for user ${targetUserId}`);
  }

  // ---------------------------------------------------------------------------
  // Password management
  // ---------------------------------------------------------------------------

  /**
   * Updates the password for a target user without requiring their current password.
   *
   * Delegates to BetterAuthService.updatePasswordById() which writes directly
   * to the `account` table using bcrypt — no BA admin plugin required.
   *
   * Target gate: AdminUsersService.assertCanManageUserAccount (territory +
   * role tier), so an admin cannot take over another admin or a super-admin.
   *
   * @param actorUserId  - UUID of the admin performing the change.
   * @param targetUserId - UUID of the user whose password to update.
   * @param newPassword  - The new plain-text password (hashed inside service).
   */
  async setUserPassword(
    actorUserId: string,
    targetUserId: string,
    newPassword: string,
  ): Promise<void> {
    await this.adminUsersService.assertCanManageUserAccount(
      actorUserId,
      targetUserId,
    );

    // Only a credential row has a password to replace. A Google/Apple-only
    // account says so (409) instead of the misleading 404 of the BA helper.
    const credential = await this.prisma.account.findFirst({
      where: { userId: targetUserId, providerId: 'credential' },
      select: { id: true },
    });
    if (!credential) {
      throw new AppConflictException(ErrorCode.ADMIN_USER_PASSWORD_NOT_SET, {
        userId: targetUserId,
      });
    }

    await this.betterAuthService.updatePasswordById(targetUserId, newPassword);

    await this.recordUserEvent('USER_PASSWORD_SET', actorUserId, targetUserId);
    this.logger.log(`Admin updated password for user ${targetUserId}`);
  }

  /** Per-user history row (never carries secrets, only the event code). */
  private recordUserEvent(
    action: string,
    actorUserId: string,
    targetUserId: string,
    changes?: Record<string, unknown>,
  ): Promise<void> {
    return this.auditLogs.recordEvent({
      entity_type: 'user',
      entity_id: targetUserId,
      action,
      actor_user_id: actorUserId,
      target_user_id: targetUserId,
      ...(changes ? { changes } : {}),
    });
  }
}
