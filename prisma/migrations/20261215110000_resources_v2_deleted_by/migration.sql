-- Resources V2: who deleted a resource and when (decision S6, 2026-12-15).
-- Additive, NULL columns. The FK is added NOT VALID then validated.
ALTER TABLE resources
  ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ(6),
  ADD COLUMN IF NOT EXISTS deleted_by UUID;
ALTER TABLE resources ADD CONSTRAINT resources_deleted_by_fkey
  FOREIGN KEY (deleted_by) REFERENCES users(user_id) ON DELETE SET NULL ON UPDATE NO ACTION NOT VALID;
ALTER TABLE resources VALIDATE CONSTRAINT resources_deleted_by_fkey;
-- Rows deleted before V2: date known only as modified_at, author unknown.
UPDATE resources SET deleted_at = modified_at WHERE active = false AND deleted_at IS NULL;
