-- Validación GM V2: la solicitud institucional apunta a la fila de la carga
-- que la originó. Idempotente.
ALTER TABLE "institutional_certificate_requests"
  ADD COLUMN IF NOT EXISTS "item_id" UUID;

DO $$
BEGIN
  ALTER TABLE "institutional_certificate_requests"
    ADD CONSTRAINT "institutional_certificate_requests_item_id_fkey"
    FOREIGN KEY ("item_id") REFERENCES "certificate_bulk_import_items" ("item_id")
    ON DELETE SET NULL ON UPDATE NO ACTION;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

CREATE INDEX IF NOT EXISTS "idx_institutional_certificate_requests_item"
  ON "institutional_certificate_requests" ("item_id");
