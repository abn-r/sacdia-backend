-- assistant-admin reviews counselor «constancias» like admin.
-- The seed already lists assistant-admin next to admin; this applies the same
-- grant to existing databases. The scope (territorial anchor) is enforced by
-- ServiceCredentialReviewScopeService, which now treats assistant-admin like admin.
--
-- Idempotent: ON CONFLICT re-activates the grant.

INSERT INTO role_permissions (
  role_permission_id,
  role_id,
  permission_id,
  active
)
SELECT
  gen_random_uuid(),
  r.role_id,
  p.permission_id,
  true
FROM roles r
CROSS JOIN permissions p
WHERE r.role_name = 'assistant-admin'
  AND r.role_category = 'GLOBAL'
  AND r.active = true
  AND p.active = true
  AND p.permission_name = 'service_credentials:review'
ON CONFLICT (role_id, permission_id) DO UPDATE SET
  active = true,
  modified_at = now();
