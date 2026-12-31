import { Inject, Injectable, Logger } from '@nestjs/common';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import type { Cache } from 'cache-manager';
import { randomUUID } from 'node:crypto';
import { forgetInRequest, memoizeInRequest } from '../context/request-memo';
import { withTimeout } from '../utils/with-timeout';

const EPOCH_KEY = 'coordinator-scope:v1:epoch';
const USER_KEY_PREFIX = 'coordinator-scope:v1:user:';
const MEMO_PREFIX = 'coordinator-scope:';

/** Same window as the authorization context. */
const SCOPE_TTL_MS = 5 * 60_000;
/** The epoch must outlive every entry it versions. */
const EPOCH_TTL_MS = 30 * 24 * 60 * 60_000;
/**
 * With Redis down the client queues commands instead of failing, so an
 * unbounded call would hold the request. Same bound as the token blacklist.
 */
export const SCOPE_CACHE_OP_TIMEOUT_MS = 2_000;

interface ScopeEnvelope<T> {
  epoch: string;
  /** Assignments start and end by date, so an entry is good for one day. */
  day: string;
  scope: T;
}

/**
 * Epoch-versioned cache of coordinator scopes.
 *
 * Every write that can change a scope (assignments, zones, territory, clubs,
 * sections, club types) calls `invalidateAll` after it commits: one global
 * epoch moves and every stored entry stops matching. Cache failures never
 * break a request; they fall back to the database.
 *
 * The returned scope is shared within a request: treat it as read-only.
 */
@Injectable()
export class CoordinatorScopeCache {
  private readonly logger = new Logger(CoordinatorScopeCache.name);

  constructor(@Inject(CACHE_MANAGER) private readonly cache: Cache) {}

  getOrLoad<T>(
    userId: string,
    day: string,
    load: () => Promise<T>,
  ): Promise<T> {
    return memoizeInRequest(`${MEMO_PREFIX}${userId}:${day}`, () =>
      this.readThrough(userId, day, load),
    );
  }

  /** Call after the mutation commits. */
  async invalidateAll(): Promise<void> {
    forgetInRequest(MEMO_PREFIX);
    try {
      await this.writeEpoch();
    } catch (error) {
      // Not thrown: the mutation is already committed. Stored entries then
      // expire on their own within 5 minutes.
      this.logger.error(
        `Coordinator scope invalidation failed: ${this.reason(error)}`,
      );
    }
    // A lookup that started while the epoch was being written may have been
    // memoized with the previous value.
    forgetInRequest(MEMO_PREFIX);
  }

  private async readThrough<T>(
    userId: string,
    day: string,
    load: () => Promise<T>,
  ): Promise<T> {
    const userKey = `${USER_KEY_PREFIX}${userId}`;
    let epoch: string;

    try {
      const [currentEpoch, entry] = await this.bounded(
        this.cache.mget<unknown>([EPOCH_KEY, userKey]),
      );
      if (typeof currentEpoch === 'string') {
        const cached = entry as ScopeEnvelope<T> | null | undefined;
        if (cached && cached.epoch === currentEpoch && cached.day === day) {
          return cached.scope;
        }
        epoch = currentEpoch;
      } else {
        // Written BEFORE the load, so a mutation that commits in between
        // replaces it and orphans what gets stored below. `mget` swallows
        // store errors, so an unreadable epoch also lands here.
        epoch = await this.writeEpoch();
      }
    } catch (error) {
      this.logger.warn(
        `Coordinator scope cache read failed: ${this.reason(error)}`,
      );
      return load();
    }

    const scope = await load();

    try {
      const envelope: ScopeEnvelope<T> = { epoch, day, scope };
      await this.bounded(this.cache.set(userKey, envelope, SCOPE_TTL_MS));
    } catch (error) {
      this.logger.warn(
        `Coordinator scope cache write failed: ${this.reason(error)}`,
      );
    }

    return scope;
  }

  /** A fresh UUID, not a counter: concurrent bumps must never repeat a value. */
  private async writeEpoch(): Promise<string> {
    const epoch = randomUUID();
    await this.bounded(this.cache.set(EPOCH_KEY, epoch, EPOCH_TTL_MS));
    return epoch;
  }

  private bounded<T>(operation: Promise<T>): Promise<T> {
    return withTimeout(
      operation,
      SCOPE_CACHE_OP_TIMEOUT_MS,
      `cache call timed out after ${SCOPE_CACHE_OP_TIMEOUT_MS} ms`,
    );
  }

  private reason(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }
}
