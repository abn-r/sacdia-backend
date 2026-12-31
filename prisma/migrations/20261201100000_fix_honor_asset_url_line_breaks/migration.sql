-- Migration: 20261201100000_fix_honor_asset_url_line_breaks
-- Quita saltos de linea, tabuladores y espacios de borde de las URL de
-- imagen y de material de las especialidades.
--
-- La especialidad heredada 10 ("Frutas Pequenas") se importo con un salto de
-- linea dentro de honors.honor_image
-- ('.../honors/' + salto de linea + 'frutas_pequenias.png'). El archivo si
-- existe en el bucket, pero la URL guardada responde 404 y la app muestra la
-- medalla generica. Es el unico caso visto en development; la sentencia es
-- general por si staging o production tienen otros.
--
-- Solo se tocan saltos de linea, retornos de carro y tabuladores (en cualquier
-- posicion) y los espacios de los extremos. Un espacio en medio de la URL no se
-- toca: puede ser parte real del nombre de un archivo.
--
-- Idempotente: cada sentencia solo actua sobre filas que difieren del
-- objetivo, asi que re-ejecutarla no cambia nada. No usa CONCURRENTLY ni
-- control de transacciones: sirve para `prisma migrate deploy` y para
-- `psql -v ON_ERROR_STOP=1 -f`.
--
-- Rollback: solo hacia adelante; el valor anterior era una URL rota.

UPDATE honors
SET honor_image = btrim(regexp_replace(honor_image, E'[\\n\\r\\t]+', '', 'g')),
    modified_at = now()
WHERE honor_image IS DISTINCT FROM
      btrim(regexp_replace(honor_image, E'[\\n\\r\\t]+', '', 'g'));

UPDATE honors
SET material_url = btrim(regexp_replace(material_url, E'[\\n\\r\\t]+', '', 'g')),
    modified_at = now()
WHERE material_url IS DISTINCT FROM
      btrim(regexp_replace(material_url, E'[\\n\\r\\t]+', '', 'g'));
