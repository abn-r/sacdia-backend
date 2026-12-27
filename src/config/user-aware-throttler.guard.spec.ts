import type { ExecutionContext } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { ThrottlerException } from '@nestjs/throttler';
import {
  accessJwtClaims,
  deviceJwtClaims,
} from '../common/constants/jwt-audiences';
import { UserAwareThrottlerGuard } from './user-aware-throttler.guard';

describe('UserAwareThrottlerGuard', () => {
  class TestableUserAwareThrottlerGuard extends UserAwareThrottlerGuard {
    public async getTrackerForTest(req: Record<string, any>): Promise<string> {
      return this.getTracker(req);
    }
  }

  const createConfigService = (secret?: string): ConfigService =>
    ({
      get: jest.fn(() => secret),
    }) as unknown as ConfigService;

  const createJwtService = (secret: string) => new JwtService({ secret });

  const createGuard = (
    secret: string,
    jwtService: JwtService = createJwtService(secret),
  ) =>
    new TestableUserAwareThrottlerGuard(
      {} as any,
      {} as any,
      {} as any,
      createConfigService(secret),
      jwtService,
    );

  const makeRequest = (options: {
    ip?: string;
    authorization?: string;
    user?: Record<string, any>;
  }): Record<string, any> => ({
    ip: options.ip ?? '198.51.100.20',
    headers: options.authorization
      ? { authorization: options.authorization }
      : {},
    socket: { remoteAddress: '198.51.100.21' },
    user: options.user,
  });

  const makeSignedToken = (secret: string, payload: { sub: string }) =>
    new JwtService({ secret }).sign(
      { ...payload, ...accessJwtClaims() },
      {
        algorithm: 'HS256',
        expiresIn: '1h',
      },
    );

  const makeUnsignedToken = (payload: { sub: string }) => {
    const header = Buffer.from(
      JSON.stringify({ alg: 'none', typ: 'JWT' }),
      'utf8',
    ).toString('base64url');
    const body = Buffer.from(JSON.stringify(payload), 'utf8').toString(
      'base64url',
    );

    return `${header}.${body}.`;
  };

  it.each(['user_id', 'sub'])(
    'prefers req.user.%s before bearer token verification',
    async (userField) => {
      const guard = createGuard('valid-secret');
      const request = makeRequest({
        ip: '203.0.113.8',
        authorization: 'Bearer bad-token',
        user: { [userField]: 'from-req-user' } as any,
      });

      await expect(guard.getTrackerForTest(request)).resolves.toBe(
        'user:from-req-user',
      );
    },
  );

  it('keys acting-for traffic on the GUARDIAN (actor_sub), not on the substituted dependent', async () => {
    const guard = createGuard('valid-secret');
    const request = makeRequest({
      user: {
        sub: 'dependent-1',
        user_id: 'dependent-1',
        actor_sub: 'guardian-1',
        kind: 'guardian_acting',
      } as any,
    });

    await expect(guard.getTrackerForTest(request)).resolves.toBe(
      'user:guardian-1',
    );
  });

  it('before auth runs, the signed token sub (the guardian) is the tracker even with X-Acting-For', async () => {
    const secret = 'valid-secret';
    const token = makeSignedToken(secret, { sub: 'guardian-1' });
    const guard = createGuard(secret);
    const request = makeRequest({ authorization: `Bearer ${token}` });
    request.headers['x-acting-for'] = '22222222-2222-4222-8222-222222222222';

    await expect(guard.getTrackerForTest(request)).resolves.toBe(
      'user:guardian-1',
    );
  });

  describe('a linked device (3b)', () => {
    const secret = 'test-secret-min-32-chars-for-hs256';

    it('after auth, throttles as the DEPENDENT (user:{dependentId}), never by IP', async () => {
      const guard = createGuard(secret);
      const req = makeRequest({
        ip: '203.0.113.5',
        user: { kind: 'linked_device', sub: 'child-1', actor_sub: 'child-1' },
      });

      await expect(guard.getTrackerForTest(req)).resolves.toBe('user:child-1');
    });

    it('before auth, a signed device token is keyed by its subject (two children behind one NAT are not throttled together)', async () => {
      const guard = createGuard(secret);
      const token = new JwtService({ secret }).sign(
        { sub: 'child-1', sid: 's', dev: 'd', ...deviceJwtClaims() },
        { algorithm: 'HS256', expiresIn: '1h' },
      );

      await expect(
        guard.getTrackerForTest(
          makeRequest({ ip: '203.0.113.5', authorization: `Bearer ${token}` }),
        ),
      ).resolves.toBe('user:child-1');
    });

    it('a device token with the access audience claimed twice or a QR audience still falls back to the IP', async () => {
      const guard = createGuard(secret);
      const qr = new JwtService({ secret }).sign(
        {
          sub: 'child-1',
          iss: 'https://api.sacdia.app',
          aud: 'sacdia:qr-member',
        },
        { algorithm: 'HS256', expiresIn: '1h' },
      );

      await expect(
        guard.getTrackerForTest(
          makeRequest({ ip: '203.0.113.5', authorization: `Bearer ${qr}` }),
        ),
      ).resolves.toBe('ip:203.0.113.5');
    });
  });

  it('falls back to ip tracker when bearer token lacks access iss/aud', async () => {
    const secret = 'valid-secret';
    const token = new JwtService({ secret }).sign(
      { sub: 'user-123' },
      { algorithm: 'HS256', expiresIn: '1h' },
    );
    const guard = createGuard(secret);

    const request = makeRequest({
      ip: '203.0.113.77',
      authorization: `Bearer ${token}`,
    });

    await expect(guard.getTrackerForTest(request)).resolves.toBe(
      'ip:203.0.113.77',
    );
  });

  it('uses user tracker when request has a valid signed bearer token', async () => {
    const secret = 'valid-secret';
    const token = makeSignedToken(secret, { sub: 'user-123' });
    const guard = createGuard(secret);

    const request = makeRequest({
      authorization: `Bearer ${token}`,
    });

    await expect(guard.getTrackerForTest(request)).resolves.toBe(
      'user:user-123',
    );
  });

  it.each([
    ['malformed bearer token', 'Bearer not-a-valid-jwt'],
    [
      'unsigned bearer token',
      `Bearer ${makeUnsignedToken({ sub: 'attacker' })}`,
    ],
    [
      'signed with wrong secret',
      `Bearer ${makeSignedToken('wrong-secret', { sub: 'attacker' })}`,
    ],
  ])('falls back to ip tracker for %s', async (_label, authorization) => {
    const secret = 'actual-secret';
    const guard = createGuard(secret);
    const request = makeRequest({
      ip: '203.0.113.99',
      authorization,
    });

    await expect(guard.getTrackerForTest(request)).resolves.toBe(
      'ip:203.0.113.99',
    );
  });

  it('uses ip tracker when request is anonymous', async () => {
    const guard = createGuard('valid-secret');
    const request = makeRequest({ ip: '203.0.113.45' });

    await expect(guard.getTrackerForTest(request)).resolves.toBe(
      'ip:203.0.113.45',
    );
  });

  it('keys anonymous requests by req.ip, not raw X-Forwarded-For', async () => {
    const guard = createGuard('valid-secret');
    const request = {
      ip: '203.0.113.45',
      headers: { 'x-forwarded-for': '198.51.100.1, 203.0.113.45' },
      socket: { remoteAddress: '10.0.0.2' },
    };

    await expect(guard.getTrackerForTest(request)).resolves.toBe(
      'ip:203.0.113.45',
    );
  });

  it('falls back to ip tracker when BETTER_AUTH_SECRET is missing', async () => {
    const guard = new TestableUserAwareThrottlerGuard(
      {} as any,
      {} as any,
      {} as any,
      createConfigService(undefined),
      createJwtService('some-secret'),
    );

    const request = makeRequest({
      ip: '203.0.113.101',
      authorization: `Bearer ${makeSignedToken('some-secret', { sub: 'user-123' })}`,
    });

    await expect(guard.getTrackerForTest(request)).resolves.toBe(
      'ip:203.0.113.101',
    );
  });
});

