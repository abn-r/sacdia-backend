import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Manual Member of the month evaluation belongs to the section director and
 * deputy director (decision 2026-12-15). The migration drops mom:evaluate
 * from every other club and territorial role, and the seed keeps the same
 * set so a re-run does not bring the grants back.
 */

const PRISMA_DIR = join(__dirname, '../../prisma');
const MIGRATION_NAME = '20261215120000_mom_evaluate_section_directors_only';

const REVOKED_CLUB = [
  'counselor',
  'secretary',
  'treasurer',
  'secretary-treasurer',
] as const;
const REVOKED_GLOBAL = [
  'assistant-lf',
  'director-lf',
  'director-union',
  'assistant-union',
  'director-dia',
  'assistant-dia',
] as const;
const KEPT = ['director', 'deputy-director'] as const;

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

/** The INSERT block that lists the grants of one role, up to the next role. */
function seedBlock(roleName: string): string {
  const marker = `WHERE r.role_name = '${roleName}'\n`;
  const start = roleSeed.indexOf(marker);
  if (start < 0) throw new Error(`role ${roleName} not found in the seed`);
  const next = roleSeed.indexOf('WHERE r.role_name = ', start + marker.length);
  return roleSeed.slice(start, next < 0 ? undefined : next);
}

describe(`mom:evaluate for section directors only (${MIGRATION_NAME})`, () => {
  it('deletes only mom:evaluate grants', () => {
    expect(ddl).toContain('DELETE FROM role_permissions');
    const keys = [...ddl.matchAll(/'([a-z_]+:[a-z_]+)'/g)].map((m) => m[1]);
    expect(new Set(keys)).toEqual(new Set(['mom:evaluate']));
  });

  it('revokes the club and territorial roles, never the section directors', () => {
    for (const role of [...REVOKED_CLUB, ...REVOKED_GLOBAL]) {
      expect(ddl).toContain(`'${role}'`);
    }
    for (const role of [...KEPT, 'admin', 'assistant-admin', 'super-admin']) {
      expect(ddl).not.toContain(`'${role}'`);
    }
  });

  it('the seed grants mom:evaluate to director and deputy director only', () => {
    for (const role of KEPT) {
      expect(seedBlock(role)).toContain("'mom:evaluate'");
    }
    for (const role of [...REVOKED_CLUB, 'assistant-lf']) {
      expect(seedBlock(role)).not.toContain("'mom:evaluate'");
    }
  });
});
