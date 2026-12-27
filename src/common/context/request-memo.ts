import { AsyncLocalStorage } from 'node:async_hooks';
import type { NextFunction, Request, Response } from 'express';

/**
 * Per-request memo: the same lookup asked several times while serving ONE HTTP
 * request runs once. It never outlives the request, so it adds no staleness
 * between requests.
 *
 * - Outside a request (crons, BullMQ workers, unit specs) there is no store
 *   and every call loads, exactly as without the memo.
 * - The store closes with the response. Work left running after it
 *   (fire-and-forget) loads again instead of reading an old value.
 * - A rejected load is forgotten, so the next caller retries.
 * - Whoever invalidates the underlying data MUST also call
 *   `forgetInRequest`, or a read after the write in the same request would
 *   still see the previous value.
 *
 * Every caller gets the SAME object: treat memoized values as read-only.
 */
interface RequestMemoStore {
  open: boolean;
  entries: Map<string, Promise<unknown>>;
}

const storage = new AsyncLocalStorage<RequestMemoStore>();

export function runWithRequestMemo<T>(fn: () => T): T {
  return storage.run({ open: true, entries: new Map() }, fn);
}

export function memoizeInRequest<T>(
  key: string,
  load: () => Promise<T>,
): Promise<T> {
  const store = storage.getStore();
  if (!store?.open) return load();

  const existing = store.entries.get(key);
  if (existing) return existing as Promise<T>;

  const pending = load();
  store.entries.set(key, pending);
  pending.catch(() => {
    if (store.entries.get(key) === pending) store.entries.delete(key);
  });
  return pending;
}

/** Drops every memoized entry whose key starts with `keyPrefix`. */
export function forgetInRequest(keyPrefix: string): void {
  const store = storage.getStore();
  if (!store) return;
  for (const key of store.entries.keys()) {
    if (key.startsWith(keyPrefix)) store.entries.delete(key);
  }
}

/** Express middleware: opens the memo for the request, closes it with the response. */
export function requestMemoMiddleware(
  _req: Request,
  res: Response,
  next: NextFunction,
): void {
  runWithRequestMemo(() => {
    const store = storage.getStore();
    res.once('close', () => {
      if (!store) return;
      store.open = false;
      store.entries.clear();
    });
    next();
  });
}
