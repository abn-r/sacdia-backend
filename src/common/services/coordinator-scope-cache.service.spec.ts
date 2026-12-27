import { Logger } from '@nestjs/common';
import { runWithRequestMemo } from '../context/request-memo';
import {
  CoordinatorScopeCache,
  SCOPE_CACHE_OP_TIMEOUT_MS,
} from './coordinator-scope-cache.service';
import { createFakeCache } from './coordinator-scope-cache.testing';

const EPOCH_KEY = 'coordinator-scope:v1:epoch';
const USER_KEY = 'coordinator-scope:v1:user:u-1';
const DAY = '2026-12-27';

describe('CoordinatorScopeCache', () => {
  let cache: ReturnType<typeof createFakeCache>;
  let scopes: CoordinatorScopeCache;
  let warn: jest.SpyInstance;
  let error: jest.SpyInstance;

  const loader = (...ids: number[]) =>
    jest.fn(async () => ({ club_section_ids: ids }));

  beforeEach(() => {
    cache = createFakeCache();
    scopes = new CoordinatorScopeCache(cache as never);
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('serves a stored scope without loading again', async () => {
    await scopes.getOrLoad('u-1', DAY, loader(1));
    const load = loader(2);

    await expect(scopes.getOrLoad('u-1', DAY, load)).resolves.toEqual({
      club_section_ids: [1],
    });
    expect(load).not.toHaveBeenCalled();
  });

  it('reads both keys with one mget and stores with the expected TTLs', async () => {
    await scopes.getOrLoad('u-1', DAY, loader(1));

    expect(cache.set.mock.calls).toEqual([
      [EPOCH_KEY, expect.any(String), 30 * 24 * 60 * 60_000],
      [
        USER_KEY,
        {
          epoch: cache.read(EPOCH_KEY),
          day: DAY,
          scope: { club_section_ids: [1] },
        },
        5 * 60_000,
      ],
    ]);
    cache.mget.mockClear();
    cache.set.mockClear();

    await scopes.getOrLoad('u-1', DAY, loader(2));

    expect(cache.mget.mock.calls).toEqual([[[EPOCH_KEY, USER_KEY]]]);
    expect(cache.set).not.toHaveBeenCalled();
  });

  it('reads the cache once per request', async () => {
    await runWithRequestMemo(async () => {
      const load = loader(1);
      const [first, second] = await Promise.all([
        scopes.getOrLoad('u-1', DAY, load),
        scopes.getOrLoad('u-1', DAY, load),
      ]);

      expect(second).toBe(first);
      expect(load).toHaveBeenCalledTimes(1);
      expect(cache.mget).toHaveBeenCalledTimes(1);
    });
  });

  it('a new epoch orphans stored entries, also within the same request', async () => {
    await runWithRequestMemo(async () => {
      await scopes.getOrLoad('u-1', DAY, loader(1));
      const before = cache.read(EPOCH_KEY);

      await scopes.invalidateAll();

      expect(cache.read(EPOCH_KEY)).not.toBe(before);
      await expect(scopes.getOrLoad('u-1', DAY, loader(2))).resolves.toEqual({
        club_section_ids: [2],
      });
    });
  });

  it('does not serve an entry from another day', async () => {
    await scopes.getOrLoad('u-1', DAY, loader(1));

    await expect(
      scopes.getOrLoad('u-1', '2026-12-28', loader(2)),
    ).resolves.toEqual({ club_section_ids: [2] });
  });

  it('mints a missing epoch before loading, even if a user entry survived', async () => {
    cache.store.set(
      USER_KEY,
      JSON.stringify({
        epoch: 'gone',
        day: DAY,
        scope: { club_section_ids: [9] },
      }),
    );
    let epochAtLoad: unknown;

    await expect(
      scopes.getOrLoad('u-1', DAY, async () => {
        epochAtLoad = cache.read(EPOCH_KEY);
        return { club_section_ids: [1] };
      }),
    ).resolves.toEqual({ club_section_ids: [1] });

    expect(epochAtLoad).toEqual(expect.any(String));
    expect(cache.read(USER_KEY)).toMatchObject({ epoch: epochAtLoad });
  });

  it('does not serve what was loaded while a mutation committed', async () => {
    await scopes.getOrLoad('u-2', DAY, loader(0));

    await scopes.getOrLoad('u-1', DAY, async () => {
      await scopes.invalidateAll();
      return { club_section_ids: [1] };
    });

    await expect(scopes.getOrLoad('u-1', DAY, loader(2))).resolves.toEqual({
      club_section_ids: [2],
    });
  });

  it('loads from the database and does not store when the read fails', async () => {
    cache.mget.mockRejectedValue(new Error('down'));

    await expect(scopes.getOrLoad('u-1', DAY, loader(1))).resolves.toEqual({
      club_section_ids: [1],
    });
    expect(cache.set).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalled();
  });

  // cache-manager's mget swallows store errors and answers undefined values.
  it('loads from the database when the epoch is unreadable and cannot be written', async () => {
    cache.mget.mockResolvedValue([undefined, undefined]);
    cache.set.mockRejectedValue(new Error('down'));
    const load = loader(1);

    await expect(scopes.getOrLoad('u-1', DAY, load)).resolves.toEqual({
      club_section_ids: [1],
    });
    expect(load).toHaveBeenCalledTimes(1);
    expect(cache.set).toHaveBeenCalledTimes(1);
  });

  it('returns the loaded scope when storing fails', async () => {
    cache.store.set(EPOCH_KEY, JSON.stringify('e-1'));
    cache.set.mockRejectedValue(new Error('down'));

    await expect(scopes.getOrLoad('u-1', DAY, loader(1))).resolves.toEqual({
      club_section_ids: [1],
    });
    expect(warn).toHaveBeenCalled();
  });

  it('logs and swallows an invalidation failure, and still drops the request memo', async () => {
    await runWithRequestMemo(async () => {
      await scopes.getOrLoad('u-1', DAY, loader(1));
      cache.set.mockRejectedValueOnce(new Error('down'));
      cache.mget.mockClear();

      await expect(scopes.invalidateAll()).resolves.toBeUndefined();
      expect(error).toHaveBeenCalled();

      await scopes.getOrLoad('u-1', DAY, loader(2));
      expect(cache.mget).toHaveBeenCalledTimes(1);
    });
  });

  it('propagates a load error once and stores no scope', async () => {
    const load = jest.fn(async () => {
      throw new Error('db down');
    });

    await expect(scopes.getOrLoad('u-1', DAY, load)).rejects.toThrow('db down');
    expect(load).toHaveBeenCalledTimes(1);
    expect(cache.read(USER_KEY)).toBeUndefined();
  });

  it('gives up on a cache that never answers, on reads and invalidations', async () => {
    jest.useFakeTimers();
    try {
      const hanging = {
        mget: jest.fn(() => new Promise(() => undefined)),
        set: jest.fn(() => new Promise(() => undefined)),
      };
      const service = new CoordinatorScopeCache(hanging as never);
      const read = service.getOrLoad('u-1', '2026-12-27', async () => 'db');
      const invalidation = service.invalidateAll();
      await jest.advanceTimersByTimeAsync(SCOPE_CACHE_OP_TIMEOUT_MS);
      await expect(read).resolves.toBe('db');
      await expect(invalidation).resolves.toBeUndefined();
    } finally {
      jest.useRealTimers();
    }
  });
});
