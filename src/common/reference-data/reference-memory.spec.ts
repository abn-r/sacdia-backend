import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../prisma/prisma.service';
import {
  forgetReferenceData,
  MAX_ENTRIES_PER_GROUP,
  rememberReference,
} from './reference-memory';
import { applicationClientStub } from './reference-memory.testing';

describe('reference memory', () => {
  afterEach(() => jest.useRealTimers());

  it('loads once and shares the load between concurrent callers', async () => {
    const prisma = applicationClientStub();
    const load = jest.fn().mockResolvedValue({ id: 1 });

    const [a, b] = await Promise.all([
      rememberReference(prisma, 'clubs', 'k', load),
      rememberReference(prisma, 'clubs', 'k', load),
    ]);
    await rememberReference(prisma, 'clubs', 'k', load);

    expect(load).toHaveBeenCalledTimes(1);
    expect(a).toBe(b);
  });

  it('reads live with anything that is not the application client', async () => {
    const tx = { $queryRaw: jest.fn() };
    const load = jest.fn().mockResolvedValue({ id: 1 });

    await rememberReference(tx, 'clubs', 'k', load);
    await rememberReference(tx, 'clubs', 'k', load);
    forgetReferenceData(tx, 'clubs');

    expect(load).toHaveBeenCalledTimes(2);
  });

  it('keeps one memory per client and per group', async () => {
    const load = jest.fn().mockResolvedValue(1);
    const prisma = applicationClientStub();

    await rememberReference(prisma, 'clubs', 'k', load);
    await rememberReference(prisma, 'years', 'k', load);
    await rememberReference(applicationClientStub(), 'clubs', 'k', load);

    expect(load).toHaveBeenCalledTimes(3);
  });

  it.each([
    ['clubs', 60_000],
    ['settings', 60_000],
    ['territory', 300_000],
    ['years', 300_000],
  ] as const)('%s expires after %d ms', async (group, ttl) => {
    jest.useFakeTimers();
    const prisma = applicationClientStub();
    const load = jest.fn().mockResolvedValue(1);

    await rememberReference(prisma, group, 'k', load);
    jest.advanceTimersByTime(ttl - 1);
    await rememberReference(prisma, group, 'k', load);
    expect(load).toHaveBeenCalledTimes(1);

    jest.advanceTimersByTime(1);
    await rememberReference(prisma, group, 'k', load);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('forgets a group at once, and clubs together with territory', async () => {
    const prisma = applicationClientStub();
    const load = jest.fn().mockResolvedValue(1);
    const readAll = async () => {
      await rememberReference(prisma, 'territory', 'k', load);
      await rememberReference(prisma, 'clubs', 'k', load);
      await rememberReference(prisma, 'years', 'k', load);
    };
    await readAll();

    load.mockClear();
    forgetReferenceData(prisma, 'clubs');
    await readAll();
    expect(load).toHaveBeenCalledTimes(1);

    load.mockClear();
    forgetReferenceData(prisma, 'territory');
    await readAll();
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('does not keep a load that started before the data was forgotten', async () => {
    const prisma = applicationClientStub();
    let finish!: (value: string) => void;
    const slow = rememberReference(
      prisma,
      'clubs',
      'k',
      () => new Promise<string>((resolve) => (finish = resolve)),
    );
    forgetReferenceData(prisma, 'clubs');
    finish('old');
    await slow;

    await expect(
      rememberReference(prisma, 'clubs', 'k', () => Promise.resolve('new')),
    ).resolves.toBe('new');
  });

  it('remembers neither missing rows nor failures', async () => {
    const prisma = applicationClientStub();
    const load = jest
      .fn()
      .mockRejectedValueOnce(new Error('db down'))
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: 1 });
    const read = () => rememberReference(prisma, 'clubs', 'k', load);

    await expect(read()).rejects.toThrow('db down');
    await expect(read()).resolves.toBeNull();
    await expect(read()).resolves.toEqual({ id: 1 });
  });

  it('freezes what it shares', async () => {
    const value = await rememberReference(
      applicationClientStub(),
      'clubs',
      'k',
      () => Promise.resolve({ club: { id: 1 }, at: new Date(0) }),
    );
    expect(Object.isFrozen(value.club)).toBe(true);
    expect(value.at).toEqual(new Date(0));
  });

  it('drops the oldest entry when a group is full', async () => {
    const prisma = applicationClientStub();
    const load = jest.fn().mockResolvedValue(1);
    for (let i = 0; i <= MAX_ENTRIES_PER_GROUP; i += 1) {
      await rememberReference(prisma, 'clubs', `k${i}`, load);
    }
    load.mockClear();

    await rememberReference(prisma, 'clubs', 'k1', load);
    expect(load).not.toHaveBeenCalled();
    await rememberReference(prisma, 'clubs', 'k0', load);
    expect(load).toHaveBeenCalledTimes(1);
  });

  // Prisma returns a proxy, so only the real constructor proves that the
  // application client is recognised.
  it('works with the client that PrismaService builds', async () => {
    const prisma = new PrismaService(
      new ConfigService({
        DATABASE_URL: 'postgresql://user:pass@127.0.0.1:1/db',
      }),
    );
    const load = jest.fn().mockResolvedValue(1);

    await rememberReference(prisma, 'clubs', 'k', load);
    await rememberReference(prisma, 'clubs', 'k', load);
    expect(load).toHaveBeenCalledTimes(1);

    forgetReferenceData(prisma, 'clubs');
    await rememberReference(prisma, 'clubs', 'k', load);
    expect(load).toHaveBeenCalledTimes(2);
  });
});
