/**
 * In-memory Prisma stand-in for the year-end closing specs. It supports the
 * flat filters the closing uses (equality, in, notIn, not, lt, lte, gt, gte,
 * OR, AND, NOT and nested objects for embedded relations), ignores `select`,
 * clones on every read and write, and rolls `$transaction` back on error.
 */
type Row = Record<string, any>;

interface ModelConfig {
  /** Primary key filled when missing on create. */
  id?: string;
  numericId?: boolean;
  /** Unique column sets; a create that repeats one throws P2002. */
  unique?: string[][];
  defaults?: () => Row;
}

const MODEL_CONFIG: Record<string, ModelConfig> = {
  ecclesiastical_years: { id: 'year_id', numericId: true },
  year_end_closures: {
    unique: [['year_id']],
    defaults: () => ({
      status: 'running',
      actor_kind: 'system',
      started_at: new Date(),
      finished_at: null,
      steps: [],
      totals: null,
      next_year_id: null,
      next_year_activated_at: null,
    }),
  },
  monthly_reports: {
    id: 'monthly_report_id',
    unique: [['club_enrollment_id', 'year', 'month']],
    defaults: () => ({ manual_data: null, delivered_via: null }),
  },
  member_of_month_evaluations: {
    id: 'member_of_month_evaluation_id',
    numericId: true,
    unique: [['club_section_id', 'year', 'month']],
  },
  financePeriodClosing: {
    id: 'id',
    numericId: true,
    unique: [['club_id', 'year', 'month']],
  },
  audit_logs: { id: 'audit_log_id', numericId: true, unique: [['event_key']] },
  institutional_certificate_request_events: { id: 'event_id' },
};

function clone<T>(value: T): T {
  return structuredClone(value);
}

function isPlainObject(value: unknown): value is Row {
  return (
    typeof value === 'object' &&
    value !== null &&
    !(value instanceof Date) &&
    !Array.isArray(value)
  );
}

function same(a: unknown, b: unknown): boolean {
  if (a instanceof Date && b instanceof Date)
    return a.getTime() === b.getTime();
  if (a === undefined || a === null) return b === undefined || b === null;
  return a === b;
}

function compare(a: unknown, b: unknown): number {
  const left = a instanceof Date ? a.getTime() : (a as number);
  const right = b instanceof Date ? b.getTime() : (b as number);
  return left < right ? -1 : left > right ? 1 : 0;
}

const OPERATORS = new Set([
  'in',
  'notIn',
  'not',
  'lt',
  'lte',
  'gt',
  'gte',
  'equals',
]);

function matchValue(value: unknown, condition: unknown): boolean {
  if (!isPlainObject(condition)) return same(value, condition);
  const keys = Object.keys(condition);
  if (keys.length > 0 && keys.every((key) => OPERATORS.has(key))) {
    return keys.every((key) => {
      const operand = condition[key];
      switch (key) {
        case 'equals':
          return same(value, operand);
        case 'in':
          return (operand as unknown[]).some((item) => same(value, item));
        case 'notIn':
          return !(operand as unknown[]).some((item) => same(value, item));
        case 'not':
          return isPlainObject(operand)
            ? !matchValue(value, operand)
            : !same(value, operand);
        case 'lt':
          return value != null && compare(value, operand) < 0;
        case 'lte':
          return value != null && compare(value, operand) <= 0;
        case 'gt':
          return value != null && compare(value, operand) > 0;
        case 'gte':
          return value != null && compare(value, operand) >= 0;
        default:
          return false;
      }
    });
  }
  // Embedded relation: match its fields.
  return isPlainObject(value) && matches(value, condition);
}

export function matches(row: Row, where: Row | undefined): boolean {
  if (!where) return true;
  return Object.entries(where).every(([key, condition]) => {
    if (condition === undefined) return true;
    if (key === 'OR') return (condition as Row[]).some((w) => matches(row, w));
    if (key === 'AND') {
      const list = Array.isArray(condition) ? condition : [condition];
      return list.every((w: Row) => matches(row, w));
    }
    if (key === 'NOT') {
      const list = Array.isArray(condition) ? condition : [condition];
      return list.every((w: Row) => !matches(row, w));
    }
    return matchValue(row[key], condition);
  });
}

class FakeModel {
  private nextId = 1;

  constructor(
    private readonly store: Record<string, Row[]>,
    private readonly name: string,
    private readonly config: ModelConfig = {},
  ) {}

