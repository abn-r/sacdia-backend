-- Normalize stored emails to lower(trim(email)).
-- Aborts without changing anything if two users would collapse into one.

DO $$
DECLARE
  collisions integer;
BEGIN
  SELECT count(*) INTO collisions
  FROM (
    SELECT lower(trim(email)) AS normalized
    FROM users
    WHERE email IS NOT NULL
    GROUP BY lower(trim(email))
    HAVING count(*) > 1
  ) dup;

  IF collisions > 0 THEN
    RAISE EXCEPTION
      'normalize_user_emails aborted: % email(s) collide after lower(trim()). Resolve duplicates first.',
      collisions;
  END IF;
END $$;

UPDATE users
SET email = lower(trim(email))
WHERE email IS NOT NULL
  AND email <> lower(trim(email));

-- Password-reset tokens: identifier = 'password-reset:' || email, looked up by email.
UPDATE verifications
SET identifier = 'password-reset:' || lower(trim(substr(identifier, length('password-reset:') + 1)))
WHERE identifier LIKE 'password-reset:%'
  AND identifier <> 'password-reset:' || lower(trim(substr(identifier, length('password-reset:') + 1)));

-- Email-verification tokens: identifier is the bare email (no prefix).
UPDATE verifications
SET identifier = lower(trim(identifier))
WHERE identifier LIKE '%@%'
  AND identifier NOT LIKE 'password-reset:%'
  AND identifier NOT LIKE 'admin-invitation:%'
  AND identifier NOT LIKE 'totp:%'
  AND identifier <> lower(trim(identifier));
