import { Logger, OnApplicationShutdown } from '@nestjs/common';
import { ThrottlerStorageService } from '@nestjs/throttler';
import { createClient, type RedisClientType } from 'redis';
import { withTimeout } from '../common/utils/with-timeout';
import {
  DedupedErrorLogger,
  redisErrorHint,
} from '../common/observability/deduped-error-logger';
import type { ThrottlerRedisFallback } from './redis-degraded.config';

export type ThrottlerStorageRecord = {
  totalHits: number;
  timeToExpire: number;
  isBlocked: boolean;
  timeToBlockExpire: number;
};

export type ThrottlerHit = {
  key: string;
  ttl: number;
  limit: number;
  blockDuration: number;
  throttlerName: string;
};

const REDIS_PROTOCOL_VERSION = 2 as const;
const REDIS_KEEP_ALIVE_INITIAL_DELAY_MS = 5_000;
const DEFAULT_FAIL_OPEN_COOLDOWN_MS = 15_000;
/** Per-attempt TCP/TLS connect timeout; without it connect() can hang forever. */
export const THROTTLER_REDIS_CONNECT_TIMEOUT_MS = 5_000;
const RECONNECT_BASE_DELAY_MS = 100;
const RECONNECT_MAX_DELAY_MS = 3_000;
/**
 * Upper bound for waiting on a (re)connect on the request hot path. node-redis
 * retries forever, so an unbounded connect() would hang the request (and keep
 * the outage cooldown from ever starting).
 */
const DEFAULT_CONNECT_WAIT_MS = 2_000;
type NoRedisExtensions = Record<never, never>;
type Redis2Client = RedisClientType<
  NoRedisExtensions,
  NoRedisExtensions,
  NoRedisExtensions,
  2
>;

/**
 * Exponential backoff with jitter, capped. It never returns an Error, so the
 * client keeps retrying in the background and recovers when Redis returns,
 * while the capped delay keeps a dead host from being hammered.
 */
export function throttlerReconnectStrategy(retries: number): number {
  const backoff = Math.min(
    RECONNECT_BASE_DELAY_MS * 2 ** Math.min(retries, 10),
    RECONNECT_MAX_DELAY_MS,
  );
  return backoff + Math.floor(Math.random() * 100);
}

export function createRedisThrottlerClient(redisUrl: string): Redis2Client {
  return createClient({
    url: redisUrl,
    // node-redis v6 defaults to RESP3. Keep RESP2 until response-shape
    // migration is reviewed independently.
    RESP: REDIS_PROTOCOL_VERSION,
    socket: {
      // Preserve the node-redis v5 default instead of v6's 30-second delay.
      keepAliveInitialDelay: REDIS_KEEP_ALIVE_INITIAL_DELAY_MS,
      connectTimeout: THROTTLER_REDIS_CONNECT_TIMEOUT_MS,
      reconnectStrategy: throttlerReconnectStrategy,
    },
    commandOptions: {
      // Preserve the node-redis v5 no-timeout behavior. A bounded command
      // timeout requires a separate production SLO decision.
      timeout: undefined,
    },
  });
}

type RedisThrottlerClient = ReturnType<typeof createRedisThrottlerClient>;

export interface RedisThrottlerStorageOptions {
  /**
   * What to do when Redis errors at runtime (connection refused, timeout,
   * command quota exhausted, ...):
   * - 'closed' (default): rethrow, the request fails; throttling is never
   *   bypassed.
   * - 'memory': count in a per-process in-memory storage (same ttl / limit /
   *   block semantics) for the cooldown window. Limits are enforced per
   *   instance instead of globally, so the effective limit is up to
   *   N_instances x limit while Redis is down.
   * - 'open': let the request through unthrottled. Rate limiting is OFF while
   *   Redis is unavailable.
   * Genuine over-limit answers from Redis (isBlocked) are never affected.
   */
  fallback?: ThrottlerRedisFallback;
  /**
   * @deprecated Legacy THROTTLER_FAIL_OPEN. `true` is equivalent to
   * `fallback: 'open'`; an explicit `fallback` takes precedence.
   */
  failOpen?: boolean;
  /** After a Redis failure, skip Redis entirely for this long. */
  failOpenCooldownMs?: number;
  /** Max time the hot path waits for a (re)connect before counting as an outage. */
  connectWaitMs?: number;
  now?: () => number;
}

