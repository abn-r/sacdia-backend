import { readFileSync } from 'fs';
import { join } from 'path';

/**
 * Activities panel B2: union and division are read-only on activities. The
 * migration revokes the three activity write permissions from the four
 * union/division roles and nothing else; attendance:manage stays (camporees
 * and QR scanning depend on it).
 */
const MIGRATION = join(
  __dirname,
  '..',
  '..',
  'prisma',
  'migrations',
  '20261210130000_revoke_union_division_activity_writes',
  'migration.sql',
);

const statements = readFileSync(MIGRATION, 'utf8')
  .split('\n')
  .filter((line) => !line.trim().startsWith('--'))
  .join('\n')
  .split(';')
  .map((s) => s.replace(/\s+/g, ' ').trim())
  .filter(Boolean);

describe('migration 20261210130000_revoke_union_division_activity_writes', () => {
  it('is a single DELETE on role_permissions', () => {
    expect(statements).toHaveLength(1);
    expect(statements[0]).toMatch(/^DELETE FROM role_permissions rp USING/);
  });

  it('targets the four union/division GLOBAL roles only', () => {
    expect(statements[0]).toContain(
      "r.role_name IN ('director-union', 'assistant-union', 'director-dia', 'assistant-dia')",
    );
    expect(statements[0]).toContain("r.role_category = 'GLOBAL'");
    expect(statements[0]).not.toMatch(/-lf'|'admin'/);
  });

  it('revokes activities:create|update|delete and keeps attendance', () => {
    expect(statements[0]).toContain(
      "p.permission_name IN ('activities:create', 'activities:update', 'activities:delete')",
    );
    expect(statements[0]).not.toContain('attendance:');
    expect(statements[0]).not.toContain('activities:read');
  });
});
