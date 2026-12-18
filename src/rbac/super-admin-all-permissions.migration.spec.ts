import { readFileSync } from 'fs';
import { join } from 'path';

const migration = readFileSync(
  join(
    __dirname,
    '../../prisma/migrations/20261218100000_super_admin_all_permissions/migration.sql',
  ),
  'utf8',
);

describe('migration 20261218100000_super_admin_all_permissions', () => {
  it('backfills every active permission for super-admin idempotently', () => {
    expect(migration).toContain("WHERE r.role_name = 'super-admin'");
    expect(migration).toContain('AND p.active = true');
    expect(migration).toContain('ON CONFLICT (role_id, permission_id)');
    expect(migration).toContain('DO UPDATE SET active = true');
  });

  it('installs insert and re-activation triggers on permissions', () => {
    expect(migration).toContain('AFTER INSERT ON permissions');
    expect(migration).toContain('AFTER UPDATE OF active ON permissions');
    expect(migration).toContain(
      'EXECUTE FUNCTION grant_permission_to_super_admin()',
    );
  });

  it('never touches audit_logs', () => {
    expect(migration).not.toContain('audit_logs');
  });
});
