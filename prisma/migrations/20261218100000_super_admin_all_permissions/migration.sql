BEGIN;

-- super-admin holds every active permission. The role is protected in the API
-- (RBAC_ROLE_PROTECTED on its role-permission writes), so this migration is the
-- only way its grants change: it backfills what is missing today and installs a
-- trigger so each permission created or re-activated later reaches super-admin
-- in the same statement that creates it.
--
-- Idempotent: ON CONFLICT (role_id, permission_id) re-activates an existing row
-- and is a no-op for rows that are already active.

-- 1. Backfill: one active role_permissions row per active permission.
INSERT INTO role_permissions (role_permission_id, role_id, permission_id, active, created_at, modified_at)
SELECT gen_random_uuid(), r.role_id, p.permission_id, true, now(), now()
FROM roles r
CROSS JOIN permissions p
WHERE r.role_name = 'super-admin'
  AND p.active = true
ON CONFLICT (role_id, permission_id)
DO UPDATE SET active = true, modified_at = now()
WHERE role_permissions.active IS DISTINCT FROM true;

-- 2. Function: grant one permission to super-admin. Does nothing when the
-- permission is inactive or the super-admin role does not exist.
CREATE OR REPLACE FUNCTION grant_permission_to_super_admin()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.active IS TRUE THEN
    INSERT INTO role_permissions (role_permission_id, role_id, permission_id, active, created_at, modified_at)
    SELECT gen_random_uuid(), r.role_id, NEW.permission_id, true, now(), now()
    FROM roles r
    WHERE r.role_name = 'super-admin'
    ON CONFLICT (role_id, permission_id)
    DO UPDATE SET active = true, modified_at = now()
    WHERE role_permissions.active IS DISTINCT FROM true;
  END IF;

  RETURN NEW;
END;
$$;

-- 3. Triggers: new permission, and a permission that becomes active again.
DROP TRIGGER IF EXISTS trg_permissions_grant_super_admin_insert ON permissions;

CREATE TRIGGER trg_permissions_grant_super_admin_insert
  AFTER INSERT ON permissions
  FOR EACH ROW
  EXECUTE FUNCTION grant_permission_to_super_admin();

DROP TRIGGER IF EXISTS trg_permissions_grant_super_admin_update ON permissions;

CREATE TRIGGER trg_permissions_grant_super_admin_update
  AFTER UPDATE OF active ON permissions
  FOR EACH ROW
  WHEN (OLD.active IS DISTINCT FROM true AND NEW.active IS TRUE)
  EXECUTE FUNCTION grant_permission_to_super_admin();

COMMIT;
