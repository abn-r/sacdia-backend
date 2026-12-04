-- The local field deactivates and reactivates the clubs of its territory.
-- DELETE /clubs/:clubId and POST /clubs/:clubId/reactivate need clubs:delete,
-- which until now only super-admin held (admin and assistant-admin skip every
-- *:delete grant). ClubPolicy keeps director-lf and assistant-lf inside their
-- own local field.
--
-- Union and division roles copy the assistant-lf grants in the seed, so the
-- seed adds clubs:delete in its own block after those copies: they do not
-- inherit it.
--
-- Idempotent: ON CONFLICT DO NOTHING.

INSERT INTO role_permissions (role_permission_id, role_id, permission_id)
SELECT gen_random_uuid(), r.role_id, p.permission_id
FROM roles r
CROSS JOIN permissions p
WHERE r.role_name IN ('director-lf', 'assistant-lf')
  AND r.role_category = 'GLOBAL'
  AND r.active = true
  AND p.active = true
  AND p.permission_name = 'clubs:delete'
ON CONFLICT (role_id, permission_id) DO NOTHING;
