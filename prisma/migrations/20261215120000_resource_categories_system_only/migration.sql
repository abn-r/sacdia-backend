-- Resource categories are one global list (decision S3, 2026-12-15).
--
-- 1. The six territorial roles (director-lf, assistant-lf, director-union,
--    assistant-union, director-dia, assistant-dia) keep
--    resource_categories:read only. super-admin, admin and assistant-admin
--    create and edit; super-admin and admin delete.
-- 2. admin: resource_categories:delete used to come ONLY from the seed block
--    "Admin deletes held by territorial roles" (an EXISTS over territorial
--    grants), which stops granting it once territorial roles lose it.
--    Explicit grant below. assistant-admin never gets :delete.
--
-- Same rows as the seed blocks in prisma/seeds/role-permissions.seed.sql
-- ("resource_categories" for territorial roles and the explicit admin
-- resource_categories:delete grant).
--
-- Data only. Idempotent: deleting rows that are already gone and inserting
-- rows that already exist (ON CONFLICT DO NOTHING) are no-ops.

DELETE FROM role_permissions rp
USING roles r, permissions p
WHERE rp.role_id = r.role_id AND rp.permission_id = p.permission_id
  AND r.role_category = 'GLOBAL'
  AND r.role_name IN ('director-lf','assistant-lf','director-union','assistant-union','director-dia','assistant-dia')
  AND p.permission_name IN ('resource_categories:create','resource_categories:update','resource_categories:delete');

INSERT INTO role_permissions (role_permission_id, role_id, permission_id)
SELECT gen_random_uuid(), r.role_id, p.permission_id
FROM roles r CROSS JOIN permissions p
WHERE r.role_name = 'admin' AND r.role_category = 'GLOBAL' AND r.active = true
  AND p.active = true AND p.permission_name = 'resource_categories:delete'
ON CONFLICT (role_id, permission_id) DO NOTHING;
