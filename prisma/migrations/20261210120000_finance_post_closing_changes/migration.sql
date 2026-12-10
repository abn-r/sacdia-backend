-- History of creates, corrections and deletes made while the month was closed.
-- Edits made while the month is open are NOT recorded (decision 2026-12-10).
-- Insert-only table: rows are never edited or deleted. Idempotent.

CREATE TABLE IF NOT EXISTS "finance_post_closing_changes" (
    "finance_post_closing_change_id" BIGSERIAL PRIMARY KEY,
    "finance_id"       INTEGER      NOT NULL,
    "club_id"          INTEGER      NOT NULL,
    -- Snapshot, no FK on purpose: the section may be deleted later.
    "club_section_id"  INTEGER,
    "action"           VARCHAR(16)  NOT NULL,
    -- Accounting period before and after the change (equal unless moved).
    "from_year"        INTEGER      NOT NULL,
    "from_month"       INTEGER      NOT NULL,
    "to_year"          INTEGER      NOT NULL,
    "to_month"         INTEGER      NOT NULL,
    -- [{year, month, closed_at}] of the closed periods that forced the record.
    "closed_periods"   JSONB        NOT NULL DEFAULT '[]'::jsonb,
    "note"             VARCHAR(500) NOT NULL,
    -- { "<field>": { "from": <value>, "to": <value> } }, changed fields only.
    "changes"          JSONB        NOT NULL DEFAULT '{}'::jsonb,
    "actor_user_id"    UUID         NOT NULL,
    "created_at"       TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
    CONSTRAINT "finance_post_closing_changes_action_check"
        CHECK ("action" IN ('create', 'update', 'delete')),
    CONSTRAINT "finance_post_closing_changes_note_check"
        CHECK (char_length(btrim("note")) BETWEEN 5 AND 500),
    CONSTRAINT "finance_post_closing_changes_month_check"
        CHECK ("from_month" BETWEEN 1 AND 12 AND "to_month" BETWEEN 1 AND 12)
);

DO $$ BEGIN
  ALTER TABLE "finance_post_closing_changes"
    ADD CONSTRAINT "finance_post_closing_changes_finance_fk"
    FOREIGN KEY ("finance_id") REFERENCES "finances"("finance_id")
    ON DELETE NO ACTION ON UPDATE NO ACTION;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "finance_post_closing_changes"
    ADD CONSTRAINT "finance_post_closing_changes_club_fk"
    FOREIGN KEY ("club_id") REFERENCES "clubs"("club_id")
    ON DELETE NO ACTION ON UPDATE NO ACTION;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "finance_post_closing_changes"
    ADD CONSTRAINT "finance_post_closing_changes_actor_fk"
    FOREIGN KEY ("actor_user_id") REFERENCES "users"("user_id")
    ON DELETE NO ACTION ON UPDATE NO ACTION;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE INDEX IF NOT EXISTS "idx_finance_post_closing_changes_finance"
    ON "finance_post_closing_changes" ("finance_id", "created_at" DESC);
CREATE INDEX IF NOT EXISTS "idx_finance_post_closing_changes_club"
    ON "finance_post_closing_changes" ("club_id", "created_at" DESC);
-- Partial index (not expressible in Prisma): lists deleted movements per club.
CREATE INDEX IF NOT EXISTS "idx_finance_post_closing_changes_club_deletes"
    ON "finance_post_closing_changes" ("club_id", "finance_id")
    WHERE "action" = 'delete';
