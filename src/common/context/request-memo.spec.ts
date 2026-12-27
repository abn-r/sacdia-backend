import { EventEmitter } from 'node:events';
import {
  forgetInRequest,
  memoizeInRequest,
  requestMemoMiddleware,
  runWithRequestMemo,
} from './request-memo';

describe('request memo', () => {
  it('loads once per key inside a request, also for concurrent callers', async () => {
    const load = jest.fn(async () => ({ id: 1 }));
    await runWithRequestMemo(async () => {
      const [a, b] = await Promise.all([
        memoizeInRequest('k', load),
        memoizeInRequest('k', load),
      ]);
      expect(a).toBe(b);
      await memoizeInRequest('other', load);
    });
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('always loads outside a request and never shares between requests', async () => {
    const load = jest.fn(async () => 1);
    await memoizeInRequest('k', load);
    await memoizeInRequest('k', load);
    await runWithRequestMemo(() => memoizeInRequest('k', load));
    await runWithRequestMemo(() => memoizeInRequest('k', load));
    expect(load).toHaveBeenCalledTimes(4);
  });

  it('forgets by prefix so a read after a write sees the new value', async () => {
    let value = 'old';
    const load = async () => value;
    await runWithRequestMemo(async () => {
      await memoizeInRequest('auth:1', load);
      await memoizeInRequest('scope:1', load);
      value = 'new';
      forgetInRequest('auth:');
      await expect(memoizeInRequest('auth:1', load)).resolves.toBe('new');
      await expect(memoizeInRequest('scope:1', load)).resolves.toBe('old');
    });
  });

  it('retries after a rejected load', async () => {
    const load = jest
      .fn<Promise<number>, []>()
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce(7);
    await runWithRequestMemo(async () => {
      await expect(memoizeInRequest('k', load)).rejects.toThrow('boom');
      await expect(memoizeInRequest('k', load)).resolves.toBe(7);
    });
  });

  it('stops memoizing once the response is closed', async () => {
    const load = jest.fn(async () => 1);
    const res = new EventEmitter();
    let after: Promise<unknown> = Promise.resolve();
    requestMemoMiddleware({} as never, res as never, () => {
      after = (async () => {
        await memoizeInRequest('k', load);
        res.emit('close');
        await memoizeInRequest('k', load);
        await memoizeInRequest('k', load);
      })();
    });
    await after;
    expect(load).toHaveBeenCalledTimes(3);
  });
});
