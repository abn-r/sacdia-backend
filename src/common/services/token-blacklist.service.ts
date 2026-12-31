import { createHash } from 'crypto';
import { Injectable, Logger, Inject } from '@nestjs/common';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import type { Cache } from 'cache-manager';
import { withTimeout } from '../utils/with-timeout';

/**
 * Result of a revocation lookup.
 * - `revoked`: the cache says the token / user tokens / session were revoked.
 * - `ok`: the cache was reachable and holds no revocation.
 * - `unavailable`: the cache could not be consulted (error, timeout or the
 *   circuit breaker is open). NOT a statement about the token: callers must
 *   apply their degraded-mode policy instead of treating it as ok or revoked.
 */
export type RevocationCheck =
  | { status: 'ok' }
  | { status: 'unavailable' }
  | { status: 'revoked'; by: 'token' | 'user' | 'session' };

/** After a cache failure, skip the cache entirely for this long. */
export const BLACKLIST_BREAKER_COOLDOWN_MS = 15_000;
/**
 * Upper bound per cache call. The Redis cache store can otherwise take ~5s
 * (connect race) or hang (offline queue) per call, which on the auth hot path
 * would add that latency to every request.
 */
export const BLACKLIST_OP_TIMEOUT_MS = 2_000;

type GuardedRead<T> = { available: true; value: T } | { available: false };

/**
 * Servicio para manejar blacklist de tokens JWT.
 * Almacena tokens revocados hasta que expiren.
 *
 * Reads are protected by a small circuit breaker (same idea as the cooldown in
 * RedisThrottlerStorage): after a cache failure the cache is skipped for
 * BLACKLIST_BREAKER_COOLDOWN_MS, one error is logged per outage and one line
 * on recovery. While the breaker is open a single probe request is let through
 * once the cooldown elapses; concurrent requests keep getting `unavailable`.
 * Writes always try the cache (a revocation must not be dropped just because
 * the breaker is open) and still feed the breaker state.
 */
@Injectable()
export class TokenBlacklistService {
  private readonly logger = new Logger(TokenBlacklistService.name);
  private readonly BLACKLIST_PREFIX = 'token:blacklist:';
  private degraded = false;
  private unavailableUntil = 0;
  private probing = false;

  constructor(@Inject(CACHE_MANAGER) private cacheManager: Cache) {}

  /**
   * Añadir un token a la blacklist.
   * @param token - Token JWT a revocar
   * @param expiresInSeconds - Tiempo hasta que el token expire
   */
  async blacklistToken(token: string, expiresInSeconds: number): Promise<void> {
    const key = this.getBlacklistKey(token);
    await this.guardedWrite(() =>
      this.cacheManager.set(key, 'revoked', expiresInSeconds * 1000),
    );
    this.logger.log(`Token blacklisted, expires in ${expiresInSeconds}s`);
  }

  /**
   * Revocar todos los tokens de un usuario.
   * Útil para logout de todas las sesiones.
   * @param userId - ID del usuario
   * @param expiresInSeconds - TTL del registro
   * @param options.includeCurrentSecond - `iat` has one-second granularity, so
   *   by default a token issued in the same second as the revocation survives
   *   (this lets flows that re-issue a token right away keep it). Set it when
   *   no new token can follow (e.g. account deletion) to revoke those too.
   */
  async blacklistAllUserTokens(
    userId: string,
    expiresInSeconds: number = 86400,
    options: { includeCurrentSecond?: boolean } = {},
  ): Promise<void> {
    const key = this.getUserKey(userId);
    const timestampSeconds =
      Math.floor(Date.now() / 1000) + (options.includeCurrentSecond ? 1 : 0);
    await this.guardedWrite(() =>
      this.cacheManager.set(
        key,
        timestampSeconds.toString(),
        expiresInSeconds * 1000,
      ),
    );
    this.logger.warn(`All tokens blacklisted for user ${userId}`);
  }

  /**
   * Revoke the access JWTs bound to one session (`sid` claim). Called whenever
   * a session row is deleted server-side so its JWT stops working within
   * seconds instead of at expiry. Throws if the cache write fails.
   * @param sessionId - `sid` of the revoked session
   * @param expiresInSeconds - JWT TTL (the longest a token can still live)
   */
  async blacklistSession(
    sessionId: string,
    expiresInSeconds: number = 28800,
  ): Promise<void> {
    await this.guardedWrite(() =>
      this.cacheManager.set(
        this.getSessionKey(sessionId),
        'revoked',
        expiresInSeconds * 1000,
      ),
    );
  }

