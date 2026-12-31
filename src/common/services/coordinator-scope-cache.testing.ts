/**
 * In-memory stand-in for the two cache-manager calls the coordinator scope
 * cache uses. Values are serialized, as the Redis store does.
 */
export function createFakeCache() {
  const store = new Map<string, string>();
  const read = (key: string): unknown => {
    const raw = store.get(key);
    return raw === undefined ? undefined : (JSON.parse(raw) as unknown);
  };

  return {
    store,
    read,
    mget: jest.fn(async (keys: string[]) => keys.map(read)),
    set: jest.fn(async (key: string, value: unknown, _ttl?: number) => {
      store.set(key, JSON.stringify(value));
      return value;
    }),
  };
}
