import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Decision 2026-12-10 (finance phase 2): assistant-admin deletes finance
 * movements (admin re-affirmed) and union/division leadership reads payment
 * orders without reviewing them. The SQL is not executed here; the spec pins
 * the statements that matter.
 */

const PRISMA_DIR = join(__dirname, '../../prisma');
const read = (path: string) => readFileSync(join(PRISMA_DIR, path), 'utf8');
const stripComments = (sql: string) => sql.replace(/--[^\n]*/g, '');
const collapse = (sql: string) => stripComments(sql).replace(/\s+/g, ' ');

const SEED = stripComments(read('seeds/role-permissions.seed.sql'));
const MIGRATION = collapse(
  read(
    'migrations/20261210121000_finance_delete_and_order_readers/migration.sql',
  ),
);

const DELETE_ROLES = ['admin', 'assistant-admin'];
const READER_ROLES = [
  'director-union',
  'assistant-union',
  'director-dia',
  'assistant-dia',
];

/** Offset where the seed last wipes every row of a role. */
function lastRoleWipe(role: string): number {
  const wipe = new RegExp(
    `DELETE FROM role_permissions\\s+WHERE role_id = \\(\\s*SELECT role_id FROM roles\\s+WHERE role_name = '${role}'`,
    'g',
  );
  let last = -1;
  for (const match of SEED.matchAll(wipe)) last = match.index ?? last;
  return last;
}

/** INSERT statements after `from` that name both the role and the permission. */
function grantedAfter(role: string, permission: string, from: number) {
  return SEED.slice(from)
    .split(';')
    .some(
      (statement) =>
        statement.includes('INSERT INTO role_permissions') &&
        statement.includes(`'${role}'`) &&
        statement.includes(`'${permission}'`),
    );
}

const statementsOf = (sql: string) =>
  sql
    .split(';')
    .map((s) => s.trim())
    .filter((s) => s.startsWith('INSERT INTO role_permissions'));

/** The new seed block starts at the first INSERT after the last seed wipe. */
const SEED_BLOCK_START = SEED.lastIndexOf(
  "WHERE r.role_name IN ('admin', 'assistant-admin')",
);
const seedBlock = () =>
  statementsOf(
    collapse(
      SEED.slice(
        SEED.lastIndexOf('INSERT INTO role_permissions', SEED_BLOCK_START),
      ),
    ),
  );

describe('finance delete and payment order readers migration', () => {
  it('has idempotent grants', () => {
    const statements = statementsOf(MIGRATION);
    expect(statements).toHaveLength(2);
    for (const statement of statements) {
      expect(statement).toContain(
        'ON CONFLICT (role_id, permission_id) DO NOTHING',
      );
    }
  });

  it('filters each INSERT by the exact roles and permission, and never deletes or updates', () => {
    const [deleteGrant, readGrant] = statementsOf(MIGRATION);
    expect(deleteGrant).toContain(
      "r.role_name IN ('admin', 'assistant-admin')",
    );
    expect(deleteGrant).toContain("p.permission_name = 'finances:delete'");
    expect(readGrant).toContain(
      "r.role_name IN ('director-union', 'assistant-union', 'director-dia', 'assistant-dia')",
    );
    expect(readGrant).toContain(
      "p.permission_name = 'field-payment-orders:read'",
    );
    for (const statement of [deleteGrant, readGrant]) {
      expect(statement).toContain("r.role_category = 'GLOBAL'");
    }
    expect(MIGRATION).not.toMatch(/\bDELETE\b/);
    expect(MIGRATION).not.toMatch(/\bUPDATE\b/);
  });

  it('never grants field-payment-orders:review', () => {
    expect(MIGRATION).not.toContain('field-payment-orders:review');
  });

  it('grants finances:delete to admin and assistant-admin', () => {
    const statement = statementsOf(MIGRATION).find((s) =>
      s.includes("'finances:delete'"),
    );
    expect(statement).toBeDefined();
    for (const role of DELETE_ROLES) expect(statement).toContain(`'${role}'`);
  });

  it('grants field-payment-orders:read to union and division roles', () => {
    const statement = statementsOf(MIGRATION).find((s) =>
      s.includes("'field-payment-orders:read'"),
    );
    expect(statement).toBeDefined();
    for (const role of READER_ROLES) expect(statement).toContain(`'${role}'`);
  });
});

describe('finance delete and payment order readers in the seed', () => {
  it.each(DELETE_ROLES)(
    '%s keeps finances:delete after its last wipe',
    (role) => {
      const wipe = lastRoleWipe(role);
      expect(wipe).toBeGreaterThan(-1);
      expect(grantedAfter(role, 'finances:delete', wipe)).toBe(true);
    },
  );

  it.each(READER_ROLES)(
    '%s keeps field-payment-orders:read after its last wipe',
    (role) => {
      const wipe = lastRoleWipe(role);
      expect(wipe).toBeGreaterThan(-1);
      expect(grantedAfter(role, 'field-payment-orders:read', wipe)).toBe(true);
    },
  );

  it.each(READER_ROLES)('%s gets no field-payment-orders:review', (role) => {
    expect(SEED_BLOCK_START).toBeGreaterThan(-1);
    for (const statement of seedBlock()) {
      expect(statement).not.toContain('field-payment-orders:review');
    }
    expect(role).toBeTruthy();
  });

  it('the seed block and the migration grant the same rows', () => {
    expect(seedBlock()).toEqual(statementsOf(MIGRATION));
  });
});
