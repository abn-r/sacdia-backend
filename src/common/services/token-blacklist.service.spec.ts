import { createHash } from 'crypto';
import { Logger } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { createCache, type CreateCacheOptions } from 'cache-manager';
import { Keyv } from '@keyv/redis';
import {
  BLACKLIST_BREAKER_COOLDOWN_MS,
  BLACKLIST_OP_TIMEOUT_MS,
  TokenBlacklistService,
} from './token-blacklist.service';

describe('TokenBlacklistService', () => {
  let service: TokenBlacklistService;

  // No `stores`: reads go through `mget`, the fallback for partial caches.
  const mockCache = {
    set: jest.fn(),
    mget: jest.fn(),
  };

  const checkToken = async (token: string) =>
    (await service.checkRevocation({ token })).status;
  const checkUserTokens = async (userId: string, issuedAt: number) =>
    (await service.checkRevocation({ userId, issuedAt })).status;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        TokenBlacklistService,
        { provide: CACHE_MANAGER, useValue: mockCache },
      ],
    }).compile();

    service = module.get<TokenBlacklistService>(TokenBlacklistService);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.clearAllMocks();
    mockCache.mget.mockReset();
    mockCache.set.mockReset();
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  it('should store global blacklist timestamps in seconds', async () => {
    await service.blacklistAllUserTokens('user-123');

    expect(mockCache.set).toHaveBeenCalledWith(
      'token:blacklist:user:user-123:all',
      expect.stringMatching(/^\d{10}$/),
      86400 * 1000,
    );
  });

  it('keeps tokens issued in the same second valid by default', async () => {
    jest.useFakeTimers({ now: 1_700_000_000_500 });

    await service.blacklistAllUserTokens('user-123');
    mockCache.mget.mockResolvedValue([mockCache.set.mock.calls[0][1]]);

    await expect(checkUserTokens('user-123', 1699999999)).resolves.toBe(
      'revoked',
    );
    await expect(checkUserTokens('user-123', 1700000000)).resolves.toBe('ok');
  });

  it('revokes tokens issued in the same second when includeCurrentSecond is set', async () => {
    jest.useFakeTimers({ now: 1_700_000_000_500 });

    await service.blacklistAllUserTokens('user-123', 600, {
      includeCurrentSecond: true,
    });
    mockCache.mget.mockResolvedValue([mockCache.set.mock.calls[0][1]]);

    expect(mockCache.set).toHaveBeenCalledWith(
      'token:blacklist:user:user-123:all',
      '1700000001',
      600 * 1000,
    );
    await expect(checkUserTokens('user-123', 1700000000)).resolves.toBe(
      'revoked',
    );
    await expect(checkUserTokens('user-123', 1700000001)).resolves.toBe('ok');
  });

  it('should support legacy millisecond timestamp values', async () => {
    mockCache.mget.mockResolvedValue(['1700000000000']);

    const result = await checkUserTokens('user-123', 1699999999);

    expect(result).toBe('revoked');
  });

  it('should return ok when token was issued after global blacklist', async () => {
    mockCache.mget.mockResolvedValue(['1700000000']);

    const result = await checkUserTokens('user-123', 1700000001);

    expect(result).toBe('ok');
  });

  it('returns ok when there is no user-wide revocation entry', async () => {
    mockCache.mget.mockResolvedValue([undefined]);

    await expect(checkUserTokens('user-123', 1700000000)).resolves.toBe('ok');
  });

  it('reports revoked / ok for individual tokens', async () => {
    mockCache.mget.mockResolvedValueOnce(['revoked']);
    await expect(checkToken('t')).resolves.toBe('revoked');

    mockCache.mget.mockResolvedValueOnce([undefined]);
    await expect(checkToken('t')).resolves.toBe('ok');
  });

  describe('checkRevocation', () => {
    const input = {
      token: 't',
      userId: 'u',
      issuedAt: 1_700_000_000,
      sessionId: 's',
    };
    const tokenKey = `token:blacklist:${createHash('sha256').update('t').digest('hex')}`;

    it('reads every key that applies in a single call', async () => {
      mockCache.mget.mockResolvedValue([undefined, undefined, undefined]);

      await expect(service.checkRevocation(input)).resolves.toEqual({
        status: 'ok',
      });
      expect(mockCache.mget).toHaveBeenCalledTimes(1);
      expect(mockCache.mget).toHaveBeenCalledWith([
        tokenKey,
        'token:blacklist:user:u:all',
        'token:blacklist:sid:s',
      ]);
    });

    it.each([
      [['revoked', '1700000001', 'revoked'], 'token'],
      [[undefined, '1700000001', 'revoked'], 'user'],
      [[undefined, '1699999999', 'revoked'], 'session'],
    ])('applies the precedence token > user > session (%j)', async (v, by) => {
      mockCache.mget.mockResolvedValue(v);

      await expect(service.checkRevocation(input)).resolves.toEqual({
        status: 'revoked',
        by,
      });
    });

    it('matches values to their keys when some keys do not apply', async () => {
      mockCache.mget.mockResolvedValue(['revoked']);

      await expect(
        service.checkRevocation({ userId: 'u', sessionId: 's' }),
      ).resolves.toEqual({ status: 'revoked', by: 'session' });
      expect(mockCache.mget).toHaveBeenCalledWith(['token:blacklist:sid:s']);
    });

    it('ignores an unreadable user timestamp', async () => {
      mockCache.mget.mockResolvedValue(['not-a-number']);

      await expect(checkUserTokens('u', 1)).resolves.toBe('ok');
    });

    it('does not touch the cache when no key applies', async () => {
      await expect(
        service.checkRevocation({ token: null, userId: 'u' }),
      ).resolves.toEqual({ status: 'ok' });
      expect(mockCache.mget).not.toHaveBeenCalled();
    });
  });

  describe('with a real cache-manager', () => {
    const build = (store: Map<string, unknown>) => {
      const keyv = new Keyv({ store, throwOnErrors: true });
      // Same CJS / ESM `Keyv` typing mismatch that cache.config.ts casts away.
      const cache = createCache({
        stores: [keyv] as unknown as CreateCacheOptions['stores'],
      });
      return { cache, service: new TokenBlacklistService(cache) };
    };

    it('reads back what it wrote through the store', async () => {
      const { service: real } = build(new Map());

      await real.blacklistSession('s', 60);

      await expect(real.checkRevocation({ sessionId: 's' })).resolves.toEqual({
        status: 'revoked',
        by: 'session',
      });
    });

    it('answers unavailable, not ok, when the store replies with an error', async () => {
      const store = new Map<string, unknown>();
      const getMany = jest
        .fn()
        .mockRejectedValue(new Error('ERR max requests limit exceeded'));
      Object.assign(store, { getMany });
      const { cache, service: real } = build(store);

      // The reason `cache.mget` is not used.
      await expect(cache.mget(['k'])).resolves.toEqual([undefined]);
      await expect(real.checkRevocation({ sessionId: 's' })).resolves.toEqual({
        status: 'unavailable',
      });
    });
  });

  describe('circuit breaker', () => {
    beforeEach(() => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-10-14T12:00:00Z'));
    });

    it('returns unavailable instead of throwing when the cache read fails', async () => {
      mockCache.mget.mockRejectedValue(new Error('ECONNREFUSED'));

      await expect(checkToken('t')).resolves.toBe('unavailable');
      await expect(checkUserTokens('u', 1)).resolves.toBe('unavailable');
    });

    it('returns unavailable when the cache call hangs past the timeout', async () => {
      mockCache.mget.mockReturnValue(new Promise(() => undefined));

      const pending = checkToken('t');
      await jest.advanceTimersByTimeAsync(BLACKLIST_OP_TIMEOUT_MS);

      await expect(pending).resolves.toBe('unavailable');
    });

    it('skips the cache during the cooldown and logs the outage once', async () => {
      mockCache.mget.mockRejectedValue(new Error('ECONNREFUSED'));

      await checkToken('t');
      jest.advanceTimersByTime(BLACKLIST_BREAKER_COOLDOWN_MS - 1_000);
      await checkToken('t');
      await checkUserTokens('u', 1);

      expect(mockCache.mget).toHaveBeenCalledTimes(1);
      expect(Logger.prototype.error).toHaveBeenCalledTimes(1);
    });

    it('probes again after the cooldown and logs a single recovery line', async () => {
      mockCache.mget.mockRejectedValueOnce(new Error('ECONNREFUSED'));
      await checkToken('t');

      jest.advanceTimersByTime(BLACKLIST_BREAKER_COOLDOWN_MS + 1);
      mockCache.mget.mockResolvedValue([undefined]);

      await expect(checkToken('t')).resolves.toBe('ok');
      await expect(checkToken('t')).resolves.toBe('ok');
      expect(mockCache.mget).toHaveBeenCalledTimes(3);
      expect(Logger.prototype.log).toHaveBeenCalledWith(
        expect.stringContaining('recovered'),
      );
      expect(
        (Logger.prototype.log as jest.Mock).mock.calls.filter(([m]) =>
          String(m).includes('recovered'),
        ),
      ).toHaveLength(1);
    });

    it('keeps the breaker open (one new error log at most) when the probe fails', async () => {
      mockCache.mget.mockRejectedValue(new Error('ECONNREFUSED'));
      await checkToken('t');

      jest.advanceTimersByTime(BLACKLIST_BREAKER_COOLDOWN_MS + 1);
      await expect(checkToken('t')).resolves.toBe('unavailable');
      await expect(checkToken('t')).resolves.toBe('unavailable');

      expect(mockCache.mget).toHaveBeenCalledTimes(2);
      expect(Logger.prototype.error).toHaveBeenCalledTimes(1);
    });

    it('lets only one probe through at a time once the cooldown elapsed', async () => {
      mockCache.mget.mockRejectedValueOnce(new Error('ECONNREFUSED'));
      await checkToken('t');
      jest.advanceTimersByTime(BLACKLIST_BREAKER_COOLDOWN_MS + 1);

      let resolveProbe!: (value: unknown[]) => void;
      mockCache.mget.mockReturnValue(
        new Promise<unknown[]>((resolve) => {
          resolveProbe = resolve;
        }),
      );
      const probe = checkToken('t');
      const concurrent = await checkToken('t');
      resolveProbe([]);

      expect(concurrent).toBe('unavailable');
      await expect(probe).resolves.toBe('ok');
      expect(mockCache.mget).toHaveBeenCalledTimes(2);
    });

    it('still attempts writes while the breaker is open and surfaces their errors', async () => {
      mockCache.mget.mockRejectedValue(new Error('ECONNREFUSED'));
      await checkToken('t');
      mockCache.set.mockRejectedValue(new Error('ECONNREFUSED'));

      await expect(service.blacklistAllUserTokens('u')).rejects.toThrow(
        'ECONNREFUSED',
      );
      expect(mockCache.set).toHaveBeenCalledTimes(1);
    });

    it('a failed write opens the breaker and a successful write closes it', async () => {
      mockCache.set.mockRejectedValueOnce(new Error('ECONNREFUSED'));
      await expect(service.blacklistToken('t', 60)).rejects.toThrow();
      await expect(checkToken('t')).resolves.toBe('unavailable');
      expect(mockCache.mget).not.toHaveBeenCalled();

      mockCache.set.mockResolvedValueOnce(undefined);
      await service.blacklistToken('t', 60);
      mockCache.mget.mockResolvedValue(['revoked']);

      await expect(checkToken('t')).resolves.toBe('revoked');
    });
  });
});
