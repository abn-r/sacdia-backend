import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Local camporees belong to the local field (decision 2026-12-03): club staff
 * read them and register their club, but never create, edit or deactivate
 * them. The territory check admits club staff on any camporee of their field,
 * so the permission is the only thing that keeps the writes out.
 */

const PRISMA_DIR = join(__dirname, '../../prisma');
const MIGRATION_NAME = '20261203120000_club_roles_drop_camporee_writes';

const WRITE_KEYS = [
  'camporees:create',
  'camporees:update',
  'camporees:delete',
] as const;

const CLUB_STAFF = [
  'secretary',
  'treasurer',
  'secretary-treasurer',
  'deputy-director',
  'director',
] as const;

const migration = readFileSync(
  join(PRISMA_DIR, 'migrations', MIGRATION_NAME, 'migration.sql'),
  'utf8',
);
const ddl = migration
  .split('\n')
  .filter((line) => !line.trim().startsWith('--'))
  .join('\n');

const roleSeed = readFileSync(
  join(PRISMA_DIR, 'seeds', 'role-permissions.seed.sql'),
  'utf8',
);

/** The INSERT block that lists the grants of one role, up to the next role. */
function seedBlock(roleName: string): string {
  const marker = `WHERE r.role_name = '${roleName}'`;
  const start = roleSeed.indexOf(marker);
  if (start < 0) {
    throw new Error(`role ${roleName} not found in the seed`);
  }
  const next = roleSeed.indexOf('WHERE r.role_name = ', start + marker.length);
  return roleSeed.slice(start, next < 0 ? undefined : next);
}

describe(`club roles drop camporee writes migration (${MIGRATION_NAME})`, () => {
  it('deletes only CLUB role grants of the three write keys', () => {
    expect(ddl).toContain('DELETE FROM role_permissions');
    expect(ddl).toContain("r.role_category = 'CLUB'");

    const literals = [...ddl.matchAll(/'([a-z_]+:[a-z_]+)'/g)].map(
      (match) => match[1],
    );
    expect(new Set(literals)).toEqual(new Set(WRITE_KEYS));
    expect(ddl).not.toContain('camporees:read');
    expect(ddl).not.toContain('camporees:register');
  });

  it('is a plain idempotent script: no transaction control or DDL', () => {
    expect(ddl).not.toMatch(/\bBEGIN\b|\bCOMMIT\b|\bROLLBACK\b/i);
    expect(ddl).not.toMatch(/TRUNCATE|DROP |ALTER |CREATE |INSERT /i);
    expect(ddl).not.toMatch(/LIKE|ILIKE/);
  });
});

describe('seed camporee grants', () => {
  it.each(CLUB_STAFF)(
    '%s reads camporees but never writes them',
    (roleName) => {
      const block = seedBlock(roleName);

      expect(block).toContain("'camporees:read'");
      for (const key of WRITE_KEYS) {
        expect({ roleName, key, granted: block.includes(`'${key}'`) }).toEqual({
          roleName,
          key,
          granted: false,
        });
      }
    },
  );

  it('keeps create, update and delete on the local field (assistant-lf)', () => {
    const block = seedBlock('assistant-lf');

    for (const key of WRITE_KEYS) {
      expect(block).toContain(`'${key}'`);
    }
  });
});
