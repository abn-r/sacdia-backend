-- Certifications follow-up is read-only for union, division and assistant-admin
-- (decisions D3 and D4, 2026-12-15).
--
-- user_certifications:read stays (they see "Inscritos" inside their territory);
-- user_certifications:manage goes away, so they can no longer enroll someone,
-- draft or submit requirements on behalf of another person, or withdraw an
-- enrollment from the panel. Directors and assistants of Local Field, admin and
-- super-admin keep it.
--
-- Idempotent: a second run deletes nothing. The seed (role-permissions.seed.sql)
-- repeats the same cleanup so a re-seed does not give the permission back.

DELETE FROM role_permissions rp
USING roles r, permissions p
WHERE rp.role_id = r.role_id
  AND rp.permission_id = p.permission_id
  AND r.role_category = 'GLOBAL'
  AND r.role_name IN (
    'director-union',
    'assistant-union',
    'director-dia',
    'assistant-dia',
    'assistant-admin'
  )
  AND p.permission_name = 'user_certifications:manage';
