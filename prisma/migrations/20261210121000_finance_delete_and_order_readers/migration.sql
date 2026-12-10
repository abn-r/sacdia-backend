-- Permission grants decided on 2026-12-10 (finance phase 2).
--
-- 1. admin and assistant-admin delete finance movements. admin already gets
--    finances:delete from the "Admin deletes held by territorial roles" block
--    (20261030140000); it is re-affirmed here and added to assistant-admin.
--    In a closed month FinancePeriodService still requires a 5-500 char note.
-- 2. Union and division leadership read the field payment orders of their
--    territory without reviewing them (no field-payment-orders:review).
--
-- Idempotent: ON CONFLICT DO NOTHING.

INSERT INTO role_permissions (role_permission_id, role_id, permission_id)
SELECT gen_random_uuid(), r.role_id, p.permission_id
FROM roles r
CROSS JOIN permissions p
WHERE r.role_name IN ('admin', 'assistant-admin')
  AND r.role_category = 'GLOBAL'
  AND r.active = true
  AND p.active = true
  AND p.permission_name = 'finances:delete'
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO role_permissions (role_permission_id, role_id, permission_id)
SELECT gen_random_uuid(), r.role_id, p.permission_id
FROM roles r
CROSS JOIN permissions p
WHERE r.role_name IN ('director-union', 'assistant-union', 'director-dia', 'assistant-dia')
  AND r.role_category = 'GLOBAL'
  AND r.active = true
  AND p.active = true
  AND p.permission_name = 'field-payment-orders:read'
ON CONFLICT (role_id, permission_id) DO NOTHING;