  private get rows(): Row[] {
    this.store[this.name] ??= [];
    return this.store[this.name];
  }

  private query(args: Row = {}): Row[] {
    let rows = this.rows.filter((row) => matches(row, args.where));
    const order = Array.isArray(args.orderBy) ? args.orderBy[0] : args.orderBy;
    if (order) {
      const [key, direction] = Object.entries(order)[0] as [string, string];
      rows = [...rows].sort(
        (a, b) => compare(a[key], b[key]) * (direction === 'desc' ? -1 : 1),
      );
    }
    if (typeof args.skip === 'number') rows = rows.slice(args.skip);
    if (typeof args.take === 'number') rows = rows.slice(0, args.take);
    return rows;
  }

  findMany = jest.fn(async (args?: Row) => clone(this.query(args)));
  findFirst = jest.fn(async (args?: Row) => clone(this.query(args)[0] ?? null));
  findUnique = jest.fn(async (args: Row) => clone(this.query(args)[0] ?? null));
  findUniqueOrThrow = jest.fn(async (args: Row) => {
    const row = this.query(args)[0];
    if (!row) throw Object.assign(new Error('Not found'), { code: 'P2025' });
    return clone(row);
  });
  count = jest.fn(async (args?: Row) => this.query(args).length);

  private assertUnique(candidate: Row, ignore?: Row): void {
    for (const columns of this.config.unique ?? []) {
      if (columns.some((column) => candidate[column] == null)) continue;
      const clash = this.rows.find(
        (row) =>
          row !== ignore &&
          columns.every((column) => same(row[column], candidate[column])),
      );
      if (clash) {
        throw Object.assign(new Error(`Unique constraint on ${columns}`), {
          code: 'P2002',
        });
      }
    }
  }

  private build(data: Row): Row {
    const row: Row = { ...(this.config.defaults?.() ?? {}), ...clone(data) };
    if (this.config.id && row[this.config.id] == null) {
      const n = this.nextId++;
      row[this.config.id] = this.config.numericId
        ? 1000 + n
        : `${this.name}-${n}`;
    }
    return row;
  }

  create = jest.fn(async (args: Row) => {
    const row = this.build(args.data);
    this.assertUnique(row);
    this.rows.push(row);
    return clone(row);
  });

  createMany = jest.fn(async (args: Row) => {
    let count = 0;
    for (const data of args.data as Row[]) {
      const row = this.build(data);
      try {
        this.assertUnique(row);
      } catch (err) {
        if (args.skipDuplicates) continue;
        throw err;
      }
      this.rows.push(row);
      count += 1;
    }
    return { count };
  });

  update = jest.fn(async (args: Row) => {
    const row = this.query(args)[0];
    if (!row) throw Object.assign(new Error('Not found'), { code: 'P2025' });
    Object.assign(row, clone(args.data));
    return clone(row);
  });

  updateMany = jest.fn(async (args: Row) => {
    const rows = this.query({ where: args.where });
    for (const row of rows) Object.assign(row, clone(args.data));
    return { count: rows.length };
  });

  /** Test helper: the live rows (not a copy). */
  all(): Row[] {
    return this.rows;
  }
}

export type FakePrisma = Record<string, any> & {
  store: Record<string, Row[]>;
  model(name: string): FakeModel;
};

export function createFakePrisma(seed: Record<string, Row[]> = {}): FakePrisma {
  const store: Record<string, Row[]> = clone(seed);
  const models = new Map<string, FakeModel>();
  const model = (name: string): FakeModel => {
    let found = models.get(name);
    if (!found) {
      found = new FakeModel(store, name, MODEL_CONFIG[name]);
      models.set(name, found);
    }
    return found;
  };
  const target: Row = {
    store,
    model,
    $executeRaw: jest.fn(async () => 0),
    $transaction: jest.fn(async (fn: (tx: unknown) => Promise<unknown>) => {
      const snapshot = clone(store);
      try {
        return await fn(proxy);
      } catch (err) {
        for (const key of Object.keys(store)) delete store[key];
        Object.assign(store, snapshot);
        throw err;
      }
    }),
  };
  const proxy: FakePrisma = new Proxy(target, {
    get(obj, prop: string) {
      if (prop in obj) return obj[prop];
      if (typeof prop !== 'string' || prop === 'then') return undefined;
      return model(prop);
    },
  }) as FakePrisma;
  return proxy;
}
