import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * The pastor has no club scope, and every monthly report mutation requires
 * one, so reports:submit and reports:write were dead grants (403 on every
 * route). The pastor keeps reading and downloading reports.
 */

const PRISMA_DIR = join(__dirname, '../../prisma');
const MIGRATION_NAME = '20261203130000_pastor_drop_monthly_report_writes';
const DEAD_KEYS = ['reports:submit', 'reports:write'] as const;

const ddl = readFileSync(
  join(PRISMA_DIR, 'migrations', MIGRATION_NAME, 'migration.sql'),
  'utf8',
)
  .split('\n')
  .filter((line) => !line.trim().startsWith('--'))
  .join('\n');

const roleSeed = readFileSync(
  join(PRISMA_DIR, 'seeds', 'role-permissions.seed.sql'),
  'utf8',
);

function pastorGrantBlock(): string {
  const start = roleSeed.indexOf("WHERE r.role_name = 'pastor'");
  const end = roleSeed.indexOf('ON CONFLICT', start);
  return roleSeed.slice(start, end);
}

describe(`pastor drop monthly report writes migration (${MIGRATION_NAME})`, () => {
  it('deletes only the GLOBAL pastor grants of the two dead keys', () => {
    expect(ddl).toContain('DELETE FROM role_permissions');
    expect(ddl).toContain("r.role_name = 'pastor'");
    expect(ddl).toContain("r.role_category = 'GLOBAL'");

    const literals = [...ddl.matchAll(/'([a-z_]+:[a-z_]+)'/g)].map(
      (match) => match[1],
    );
    expect(new Set(literals)).toEqual(new Set(DEAD_KEYS));
  });

  it('is a plain idempotent script: no transaction control or DDL', () => {
    expect(ddl).not.toMatch(/\bBEGIN\b|\bCOMMIT\b|\bROLLBACK\b/i);
    expect(ddl).not.toMatch(/TRUNCATE|DROP |ALTER |CREATE |INSERT /i);
  });
});

describe('seed pastor report grants', () => {
  it('reads and downloads reports but never submits or regenerates them', () => {
    const block = pastorGrantBlock();

    expect(block).toContain("'reports:read'");
    expect(block).toContain("'reports:download'");
    for (const key of DEAD_KEYS) {
      expect({ key, granted: block.includes(`'${key}'`) }).toEqual({
        key,
        granted: false,
      });
    }
  });
});
