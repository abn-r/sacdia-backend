import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Units matrix of the club roles (product decision, 2026-12-26). The seed is
 * read as text: a grant that comes back in any block fails here.
 */

const PRISMA_DIR = join(__dirname, '../../prisma');

const withoutComments = (sql: string) =>
  sql
    .split('\n')
    .filter((line) => !line.trim().startsWith('--'))
    .join('\n');

const seed = withoutComments(
  readFileSync(join(PRISMA_DIR, 'seeds/role-permissions.seed.sql'), 'utf8'),
);
const migration = withoutComments(
  readFileSync(
    join(
      PRISMA_DIR,
      'migrations/20261226130000_units_role_matrix/migration.sql',
    ),
    'utf8',
  ),
);

/** Club roles that some INSERT of the seed grants `permission` to. */
function rolesGranted(permission: string, candidates: string[]): string[] {
  const inserts = seed
    .split(';')
    .filter(
      (statement) =>
        statement.includes('INSERT INTO role_permissions') &&
        statement.includes(`'${permission}'`),
    );
  return candidates.filter((role) =>
    inserts.some((statement) => statement.includes(`'${role}'`)),
  );
}

const CLUB_ROLES = [
  'director',
  'deputy-director',
  'secretary',
  'secretary-treasurer',
  'treasurer',
  'counselor',
  'member',
];
const MANAGERS = CLUB_ROLES.slice(0, 4);

describe('units role matrix', () => {
  it.each([
    ['units:read', CLUB_ROLES],
    ['units:create', MANAGERS],
    ['units:update', MANAGERS],
    ['units:delete', ['director']],
  ])('grants %s to %j', (permission, expected) => {
    expect(rolesGranted(permission, CLUB_ROLES)).toEqual(expected);
  });

  it('only removes the grants that left the matrix, never units:read', () => {
    expect(migration).toContain("r.role_category = 'CLUB'");
    expect(migration).not.toContain('units:read');
    expect(migration).not.toMatch(/INSERT |DROP |ALTER |TRUNCATE/i);
  });
});
