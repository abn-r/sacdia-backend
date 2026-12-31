import { Injectable, Logger } from '@nestjs/common';
import {
  AUTH_ACTION_LOGIN,
  AUTH_ACTION_LOGIN_FAILED,
  AUTH_ACTION_LOGOUT,
  maskLoginIdentifier,
} from '../audit-logs/audit-log-classification';
import { markExplicitAuditRecorded } from '../audit-logs/audit-request-context';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { normalizeEmail } from '../common/utils/normalize-email.util';
import { PrismaService } from '../prisma/prisma.service';
import type { SessionRequestContext } from '../better-auth/better-auth.service';

/** Same cap the HTTP interceptor applies to the stored User-Agent. */
const USER_AGENT_MAX = 100;

interface AuthAuditRequest {
  /** IP + User-Agent as stored on the session row. */
  context?: SessionRequestContext;
  /** Request path as the HTTP interceptor stores it (with prefix and version). */
  path: string;
  statusCode: number;
}

/**
 * Explicit, attributed audit events of the session lifecycle (LOGIN,
 * LOGIN_FAILED, LOGOUT). They replace the anonymous generic HTTP row the
 * interceptor would write for these public routes, so each method flags the
 * request as explicitly audited FIRST (synchronously, even if the write later
 * fails).
 *
 * Every method resolves and NEVER rejects: an audit problem is logged, never
 * propagated, and callers fire them without awaiting so the login response is
 * not delayed. Nothing here changes what the client receives: whether the
 * account of a failed attempt exists is stored, never revealed.
 */
@Injectable()
export class AuthAuditService {
  private readonly logger = new Logger(AuthAuditService.name);

  constructor(
    private readonly auditLogs: AuditLogsService,
    private readonly prisma: PrismaService,
  ) {}

  async recordLoginSucceeded(
    input: AuthAuditRequest & { userId: string; roleName?: string | null },
  ): Promise<void> {
    this.flagExplicit();
    await this.safely(AUTH_ACTION_LOGIN, async () => {
      await this.auditLogs.recordEvent({
        entity_type: 'auth',
        entity_id: input.userId,
        action: AUTH_ACTION_LOGIN,
        actor_user_id: input.userId,
        actor_kind: 'user',
        ...(input.roleName ? { actor_role_name: input.roleName } : {}),
        target_user_id: input.userId,
        summary: summaryOf(input.path),
        result: 'succeeded',
        source: 'http',
        request_context: requestContextOf(input),
      });
    });
  }

  /**
   * A 401 for bad credentials. The identifier is stored MASKED (never the
   * address in clear, never the password); the affected person is the account
   * when one exists.
   */
  async recordLoginFailed(
    input: AuthAuditRequest & { identifier: string },
  ): Promise<void> {
    this.flagExplicit();
    await this.safely(AUTH_ACTION_LOGIN_FAILED, async () => {
      const accountId = await this.findAccountId(input.identifier);
      await this.auditLogs.recordEvent({
        entity_type: 'auth',
        entity_id: '-',
        action: AUTH_ACTION_LOGIN_FAILED,
        actor_kind: 'anonymous',
        ...(accountId ? { target_user_id: accountId } : {}),
        summary: summaryOf(input.path),
        result: 'failed',
        source: 'http',
        request_context: {
          ...requestContextOf(input),
          login_identifier: maskLoginIdentifier(input.identifier),
        },
      });
    });
  }

  async recordLogout(
    input: AuthAuditRequest & { userId: string },
  ): Promise<void> {
    this.flagExplicit();
    await this.safely(AUTH_ACTION_LOGOUT, async () => {
      await this.auditLogs.recordEvent({
        entity_type: 'auth',
        entity_id: input.userId,
        action: AUTH_ACTION_LOGOUT,
        actor_user_id: input.userId,
        actor_kind: 'user',
        target_user_id: input.userId,
        summary: summaryOf(input.path),
        result: 'succeeded',
        source: 'http',
        request_context: requestContextOf(input),
      });
    });
  }

  /** The account behind a login identifier (email or handle), or null. */
  private async findAccountId(identifier: string): Promise<string | null> {
    const trimmed = identifier.trim();
    if (trimmed.includes('@')) {
      const user = await this.prisma.users.findUnique({
        where: { email: normalizeEmail(trimmed) },
        select: { user_id: true },
      });
      return user?.user_id ?? null;
    }
    const login = await this.prisma.supervised_logins.findFirst({
      where: { login_handle: trimmed.toLowerCase() },
      select: { user_id: true },
    });
    return login?.user_id ?? null;
  }

  private flagExplicit(): void {
    try {
      markExplicitAuditRecorded();
    } catch {
      // The flag is an optimisation (no duplicate row); never worth a failure.
    }
  }

  private async safely(
    action: string,
    write: () => Promise<void>,
  ): Promise<void> {
    try {
      await write();
    } catch (error) {
      this.logger.warn(
        `Could not audit ${action}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}

function summaryOf(path: string): string {
  return `POST ${path}`.slice(0, 500);
}

function requestContextOf(input: AuthAuditRequest): Record<string, unknown> {
  return {
    method: 'POST',
    path: input.path,
    status_code: input.statusCode,
    ip: input.context?.ipAddress ?? 'unknown',
    user_agent: (input.context?.userAgent ?? 'unknown').slice(
      0,
      USER_AGENT_MAX,
    ),
  };
}
