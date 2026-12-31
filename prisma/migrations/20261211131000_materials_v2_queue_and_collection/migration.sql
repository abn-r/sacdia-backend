-- Materiales V2 (2026-12-11): order queues and collection account.
--
-- material_orders.step_since: when the order entered its current step. Orders
-- queue "the one that waits longest first" and show the days waiting from it.
-- material_orders.refund_done_at / refund_done_by: decision D5, who marked the
-- refund of a cancelled paid order as done and when.
-- material_config.use_own_account: decision D6, the Local Field's collection
-- account for Seguros, Camporees and Materiales lives in
-- field_payment_order_configs; material_config keeps an optional override.
--
-- Idempotent: ADD COLUMN IF NOT EXISTS, the FK is guarded by a DO block, the
-- backfills only touch rows that still need it, CREATE INDEX IF NOT EXISTS.

ALTER TABLE material_orders ADD COLUMN IF NOT EXISTS step_since timestamptz(6);
ALTER TABLE material_orders ADD COLUMN IF NOT EXISTS refund_done_at timestamptz(6);
ALTER TABLE material_orders ADD COLUMN IF NOT EXISTS refund_done_by uuid;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'material_orders_refund_done_by_fkey'
      AND conrelid = 'material_orders'::regclass
  ) THEN
    ALTER TABLE material_orders
      ADD CONSTRAINT material_orders_refund_done_by_fkey
      FOREIGN KEY (refund_done_by) REFERENCES users(user_id)
      ON DELETE RESTRICT ON UPDATE NO ACTION;
  END IF;
END
$$;

UPDATE material_orders o SET step_since = CASE o.estado
  WHEN 'en_revision' THEN o.created_at
  WHEN 'aprobada' THEN COALESCE(
      (SELECT min(c.created_at) FROM material_comprobantes c WHERE c.order_id = o.id AND c.status = 'pendiente'),
      GREATEST(o.approved_at, (SELECT max(c.validated_at) FROM material_comprobantes c WHERE c.order_id = o.id AND c.status = 'rechazado')),
      o.created_at)
  WHEN 'pagada'    THEN COALESCE(o.paid_at, o.approved_at, o.created_at)
  WHEN 'entregada' THEN COALESCE(o.delivered_at, o.created_at)
  WHEN 'cancelada' THEN COALESCE(o.cancelled_at, o.created_at)
END WHERE o.step_since IS NULL;

ALTER TABLE material_orders
  ALTER COLUMN step_since SET DEFAULT now(),
  ALTER COLUMN step_since SET NOT NULL;

CREATE INDEX IF NOT EXISTS idx_material_orders_lf_estado_step
  ON material_orders (local_field_id, estado, step_since);

ALTER TABLE material_config ADD COLUMN IF NOT EXISTS use_own_account boolean NOT NULL DEFAULT false;

-- Keep today's behaviour for every field whose Materiales account would
-- change: a field that has its own valid account in material_config and whose
-- Local Field account (field_payment_order_configs) is missing or different
-- keeps using its own. Fields whose account matches (or has none) follow the
-- shared one. Safe to repeat: only flips false -> true.
UPDATE material_config m SET use_own_account = true
WHERE m.use_own_account = false
  AND m.bank_name IS NOT NULL AND m.account_holder IS NOT NULL AND m.bank_account_clabe ~ '^\d{18}$'
  AND NOT EXISTS (SELECT 1 FROM field_payment_order_configs f
                  WHERE f.local_field_id = m.local_field_id AND f.active
                    AND regexp_replace(coalesce(f.bank_clabe, ''), '[^0-9]', '', 'g') = m.bank_account_clabe);
