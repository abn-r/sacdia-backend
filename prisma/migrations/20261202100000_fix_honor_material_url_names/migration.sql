-- Migration: 20261202100000_fix_honor_material_url_names
-- Corrige el nombre de archivo de honors.material_url en siete especialidades
-- cuyo PDF de requisitos responde 404.
--
-- Al importarlas, la "n con tilde" y la "o acentuada" del nombre se guardaron
-- como raya corta y raya larga (bytes 0x96 y 0x97 de MacRoman leidos como
-- Windows-1252): '.../honors_pdf/ciclismo_en_monta' + raya + 'a.pdf'. Ningun
-- archivo del bucket se llama asi.
--
--   35  Ciclismo en Montana        -> ciclismo_en_montania.pdf
--   69  Geocaching Geologico       -> geocaching_geologico.pdf
--   90  Natacion III - Avanzado    -> natacion_3_avanzado.pdf
--   91  Navegacion                 -> navegacion.pdf          (ya existe)
--   92  Navegacion a Vela          -> navegacion_a_vela.pdf   (ya existe)
--   97  Orientacion con GPS        -> orientacion_con_gps.pdf
--   128 Tiendas de Campana         -> tiendas_de_campania.pdf
--
-- Los nombres nuevos siguen la convencion del resto del catalogo: sin acentos y
-- "ni" en lugar de la n con tilde (como montanias.pdf). Los archivos de 91 y 92
-- ya estaban en el bucket; los otros cinco se suben con
-- scripts/upload-missing-honor-assets.ts --kind pdf.
--
-- Solo se reemplaza el ultimo segmento de la URL, asi que sirve con cualquier
-- URL publica del bucket. Cada fila se toca solo si su nombre actual coincide
-- con el patron roto de esa especialidad: si el honor_id es otro registro en
-- otro entorno, no pasa nada.
--
-- No se toca la 96 ("Orientacion (Division del Pacifico Sur)"): guarda la misma
-- URL rota que la 97, pero ese PDF no es su material y no hay otro de donde
-- tomarlo.
--
-- Idempotente: una fila que ya tiene el nombre nuevo no se actualiza. No usa
-- CONCURRENTLY ni control de transacciones: sirve para `prisma migrate deploy`
-- y para `psql -v ON_ERROR_STOP=1 -f`.

UPDATE honors AS h
SET material_url = regexp_replace(h.material_url, '[^/]+$', f.target),
    modified_at = now()
FROM (
  VALUES
    (35, '^ciclismo_en_monta[^/]*a\.pdf$', 'ciclismo_en_montania.pdf'),
    (69, '^geocaching_geol[^/]*gico\.pdf$', 'geocaching_geologico.pdf'),
    (90, '^nataci[^/]*n_3_avanzado\.pdf$', 'natacion_3_avanzado.pdf'),
    (91, '^navegaci[^/]*n\.pdf$', 'navegacion.pdf'),
    (92, '^navegaci[^/]*n_a_vela\.pdf$', 'navegacion_a_vela.pdf'),
    (97, '^orientaci[^/]*n_con_gps\.pdf$', 'orientacion_con_gps.pdf'),
    (128, '^tiendas_de_campa[^/]*a\.pdf$', 'tiendas_de_campania.pdf')
) AS f(honor_id, broken, target)
WHERE h.honor_id = f.honor_id
  AND substring(h.material_url FROM '[^/]+$') ~ f.broken
  AND substring(h.material_url FROM '[^/]+$') <> f.target;
