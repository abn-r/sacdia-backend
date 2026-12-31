BEGIN;

-- audit_logs is append-only: nobody edits or deletes an audit event, not even
-- by hand in the database. The single allowed UPDATE is the one the foreign key
-- performs itself: ON DELETE SET NULL on club_id when a club is deleted, where
-- club_id goes from a value to NULL and no other column changes.
-- TRUNCATE is deliberately not blocked (the Postgres test suites use it).
CREATE OR REPLACE FUNCTION audit_logs_append_only_guard()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'UPDATE'
     AND OLD.club_id IS NOT NULL
     AND NEW.club_id IS NULL
     AND (to_jsonb(NEW) - 'club_id') = (to_jsonb(OLD) - 'club_id') THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'audit_logs is append-only';
END;
$$;

DROP TRIGGER IF EXISTS trg_audit_logs_append_only ON audit_logs;

CREATE TRIGGER trg_audit_logs_append_only
  BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW
  EXECUTE FUNCTION audit_logs_append_only_guard();

COMMIT;
