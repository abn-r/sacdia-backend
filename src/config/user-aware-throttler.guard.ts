import { Reflector } from '@nestjs/core';
import { ExecutionContext, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import {
  ACCEPTED_BEARER_AUDIENCES,
  ACCESS_JWT_ISSUER,
} from '../common/constants/jwt-audiences';
import { resolveClientIp } from './client-ip';
import {
  InjectThrottlerOptions,
  InjectThrottlerStorage,
  ThrottlerGuard,
  type ThrottlerGetTrackerFunction,
  type ThrottlerModuleOptions,
  type ThrottlerRequest,
  type ThrottlerStorage,
} from '@nestjs/throttler';
import type { RedisThrottlerStorage } from './redis-throttler.storage';

type BatchStorage = Partial<Pick<RedisThrottlerStorage, 'incrementMany'>>;

/**
 * When the storage supports it, all tiers of a request are counted in one
 * round trip: `super.canActivate` still decides which tiers apply and with
 * which limits, and the counting happens once, after its loop.
 */
@Injectable()
export class UserAwareThrottlerGuard extends ThrottlerGuard {
  // Keyed by context: the guard is a singleton serving concurrent requests.
  private readonly batches = new WeakMap<
    ExecutionContext,
    ThrottlerRequest[]
  >();

  constructor(
    @InjectThrottlerOptions()
    options: ThrottlerModuleOptions,
    @InjectThrottlerStorage()
    storageService: ThrottlerStorage,
    reflector: Reflector,
    private readonly configService: ConfigService,
    private readonly jwtService: JwtService,
  ) {
    super(options, storageService, reflector);
  }

  override async canActivate(context: ExecutionContext): Promise<boolean> {
    if (!(this.storageService as BatchStorage).incrementMany) {
      return super.canActivate(context);
    }

    const batch: ThrottlerRequest[] = [];
    this.batches.set(context, batch);
    try {
      const allowed = await super.canActivate(context);
      if (allowed) await this.countBatch(context, batch);
      return allowed;
    } finally {
      this.batches.delete(context);
    }
  }

  protected override async handleRequest(
    requestProps: ThrottlerRequest,
  ): Promise<boolean> {
    const batch = this.batches.get(requestProps.context);
    if (!batch) return super.handleRequest(requestProps);

    batch.push(requestProps);
    return true;
  }

  /** Same steps as `ThrottlerGuard.handleRequest`, over all tiers at once. */
  private async countBatch(
    context: ExecutionContext,
    batch: ThrottlerRequest[],
  ): Promise<void> {
    const { req, res } = this.getRequestResponse(context);
    const trackers = new Map<ThrottlerGetTrackerFunction, string>();
    const hits: Array<
      ThrottlerRequest & { tracker: string; key: string; name: string }
    > = [];

    for (const props of batch) {
      if (this.isIgnoredUserAgent(props, req)) continue;

      let tracker = trackers.get(props.getTracker);
      if (tracker === undefined) {
        tracker = await props.getTracker(req, context);
        trackers.set(props.getTracker, tracker);
      }
      const name = props.throttler.name as string;
      const key = props.generateKey(context, tracker, name);
      hits.push({ ...props, tracker, key, name });
    }
    if (hits.length === 0) return;

    const records = await (
      this.storageService as unknown as RedisThrottlerStorage
    ).incrementMany(
      hits.map(({ key, ttl, limit, blockDuration, name }) => ({
        key,
        ttl,
        limit,
        blockDuration,
        throttlerName: name,
      })),
    );

    for (const [index, record] of records.entries()) {
      const { throttler, limit, ttl, key, tracker, name } = hits[index];
      const suffix = name === 'default' ? '' : `-${name}`;
      const setHeaders =
        throttler.setHeaders ?? this.commonOptions.setHeaders ?? true;

      if (record.isBlocked) {
        if (setHeaders) {
          this.setResponseHeader(
            res,
            `Retry-After${suffix}`,
            record.timeToBlockExpire,
          );
        }
        await this.throwThrottlingException(context, {
          limit,
          ttl,
          key,
          tracker,
          ...record,
        });
      }

      if (setHeaders) {
        this.setResponseHeader(
          res,
          `${this.headerPrefix}-Limit${suffix}`,
          limit,
        );
        this.setResponseHeader(
          res,
          `${this.headerPrefix}-Remaining${suffix}`,
          Math.max(0, limit - record.totalHits),
        );
        this.setResponseHeader(
          res,
          `${this.headerPrefix}-Reset${suffix}`,
          record.timeToExpire,
        );
      }
    }
  }

  private isIgnoredUserAgent(
    { throttler }: ThrottlerRequest,
    req: Record<string, any>,
  ): boolean {
    const patterns =
      throttler.ignoreUserAgents ?? this.commonOptions.ignoreUserAgents;
    return (
      Array.isArray(patterns) &&
      patterns.some((pattern) => {
        pattern.lastIndex = 0;
        return pattern.test(req.headers['user-agent']);
      })
    );
  }

  protected override async getTracker(
    req: Record<string, any>,
  ): Promise<string> {
    const userId = this.extractUserId(req?.user);
    if (userId) {
      return `user:${userId}`;
    }

    const authorization = this.extractAuthorizationHeader(req);
    const token = this.extractBearerToken(authorization);

    if (token) {
      const userIdFromToken = await this.extractSubFromVerifiedToken(token);
      if (userIdFromToken) {
        return `user:${userIdFromToken}`;
      }
    }

    const ip = this.extractIp(req);

    return `ip:${ip}`;
  }

  private async extractSubFromVerifiedToken(
    token: string,
  ): Promise<string | undefined> {
    const secret = this.configService.get<string>('BETTER_AUTH_SECRET')?.trim();

    if (!secret) {
      return undefined;
    }

    try {
      const payload = await this.jwtService.verifyAsync(token, {
        secret,
        algorithms: ['HS256'],
        issuer: ACCESS_JWT_ISSUER,
        // Access and device tokens: a device is throttled as the dependent
        // (`user:{dependentId}`), never as the IP it happens to share.
        audience: ACCEPTED_BEARER_AUDIENCES,
      });

      if (
        payload &&
        typeof payload === 'object' &&
        typeof payload.sub === 'string' &&
        payload.sub.trim().length > 0
      ) {
        return payload.sub;
      }
    } catch {
      return undefined;
    }

    return undefined;
  }

  private extractUserId(user?: Record<string, unknown>): string | undefined {
    if (!user) {
      return undefined;
    }

    // A guardian acting for a dependent is throttled as the GUARDIAN: `sub` is
    // the substituted dependent there, `actor_sub` is the real caller.
    const userId = user.actor_sub ?? user.sub ?? user.user_id;

    if (typeof userId === 'string' && userId.trim().length > 0) {
      return userId;
    }

    return undefined;
  }

  private extractAuthorizationHeader(
    req: Record<string, any>,
  ): string | undefined {
    const headers = req?.headers;
    if (!headers || typeof headers !== 'object') {
      return undefined;
    }

    const authorization = headers.authorization;

    if (Array.isArray(authorization)) {
      return authorization[0];
    }

    if (typeof authorization === 'string') {
      return authorization;
    }

    return undefined;
  }

  private extractBearerToken(authorization?: string): string | undefined {
    if (!authorization) {
      return undefined;
    }

    const bearerMatch = authorization.match(/^Bearer\s+(.+)$/i);
    if (!bearerMatch) {
      return undefined;
    }

    return bearerMatch[1]?.trim();
  }

  private extractIp(req: Record<string, any>): string {
    return resolveClientIp(req);
  }
}