/**
 * Redis-backed storage for @nestjs/throttler v6.
 *
 * The default throttler storage is process-local memory, which is not safe for
 * horizontally scaled production APIs. This implementation keeps counters and
 * block markers in Redis so all instances share the same rate-limit state.
 *
 * Failure policy: only errors raised by the Redis client (connect / EVAL) are
 * swallowed, and only when `fallback` is 'memory' or 'open' (default
 * 'closed' rethrows). After one failure a short cooldown short-circuits
 * further calls so a dead Redis neither adds latency to every request nor
 * burns more of a rate-limited quota. Over-limit decisions (isBlocked) are
 * never affected.
 */
export class RedisThrottlerStorage implements OnApplicationShutdown {
  private readonly logger = new Logger(RedisThrottlerStorage.name);
  private readonly client: RedisThrottlerClient;
  private readonly fallback: ThrottlerRedisFallback;
  private readonly memoryStorage?: ThrottlerStorageService;
  private readonly failOpenCooldownMs: number;
  private readonly connectWaitMs: number;
  private readonly now: () => number;
  private degradedUntil = 0;
  private degraded = false;

  constructor(redisUrl: string, options: RedisThrottlerStorageOptions = {}) {
    this.fallback = options.fallback ?? (options.failOpen ? 'open' : 'closed');
    if (this.fallback === 'memory') {
      this.memoryStorage = new ThrottlerStorageService();
    }
    this.failOpenCooldownMs =
      options.failOpenCooldownMs ?? DEFAULT_FAIL_OPEN_COOLDOWN_MS;
    this.connectWaitMs = options.connectWaitMs ?? DEFAULT_CONNECT_WAIT_MS;
    this.now = options.now ?? Date.now;
    this.client = createRedisThrottlerClient(redisUrl);
    // node-redis emits 'error' on every reconnect attempt (~1-2 s apart).
    const clientErrors = new DedupedErrorLogger(this.logger);
    this.client.on('error', (error: Error) => {
      clientErrors.log('Redis throttler error', error, redisErrorHint(error));
    });
  }

  async assertReady(): Promise<void> {
    await this.ensureConnected();
    await this.client.ping();
  }

  async increment(
    key: string,
    ttl: number,
    limit: number,
    blockDuration: number,
    throttlerName: string,
  ): Promise<ThrottlerStorageRecord> {
    const [record] = await this.incrementMany([
      { key, ttl, limit, blockDuration, throttlerName },
    ]);
    return record;
  }

  /**
   * Counts several tiers in one EVAL, in order. It stops after the first
   * blocked entry (the caller rejects the request there, so later tiers must
   * not be counted): the result can be shorter than the input.
   */
  async incrementMany(
    entries: ThrottlerHit[],
  ): Promise<ThrottlerStorageRecord[]> {
    if (entries.length === 0) return [];

    if (this.fallback !== 'closed' && this.now() < this.degradedUntil) {
      return this.degradedIncrementMany(entries);
    }

    let result: number[];
    try {
      await this.ensureConnected(this.connectWaitMs);
      result = (await this.client.eval(INCREMENT_SCRIPT, {
        keys: entries.flatMap(({ key, throttlerName }) => [
          this.buildHitsKey(key, throttlerName),
          this.buildBlockKey(key, throttlerName),
        ]),
        arguments: entries.flatMap(({ ttl, limit, blockDuration }) => [
          String(Math.max(ttl, 1)),
          String(limit),
          String(Math.max(blockDuration, 1)),
        ]),
      })) as number[];
    } catch (error) {
      if (this.fallback === 'closed') throw error;
      this.enterDegraded(error);
      return this.degradedIncrementMany(entries);
    }

    if (this.degraded) {
      this.degraded = false;
      this.logger.log(
        'Redis throttler recovered; rate limiting is active again',
      );
    }

    const records: ThrottlerStorageRecord[] = [];
    for (let i = 0; i < result.length; i += 4) {
      const [totalHits, timeToExpireMs, isBlocked, timeToBlockExpireMs] =
        result.slice(i, i + 4);
      records.push({
        totalHits,
        timeToExpire: this.millisecondsToSeconds(timeToExpireMs),
        isBlocked: isBlocked === 1,
        timeToBlockExpire: this.millisecondsToSeconds(timeToBlockExpireMs),
      });
    }
    return records;
  }

  async onApplicationShutdown(): Promise<void> {
    this.memoryStorage?.onApplicationShutdown();
    if (this.client.isOpen) {
      await this.client.quit();
    }
  }

