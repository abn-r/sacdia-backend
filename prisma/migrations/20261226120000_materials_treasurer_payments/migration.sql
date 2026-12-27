-- The section treasurer reads the materials orders of the section and uploads
-- the payment receipt of any of them (product decision of 2026-12-26).
--
-- materiales:create stays out: ordering is for the director, the deputy, the
-- secretary and the secretary-treasurer. Which orders the receipt can go to is
-- decided by the service (own orders, or any order of the section for its
-- treasury), not by the permission.
--
-- Same rows as the treasurer block of "materiales:*" in
-- prisma/seeds/role-permissions.seed.sql.
--
-- Data only. Idempotent (ON CONFLICT DO NOTHING).

INSERT INTO role_permissions (role_permission_id, role_id, permission_id)
SELECT gen_random_uuid(), r.role_id, p.permission_id
FROM roles r
CROSS JOIN permissions p
WHERE r.role_name = 'treasurer'
  AND r.role_category = 'CLUB'
  AND r.active = true
  AND p.active = true
  AND p.permission_name IN (
    'materiales:read',
    'materiales:upload-receipt'
  )
ON CONFLICT (role_id, permission_id) DO NOTHING;
