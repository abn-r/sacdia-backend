-- Unit permissions of the club roles follow the product matrix (confirmed on
-- 2026-12-26): the director, the deputy, the secretary and the
-- secretary-treasurer create and edit units; only the director deactivates
-- them. The treasurer reads them and the counselor works on the units they
-- lead.
--
-- Weekly points do not depend on this for unit leaders: captain, secretary,
-- counselor and substitute keep writing the records of THEIR unit through
-- UnitWeeklyRecordWriterGuard with units:read.
--
-- Same grants as prisma/seeds/role-permissions.seed.sql. Data only, idempotent.

DELETE FROM role_permissions rp
USING roles r, permissions p
WHERE rp.role_id = r.role_id
  AND rp.permission_id = p.permission_id
  AND r.role_category = 'CLUB'
  AND (
    (r.role_name = 'treasurer' AND p.permission_name IN ('units:create', 'units:update'))
    OR (r.role_name = 'counselor' AND p.permission_name = 'units:update')
    OR (r.role_name = 'deputy-director' AND p.permission_name = 'units:delete')
  );
