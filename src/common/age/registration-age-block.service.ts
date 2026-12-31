import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Cache } from 'cache-manager';
import { createHash } from 'node:crypto';

/** How long an under-age attempt keeps the email blocked: 24 h. */
export const REGISTRATION_AGE_BLOCK_TTL_MS = 24 * 60 * 60 * 1000;

const KEY_PREFIX = 'auth:reg-age-block:v1:';

/**
 * "No retry" lock for self-declared age. A person who declared an age below the
 * country's minimum self-login age cannot try again with another birth year for
 * 24 h. Keyed on the hashed, case-folded email (the raw email is never stored).
 *
 * Fails OPEN on cache errors: the age rule itself is still enforced on the
 * submitted date, and registration must not go down with Redis.
 */
@Injectable()
export class RegistrationAgeBlockService {
  private readonly logger = new Logger(RegistrationAgeBlockService.name);

  constructor(@Inject(CACHE_MANAGER) private readonly cache: Cache) {}

  private keyOf(email: string | null | undefined): string | null {
    const normalized = email?.trim().toLowerCase();
    if (!normalized) return null;
    return KEY_PREFIX + createHash('sha256').update(normalized).digest('hex');
  }

  async isBlocked(email: string | null | undefined): Promise<boolean> {
    const key = this.keyOf(email);
    if (!key) return false;
    try {
      return (await this.cache.get(key)) != null;
    } catch (error) {
      this.warn('read', error);
      return false;
    }
  }

  async block(email: string | null | undefined): Promise<void> {
    const key = this.keyOf(email);
    if (!key) return;
    try {
      await this.cache.set(key, 1, REGISTRATION_AGE_BLOCK_TTL_MS);
    } catch (error) {
      this.warn('write', error);
    }
  }

  private warn(op: string, error: unknown): void {
    this.logger.warn(
      `registration age block ${op} failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
