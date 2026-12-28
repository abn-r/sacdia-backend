/**
 * In-process memory for data that almost never changes: territory, clubs and
 * sections, ecclesiastical years and settings.
 *
 * - It only works with the client that `PrismaService` registers when it is
 *   built. A transaction client (or a stub in a spec) always reads live, so a write never validates
 *   against a remembered value and a transaction sees its own changes.
 * - Whoever writes one of these tables calls `forgetReferenceData` AFTER the
 *   commit. `reference-writers.inventory.spec.ts` fails when a new writer is
 *   not registered there.
 * - Each API instance has its own memory: the instance that writes sees the
 *   change at once, any other one (and changes made straight in the database)
 *   within the TTL. That is why clubs and settings, which decide access, last
 *   less than territory.
 * - Missing rows and failed loads are not remembered.
 *
 * Values are shared between requests and frozen: copy before changing them.
 */
const TTL_MS = {
  /** Divisions, unions, local fields, districts, churches and countries. */
  territory: 5 * 60_000,
  /** Clubs, sections, club types and anything that mixes them with territory. */
  clubs: 60_000,
  years: 5 * 60_000,
  /** `system_config` and the insurance cycles. */
  settings: 60_000,
} as const;

export type ReferenceGroup = keyof typeof TTL_MS;

/** A club's hierarchy carries territory names, so territory drags clubs along. */
const ALSO_FORGETS: Partial<Record<ReferenceGroup, ReferenceGroup[]>> = {
  territory: ['clubs'],
};

export const MAX_ENTRIES_PER_GROUP = 5_000;

interface Entry {
  expiresAt: number;
  value: Promise<unknown>;
}

type Memory = Record<ReferenceGroup, Map<string, Entry>>;

const memories = new WeakMap<object, Memory>();

const emptyMemory = (): Memory => ({
  territory: new Map(),
  clubs: new Map(),
  years: new Map(),
  settings: new Map(),
});

/**
 * Called by the `PrismaService` constructor. Explicit because `instanceof`
 * cannot tell the clients apart: Prisma returns a proxy that is not an
 * instance of the subclass.
 */
export function enableReferenceMemory(client: object): void {
  memories.set(client, emptyMemory());
}

/**
 * Returns the remembered value or loads it once: concurrent callers share the
 * same load. `key` must identify the query AND its columns.
 */
export function rememberReference<T>(
  prisma: object,
  group: ReferenceGroup,
  key: string,
  load: () => Promise<T>,
): Promise<T> {
  const memory = memories.get(prisma);
  if (!memory) return load();

  // Captured before the load: forgetting replaces the map, so a load that was
  // already running stores its (possibly old) value where nobody reads it.
  const entries = memory[group];
  const now = Date.now();
  const existing = entries.get(key);
  if (existing && existing.expiresAt > now) {
    return existing.value as Promise<T>;
  }

  const value = load().then(freeze);
  const entry: Entry = { expiresAt: now + TTL_MS[group], value };
  entries.delete(key);
  if (entries.size >= MAX_ENTRIES_PER_GROUP) {
    entries.delete(entries.keys().next().value as string);
  }
  entries.set(key, entry);

  const drop = () => {
    if (entries.get(key) === entry) entries.delete(key);
  };
  value.then((loaded) => {
    if (loaded === null || loaded === undefined) drop();
  }, drop);

  return value;
}

/** Call after the write commits. */
export function forgetReferenceData(
  prisma: object,
  group: ReferenceGroup,
): void {
  const memory = memories.get(prisma);
  if (!memory) return;
  for (const name of [group, ...(ALSO_FORGETS[group] ?? [])]) {
    memory[name] = new Map();
  }
}

function freeze<T>(value: T): T {
  if (
    value !== null &&
    typeof value === 'object' &&
    !(value instanceof Date) &&
    !Object.isFrozen(value)
  ) {
    Object.freeze(value);
    Object.values(value).forEach(freeze);
  }
  return value;
}
