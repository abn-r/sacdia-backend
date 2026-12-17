import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const ROOT = resolve(__dirname, '../..');
const MIGRATION = readFileSync(
  resolve(
    ROOT,
    'prisma/migrations/20261110130000_service_credentials_permissions/migration.sql',
  ),
  'utf8',
);
const ASSISTANT_ADMIN_MIGRATION = readFileSync(
  resolve(
    ROOT,
    'prisma/migrations/20261207130000_assistant_admin_service_credentials/migration.sql',
  ),
  'utf8',
);
const SEED = readFileSync(
  resolve(ROOT, 'prisma/seeds/role-permissions.seed.sql'),
  'utf8',
);
const PERMISSIONS_SEED = readFileSync(
  resolve(ROOT, 'prisma/seeds/permissions.seed.sql'),
  'utf8',
);

const REVIEW_ROLES = [
  'admin',
  'coordinator',
  'director-lf',
  'assistant-lf',
  'general-coordinator',
  'pastor',
  'super-admin',
  'zone-coordinator',
].sort();

/** Role names listed in the INSERT ... WHERE r.role_name IN (...) that grants `permission`. */
function grantedRoles(sql: string, permission: string): string[] {
  const inserts = sql
    .split(';')
    .filter(
      (statement) =>
        /INSERT INTO role_permissions/.test(statement) &&
        statement.includes(`p.permission_name = '${permission}'`),
    );
  expect(inserts).toHaveLength(1);
  const list = /r\.role_name IN \(([^)]*)\)/.exec(inserts[0]);
  return [...(list?.[1] ?? '').matchAll(/'([^']+)'/g)].map((m) => m[1]).sort();
}

describe('service credential permissions', () => {
  it('service_credentials:review: the seed adds assistant-admin on top of the original migration', () => {
    expect(grantedRoles(MIGRATION, 'service_credentials:review')).toEqual(
      REVIEW_ROLES,
    );
    expect(grantedRoles(SEED, 'service_credentials:review')).toEqual(
      [...REVIEW_ROLES, 'assistant-admin'].sort(),
    );
  });

  it('assistant-admin gets service_credentials:review like admin (2026-12-07)', () => {
    expect(ASSISTANT_ADMIN_MIGRATION).toMatch(
      /r\.role_name = 'assistant-admin'/,
    );
    expect(ASSISTANT_ADMIN_MIGRATION).toMatch(
      /p\.permission_name = 'service_credentials:review'/,
    );
    expect(ASSISTANT_ADMIN_MIGRATION).toContain('ON CONFLICT');
  });

  it.each([['role_requirements:manage', ['admin', 'super-admin']]])(
    '%s is granted to the same roles by migration and seed',
    (permission, roles) => {
      expect(grantedRoles(MIGRATION, permission)).toEqual(roles);
      expect(grantedRoles(SEED, permission)).toEqual(roles);
    },
  );

  it('never reaches union, division or club roles', () => {
    const forbidden = [
      'director-union',
      'assistant-union',
      'director-dia',
      'assistant-dia',
      'director',
      'counselor',
      'user',
    ];
    for (const permission of [
      'service_credentials:review',
      'role_requirements:manage',
    ]) {
      for (const sql of [MIGRATION, SEED]) {
        const roles = grantedRoles(sql, permission);
        for (const role of forbidden) {
          expect(roles).not.toContain(role);
        }
      }
    }
    // role_requirements:manage stays admin-only, without assistant-admin.
    expect(grantedRoles(SEED, 'role_requirements:manage')).not.toContain(
      'assistant-admin',
    );
    // The seed wildcards hand these out broadly; the cleanup takes them back.
    expect(SEED).toMatch(
      /p\.permission_name = 'service_credentials:review'\s+AND NOT \(/,
    );
  });

  it('inserts both permission rows in the migration and the permissions seed', () => {
    for (const sql of [MIGRATION, PERMISSIONS_SEED]) {
      expect(sql).toContain("'service_credentials:review'");
      expect(sql).toContain("'role_requirements:manage'");
    }
  });

  it('V2 changes no permission: only the two known migrations grant service_credentials:review', () => {
    const migrations = resolve(ROOT, 'prisma/migrations');
    const granting = readdirSync(migrations)
      .filter((dir) => {
        const file = resolve(migrations, dir, 'migration.sql');
        return (
          existsSync(file) &&
          readFileSync(file, 'utf8').includes("'service_credentials:review'")
        );
      })
      .sort();
    expect(granting).toEqual([
      '20261110130000_service_credentials_permissions',
      '20261207130000_assistant_admin_service_credentials',
    ]);
  });
});