  private enterDegraded(error: unknown): void {
    this.degradedUntil = this.now() + this.failOpenCooldownMs;
    this.degraded = true;
    const message = error instanceof Error ? error.message : String(error);
    // Logged once per cooldown window at most: requests during the cooldown
    // never reach Redis and never reach this method.
    this.logger.error(
      this.fallback === 'memory'
        ? `Redis throttler unavailable (${message}); falling back to per-process in-memory rate limiting - limits are enforced per instance, not shared, until Redis recovers (retry in ${this.failOpenCooldownMs} ms)`
        : `Redis throttler unavailable (${message}); failing open - rate limiting is DISABLED until Redis recovers (retry in ${this.failOpenCooldownMs} ms)`,
    );
  }

  private async degradedIncrementMany(
    entries: ThrottlerHit[],
  ): Promise<ThrottlerStorageRecord[]> {
    const records: ThrottlerStorageRecord[] = [];
    for (const entry of entries) {
      const record = await this.degradedIncrement(entry);
      records.push(record);
      if (record.isBlocked) break;
    }
    return records;
  }

  private degradedIncrement({
    key,
    ttl,
    limit,
    blockDuration,
    throttlerName,
  }: ThrottlerHit): Promise<ThrottlerStorageRecord> | ThrottlerStorageRecord {
    if (this.memoryStorage) {
      return this.memoryStorage.increment(
        key,
        ttl,
        limit,
        blockDuration,
        throttlerName,
      );
    }
    return this.permissiveRecord(ttl);
  }

  private permissiveRecord(ttl: number): ThrottlerStorageRecord {
    return {
      totalHits: 0,
      timeToExpire: this.millisecondsToSeconds(ttl),
      isBlocked: false,
      timeToBlockExpire: 0,
    };
  }

  private buildHitsKey(key: string, throttlerName: string): string {
    return `throttler:${throttlerName}:${key}:hits`;
  }

  private buildBlockKey(key: string, throttlerName: string): string {
    return `throttler:${throttlerName}:${key}:blocked`;
  }

  private millisecondsToSeconds(value: number): number {
    if (value <= 0) return 0;
    return Math.ceil(value / 1000);
  }

  /**
   * @param waitMs when set, gives up waiting for the connection after that
   * long. The pending connect() is left alone; the next call restarts it.
   * assertReady() passes nothing and is bounded by its caller instead.
   */
  private async ensureConnected(waitMs?: number): Promise<void> {
    if (this.client.isOpen && this.client.isReady) {
      return;
    }

    if (this.client.isOpen) {
      await this.client.disconnect();
    }

    const connecting = Promise.resolve(this.client.connect());
    if (waitMs === undefined) {
      await connecting;
      return;
    }

    // The pending connect() is left alone on timeout; the next call restarts it.
    await withTimeout(
      connecting,
      waitMs,
      `Redis throttler connect timed out after ${waitMs} ms`,
    );
  }
}

// KEYS: (hits, block) per entry. ARGV: (ttl, limit, block duration) per entry.
// Returns 4 numbers per processed entry.
const INCREMENT_SCRIPT = `
local function hit(hits_key, block_key, ttl, limit, block_duration)
  local block_ttl = redis.call('PTTL', block_key)
  if block_ttl > 0 then
    local current_hits = tonumber(redis.call('GET', hits_key) or limit + 1)
    local hit_ttl = redis.call('PTTL', hits_key)
    if hit_ttl < 0 then
      hit_ttl = block_ttl
    end
    return { current_hits, hit_ttl, 1, block_ttl }
  end

  local total_hits = redis.call('INCR', hits_key)
  if total_hits == 1 then
    redis.call('PEXPIRE', hits_key, ttl)
  end

  local hit_ttl = redis.call('PTTL', hits_key)
  if hit_ttl < 0 then
    hit_ttl = ttl
    redis.call('PEXPIRE', hits_key, ttl)
  end

  if total_hits > limit then
    redis.call('SET', block_key, '1', 'PX', block_duration)
    redis.call('PEXPIRE', hits_key, block_duration)
    return { total_hits, block_duration, 1, block_duration }
  end

  return { total_hits, hit_ttl, 0, 0 }
end

local results = {}
for i = 1, #KEYS / 2 do
  local record = hit(
    KEYS[2 * i - 1],
    KEYS[2 * i],
    tonumber(ARGV[3 * i - 2]),
    tonumber(ARGV[3 * i - 1]),
    tonumber(ARGV[3 * i])
  )
  for _, value in ipairs(record) do
    table.insert(results, value)
  end
  if record[3] == 1 then
    break
  end
end
return results
`;
