-- Give assistant-admin a short Spanish display label, like the other roles.
--
-- 20261028130000_ensure_assistant_admin_role created the role with a long
-- English sentence as its description. The description is shown to members as
-- a role label (for example `validated_by_role_label` on user honors), so it
-- read as a sentence where every other role reads as a name.
--
-- Only the original text is replaced: a description already edited by hand is
-- left as it is. Idempotent.

UPDATE roles
SET description = 'Asistente de administración',
    modified_at = now()
WHERE role_name = 'assistant-admin'
  AND description = 'Assistant administrator who supports platform management tasks with limited administrative privileges.';
