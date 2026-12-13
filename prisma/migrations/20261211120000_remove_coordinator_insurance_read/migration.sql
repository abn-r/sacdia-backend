-- Decision of 2026-12-11 (Seguros V2): zone-coordinator and general-coordinator
-- do not enter Seguros. Nothing in the API or the app relies on insurance:read
-- for these roles: the routes guarded by it use club / club_section /
-- insurance_member policies that never admit a coordinator, and
-- GET /insurance/expiring uses a roles guard, not the permission.
--
-- Idempotent: deleting rows that are already gone is a no-op.

DELETE FROM role_permissions rp
USING roles r, permissions p
WHERE rp.role_id = r.role_id
  AND rp.permission_id = p.permission_id
  AND r.role_name IN ('zone-coordinator', 'general-coordinator')
  AND r.role_category = 'GLOBAL'
  AND p.permission_name = 'insurance:read';
