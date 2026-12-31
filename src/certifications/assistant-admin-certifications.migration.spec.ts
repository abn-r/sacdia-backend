import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * assistant-admin reviews and certifies certifications like admin (decision
 * 2026-12-07). The seed keeps the grant and the migration applies it to
 * existing databases, idempotently.
 */

const PRISMA_DIR = join(__dirname, '../../prisma');
const MIGRATION_NAME = '20261207120000_assistant_admin_certifications';

const migration = readFileSync(
  join(PRISMA_DIR, 'migrations', MIGRATION_NAME, 'migration.sql'),
  'utf8',
);
const ddl = migration
  .split('\n')
  .filter((line) => !line.trim().startsWith('--'))
  .join('\n');
const seed = readFileSync(
  join(PRISMA_DIR, 'seeds', 'role-permissions.seed.sql'),
  'utf8',
);

describe(`assistant-admin certifications (${MIGRATION_NAME})`, () => {
  it('grants review and certify to the global assistant-admin only, idempotently', () => {
    expect(ddl).toContain("r.role_name = 'assistant-admin'");
    expect(ddl).toContain("r.role_category = 'GLOBAL'");
    expect(ddl).toContain(
      "p.permission_name IN ('certifications:review', 'certifications:certify')",
    );
    expect(ddl).toContain('ON CONFLICT (role_id, permission_id)');
    expect(ddl).not.toContain('DELETE');
  });

  it('keeps assistant-admin in both the cleanup and the grant of the seed', () => {
    const roleList =
      "r.role_name IN ('director-lf', 'assistant-lf', 'admin', 'assistant-admin', 'super-admin')";
    const start = seed.indexOf('-- Certification review/certify follow');
    const block = seed.slice(start, seed.indexOf('-- BEGIN family', start));
    expect(block.split(roleList).length - 1).toBe(2);
  });
});