describe('UserAwareThrottlerGuard batched counting', () => {
  const tiers = [
    { name: 'short', ttl: 1000, limit: 3 },
    { name: 'medium', ttl: 10000, limit: 20 },
    { name: 'long', ttl: 60000, limit: 100 },
  ];
  const secret = 'test-secret-min-32-chars-for-hs256';

  class Controller {
    handler(this: void) {}
  }

  type Hit = {
    key: string;
    ttl: number;
    limit: number;
    blockDuration: number;
    throttlerName: string;
  };

  /** Counts in a Map and stops at the first blocked tier, like the Lua script. */
  const batchStorage = () => {
    const counts = new Map<string, number>();
    const count = ({ key, limit }: Hit) => {
      const totalHits = (counts.get(key) ?? 0) + 1;
      counts.set(key, totalHits);
      const isBlocked = totalHits > limit;
      return {
        totalHits,
        timeToExpire: 1,
        isBlocked,
        timeToBlockExpire: isBlocked ? 60 : 0,
      };
    };
    return {
      counts,
      increment: jest.fn(),
      incrementMany: jest.fn(async (hits: Hit[]) => {
        const records: ReturnType<typeof count>[] = [];
        for (const hit of hits) {
          const record = count(hit);
          records.push(record);
          if (record.isBlocked) break;
        }
        return records;
      }),
    };
  };

  const requestContext = (
    headers: Record<string, unknown> = {},
    ip = '203.0.113.1',
  ) => {
    const req = { ip, headers, socket: { remoteAddress: ip } };
    const res = { header: jest.fn() };
    const context = {
      getHandler: () => Controller.prototype.handler,
      getClass: () => Controller,
      switchToHttp: () => ({ getRequest: () => req, getResponse: () => res }),
    } as unknown as ExecutionContext;
    return { context, res };
  };

  const buildGuard = async (
    storage: unknown,
    options: {
      metadata?: Record<string, unknown>;
      throttlers?: Array<Record<string, unknown>>;
    } = {},
  ) => {
    const jwtService = new JwtService({ secret });
    const guard = new UserAwareThrottlerGuard(
      { throttlers: options.throttlers ?? tiers } as any,
      storage as any,
      {
        getAllAndOverride: (key: string) => options.metadata?.[key],
      } as any,
      { get: () => secret } as unknown as ConfigService,
      jwtService,
    );
    await guard.onModuleInit();
    return { guard, jwtService };
  };

  const headerNames = (res: { header: jest.Mock }) =>
    res.header.mock.calls.map(([name]) => name);

  it('counts three tiers in one storage call and verifies the token once', async () => {
    const storage = batchStorage();
    const { guard, jwtService } = await buildGuard(storage);
    const token = jwtService.sign(
      { sub: 'user-1', ...accessJwtClaims() },
      { algorithm: 'HS256', expiresIn: '1h' },
    );
    const verify = jest.spyOn(jwtService, 'verifyAsync');
    const { context, res } = requestContext({
      authorization: `Bearer ${token}`,
    });

    await expect(guard.canActivate(context)).resolves.toBe(true);

    expect(storage.incrementMany).toHaveBeenCalledTimes(1);
    expect(storage.increment).not.toHaveBeenCalled();
    expect(storage.incrementMany.mock.calls[0][0]).toMatchObject([
      { throttlerName: 'short', limit: 3, ttl: 1000, blockDuration: 1000 },
      { throttlerName: 'medium', limit: 20 },
      { throttlerName: 'long', limit: 100 },
    ]);
    expect(verify).toHaveBeenCalledTimes(1);
    expect(res.header.mock.calls).toEqual(
      tiers.flatMap(({ name, limit }) => [
        [`X-RateLimit-Limit-${name}`, limit],
        [`X-RateLimit-Remaining-${name}`, limit - 1],
        [`X-RateLimit-Reset-${name}`, 1],
      ]),
    );
  });

  it('produces the same keys, headers and error as the per-tier guard', async () => {
    const run = async (storage: unknown) => {
      const { guard } = await buildGuard(storage, {
        metadata: { 'THROTTLER:LIMITmedium': 1 },
      });
      await guard.canActivate(requestContext().context);
      const { context, res } = requestContext();
      const error = await guard.canActivate(context).catch((e: unknown) => e);
      return { error, headers: res.header.mock.calls };
    };
    const batched = batchStorage();
    const single = batchStorage();
    const perTier = {
      increment: async (
        key: string,
        ttl: number,
        limit: number,
        blockDuration: number,
        throttlerName: string,
      ) =>
        (
          await single.incrementMany([
            { key, ttl, limit, blockDuration, throttlerName },
          ])
        )[0],
    };

    const actual = await run(batched);
    const expected = await run(perTier);

    expect(actual.error).toBeInstanceOf(ThrottlerException);
    expect(actual).toEqual(expected);
    expect([...batched.counts]).toEqual([...single.counts]);
    expect(actual.headers).toContainEqual(['Retry-After-medium', 60]);
    expect(actual.headers.map(([name]) => name)).not.toContain(
      'X-RateLimit-Limit-long',
    );
    // The long tier only counted the request that got through.
    expect([...batched.counts.values()]).toEqual([2, 2, 1]);
  });

  it('applies per-route limits and tier skips', async () => {
    const storage = batchStorage();
    const { guard } = await buildGuard(storage, {
      metadata: {
        'THROTTLER:SKIPshort': true,
        'THROTTLER:LIMITmedium': 5,
        'THROTTLER:TTLmedium': 3_600_000,
      },
    });

    await guard.canActivate(requestContext().context);

    expect(storage.incrementMany.mock.calls[0][0]).toMatchObject([
      { throttlerName: 'medium', limit: 5, ttl: 3_600_000 },
      { throttlerName: 'long', limit: 100 },
    ]);
  });

  it('skips storage when every tier is skipped or the user agent is ignored', async () => {
    const skipped = batchStorage();
    const ignored = batchStorage();
    const all = await buildGuard(skipped, {
      throttlers: tiers.map((tier) => ({ ...tier, skipIf: () => true })),
    });
    const bots = await buildGuard(ignored, {
      throttlers: tiers.map((tier) => ({
        ...tier,
        ignoreUserAgents: [/probe/],
      })),
    });
    const { context, res } = requestContext({ 'user-agent': 'probe' });

    await expect(all.guard.canActivate(context)).resolves.toBe(true);
    await expect(bots.guard.canActivate(context)).resolves.toBe(true);

    expect(skipped.incrementMany).not.toHaveBeenCalled();
    expect(ignored.incrementMany).not.toHaveBeenCalled();
    expect(headerNames(res)).toEqual([]);
  });

  it('keeps concurrent requests in separate batches', async () => {
    const storage = batchStorage();
    const { guard } = await buildGuard(storage);

    await Promise.all(
      ['203.0.113.1', '203.0.113.2'].map((ip) =>
        guard.canActivate(requestContext({}, ip).context),
      ),
    );

    const batches = storage.incrementMany.mock.calls.map(([hits]) => hits);
    expect(batches.map((hits) => hits.length)).toEqual([3, 3]);
    expect(new Set(batches.flat().map((hit) => hit.key)).size).toBe(6);
  });

  it('propagates a storage failure', async () => {
    const storage = batchStorage();
    storage.incrementMany.mockRejectedValue(new Error('redis down'));
    const { guard } = await buildGuard(storage);

    await expect(guard.canActivate(requestContext().context)).rejects.toThrow(
      'redis down',
    );
  });

  it('counts tier by tier when the storage has no incrementMany', async () => {
    const increment = jest.fn().mockResolvedValue({
      totalHits: 1,
      timeToExpire: 1,
      isBlocked: false,
      timeToBlockExpire: 0,
    });
    const { guard } = await buildGuard({ increment });

    await guard.canActivate(requestContext().context);

    expect(increment).toHaveBeenCalledTimes(3);
  });
});
