BEGIN;

-- Retention purge of audit_logs. The table stays append-only for everyone
-- except one narrow, explicit exception: the retention job deletes rows that
-- were already exported to R2, inside a transaction that first runs
--   SET LOCAL sacdia.audit_purge = 'on'
-- (SET LOCAL: the marker dies with the transaction, it can never leak to a
-- pooled connection). The trigger is NOT disabled, so any DELETE without the
-- marker is still rejected.
--
-- Rules after this migration:
--   * DELETE: allowed only with the marker AND event_key IS NULL. A critical
--     row (event_key NOT NULL) can never be deleted, marker or not.
--   * UPDATE: unchanged. Only club_id value -> NULL with every other column
--     equal (the FK's own ON DELETE SET NULL).
-- TRUNCATE is deliberately not blocked (the Postgres test suites use it).
CREATE OR REPLACE FUNCTION audit_logs_append_only_guard()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE'
     AND current_setting('sacdia.audit_purge', true) = 'on'
     AND OLD.event_key IS NULL THEN
    RETURN OLD;
  END IF;

  IF TG_OP = 'UPDATE'
     AND OLD.club_id IS NOT NULL
     AND NEW.club_id IS NULL
     AND (to_jsonb(NEW) - 'club_id') = (to_jsonb(OLD) - 'club_id') THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'audit_logs is append-only';
END;
$$;

-- The trigger created by 20261217190000 keeps pointing at this function; it is
-- re-declared so this migration also works on a database that lacks it.
DROP TRIGGER IF EXISTS trg_audit_logs_append_only ON audit_logs;

CREATE TRIGGER trg_audit_logs_append_only
  BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW
  EXECUTE FUNCTION audit_logs_append_only_guard();

COMMIT;
