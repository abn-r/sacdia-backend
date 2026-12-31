-- Constancias de consejería: la vigencia ya no la elige el revisor; es el
-- último día del año eclesiástico vigente al aprobar. Solo datos, sin cambio
-- de esquema. Las aprobadas sin fecha (aprobadas cuando «sin vencimiento» era
-- posible) reciben el fin del año que contiene su fecha de aprobación
-- (`reviewed_at` en America/Mexico_City); las que ya tienen fecha se respetan.
-- Sin año que contenga esa fecha, o con más de uno, la fila se queda sin fecha
-- (`validity = none`). Idempotente: solo toca `expires_at IS NULL`.
UPDATE "service_credentials" sc
   SET "expires_at" = (
     SELECT ey."end_date"
       FROM "ecclesiastical_years" ey
      WHERE (sc."reviewed_at" AT TIME ZONE 'America/Mexico_City')::date
            BETWEEN ey."start_date" AND ey."end_date"
   )
 WHERE sc."status" = 'APPROVED'
   AND sc."expires_at" IS NULL
   AND sc."reviewed_at" IS NOT NULL
   AND (
     SELECT COUNT(*)
       FROM "ecclesiastical_years" ey
      WHERE (sc."reviewed_at" AT TIME ZONE 'America/Mexico_City')::date
            BETWEEN ey."start_date" AND ey."end_date"
   ) = 1;
