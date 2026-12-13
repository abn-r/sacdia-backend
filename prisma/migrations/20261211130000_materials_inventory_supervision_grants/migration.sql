-- Materiales V2: union and division supervise, they do not operate
-- (product decisions D1 and D2 of 2026-12-11, Materiales e inventario V2).
--
-- 1. director-union / assistant-union / director-dia / assistant-dia keep
--    materiales:read only. The Local Field (and admin / super-admin) resolves
--    lines, approves, confirms receipts, delivers, manages the catalog and
--    configures collection and delivery. The API also closes this by
--    territory (MATERIALS_SUPERVISE_ONLY): an admin anchored to a union keeps
--    the permissions by wildcard and is stopped by the resolver, not here.
-- 2. The six territorial roles (director-lf, assistant-lf, director-union,
--    assistant-union, director-dia, assistant-dia) only READ club inventory:
--    they lose inventory:create, inventory:update and inventory:delete. The
--    club (app) and Administracion (admin, assistant-admin, super-admin)
--    create and edit. admin keeps inventory:delete.
-- 3. admin: inventory:delete used to come ONLY from the seed block "Admin
--    deletes held by territorial roles" (an EXISTS over territorial grants),
--    which stops granting it once territorial roles lose it. Explicit grant
--    below (no-op today, protects re-seeds). assistant-admin never gets :delete.
--
-- Same rows as the seed blocks in prisma/seeds/role-permissions.seed.sql
-- ("materiales:*", the assistant-lf inventory list and the explicit admin
-- inventory:delete grant).
--
-- Data only. Idempotent: deleting rows that are already gone and inserting
-- rows that already exist (ON CONFLICT DO NOTHING) are no-ops.

DELETE FROM role_permissions rp
USING roles r, permissions p
WHERE rp.role_id = r.role_id
  AND rp.permission_id = p.permission_id
  AND r.role_name IN ('director-union', 'assistant-union', 'director-dia', 'assistant-dia')
  AND r.role_category = 'GLOBAL'
  AND p.permission_name IN (
    'materiales:approve',
    'materiales:validate-receipt',
    'materiales:deliver',
    'materiales:manage-inventory',
    'materiales:configure'
  );

DELETE FROM role_permissions rp
USING roles r, permissions p
WHERE rp.role_id = r.role_id
  AND rp.permission_id = p.permission_id
  AND r.role_name IN (
    'director-lf', 'assistant-lf',
    'director-union', 'assistant-union',
    'director-dia', 'assistant-dia'
  )
  AND r.role_category = 'GLOBAL'
  AND p.permission_name IN ('inventory:create', 'inventory:update', 'inventory:delete');

INSERT INTO role_permissions (role_permission_id, role_id, permission_id)
SELECT gen_random_uuid(), r.role_id, p.permission_id
FROM roles r
CROSS JOIN permissions p
WHERE r.role_name = 'admin'
  AND r.role_category = 'GLOBAL'
  AND r.active = true
  AND p.active = true
  AND p.permission_name = 'inventory:delete'
ON CONFLICT (role_id, permission_id) DO NOTHING;
