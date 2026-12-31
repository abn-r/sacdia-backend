import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Certifications follow-up is read-only for union, division and assistant-admin
 * (decisions D3 and D4, 2026-12-15): `user_certifications:manage` is removed
 * from them; `read` stays. The seed repeats the cleanup so a re-seed does not
 * return the grant.
 */

const PRISMA_DIR = join(__dirname, '../../prisma');
const MIGRATION_NAME = '20261215100000_certifications_manage_read_only_roles';
const ROLES = [
  'director-union',
  'assistant-union',
  'director-dia',
  'assistant-dia',
  'assistant-admin',
];

const stripComments = (sql: string) =>
  sql
    .split('\n')
    .filter((line) => !line.trim().startsWith('--'))
    .join('\n');
const migration = stripComments(
  readFileSync(
    join(PRISMA_DIR, 'migrations', MIGRATION_NAME, 'migration.sql'),
    'utf8',
  ),
);
const seed = stripComments(
  readFileSync(join(PRISMA_DIR, 'seeds', 'role-permissions.seed.sql'), 'utf8'),
);

describe.each([
  ['migration', migration],
  ['seed cleanup', seed],
])('manage removal (%s)', (_name, sql) => {
  const start = sql.lastIndexOf(
    'DELETE FROM role_permissions rp\nUSING roles r',
  );
  const statement = sql.slice(start, sql.indexOf(';', start));

  it('deletes only user_certifications:manage from the five GLOBAL roles', () => {
    expect(start).toBeGreaterThan(-1);
    expect(statement).toContain("r.role_category = 'GLOBAL'");
    expect(statement).toContain(
      "p.permission_name = 'user_certifications:manage'",
    );
    for (const role of ROLES) expect(statement).toContain(`'${role}'`);
    expect(statement).not.toContain('user_certifications:read');
    expect(statement).not.toContain("'director-lf'");
    expect(statement).not.toContain("'assistant-lf'");
    expect(statement).not.toContain("'admin'");
    expect(statement).not.toContain("'super-admin'");
  });
});

describe('seed ordering', () => {
  it('runs the cleanup after the wildcard and copy blocks that grant manage', () => {
    const cleanup = seed.lastIndexOf(
      "p.permission_name = 'user_certifications:manage'",
    );
    const assistantAdminBlock = seed.indexOf(
      "WHERE r.role_name = 'assistant-admin'",
    );
    const superAdminBlock = seed.indexOf("WHERE r.role_name = 'super-admin'");
    expect(cleanup).toBeGreaterThan(assistantAdminBlock);
    expect(cleanup).toBeGreaterThan(superAdminBlock);
  });

  it('keeps manage in the assistant-lf set that director-lf copies', () => {
    expect(seed).toContain("'user_certifications:manage'");
  });
});

describe('migration', () => {
  it('only deletes (idempotent) and never touches read', () => {
    expect(migration).not.toMatch(/INSERT|UPDATE|DROP|ALTER/);
    expect(migration).not.toContain('user_certifications:read');
  });
});
