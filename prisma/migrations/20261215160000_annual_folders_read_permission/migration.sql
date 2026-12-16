-- Annual evidence folders V1: read-only access for division.
--
-- annual_folders:read opens the review screen and its queue (GET
-- /annual-folders/evaluation/queue) without any write. Every role that holds
-- annual_folders:evaluate gets it, so nobody loses the screen, and division
-- (director-dia / assistant-dia) gets it instead of annual_folders:evaluate:
-- they used to copy the assistant-lf grants, which let them evaluate. They
-- consult only. Coordinators never held either permission.
--
-- Templates, awards and ranking recalculation are NOT touched here.
--
-- Idempotent: the permission upsert and the grants use ON CONFLICT, the
-- revoke deletes rows that may already be gone. The seeds
-- (permissions.seed.sql, role-permissions.seed.sql) repeat the same rows.

INSERT INTO permissions (permission_name, description, active) VALUES
  ('annual_folders:read', 'Consult the annual folder review queue and folders (read-only)', true)
ON CONFLICT (permission_name) DO UPDATE SET
  description = EXCLUDED.description,
  active = EXCLUDED.active,
  modified_at = now();

-- Every role that can evaluate can also read.
INSERT INTO role_permissions (role_permission_id, role_id, permission_id)
SELECT gen_random_uuid(), rp.role_id, read_perm.permission_id
FROM role_permissions rp
JOIN permissions eval_perm
  ON eval_perm.permission_id = rp.permission_id
 AND eval_perm.permission_name = 'annual_folders:evaluate'
 AND rp.active = true
CROSS JOIN permissions read_perm
WHERE read_perm.permission_name = 'annual_folders:read'
ON CONFLICT (role_id, permission_id) DO NOTHING;

-- Division reads, and only reads.
INSERT INTO role_permissions (role_permission_id, role_id, permission_id)
SELECT gen_random_uuid(), r.role_id, p.permission_id
FROM roles r
CROSS JOIN permissions p
WHERE r.role_name IN ('director-dia', 'assistant-dia')
  AND r.role_category = 'GLOBAL'
  AND r.active = true
  AND p.permission_name = 'annual_folders:read'
ON CONFLICT (role_id, permission_id) DO NOTHING;

DELETE FROM role_permissions rp
USING roles r, permissions p
WHERE rp.role_id = r.role_id
  AND rp.permission_id = p.permission_id
  AND r.role_name IN ('director-dia', 'assistant-dia')
  AND r.role_category = 'GLOBAL'
  AND p.permission_name = 'annual_folders:evaluate';
