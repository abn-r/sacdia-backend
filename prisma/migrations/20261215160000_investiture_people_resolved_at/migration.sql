-- Investiduras V4: instante en que la persona salió de PENDING.
-- Idempotente. Los estados terminales ya no cambian después de resolverse,
-- así que `modified_at` es el instante de resolución para las filas previas.
ALTER TABLE "investiture_authorization_people"
  ADD COLUMN IF NOT EXISTS "resolved_at" TIMESTAMPTZ(6);

UPDATE "investiture_authorization_people"
   SET "resolved_at" = "modified_at"
 WHERE "status" <> 'PENDING'
   AND "resolved_at" IS NULL;
