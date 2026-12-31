-- Field payment orders: a PROOF_REJECTED order now expires `expiry_days`
-- after the rejection (decision 2026-12-10). PROOF_SUBMITTED never expires.
-- proof_submitted_at / rejected_at: date of the current proof and of the last
-- rejection, so queues can sort and page without joining the proofs table.
-- Idempotent: safe to apply more than once.

ALTER TABLE "field_payment_orders"
    ADD COLUMN IF NOT EXISTS "proof_submitted_at" TIMESTAMPTZ(6),
    ADD COLUMN IF NOT EXISTS "rejected_at"        TIMESTAMPTZ(6);

-- Backfill: creation date of the latest proof of each order.
UPDATE "field_payment_orders" o
SET "proof_submitted_at" = p.created_at
FROM (
    SELECT DISTINCT ON (field_payment_order_id) field_payment_order_id, created_at
    FROM "field_payment_order_proofs"
    ORDER BY field_payment_order_id, created_at DESC
) p
WHERE p.field_payment_order_id = o.field_payment_order_id
  AND o."proof_submitted_at" IS NULL;

-- Orders rejected right now: set rejected_at AND the new deadline together.
-- Existing rejected orders get GREATEST(rejected_at + N, now() + N), so the
-- new window runs from the deploy at the earliest and nobody expires on day
-- one. The `rejected_at IS NULL` gate makes this idempotent: a second run
-- finds rejected_at already set and does not extend the deadline again.
UPDATE "field_payment_orders" o
SET "rejected_at" = p.reviewed_at,
    "expires_at"  = GREATEST(
        p.reviewed_at + make_interval(days => cfg.days),
        now()         + make_interval(days => cfg.days))
FROM (
    SELECT DISTINCT ON (field_payment_order_id) field_payment_order_id, reviewed_at
    FROM "field_payment_order_proofs"
    WHERE status = 'REJECTED' AND reviewed_at IS NOT NULL
    ORDER BY field_payment_order_id, reviewed_at DESC
) p,
(
    SELECT COALESCE(
        (SELECT CASE WHEN config_value ~ '^[0-9]+$' AND config_value::int > 0
                     THEN config_value::int END
         FROM "system_config"
         WHERE config_key = 'field_payment_orders.expiry_days'),
        15) AS days
) cfg
WHERE p.field_payment_order_id = o.field_payment_order_id
  AND o."status" = 'PROOF_REJECTED'
  AND o."rejected_at" IS NULL;

-- Safety net: a rejected order without a reviewed REJECTED proof row would
-- keep its issue-time deadline and lapse on the first read. Use modified_at
-- (bumped by the rejection) as the rejection date and give it the same
-- window. Idempotent through the same `rejected_at IS NULL` gate.
UPDATE "field_payment_orders" o
SET "rejected_at" = o."modified_at",
    "expires_at"  = GREATEST(
        o."modified_at" + make_interval(days => cfg.days),
        now()           + make_interval(days => cfg.days))
FROM (
    SELECT COALESCE(
        (SELECT CASE WHEN config_value ~ '^[0-9]+$' AND config_value::int > 0
                     THEN config_value::int END
         FROM "system_config"
         WHERE config_key = 'field_payment_orders.expiry_days'),
        15) AS days
) cfg
WHERE o."status" = 'PROOF_REJECTED'
  AND o."rejected_at" IS NULL;

-- Backfill: last rejection of orders that are no longer rejected (history
-- only; their expires_at is not touched).
UPDATE "field_payment_orders" o
SET "rejected_at" = p.reviewed_at
FROM (
    SELECT DISTINCT ON (field_payment_order_id) field_payment_order_id, reviewed_at
    FROM "field_payment_order_proofs"
    WHERE status = 'REJECTED' AND reviewed_at IS NOT NULL
    ORDER BY field_payment_order_id, reviewed_at DESC
) p
WHERE p.field_payment_order_id = o.field_payment_order_id
  AND o."rejected_at" IS NULL;

-- Partial index (Prisma cannot express the WHERE): lazy expiry scans.
CREATE INDEX IF NOT EXISTS "idx_field_payment_orders_status_expires"
    ON "field_payment_orders" ("status", "expires_at")
    WHERE "status" IN ('ISSUED', 'PROOF_REJECTED');
CREATE INDEX IF NOT EXISTS "idx_field_payment_orders_club_status"
    ON "field_payment_orders" ("club_id", "status");