  /**
   * Whether a JWT was revoked: the token itself, every token of the user issued
   * before a user-wide revoke, or the session behind its `sid`. All keys that
   * apply are read in one round trip; the answer names the first match in that
   * order.
   */
  async checkRevocation(input: {
    token?: string | null;
    userId?: string | null;
    issuedAt?: number | null;
    sessionId?: string | null;
  }): Promise<RevocationCheck> {
    const { token, userId, issuedAt, sessionId } = input;
    const tokenKey = token ? this.getBlacklistKey(token) : null;
    const userKey = userId && issuedAt ? this.getUserKey(userId) : null;
    const sessionKey = sessionId ? this.getSessionKey(sessionId) : null;
    const keys = [tokenKey, userKey, sessionKey].filter(
      (key): key is string => key !== null,
    );
    if (keys.length === 0) return { status: 'ok' };

    const read = await this.guardedRead(() => this.readMany(keys));
    if (!read.available) return { status: 'unavailable' };

    const valueOf = (key: string | null) =>
      key === null ? undefined : read.value[keys.indexOf(key)];

    if (valueOf(tokenKey) === 'revoked') {
      return { status: 'revoked', by: 'token' };
    }
    if (userKey && this.issuedBefore(issuedAt as number, valueOf(userKey))) {
      return { status: 'revoked', by: 'user' };
    }
    if (valueOf(sessionKey) === 'revoked') {
      return { status: 'revoked', by: 'session' };
    }
    return { status: 'ok' };
  }

  // `cache.get` / `cache.mget` swallow store errors (quota exhausted, NOPERM)
  // and answer `undefined`, which reads as "not revoked". The Keyv store throws.
  private readMany(keys: string[]): Promise<unknown[]> {
    const store = this.cacheManager.stores?.[0];
    return store ? store.getMany(keys) : this.cacheManager.mget(keys);
  }

  private issuedBefore(tokenIssuedAt: number, blacklistTime: unknown): boolean {
    if (!blacklistTime) return false;

    const parsed = parseInt(blacklistTime as string, 10);
    if (Number.isNaN(parsed)) return false;

    // Si el token fue emitido antes del bloqueo, está revocado
    return tokenIssuedAt < this.normalizeEpochSeconds(parsed);
  }

  private async guardedRead<T>(
    operation: () => Promise<T>,
  ): Promise<GuardedRead<T>> {
    const now = Date.now();
    let isProbe = false;
    if (this.degraded) {
      // Breaker open: skip the cache during the cooldown, and afterwards let
      // exactly one probe through while the rest keep short-circuiting.
      if (now < this.unavailableUntil || this.probing) {
        return { available: false };
      }
      this.probing = true;
      isProbe = true;
    }

    try {
      const value = await withTimeout(
        operation(),
        BLACKLIST_OP_TIMEOUT_MS,
        `Token blacklist cache call timed out after ${BLACKLIST_OP_TIMEOUT_MS} ms`,
      );
      this.markHealthy();
      return { available: true, value };
    } catch (error) {
      this.markUnavailable(error);
      return { available: false };
    } finally {
      if (isProbe) this.probing = false;
    }
  }

  /** Throws on failure (callers decide what to do) but feeds the breaker. */
  private async guardedWrite(operation: () => Promise<unknown>): Promise<void> {
    try {
      await withTimeout(
        operation(),
        BLACKLIST_OP_TIMEOUT_MS,
        `Token blacklist cache call timed out after ${BLACKLIST_OP_TIMEOUT_MS} ms`,
      );
    } catch (error) {
      this.markUnavailable(error);
      throw error;
    }
    this.markHealthy();
  }

  private markUnavailable(error: unknown): void {
    this.unavailableUntil = Date.now() + BLACKLIST_BREAKER_COOLDOWN_MS;
    if (this.degraded) return;
    this.degraded = true;
    const message = error instanceof Error ? error.message : String(error);
    this.logger.error(
      `Token blacklist cache unavailable (${message}); revocation checks are degraded and the cache is skipped for ${BLACKLIST_BREAKER_COOLDOWN_MS} ms between probes`,
    );
  }

  private markHealthy(): void {
    if (!this.degraded) return;
    this.degraded = false;
    this.unavailableUntil = 0;
    this.logger.log(
      'Token blacklist cache recovered; revocation checks are normal again',
    );
  }

  private getBlacklistKey(token: string): string {
    // Usar hash corto del token para la key
    const hash = this.hashToken(token);
    return `${this.BLACKLIST_PREFIX}${hash}`;
  }

  private getUserKey(userId: string): string {
    return `${this.BLACKLIST_PREFIX}user:${userId}:all`;
  }

  private getSessionKey(sessionId: string): string {
    return `${this.BLACKLIST_PREFIX}sid:${sessionId}`;
  }

  private hashToken(token: string): string {
    // Full 64-character SHA-256 hex digest — truncation increases collision risk
    return createHash('sha256').update(token).digest('hex');
  }

  private normalizeEpochSeconds(timestamp: number): number {
    // Compatibilidad: valores históricos en milisegundos.
    return timestamp > 1_000_000_000_000
      ? Math.floor(timestamp / 1000)
      : timestamp;
  }
}
