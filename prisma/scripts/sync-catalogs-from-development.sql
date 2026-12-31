-- Catalog and geography sync: Neon development -> staging and production (applied to both on 2026-12-31).
-- Data snapshot taken from development on 2026-12-31. QA rows are left out.
--
-- Dry run (default, everything is rolled back):
--   psql "$URL" -f prisma/scripts/sync-catalogs-from-development.sql
-- Apply:
--   psql "$URL" -v apply=1 -f prisma/scripts/sync-catalogs-from-development.sql
--
-- The script stops when the target already has users, so it cannot run against
-- development or overwrite catalogs that people already edited.
-- Ecclesiastical years, permissions, allergies and medicines have different ids
-- in each branch: rows are matched by name or code there, never by id.
-- Left out on purpose: district 22 and church 2 (placeholder rows).

\set ON_ERROR_STOP on
SET client_encoding = 'UTF8';
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.users) THEN
    RAISE EXCEPTION 'Target database already has users. Nothing was changed.';
  END IF;
END $$;

-- Rows referenced by numeric id must be the same record in the target.
CREATE TEMP TABLE identity_mismatch (table_name text, id integer) ON COMMIT DROP;

INSERT INTO identity_mismatch
SELECT 'honors', expected.id
FROM jsonb_to_recordset($j$[{"id": 16, "names": ["Amarres"]},
  {"id": 18, "names": ["Arte de Acampar"]},
  {"id": 19, "names": ["Baloncesto"]},
  {"id": 22, "names": ["Buceo"]},
  {"id": 23, "names": ["Buceo con Escafandra"]},
  {"id": 24, "names": ["Buceo con Escafandra - Avanzado"]},
  {"id": 28, "names": ["Campamento IV"]},
  {"id": 29, "names": ["Campamento en Invierno"]},
  {"id": 30, "names": ["Canotaje"]},
  {"id": 33, "names": ["Ciclismo"]},
  {"id": 34, "names": ["Ciclismo - Avanzado"]},
  {"id": 36, "names": ["Clavado en Trampolín"]},
  {"id": 37, "names": ["Cocinando en Olla Holandesa"]},
  {"id": 39, "names": ["Cometas"]},
  {"id": 46, "names": ["Educación Física"]},
  {"id": 47, "names": ["Ejercicios y Marchas"]},
  {"id": 49, "names": ["Equitación"]},
  {"id": 50, "names": ["Equitación - Avanzado"]},
  {"id": 51, "names": ["Escalada"]},
  {"id": 55, "names": ["Esquí Acuático"]},
  {"id": 57, "names": ["Esquí Alpino"]},
  {"id": 58, "names": ["Esquí de Fondo"]},
  {"id": 60, "names": ["Excursionismo"]},
  {"id": 62, "names": ["Fogatas y Cocina al Aire Libre"]},
  {"id": 63, "names": ["Fútbol"]},
  {"id": 64, "names": ["Fútbol bandera"]},
  {"id": 67, "names": ["Geocaching (Búsqueda por GPS)"]},
  {"id": 71, "names": ["Gimnasia"]},
  {"id": 73, "names": ["Golf"]},
  {"id": 76, "names": ["Kayak"]},
  {"id": 77, "names": ["Lancha a Motor"]},
  {"id": 78, "names": ["Letterboxing"]},
  {"id": 80, "names": ["Liderazgo al Aire Libre"]},
  {"id": 82, "names": ["Liderazgo en la Naturaleza"]},
  {"id": 85, "names": ["Monociclismo"]},
  {"id": 86, "names": ["Natación I"]},
  {"id": 88, "names": ["Natación II"]},
  {"id": 89, "names": ["Natación III"]},
  {"id": 90, "names": ["Natación III - Avanzado"]},
  {"id": 91, "names": ["Navegación"]},
  {"id": 92, "names": ["Navegación a Vela"]},
  {"id": 93, "names": ["Nudos"]},
  {"id": 95, "names": ["Orientación"]},
  {"id": 101, "names": ["Pionerismo"]},
  {"id": 102, "names": ["Pista y Campo"]},
  {"id": 103, "names": ["Prospección de Oro"]},
  {"id": 108, "names": ["Remo"]},
  {"id": 110, "names": ["Seguridad en el Campamento"]},
  {"id": 112, "names": ["Senderismo"]},
  {"id": 114, "names": ["Senderismo con Raquetas de Nieve"]},
  {"id": 116, "names": ["Socorrismo"]},
  {"id": 118, "names": ["Softbol"]},
  {"id": 119, "names": ["Supervivencia en Clima Frío"]},
  {"id": 120, "names": ["Surf a Vela"]},
  {"id": 126, "names": ["Tenis"]},
  {"id": 128, "names": ["Tiendas de Campaña"]},
  {"id": 129, "names": ["Tiro con Arco"]},
  {"id": 132, "names": ["Triatlón"]},
  {"id": 135, "names": ["Ultimate Disc"]},
  {"id": 139, "names": ["Vida primitiva"]},
  {"id": 140, "names": ["Voleibol"]},
  {"id": 144, "names": ["Arte Cristiano de Vender"]},
  {"id": 157, "names": ["Computadoras"]},
  {"id": 158, "names": ["Computadoras - Avanzado"]},
  {"id": 173, "names": ["Enseñanza"]},
  {"id": 174, "names": ["Evangelismo Bíblico"]},
  {"id": 181, "names": ["Ingeniería"]},
  {"id": 182, "names": ["Inteligencia Artificial"]},
  {"id": 183, "names": ["Internet"]},
  {"id": 184, "names": ["Internet - Avanzado"]},
  {"id": 201, "names": ["Procesar Texto"]},
  {"id": 206, "names": ["Redes Sociales"]},
  {"id": 213, "names": ["Silvicultura"]},
  {"id": 220, "names": ["Video"]},
  {"id": 278, "names": ["Genealogía"]},
  {"id": 284, "names": ["Herencia Cultural"]},
  {"id": 368, "names": ["Arqueología bíblica"]},
  {"id": 369, "names": ["Arte Cristiano de Predicar"]},
  {"id": 370, "names": ["Arte Cristiano de Predicar - Avanzado"]},
  {"id": 375, "names": ["Banderas"]},
  {"id": 376, "names": ["Banderas - Avanzado"]},
  {"id": 382, "names": ["Civismo Cristiano"]},
  {"id": 383, "names": ["Colportaje"]},
  {"id": 384, "names": ["Creacionismo"]},
  {"id": 385, "names": ["Creacionismo - Avanzado"]},
  {"id": 386, "names": ["Cuidado de Niños"]},
  {"id": 389, "names": ["Drama Cristiano"]},
  {"id": 390, "names": ["Escatología"]},
  {"id": 394, "names": ["Evangelismo Personal"]},
  {"id": 400, "names": ["Herencia de los Pioneros Adventistas"]},
  {"id": 403, "names": ["Idiomas"]},
  {"id": 407, "names": ["Lenguaje de Signos"]},
  {"id": 408, "names": ["Lenguaje de Signos - Avanzado"]},
  {"id": 409, "names": ["Marcado de la Biblia"]},
  {"id": 410, "names": ["Marcado de la Biblia - Avanzado"]},
  {"id": 411, "names": ["Mayordomía"]},
  {"id": 413, "names": ["Mensajera de Dios"]},
  {"id": 416, "names": ["Multiculturalidad"]},
  {"id": 417, "names": ["Narración de Historias Cristianas"]},
  {"id": 418, "names": ["Oración"]},
  {"id": 420, "names": ["Pacificador"]},
  {"id": 421, "names": ["Pacificador - Avanzado"]},
  {"id": 423, "names": ["Patriotismo"]},
  {"id": 424, "names": ["Pioneros Adventistas"]},
  {"id": 425, "names": ["Predicar"]},
  {"id": 426, "names": ["Predicar - Avanzado"]},
  {"id": 432, "names": ["Santuario"]},
  {"id": 434, "names": ["Temperancia"]},
  {"id": 435, "names": ["Testificación de Menores"]},
  {"id": 436, "names": ["Títeres"]},
  {"id": 439, "names": ["Vida Familiar"]},
  {"id": 443, "names": ["Algas Marinas"]},
  {"id": 444, "names": ["Anfibios"]},
  {"id": 446, "names": ["Animales Domésticos"]},
  {"id": 450, "names": ["Antílopes"]},
  {"id": 452, "names": ["Arácnidos"]},
  {"id": 453, "names": ["Árboles"]},
  {"id": 455, "names": ["Arbustos"]},
  {"id": 457, "names": ["Arena"]},
  {"id": 460, "names": ["Aves"]},
  {"id": 461, "names": ["Aves - Avanzado"]},
  {"id": 463, "names": ["Aves Domésticas"]},
  {"id": 464, "names": ["Aves de Jaula"]},
  {"id": 473, "names": ["Cactus"]},
  {"id": 474, "names": ["Cactus - Avanzado"]},
  {"id": 478, "names": ["Cataratas"]},
  {"id": 479, "names": ["Cetáceos"]},
  {"id": 485, "names": ["Climatología"]},
  {"id": 487, "names": ["Combustibles Alternativos"]},
  {"id": 488, "names": ["Combustibles Alternativos - Avanzado"]},
  {"id": 489, "names": ["Conservación Ambiental"]},
  {"id": 492, "names": ["Cosmografía"]},
  {"id": 495, "names": ["Cuidado y Entrenamiento de Perros"]},
  {"id": 496, "names": ["Dinosaurios"]},
  {"id": 497, "names": ["Dunas"]},
  {"id": 498, "names": ["Dunas - Avanzado"]},
  {"id": 499, "names": ["Ecología"]},
  {"id": 500, "names": ["Ecología - Avanzado"]},
  {"id": 501, "names": ["Energía Renovable"]},
  {"id": 502, "names": ["Especies en Peligro de Extinción"]},
  {"id": 510, "names": ["Gatos"]},
  {"id": 512, "names": ["Geología"]},
  {"id": 513, "names": ["Geología - Avanzado"]},
  {"id": 515, "names": ["Helechos"]},
  {"id": 518, "names": ["Hongos"]},
  {"id": 521, "names": ["Insectos"]},
  {"id": 522, "names": ["Insectos - Avanzado"]},
  {"id": 523, "names": ["Invertebrados Marinos"]},
  {"id": 526, "names": ["Lombrices"]},
  {"id": 528, "names": ["Loros y Cacatúas"]},
  {"id": 529, "names": ["Mamíferos"]},
  {"id": 531, "names": ["Mamíferos Marinos"]},
  {"id": 532, "names": ["Mamíferos Pequeños Como Mascotas"]},
  {"id": 533, "names": ["Mariposas"]},
  {"id": 534, "names": ["Marsupiales"]},
  {"id": 535, "names": ["Meteoritos"]},
  {"id": 536, "names": ["Mineralogía"]},
  {"id": 537, "names": ["Mineralogía - Avanzado"]},
  {"id": 538, "names": ["Moluscos"]},
  {"id": 541, "names": ["Montañas"]},
  {"id": 542, "names": ["Murciélagos"]},
  {"id": 543, "names": ["Murciélagos - Avanzado"]},
  {"id": 544, "names": ["Odonatos"]},
  {"id": 545, "names": ["Odonatos - Avanzado"]},
  {"id": 546, "names": ["Orquídeas"]},
  {"id": 548, "names": ["Palmeras"]},
  {"id": 550, "names": ["Pantanos y Ciénagas"]},
  {"id": 551, "names": ["Pantanos y Ciénagas - Avanzado"]},
  {"id": 552, "names": ["Peces"]},
  {"id": 554, "names": ["Perros"]},
  {"id": 556, "names": ["Plantas Caseras"]},
  {"id": 557, "names": ["Plantas Silvestres Comestibles"]},
  {"id": 561, "names": ["Reciclaje"]},
  {"id": 563, "names": ["Reptiles"]},
  {"id": 564, "names": ["Reptiles - Avanzado"]},
  {"id": 565, "names": ["Ríos y Arroyos"]},
  {"id": 566, "names": ["Ríos y Arroyos - Avanzado"]},
  {"id": 567, "names": ["Semillas"]},
  {"id": 568, "names": ["Semillas - Avanzado"]},
  {"id": 570, "names": ["Sol de Medianoche"]},
  {"id": 571, "names": ["Taiga"]},
  {"id": 572, "names": ["Taiga - Avanzado"]},
  {"id": 573, "names": ["Tiburones"]},
  {"id": 574, "names": ["Vida Microscópica"]},
  {"id": 575, "names": ["Zarzos"]},
  {"id": 576, "names": ["Alerta Roja"]},
  {"id": 579, "names": ["Cerebro y Conducta"]},
  {"id": 581, "names": ["Digestión"]},
  {"id": 582, "names": ["Enfermería Casera"]},
  {"id": 583, "names": ["Física"]},
  {"id": 591, "names": ["Huesos, Músculos y Movimiento"]},
  {"id": 593, "names": ["Óptica"]},
  {"id": 596, "names": ["Primeros Auxilios I"]},
  {"id": 597, "names": ["Primeros Auxilios II"]},
  {"id": 598, "names": ["Primeros Auxilios II - Avanzado"]},
  {"id": 600, "names": ["Química"]},
  {"id": 601, "names": ["Reanimación Cardiopulmonar (RCP)"]},
  {"id": 602, "names": ["Rescate Básico"]},
  {"id": 603, "names": ["Salud y Curación"]},
  {"id": 605, "names": ["Sangre y Defensas del Cuerpo"]},
  {"id": 608, "names": ["Virus"]},
  {"id": 646, "names": ["Aventurero para Cristo"]},
  {"id": 647, "names": ["Aventurero para Cristo - Avanzado"]},
  {"id": 660, "names": ["Espeleología"]},
  {"id": 664, "names": ["Fósiles"]},
  {"id": 665, "names": ["Geocaching geológica"]},
  {"id": 680, "names": ["Mejoramiento de la comunidad"]},
  {"id": 705, "names": ["Silvicultura - Avanzado"]},
  {"id": 709, "names": ["Tamboreo y percusión - Avanzado"]},
  {"id": 801, "names": ["Semillas"]}]$j$::jsonb) AS expected(id integer, names jsonb)
LEFT JOIN public.honors AS target ON target.honor_id = expected.id
WHERE target.honor_id IS NULL OR NOT expected.names ? target.name::text;

INSERT INTO identity_mismatch
SELECT 'classes', expected.id
FROM jsonb_to_recordset($j$[{"id": 1, "names": ["Corderitos"]},
  {"id": 2, "names": ["Aves Madrugadoras"]},
  {"id": 3, "names": ["Abejitas Industriosas"]},
  {"id": 4, "names": ["Rayos de Sol"]},
  {"id": 5, "names": ["Constructores"]},
  {"id": 6, "names": ["Manos Ayudadoras"]},
  {"id": 7, "names": ["Amigo"]},
  {"id": 8, "names": ["Compañero"]},
  {"id": 9, "names": ["Explorador"]},
  {"id": 10, "names": ["Orientador"]},
  {"id": 11, "names": ["Viajero"]},
  {"id": 12, "names": ["Guía"]},
  {"id": 13, "names": ["Guía Mayor"]},
  {"id": 14, "names": ["Guía Mayor Avanzado"]},
  {"id": 15, "names": ["Guía Mayor Instructor"]}]$j$::jsonb) AS expected(id integer, names jsonb)
LEFT JOIN public.classes AS target ON target.class_id = expected.id
WHERE target.class_id IS NULL OR NOT expected.names ? target.name::text;

INSERT INTO identity_mismatch
SELECT 'club_types', expected.id
FROM jsonb_to_recordset($j$[{"id": 1, "names": ["Aventureros"]},
  {"id": 2, "names": ["Conquistadores"]},
  {"id": 3, "names": ["Guías Mayores"]}]$j$::jsonb) AS expected(id integer, names jsonb)
LEFT JOIN public.club_types AS target ON target.club_type_id = expected.id
WHERE target.club_type_id IS NULL OR NOT expected.names ? target.name::text;

INSERT INTO identity_mismatch
SELECT 'master_honors', expected.id
FROM jsonb_to_recordset($j$[{"id": 1, "names": ["Maestría en Actividades Agrícolas"]},
  {"id": 2, "names": ["Maestría en Acuática"]},
  {"id": 3, "names": ["Maestría en ADRA"]},
  {"id": 4, "names": ["Maestría en Artesanía"]},
  {"id": 5, "names": ["Maestría en Ciencias Naturales"]},
  {"id": 6, "names": ["Maestría en Conservación"]},
  {"id": 7, "names": ["Maestría en Crecimiento Espiritual y Ministerios"]},
  {"id": 8, "names": ["Maestría en Deportes"]},
  {"id": 9, "names": ["Maestría en Familia, Orígenes y Herencia"]},
  {"id": 10, "names": ["Maestría en Habilidades Domésticas"]},
  {"id": 11, "names": ["Maestría en Habilidades Vocacionales"]},
  {"id": 12, "names": ["Maestría en las Crónicas de Hunter"]},
  {"id": 13, "names": ["Maestría en Recreación"]},
  {"id": 14, "names": ["Maestría en Salud y Ciencia"]},
  {"id": 15, "names": ["Maestría en Tecnología Moderna"]},
  {"id": 16, "names": ["Maestría en Testificación"]},
  {"id": 17, "names": ["Maestría en Vida Primitiva"]},
  {"id": 18, "names": ["Maestría en Zoología"]}]$j$::jsonb) AS expected(id integer, names jsonb)
LEFT JOIN public.master_honors AS target ON target.master_honor_id = expected.id
WHERE target.master_honor_id IS NULL OR NOT expected.names ? target.name::text;

INSERT INTO identity_mismatch
SELECT 'honors_categories', expected.id
FROM jsonb_to_recordset($j$[{"id": 1, "names": ["ADRA"]},
  {"id": 2, "names": ["Actividades Agropecuarias"]},
  {"id": 3, "names": ["Ciencias de la Salud", "Salud y Ciencia"]},
  {"id": 4, "names": ["Artes Domésticas"]},
  {"id": 5, "names": ["Artes y Actividades Manuales"]},
  {"id": 6, "names": ["Crecimiento Espiritual, Actividades Misioneras y Herencia"]},
  {"id": 7, "names": ["Estudio de la Naturaleza"]},
  {"id": 8, "names": ["Actividades Vocacionales", "Artes Vocacionales"]},
  {"id": 9, "names": ["Actividades Recreativas"]},
  {"id": 10, "names": ["Aventureros"]}]$j$::jsonb) AS expected(id integer, names jsonb)
LEFT JOIN public.honors_categories AS target ON target.honor_category_id = expected.id
WHERE target.honor_category_id IS NULL OR NOT expected.names ? target.name::text;

INSERT INTO identity_mismatch
SELECT 'class_modules', expected.id
FROM jsonb_to_recordset($j$[{"id": 5, "names": ["Salud y bienestar físico"]},
  {"id": 94, "names": ["Desarrollo espiritual"]},
  {"id": 95, "names": ["Desarrollo de habilidades"]}]$j$::jsonb) AS expected(id integer, names jsonb)
LEFT JOIN public.class_modules AS target ON target.module_id = expected.id
WHERE target.module_id IS NULL OR NOT expected.names ? target.name::text;

INSERT INTO identity_mismatch
SELECT 'class_sections', expected.id
FROM jsonb_to_recordset($j$[{"id": 54, "names": ["Aprender versículos de memoria y hacer reflexión"]},
  {"id": 55, "names": ["Dedicar por lo menos cinco horas en servicio a la comunidad"]},
  {"id": 56, "names": ["Ampliar la parte histórica con preguntas adicionales"]},
  {"id": 57, "names": ["Caminar ocho kilómetros y llevar un diario"]},
  {"id": 58, "names": ["Identificar 12 pájaros"]},
  {"id": 59, "names": ["Comentar el plan de 5 días"]},
  {"id": 60, "names": ["Identificar y describir 12 árboles"]},
  {"id": 61, "names": ["Hacer diferentes fuegos y describir su uso"]},
  {"id": 62, "names": ["Cocinar comida de campamento sin utensilios"]},
  {"id": 63, "names": ["Preparar una tabla con quince nudos diferentes"]},
  {"id": 177, "names": ["Actividades complementarias de hogar, hospitalidad, arreglos florales y manejo del dinero"]},
  {"id": 178, "names": ["Uso de la pañoleta"]},
  {"id": 201, "names": ["Requisitos básicos generales de la tarjeta de Aves Madrugadoras", "Requisitos básicos generales de la tarjeta de Castores"]}]$j$::jsonb) AS expected(id integer, names jsonb)
LEFT JOIN public.class_sections AS target ON target.section_id = expected.id
WHERE target.section_id IS NULL OR NOT expected.names ? target.name::text;

INSERT INTO identity_mismatch
SELECT 'districts', expected.id
FROM jsonb_to_recordset($j$[{"id": 1, "names": ["Boca del Rio"]},
  {"id": 6, "names": ["El Tejar"]},
  {"id": 8, "names": ["La Laguna"]},
  {"id": 17, "names": ["Veracruz"]}]$j$::jsonb) AS expected(id integer, names jsonb)
LEFT JOIN public.districts AS target ON target.districlub_type_id = expected.id
WHERE target.districlub_type_id IS NULL OR NOT expected.names ? target.name::text;

INSERT INTO identity_mismatch
SELECT 'local_fields', expected.id
FROM jsonb_to_recordset($j$[{"id": 1, "names": ["Asociación Chontalpa"]},
  {"id": 2, "names": ["Asociación Norte de Veracruz"]},
  {"id": 3, "names": ["Asociación Alpina"]},
  {"id": 4, "names": ["Asociación Centro de Veracruz"]},
  {"id": 5, "names": ["Asociación de los Tuxtlas"]},
  {"id": 6, "names": ["Asociación Olmeca"]},
  {"id": 7, "names": ["Asociación Sureste de Veracruz"]},
  {"id": 8, "names": ["Asociación Veracruzana del Sur"]},
  {"id": 9, "names": ["Asociación del Istmo", "Asociación del Itsmo"]},
  {"id": 10, "names": ["Asociación Pacífico Sur", "Asosiación Pacífico Sur"]},
  {"id": 11, "names": ["Asociación de Oaxaca"]}]$j$::jsonb) AS expected(id integer, names jsonb)
LEFT JOIN public.local_fields AS target ON target.local_field_id = expected.id
WHERE target.local_field_id IS NULL OR NOT expected.names ? target.name::text;

INSERT INTO identity_mismatch
SELECT 'scoring_categories', expected.id
FROM jsonb_to_recordset($j$[{"id": 1, "names": ["Asistencia"]},
  {"id": 2, "names": ["Puntualidad"]},
  {"id": 3, "names": ["Asistencia"]},
  {"id": 4, "names": ["Puntualidad"]}]$j$::jsonb) AS expected(id integer, names jsonb)
LEFT JOIN public.scoring_categories AS target ON target.scoring_category_id = expected.id
WHERE target.scoring_category_id IS NULL OR NOT expected.names ? target.name::text;

DO $$
DECLARE detail text;
BEGIN
  SELECT string_agg(table_name || ' ' || id, ', ') INTO detail FROM identity_mismatch;
  IF detail IS NOT NULL THEN
    RAISE EXCEPTION 'Ids do not match development: %', detail;
  END IF;
END $$;

-- ----------------------------------------------------------------------
-- 1. Catalogs that are empty in the target
-- ----------------------------------------------------------------------

\echo activity_types: insert 3
INSERT INTO public.activity_types
SELECT * FROM jsonb_populate_recordset(NULL::public.activity_types, $j$[{"code": "camporee", "name": "Camporee", "active": true, "created_at": "2026-03-25T15:38:16.98216+00:00", "description": "Actividad de camporee", "modified_at": "2026-03-25T15:38:16.98216+00:00", "activity_type_id": 3},
  {"code": "RECREATIONAL", "name": "Recreacional", "active": true, "created_at": "2026-03-25T15:38:16.98216+00:00", "description": "Actividad recreacional.", "modified_at": "2026-04-16T20:52:55.841+00:00", "activity_type_id": 2},
  {"code": "REGULAR", "name": "Regular", "active": true, "created_at": "2026-03-25T15:38:16.98216+00:00", "description": "Actividad regular de clubes", "modified_at": "2026-04-16T21:11:31.413+00:00", "activity_type_id": 1}]$j$::jsonb)
ON CONFLICT (activity_type_id) DO NOTHING;

\echo achievement_categories: insert 6
INSERT INTO public.achievement_categories
SELECT * FROM jsonb_populate_recordset(NULL::public.achievement_categories, $j$[{"icon": "graduation-cap", "name": "Progresión", "active": true, "created_at": "2026-04-11T00:05:09.201+00:00", "description": "Logros relacionados con la finalización de clases e investiduras", "modified_at": "2026-04-11T00:05:09.201+00:00", "display_order": 1, "achievement_category_id": 1},
  {"icon": "award", "name": "Especialidades", "active": true, "created_at": "2026-04-11T00:05:09.852+00:00", "description": "Logros relacionados con honores y especialidades obtenidas", "modified_at": "2026-04-11T00:05:09.852+00:00", "display_order": 2, "achievement_category_id": 2},
  {"icon": "calendar-check", "name": "Asistencia", "active": true, "created_at": "2026-04-11T00:05:09.932+00:00", "description": "Logros basados en la asistencia a actividades del club", "modified_at": "2026-04-11T00:05:09.932+00:00", "display_order": 3, "achievement_category_id": 3},
  {"icon": "compass", "name": "Exploración", "active": true, "created_at": "2026-04-11T00:05:10.011+00:00", "description": "Logros relacionados con la participación en camporees y eventos", "modified_at": "2026-04-11T00:05:10.011+00:00", "display_order": 4, "achievement_category_id": 4},
  {"icon": "users", "name": "Liderazgo", "active": true, "created_at": "2026-04-11T00:05:10.091+00:00", "description": "Logros relacionados con roles de liderazgo y reconocimientos", "modified_at": "2026-04-11T00:05:10.091+00:00", "display_order": 5, "achievement_category_id": 5},
  {"icon": "flame", "name": "Dedicación", "active": true, "created_at": "2026-04-11T00:05:10.173+00:00", "description": "Logros de racha y compromiso a largo plazo", "modified_at": "2026-04-11T00:05:10.173+00:00", "display_order": 6, "achievement_category_id": 6}]$j$::jsonb)
ON CONFLICT (achievement_category_id) DO NOTHING;

\echo achievements: insert 25
INSERT INTO public.achievements
SELECT * FROM jsonb_populate_recordset(NULL::public.achievements, $j$[{"name": "Explorador de Categorías", "tier": "SILVER", "type": "COLLECTION", "scope": "GLOBAL", "active": true, "points": 30, "secret": false, "criteria": {"event": "honor.validated", "target": 3, "operator": "distinct_count", "distinct_field": "category_id"}, "created_at": "2026-04-11T00:05:11.359+00:00", "repeatable": false, "category_id": 2, "description": "Obtén especialidades en al menos 3 categorías distintas.", "max_repeats": null, "modified_at": "2026-10-26T22:46:51.109+00:00", "club_type_id": null, "achievement_id": 14, "badge_image_key": "achievements/achievements/badges/14_silver.webp", "prerequisite_id": null},
  {"name": "Diversificado", "tier": "GOLD", "type": "COLLECTION", "scope": "GLOBAL", "active": true, "points": 50, "secret": false, "criteria": {"event": "honor.validated", "target": 5, "operator": "distinct_count", "distinct_field": "category_id"}, "created_at": "2026-04-11T00:05:11.441+00:00", "repeatable": false, "category_id": 2, "description": "Obtén especialidades en al menos 5 categorías distintas.", "max_repeats": null, "modified_at": "2026-10-26T22:46:51.792+00:00", "club_type_id": null, "achievement_id": 15, "badge_image_key": "achievements/achievements/badges/15_gold.webp", "prerequisite_id": null},
  {"name": "Miembro del Mes", "tier": "GOLD", "type": "MILESTONE", "scope": "GLOBAL", "active": true, "points": 50, "secret": false, "criteria": {"event": "member_of_month.awarded", "operator": "eq"}, "created_at": "2026-04-11T00:05:11.94+00:00", "repeatable": false, "category_id": 5, "description": "Sé reconocido como Miembro del Mes por tu club.", "max_repeats": null, "modified_at": "2026-10-26T22:46:55.617+00:00", "club_type_id": null, "achievement_id": 21, "badge_image_key": "achievements/achievements/badges/21_gold.webp", "prerequisite_id": null},
  {"name": "Maestro de Especialidades", "tier": "GOLD", "type": "THRESHOLD", "scope": "GLOBAL", "active": true, "points": 50, "secret": false, "criteria": {"event": "honor.validated", "target": 30, "operator": "gte"}, "created_at": "2026-04-11T00:05:11.272+00:00", "repeatable": false, "category_id": 2, "description": "Valida 30 especialidades.", "max_repeats": null, "modified_at": "2026-10-26T22:46:50.19+00:00", "club_type_id": null, "achievement_id": 13, "badge_image_key": "achievements/13.png", "prerequisite_id": null},
  {"name": "Primera Actividad", "tier": "BRONZE", "type": "THRESHOLD", "scope": "GLOBAL", "active": true, "points": 10, "secret": false, "criteria": {"event": "activity.attended", "target": 1, "operator": "gte"}, "created_at": "2026-04-11T00:05:11.525+00:00", "repeatable": false, "category_id": 3, "description": "Asiste a tu primera actividad del club.", "max_repeats": null, "modified_at": "2026-10-26T22:46:52.412+00:00", "club_type_id": null, "achievement_id": 16, "badge_image_key": "achievements/achievements/badges/16_bronze.webp", "prerequisite_id": null},
  {"name": "Participante Activo", "tier": "SILVER", "type": "THRESHOLD", "scope": "GLOBAL", "active": true, "points": 25, "secret": false, "criteria": {"event": "activity.attended", "target": 10, "operator": "gte"}, "created_at": "2026-04-11T00:05:11.608+00:00", "repeatable": false, "category_id": 3, "description": "Asiste a 10 actividades del club.", "max_repeats": null, "modified_at": "2026-10-26T22:46:53.184+00:00", "club_type_id": null, "achievement_id": 17, "badge_image_key": "achievements/achievements/badges/17_silver.webp", "prerequisite_id": null},
  {"name": "Primer Camporee", "tier": "BRONZE", "type": "THRESHOLD", "scope": "GLOBAL", "active": true, "points": 15, "secret": false, "criteria": {"event": "camporee.participated", "target": 1, "operator": "gte"}, "created_at": "2026-04-11T00:05:11.693+00:00", "repeatable": false, "category_id": 4, "description": "Participa en tu primer camporee.", "max_repeats": null, "modified_at": "2026-10-26T22:46:53.733+00:00", "club_type_id": null, "achievement_id": 18, "badge_image_key": "achievements/achievements/badges/18_bronze.webp", "prerequisite_id": null},
  {"name": "Veterano de Camporees", "tier": "SILVER", "type": "THRESHOLD", "scope": "GLOBAL", "active": true, "points": 35, "secret": false, "criteria": {"event": "camporee.participated", "target": 5, "operator": "gte"}, "created_at": "2026-04-11T00:05:11.775+00:00", "repeatable": false, "category_id": 4, "description": "Participa en 5 camporees. Requiere haber completado \"Primer Camporee\".", "max_repeats": null, "modified_at": "2026-10-26T22:46:54.389+00:00", "club_type_id": null, "achievement_id": 19, "badge_image_key": "achievements/achievements/badges/19_silver.webp", "prerequisite_id": 18},
  {"name": "Leyenda Viviente", "tier": "DIAMOND", "type": "COMPOUND", "scope": "GLOBAL", "active": true, "points": 200, "secret": true, "criteria": {"logic": "AND", "conditions": [{"event": "honor.validated", "target": 10, "operator": "gte"},
  {"event": "activity.attended", "target": 16, "operator": "streak", "streak_unit": "week"},
  {"event": "camporee.participated", "target": 2, "operator": "gte"}]}, "created_at": "2026-04-11T00:05:12.267+00:00", "repeatable": false, "category_id": 6, "description": "El logro secreto. Obtén 10 honores, mantén una racha de 16 semanas y participa en 2 camporees.", "max_repeats": null, "modified_at": "2026-12-18T22:19:42.706+00:00", "club_type_id": null, "achievement_id": 25, "badge_image_key": "achievements/achievements/badges/25_diamond.webp", "prerequisite_id": null},
  {"name": "Primer Paso", "tier": "BRONZE", "type": "THRESHOLD", "scope": "GLOBAL", "active": true, "points": 10, "secret": false, "criteria": {"event": "class.started", "target": 1, "operator": "gte"}, "created_at": "2026-04-11T00:05:10.262+00:00", "repeatable": false, "category_id": 1, "description": "Inscríbete en tu primera clase del club.", "max_repeats": null, "modified_at": "2026-10-26T22:46:41.774+00:00", "club_type_id": null, "achievement_id": 1, "badge_image_key": "achievements/1.png", "prerequisite_id": null},
  {"name": "Primera Investidura Aventurero", "tier": "BRONZE", "type": "THRESHOLD", "scope": "GLOBAL", "active": true, "points": 20, "secret": false, "criteria": {"event": "class.completed", "target": 1, "filters": {"club_type_id": 1}, "operator": "gte"}, "created_at": "2026-04-11T00:05:10.359+00:00", "repeatable": false, "category_id": 1, "description": "Completa tu primera investidura como Aventurero.", "max_repeats": null, "modified_at": "2026-10-26T22:46:42.438+00:00", "club_type_id": null, "achievement_id": 2, "badge_image_key": "achievements/2.png", "prerequisite_id": null},
  {"name": "Aventurero Avanzado", "tier": "SILVER", "type": "THRESHOLD", "scope": "GLOBAL", "active": true, "points": 40, "secret": false, "criteria": {"event": "class.completed", "target": 3, "filters": {"club_type_id": 1}, "operator": "gte"}, "created_at": "2026-04-11T00:05:10.438+00:00", "repeatable": false, "category_id": 1, "description": "Completa 3 investiduras como Aventurero.", "max_repeats": null, "modified_at": "2026-12-18T22:17:35.996+00:00", "club_type_id": null, "achievement_id": 3, "badge_image_key": "achievements/3.png", "prerequisite_id": 2},
  {"name": "Aventurero Completo", "tier": "GOLD", "type": "THRESHOLD", "scope": "GLOBAL", "active": true, "points": 75, "secret": false, "criteria": {"event": "class.completed", "target": 6, "filters": {"club_type_id": 1}, "operator": "gte"}, "created_at": "2026-04-11T00:05:10.521+00:00", "repeatable": false, "category_id": 1, "description": "Completa las 6 investiduras de Aventureros.", "max_repeats": null, "modified_at": "2026-10-26T22:46:43.736+00:00", "club_type_id": null, "achievement_id": 4, "badge_image_key": "achievements/4.png", "prerequisite_id": 3},
  {"name": "Conquistador Completo", "tier": "GOLD", "type": "THRESHOLD", "scope": "GLOBAL", "active": true, "points": 75, "secret": false, "criteria": {"event": "class.completed", "target": 6, "filters": {"club_type_id": 2}, "operator": "gte"}, "created_at": "2026-04-11T00:05:10.775+00:00", "repeatable": false, "category_id": 1, "description": "Completa las 6 investiduras de Conquistadores.", "max_repeats": null, "modified_at": "2026-10-26T22:46:45.904+00:00", "club_type_id": null, "achievement_id": 7, "badge_image_key": "achievements/7.png", "prerequisite_id": 6},
  {"name": "De Conquistador a Guía Mayor", "tier": "PLATINUM", "type": "COMPOUND", "scope": "GLOBAL", "active": true, "points": 100, "secret": false, "criteria": {"logic": "AND", "conditions": [{"event": "class.completed", "target": 6, "filters": {"club_type_id": 2}, "operator": "gte"},
  {"event": "class.completed", "target": 1, "filters": {"club_type_id": 3}, "operator": "gte"}]}, "created_at": "2026-04-11T00:05:11.027+00:00", "repeatable": false, "category_id": 1, "description": "Completaste todas las investiduras de Conquistadores e iniciaste tu camino como Guía Mayor.", "max_repeats": null, "modified_at": "2026-10-26T22:46:47.806+00:00", "club_type_id": null, "achievement_id": 10, "badge_image_key": "achievements/10.png", "prerequisite_id": 7},
  {"name": "Guía Mayor Investido", "tier": "PLATINUM", "type": "THRESHOLD", "scope": "GLOBAL", "active": true, "points": 100, "secret": false, "criteria": {"event": "class.completed", "target": 1, "filters": {"club_type_id": 3}, "operator": "gte"}, "created_at": "2026-04-11T00:05:10.858+00:00", "repeatable": false, "category_id": 1, "description": "Completa la investidura de Guía Mayor.", "max_repeats": null, "modified_at": "2026-10-26T22:46:46.504+00:00", "club_type_id": null, "achievement_id": 8, "badge_image_key": "achievements/8.png", "prerequisite_id": null},
  {"name": "Conquistador Avanzado", "tier": "SILVER", "type": "THRESHOLD", "scope": "GLOBAL", "active": true, "points": 40, "secret": false, "criteria": {"event": "class.completed", "target": 3, "filters": {"club_type_id": 2}, "operator": "gte"}, "created_at": "2026-04-11T00:05:10.691+00:00", "repeatable": false, "category_id": 1, "description": "Completa 3 investiduras como Conquistador.", "max_repeats": null, "modified_at": "2026-10-26T22:46:45.231+00:00", "club_type_id": null, "achievement_id": 6, "badge_image_key": "achievements/6.png", "prerequisite_id": 5},
  {"name": "Primera Investidura Conquistador", "tier": "BRONZE", "type": "THRESHOLD", "scope": "GLOBAL", "active": true, "points": 20, "secret": false, "criteria": {"event": "class.completed", "target": 1, "filters": {"club_type_id": 2}, "operator": "gte"}, "created_at": "2026-04-11T00:05:10.61+00:00", "repeatable": false, "category_id": 1, "description": "Completa tu primera investidura como Conquistador.", "max_repeats": null, "modified_at": "2026-10-26T22:46:44.354+00:00", "club_type_id": null, "achievement_id": 5, "badge_image_key": "achievements/5.png", "prerequisite_id": null},
  {"name": "Explorador Total", "tier": "PLATINUM", "type": "COMPOUND", "scope": "GLOBAL", "active": true, "points": 100, "secret": false, "criteria": {"logic": "AND", "conditions": [{"event": "honor.validated", "target": 5, "operator": "gte"},
  {"event": "camporee.participated", "target": 1, "operator": "gte"},
  {"event": "activity.attended", "target": 20, "operator": "gte"}]}, "created_at": "2026-04-11T00:05:11.857+00:00", "repeatable": false, "category_id": 4, "description": "Obtén 5 especialidades, participa en 1 camporee y asiste a 20 actividades. El máximo explorador del club.", "max_repeats": null, "modified_at": "2026-10-26T22:46:54.94+00:00", "club_type_id": null, "achievement_id": 20, "badge_image_key": "achievements/achievements/badges/20_platinum.webp", "prerequisite_id": null},
  {"name": "Fiel", "tier": "SILVER", "type": "STREAK", "scope": "GLOBAL", "active": true, "points": 30, "secret": false, "criteria": {"event": "activity.attended", "target": 4, "operator": "streak", "streak_unit": "week"}, "created_at": "2026-04-11T00:05:12.02+00:00", "repeatable": false, "category_id": 6, "description": "Asiste a actividades durante 4 semanas consecutivas.", "max_repeats": null, "modified_at": "2026-10-26T22:46:56.32+00:00", "club_type_id": null, "achievement_id": 22, "badge_image_key": "achievements/achievements/badges/22_silver.webp", "prerequisite_id": null},
  {"name": "Inquebrantable", "tier": "GOLD", "type": "STREAK", "scope": "GLOBAL", "active": true, "points": 60, "secret": false, "criteria": {"event": "activity.attended", "target": 8, "operator": "streak", "streak_unit": "week"}, "created_at": "2026-04-11T00:05:12.105+00:00", "repeatable": false, "category_id": 6, "description": "Asiste a actividades durante 8 semanas consecutivas.", "max_repeats": null, "modified_at": "2026-10-26T22:46:56.91+00:00", "club_type_id": null, "achievement_id": 23, "badge_image_key": "achievements/achievements/badges/23_gold.webp", "prerequisite_id": null},
  {"name": "Leyenda", "tier": "PLATINUM", "type": "STREAK", "scope": "GLOBAL", "active": true, "points": 100, "secret": false, "criteria": {"event": "activity.attended", "target": 16, "operator": "streak", "streak_unit": "week"}, "created_at": "2026-04-11T00:05:12.186+00:00", "repeatable": false, "category_id": 6, "description": "Asiste a actividades durante 16 semanas consecutivas sin faltar.", "max_repeats": null, "modified_at": "2026-10-26T22:46:57.565+00:00", "club_type_id": null, "achievement_id": 24, "badge_image_key": "achievements/achievements/badges/24_platinum.webp", "prerequisite_id": null},
  {"name": "De Aventurero a Conquistador", "tier": "GOLD", "type": "COMPOUND", "scope": "GLOBAL", "active": true, "points": 60, "secret": false, "criteria": {"logic": "AND", "conditions": [{"event": "class.completed", "target": 6, "filters": {"club_type_id": 1}, "operator": "gte"},
  {"event": "class.completed", "target": 1, "filters": {"club_type_id": 2}, "operator": "gte"}]}, "created_at": "2026-04-11T00:05:10.944+00:00", "repeatable": false, "category_id": 1, "description": "Completaste todas las investiduras de Aventureros e iniciaste tu camino como Conquistador.", "max_repeats": null, "modified_at": "2026-10-26T22:46:47.165+00:00", "club_type_id": null, "achievement_id": 9, "badge_image_key": "achievements/9.png", "prerequisite_id": 4},
  {"name": "Primera Especialidad", "tier": "BRONZE", "type": "THRESHOLD", "scope": "GLOBAL", "active": true, "points": 10, "secret": false, "criteria": {"event": "honor.validated", "target": 1, "operator": "gte"}, "created_at": "2026-04-11T00:05:11.11+00:00", "repeatable": false, "category_id": 2, "description": "Valida tu primera especialidad en el club.", "max_repeats": null, "modified_at": "2026-10-26T22:46:48.432+00:00", "club_type_id": null, "achievement_id": 11, "badge_image_key": "achievements/11.png", "prerequisite_id": null},
  {"name": "Coleccionista", "tier": "SILVER", "type": "THRESHOLD", "scope": "GLOBAL", "active": true, "points": 25, "secret": false, "criteria": {"event": "honor.validated", "target": 15, "operator": "gte"}, "created_at": "2026-04-11T00:05:11.19+00:00", "repeatable": false, "category_id": 2, "description": "Valida 15 especialidades.", "max_repeats": null, "modified_at": "2026-10-26T22:46:49.063+00:00", "club_type_id": null, "achievement_id": 12, "badge_image_key": "achievements/12.png", "prerequisite_id": null}]$j$::jsonb)
ON CONFLICT (achievement_id) DO NOTHING;

\echo ranking_tiers: insert 4
INSERT INTO public.ranking_tiers
SELECT * FROM jsonb_populate_recordset(NULL::public.ranking_tiers, $j$[{"icon": "diamond", "name": "Diamante", "slug": "diamante", "color": "#7DD3FC", "active": true, "created_at": "2026-05-29T15:54:10.198079+00:00", "sort_order": 1, "updated_at": "2026-05-29T15:54:10.198079+00:00", "band_percentage": 5.0, "ranking_tier_id": "6d5ba6a4-2c3c-46b5-a7f0-591ad00f5ac9"},
  {"icon": "medal", "name": "Oro", "slug": "oro", "color": "#F59E0B", "active": true, "created_at": "2026-05-29T15:54:10.198079+00:00", "sort_order": 2, "updated_at": "2026-05-29T15:54:10.198079+00:00", "band_percentage": 10.0, "ranking_tier_id": "a46629a8-3cef-4f97-9c3d-056fb7971bd9"},
  {"icon": "award", "name": "Plata", "slug": "plata", "color": "#A8A29E", "active": true, "created_at": "2026-05-29T15:54:10.198079+00:00", "sort_order": 3, "updated_at": "2026-05-29T15:54:10.198079+00:00", "band_percentage": 15.0, "ranking_tier_id": "11aec6e9-2e25-440c-82ec-ca2c5c4acc2e"},
  {"icon": "badge", "name": "Bronce", "slug": "bronce", "color": "#B45309", "active": true, "created_at": "2026-05-29T15:54:10.198079+00:00", "sort_order": 4, "updated_at": "2026-05-29T15:54:10.198079+00:00", "band_percentage": 20.0, "ranking_tier_id": "7b56a686-d0b6-4556-a388-ee2102f90ba8"}]$j$::jsonb)
ON CONFLICT (ranking_tier_id) DO NOTHING;

\echo resource_categories: insert 4
INSERT INTO public.resource_categories
SELECT * FROM jsonb_populate_recordset(NULL::public.resource_categories, $j$[{"name": "Materiales de clase", "active": true, "created_at": "2026-05-13T16:32:34.991+00:00", "description": "Materiales destinados al desarrollo de la clase de clubes.", "modified_at": "2026-05-13T16:32:34.991+00:00", "resource_category_id": 1},
  {"name": "Materiales de especialidad", "active": true, "created_at": "2026-05-13T16:33:07.315+00:00", "description": "Materiales destinados para las distintas especialidades", "modified_at": "2026-05-13T16:33:07.315+00:00", "resource_category_id": 2},
  {"name": "Administración del club", "active": true, "created_at": "2026-05-13T16:33:32.574+00:00", "description": "Materiales destinados a la administración del club", "modified_at": "2026-05-13T16:33:32.574+00:00", "resource_category_id": 3},
  {"name": "Recursos generales", "active": true, "created_at": "2026-05-29T15:33:04.052+00:00", "description": "Recursos generales para cualquier tipo de club.", "modified_at": "2026-05-29T15:33:04.052+00:00", "resource_category_id": 4}]$j$::jsonb)
ON CONFLICT (resource_category_id) DO NOTHING;

\echo inventory_categories: insert 8
INSERT INTO public.inventory_categories
SELECT * FROM jsonb_populate_recordset(NULL::public.inventory_categories, $j$[{"icon": 0, "name": "Cocina", "active": true, "created_at": "2026-04-01T12:23:11.66471+00:00", "modified_at": "2026-04-01T12:23:11.66471+00:00", "inventory_category_id": 2},
  {"icon": 0, "name": "Uniformes", "active": true, "created_at": "2026-04-01T12:23:11.66471+00:00", "modified_at": "2026-04-01T12:23:11.66471+00:00", "inventory_category_id": 3},
  {"icon": 0, "name": "Herramientas", "active": true, "created_at": "2026-04-01T12:23:11.66471+00:00", "modified_at": "2026-04-01T12:23:11.66471+00:00", "inventory_category_id": 4},
  {"icon": 0, "name": "Primeros Auxilios", "active": true, "created_at": "2026-04-01T12:23:11.66471+00:00", "modified_at": "2026-04-01T12:23:11.66471+00:00", "inventory_category_id": 5},
  {"icon": 0, "name": "Deportes", "active": true, "created_at": "2026-04-01T12:23:11.66471+00:00", "modified_at": "2026-04-01T12:23:11.66471+00:00", "inventory_category_id": 6},
  {"icon": 0, "name": "Comunicación", "active": true, "created_at": "2026-04-01T12:23:11.66471+00:00", "modified_at": "2026-04-01T12:23:11.66471+00:00", "inventory_category_id": 7},
  {"icon": 0, "name": "Oficina", "active": true, "created_at": "2026-04-01T12:23:11.66471+00:00", "modified_at": "2026-04-01T12:23:11.66471+00:00", "inventory_category_id": 8},
  {"icon": 0, "name": "Campamento", "active": true, "created_at": "2026-04-01T12:23:11.66471+00:00", "modified_at": "2026-04-01T12:23:11.66471+00:00", "inventory_category_id": 1}]$j$::jsonb)
ON CONFLICT (inventory_category_id) DO NOTHING;

\echo certifications: insert 1
INSERT INTO public.certifications
SELECT * FROM jsonb_populate_recordset(NULL::public.certifications, $j$[{"name": "Capacitación básica para el personal del Club de Conquistadores", "active": true, "created_at": "2026-08-12T15:05:46.103+00:00", "description": "Capacitación básica requerida para el personal (directiva y consejería) del Club de Conquistadores. Cubre estilos de enseñanza y aprendizaje, atención a necesidades especiales, valores cristianos, objetivos de investidura, aplicaciones prácticas, enseñanza de honores y disciplina del club.", "modified_at": "2026-08-12T15:06:15.065+00:00", "material_url": null, "duration_hours": null, "certification_id": 2}]$j$::jsonb)
ON CONFLICT (certification_id) DO NOTHING;

\echo certification_versions: insert 1
INSERT INTO public.certification_versions
SELECT * FROM jsonb_populate_recordset(NULL::public.certification_versions, $j$[{"title": "Capacitación básica para el personal del Club de Conquistadores", "active": true, "status": "PUBLISHED", "created_at": "2026-08-12T15:05:46.261+00:00", "retired_at": null, "description": "Capacitación básica requerida para el personal (directiva y consejería) del Club de Conquistadores. Cubre estilos de enseñanza y aprendizaje, atención a necesidades especiales, valores cristianos, objetivos de investidura, aplicaciones prácticas, enseñanza de honores y disciplina del club.", "modified_at": "2026-08-12T15:05:55.553+00:00", "published_at": "2026-08-12T15:05:55.544+00:00", "version_number": 1, "published_by_id": null, "certification_id": 2, "max_duration_months": 24, "min_duration_months": 12, "certification_version_id": 2}]$j$::jsonb)
ON CONFLICT (certification_version_id) DO NOTHING;

\echo certification_eligibility_rules: insert 3
INSERT INTO public.certification_eligibility_rules
SELECT * FROM jsonb_populate_recordset(NULL::public.certification_eligibility_rules, $j$[{"active": true, "role_id": null, "class_id": null, "rule_type": "MIN_AGE", "created_at": "2026-08-12T15:05:46.42+00:00", "sort_order": 0, "modified_at": "2026-08-12T15:06:15.299+00:00", "club_type_id": null, "configuration": {"min_age": 18}, "eligibility_rule_id": 4, "certification_version_id": 2},
  {"active": true, "role_id": null, "class_id": null, "rule_type": "BAPTIZED", "created_at": "2026-08-12T15:05:46.573+00:00", "sort_order": 1, "modified_at": "2026-08-12T15:06:15.451+00:00", "club_type_id": null, "configuration": {}, "eligibility_rule_id": 5, "certification_version_id": 2},
  {"active": true, "role_id": null, "class_id": 13, "rule_type": "INVESTED_CLASS", "created_at": "2026-08-12T15:05:46.729+00:00", "sort_order": 2, "modified_at": "2026-08-12T15:06:15.605+00:00", "club_type_id": null, "configuration": {}, "eligibility_rule_id": 6, "certification_version_id": 2}]$j$::jsonb)
ON CONFLICT (eligibility_rule_id) DO NOTHING;

\echo certification_modules: insert 8
INSERT INTO public.certification_modules
SELECT * FROM jsonb_populate_recordset(NULL::public.certification_modules, $j$[{"name": "Estilos de enseñanza", "active": true, "module_id": 5, "created_at": "2026-08-12T15:05:48.076+00:00", "sort_order": 0, "description": "Comprensión y aplicación de los principales estilos de enseñanza usados en el club.", "modified_at": "2026-08-12T15:06:16.717+00:00", "certification_id": 2, "certification_version_id": 2},
  {"name": "Estilos de aprendizaje", "active": true, "module_id": 6, "created_at": "2026-08-12T15:05:48.832+00:00", "sort_order": 1, "description": "Identificación de los estilos de aprendizaje de los miembros del club.", "modified_at": "2026-08-12T15:06:17.467+00:00", "certification_id": 2, "certification_version_id": 2},
  {"name": "Necesidades especiales", "active": true, "module_id": 7, "created_at": "2026-08-12T15:05:49.286+00:00", "sort_order": 2, "description": "Atención a miembros con necesidades especiales dentro del club.", "modified_at": "2026-08-12T15:06:17.913+00:00", "certification_id": 2, "certification_version_id": 2},
  {"name": "Valores cristianos", "active": true, "module_id": 8, "created_at": "2026-08-12T15:05:50.342+00:00", "sort_order": 3, "description": "Enseñanza y práctica de valores cristianos en el club.", "modified_at": "2026-08-12T15:06:18.963+00:00", "certification_id": 2, "certification_version_id": 2},
  {"name": "Objetivos de investidura", "active": true, "module_id": 9, "created_at": "2026-08-12T15:05:51.244+00:00", "sort_order": 4, "description": "Comprensión de los objetivos de la investidura de clases progresivas.", "modified_at": "2026-08-12T15:06:19.855+00:00", "certification_id": 2, "certification_version_id": 2},
  {"name": "Aplicaciones prácticas", "active": true, "module_id": 10, "created_at": "2026-08-12T15:05:52.311+00:00", "sort_order": 5, "description": "Planeación y ejecución de aplicaciones prácticas en el club.", "modified_at": "2026-08-12T15:06:20.892+00:00", "certification_id": 2, "certification_version_id": 2},
  {"name": "Enseñanza de honores", "active": true, "module_id": 11, "created_at": "2026-08-12T15:05:53.37+00:00", "sort_order": 6, "description": "Metodología para la enseñanza de honores dentro del club.", "modified_at": "2026-08-12T15:06:21.939+00:00", "certification_id": 2, "certification_version_id": 2},
  {"name": "Disciplina", "active": true, "module_id": 12, "created_at": "2026-08-12T15:05:54.269+00:00", "sort_order": 7, "description": "Manejo de la disciplina y protección de los miembros del club.", "modified_at": "2026-08-12T15:06:22.827+00:00", "certification_id": 2, "certification_version_id": 2}]$j$::jsonb)
ON CONFLICT (module_id) DO NOTHING;

\echo certification_sections: insert 19
INSERT INTO public.certification_sections
SELECT * FROM jsonb_populate_recordset(NULL::public.certification_sections, $j$[{"name": "Cuadro comparativo de estilos de enseñanza", "active": true, "required": true, "module_id": 5, "created_at": "2026-08-12T15:05:48.23+00:00", "section_id": 9, "sort_order": 0, "description": null, "modified_at": "2026-08-12T15:06:16.87+00:00", "instructions": "Elaborar un cuadro comparativo de los principales estilos de enseñanza aplicables al Club de Conquistadores."},
  {"name": "Honor relacionado con estilos de enseñanza", "active": true, "required": true, "module_id": 5, "created_at": "2026-08-12T15:05:48.532+00:00", "section_id": 10, "sort_order": 1, "description": null, "modified_at": "2026-08-12T15:06:17.17+00:00", "instructions": "Cursar y reportar un honor relacionado con estilos de enseñanza en el contexto de club."},
  {"name": "Evaluación escrita de estilos de aprendizaje", "active": true, "required": true, "module_id": 6, "created_at": "2026-08-12T15:05:48.982+00:00", "section_id": 11, "sort_order": 0, "description": null, "modified_at": "2026-08-12T15:06:17.615+00:00", "instructions": "Responder la evaluación escrita sobre estilos de aprendizaje."},
  {"name": "Honor de necesidades especiales", "active": true, "required": true, "module_id": 7, "created_at": "2026-08-12T15:05:49.436+00:00", "section_id": 12, "sort_order": 0, "description": null, "modified_at": "2026-08-12T15:06:18.061+00:00", "instructions": "Cursar y reportar un honor relacionado con la atención a necesidades especiales."},
  {"name": "Plan adaptado", "active": true, "required": true, "module_id": 7, "created_at": "2026-08-12T15:05:49.739+00:00", "section_id": 13, "sort_order": 1, "description": null, "modified_at": "2026-08-12T15:06:18.367+00:00", "instructions": "Elaborar un plan adaptado para un miembro del club con necesidades especiales."},
  {"name": "Informe de entrevista", "active": true, "required": true, "module_id": 7, "created_at": "2026-08-12T15:05:50.043+00:00", "section_id": 14, "sort_order": 2, "description": null, "modified_at": "2026-08-12T15:06:18.669+00:00", "instructions": "Realizar una entrevista relacionada con necesidades especiales y documentar los hallazgos."},
  {"name": "Análisis de valores cristianos", "active": true, "required": true, "module_id": 8, "created_at": "2026-08-12T15:05:50.491+00:00", "section_id": 15, "sort_order": 0, "description": null, "modified_at": "2026-08-12T15:06:19.112+00:00", "instructions": "Elaborar un análisis sobre la enseñanza de valores cristianos en el club."},
  {"name": "Actividades de valores cristianos", "active": true, "required": true, "module_id": 8, "created_at": "2026-08-12T15:05:50.793+00:00", "section_id": 16, "sort_order": 1, "description": null, "modified_at": "2026-08-12T15:06:19.406+00:00", "instructions": "Realizar y vincular dos actividades que demuestren la enseñanza de valores cristianos."},
  {"name": "Ensayo sobre objetivos de investidura", "active": true, "required": true, "module_id": 9, "created_at": "2026-08-12T15:05:51.394+00:00", "section_id": 17, "sort_order": 0, "description": null, "modified_at": "2026-08-12T15:06:20.003+00:00", "instructions": "Redactar un ensayo sobre los objetivos de la investidura en el club."},
  {"name": "Métodos para alcanzar los objetivos de investidura", "active": true, "required": true, "module_id": 9, "created_at": "2026-08-12T15:05:51.709+00:00", "section_id": 18, "sort_order": 1, "description": null, "modified_at": "2026-08-12T15:06:20.299+00:00", "instructions": "Describir tres métodos distintos para ayudar a los miembros a alcanzar los objetivos de investidura."},
  {"name": "Plan anual de aplicaciones prácticas", "active": true, "required": true, "module_id": 10, "created_at": "2026-08-12T15:05:52.468+00:00", "section_id": 19, "sort_order": 0, "description": null, "modified_at": "2026-08-12T15:06:21.04+00:00", "instructions": "Elaborar el plan anual de aplicaciones prácticas del club."},
  {"name": "Presentación o evidencia de aplicación práctica", "active": true, "required": true, "module_id": 10, "created_at": "2026-08-12T15:05:52.771+00:00", "section_id": 20, "sort_order": 1, "description": null, "modified_at": "2026-08-12T15:06:21.336+00:00", "instructions": "Presentar o adjuntar evidencia de una aplicación práctica realizada con el club."},
  {"name": "Honor de Contabilidad", "active": true, "required": true, "module_id": 10, "created_at": "2026-08-12T15:05:53.072+00:00", "section_id": 21, "sort_order": 2, "description": null, "modified_at": "2026-08-12T15:06:21.636+00:00", "instructions": "Cursar el honor de Contabilidad."},
  {"name": "Síntesis de enseñanza de honores", "active": true, "required": true, "module_id": 11, "created_at": "2026-08-12T15:05:53.519+00:00", "section_id": 22, "sort_order": 0, "description": null, "modified_at": "2026-08-12T15:06:22.087+00:00", "instructions": "Elaborar una síntesis sobre la metodología de enseñanza de honores en el club."},
  {"name": "Enseñanza de un honor nuevo", "active": true, "required": true, "module_id": 11, "created_at": "2026-08-12T15:05:53.817+00:00", "section_id": 23, "sort_order": 1, "description": null, "modified_at": "2026-08-12T15:06:22.385+00:00", "instructions": "Enseñar un honor nuevo (no cursado previamente) a un grupo del club."},
  {"name": "Honor Anti-bullying I", "active": true, "required": true, "module_id": 12, "created_at": "2026-08-12T15:05:54.418+00:00", "section_id": 24, "sort_order": 0, "description": null, "modified_at": "2026-08-12T15:06:22.974+00:00", "instructions": "Cursar el honor Anti-bullying I."},
  {"name": "Plan de comportamiento", "active": true, "required": true, "module_id": 12, "created_at": "2026-08-12T15:05:54.719+00:00", "section_id": 25, "sort_order": 1, "description": null, "modified_at": "2026-08-12T15:06:23.271+00:00", "instructions": "Elaborar un plan de comportamiento y disciplina para el club."},
  {"name": "Diez reglas de disciplina del club", "active": true, "required": true, "module_id": 12, "created_at": "2026-08-12T15:05:55.017+00:00", "section_id": 26, "sort_order": 2, "description": null, "modified_at": "2026-08-12T15:06:23.568+00:00", "instructions": "Redactar diez reglas de disciplina aplicables al club."},
  {"name": "Constancia de base de datos de miembros y padres", "active": true, "required": true, "module_id": 12, "created_at": "2026-08-12T15:05:55.317+00:00", "section_id": 27, "sort_order": 3, "description": null, "modified_at": "2026-08-12T15:06:23.865+00:00", "instructions": "Confirmar el uso de la base de datos institucional de miembros y padres del club."}]$j$::jsonb)
ON CONFLICT (section_id) DO NOTHING;

\echo certification_requirement_components: insert 23
INSERT INTO public.certification_requirement_components
SELECT * FROM jsonb_populate_recordset(NULL::public.certification_requirement_components, $j$[{"label": "Cuadro comparativo", "active": true, "honor_id": null, "required": true, "created_at": "2026-08-12T15:05:48.383+00:00", "section_id": 9, "sort_order": 0, "modified_at": "2026-08-12T15:06:17.023+00:00", "component_id": 9, "instructions": "Describir y comparar al menos tres estilos de enseñanza, sus ventajas y contextos de uso.", "configuration": {"min_length": 100}, "component_type": "TEXT_RESPONSE", "activity_type_id": null},
  {"label": "Honor cursado", "active": true, "honor_id": null, "required": true, "created_at": "2026-08-12T15:05:48.683+00:00", "section_id": 10, "sort_order": 0, "modified_at": "2026-08-12T15:06:17.319+00:00", "component_id": 10, "instructions": "Indicar el nombre del honor cursado relacionado con estilos de enseñanza y describir brevemente lo aprendido.", "configuration": {"min_length": 30}, "component_type": "TEXT_RESPONSE", "activity_type_id": null},
  {"label": "Método 1", "active": true, "honor_id": null, "required": true, "created_at": "2026-08-12T15:05:51.858+00:00", "section_id": 18, "sort_order": 0, "modified_at": "2026-08-12T15:06:20.447+00:00", "component_id": 19, "instructions": "Describir el primer método utilizado.", "configuration": {"min_length": 30}, "component_type": "TEXT_RESPONSE", "activity_type_id": null},
  {"label": "Evaluación escrita", "active": true, "honor_id": null, "required": true, "created_at": "2026-08-12T15:05:49.133+00:00", "section_id": 11, "sort_order": 0, "modified_at": "2026-08-12T15:06:17.763+00:00", "component_id": 11, "instructions": "Responder por escrito la evaluación sobre estilos de aprendizaje (visual, auditivo, kinestésico, etc.).", "configuration": {"min_length": 100}, "component_type": "TEXT_RESPONSE", "activity_type_id": null},
  {"label": "Honor cursado", "active": true, "honor_id": null, "required": true, "created_at": "2026-08-12T15:05:49.588+00:00", "section_id": 12, "sort_order": 0, "modified_at": "2026-08-12T15:06:18.21+00:00", "component_id": 12, "instructions": "Indicar el nombre del honor cursado relacionado con necesidades especiales y describir brevemente lo aprendido.", "configuration": {"min_length": 30}, "component_type": "TEXT_RESPONSE", "activity_type_id": null},
  {"label": "Plan adaptado", "active": true, "honor_id": null, "required": true, "created_at": "2026-08-12T15:05:49.891+00:00", "section_id": 13, "sort_order": 0, "modified_at": "2026-08-12T15:06:18.521+00:00", "component_id": 13, "instructions": "Adjuntar el plan adaptado elaborado para un miembro con necesidades especiales (imagen o PDF).", "configuration": {"max_files": 1, "allowed_mime_types": ["image/jpeg", "image/png", "image/webp", "application/pdf"]}, "component_type": "FILE_EVIDENCE", "activity_type_id": null},
  {"label": "Informe de entrevista", "active": true, "honor_id": null, "required": true, "created_at": "2026-08-12T15:05:50.193+00:00", "section_id": 14, "sort_order": 0, "modified_at": "2026-08-12T15:06:18.818+00:00", "component_id": 14, "instructions": "Adjuntar el informe de la entrevista realizada (imagen o PDF).", "configuration": {"max_files": 1, "allowed_mime_types": ["image/jpeg", "image/png", "image/webp", "application/pdf"]}, "component_type": "FILE_EVIDENCE", "activity_type_id": null},
  {"label": "Análisis", "active": true, "honor_id": null, "required": true, "created_at": "2026-08-12T15:05:50.642+00:00", "section_id": 15, "sort_order": 0, "modified_at": "2026-08-12T15:06:19.259+00:00", "component_id": 15, "instructions": "Redactar un análisis sobre cómo se enseñan y viven los valores cristianos en el club.", "configuration": {"min_length": 150}, "component_type": "TEXT_RESPONSE", "activity_type_id": null},
  {"label": "Actividad 1", "active": true, "honor_id": null, "required": true, "created_at": "2026-08-12T15:05:50.946+00:00", "section_id": 16, "sort_order": 0, "modified_at": "2026-08-12T15:06:19.556+00:00", "component_id": 16, "instructions": "Vincular la primera actividad realizada que demuestre la enseñanza de valores cristianos.", "configuration": {}, "component_type": "LINKED_ACTIVITY", "activity_type_id": 3},
  {"label": "Actividad 2", "active": true, "honor_id": null, "required": true, "created_at": "2026-08-12T15:05:51.095+00:00", "section_id": 16, "sort_order": 1, "modified_at": "2026-08-12T15:06:19.707+00:00", "component_id": 17, "instructions": "Vincular la segunda actividad realizada que demuestre la enseñanza de valores cristianos.", "configuration": {}, "component_type": "LINKED_ACTIVITY", "activity_type_id": 3},
  {"label": "Ensayo", "active": true, "honor_id": null, "required": true, "created_at": "2026-08-12T15:05:51.559+00:00", "section_id": 17, "sort_order": 0, "modified_at": "2026-08-12T15:06:20.154+00:00", "component_id": 18, "instructions": "Redactar un ensayo sobre la importancia y los objetivos de la investidura de clases progresivas.", "configuration": {"min_length": 200}, "component_type": "TEXT_RESPONSE", "activity_type_id": null},
  {"label": "Método 2", "active": true, "honor_id": null, "required": true, "created_at": "2026-08-12T15:05:52.009+00:00", "section_id": 18, "sort_order": 1, "modified_at": "2026-08-12T15:06:20.594+00:00", "component_id": 20, "instructions": "Describir el segundo método utilizado.", "configuration": {"min_length": 30}, "component_type": "TEXT_RESPONSE", "activity_type_id": null},
  {"label": "Método 3", "active": true, "honor_id": null, "required": true, "created_at": "2026-08-12T15:05:52.16+00:00", "section_id": 18, "sort_order": 2, "modified_at": "2026-08-12T15:06:20.745+00:00", "component_id": 21, "instructions": "Describir el tercer método utilizado.", "configuration": {"min_length": 30}, "component_type": "TEXT_RESPONSE", "activity_type_id": null},
  {"label": "Plan anual", "active": true, "honor_id": null, "required": true, "created_at": "2026-08-12T15:05:52.618+00:00", "section_id": 19, "sort_order": 0, "modified_at": "2026-08-12T15:06:21.189+00:00", "component_id": 22, "instructions": "Elaborar el plan anual de aplicaciones prácticas del club, incluyendo actividades y responsables.", "configuration": {"min_length": 150}, "component_type": "TEXT_RESPONSE", "activity_type_id": null},
  {"label": "Presentación o evidencia", "active": true, "honor_id": null, "required": true, "created_at": "2026-08-12T15:05:52.922+00:00", "section_id": 20, "sort_order": 0, "modified_at": "2026-08-12T15:06:21.487+00:00", "component_id": 23, "instructions": "Adjuntar la presentación o evidencia de la aplicación práctica realizada (imagen o PDF).", "configuration": {"max_files": 3, "allowed_mime_types": ["image/jpeg", "image/png", "image/webp", "application/pdf"]}, "component_type": "FILE_EVIDENCE", "activity_type_id": null},
  {"label": "Honor de Contabilidad", "active": true, "honor_id": null, "required": true, "created_at": "2026-08-12T15:05:53.221+00:00", "section_id": 21, "sort_order": 0, "modified_at": "2026-08-12T15:06:21.783+00:00", "component_id": 24, "instructions": "Vincular el honor de Contabilidad cursado. [Honor no encontrado en el catálogo del entorno; se solicita evidencia narrativa mientras se registra el honor correspondiente.]", "configuration": {"min_length": 30}, "component_type": "TEXT_RESPONSE", "activity_type_id": null},
  {"label": "Síntesis", "active": true, "honor_id": null, "required": true, "created_at": "2026-08-12T15:05:53.668+00:00", "section_id": 22, "sort_order": 0, "modified_at": "2026-08-12T15:06:22.236+00:00", "component_id": 25, "instructions": "Redactar una síntesis sobre la metodología recomendada para enseñar honores en el club.", "configuration": {"min_length": 150}, "component_type": "TEXT_RESPONSE", "activity_type_id": null},
  {"label": "Descripción de la enseñanza", "active": true, "honor_id": null, "required": true, "created_at": "2026-08-12T15:05:53.967+00:00", "section_id": 23, "sort_order": 0, "modified_at": "2026-08-12T15:06:22.532+00:00", "component_id": 26, "instructions": "Describir el honor nuevo enseñado, la planeación realizada y el grupo al que se impartió.", "configuration": {"min_length": 100}, "component_type": "TEXT_RESPONSE", "activity_type_id": null},
  {"label": "Evidencia de la enseñanza", "active": true, "honor_id": null, "required": true, "created_at": "2026-08-12T15:05:54.118+00:00", "section_id": 23, "sort_order": 1, "modified_at": "2026-08-12T15:06:22.679+00:00", "component_id": 27, "instructions": "Adjuntar evidencia de la sesión de enseñanza del honor nuevo (imagen o PDF).", "configuration": {"max_files": 3, "allowed_mime_types": ["image/jpeg", "image/png", "image/webp", "application/pdf"]}, "component_type": "FILE_EVIDENCE", "activity_type_id": null},
  {"label": "Honor Anti-bullying I", "active": true, "honor_id": null, "required": true, "created_at": "2026-08-12T15:05:54.569+00:00", "section_id": 24, "sort_order": 0, "modified_at": "2026-08-12T15:06:23.122+00:00", "component_id": 28, "instructions": "Vincular el honor Anti-bullying I cursado. [Honor no encontrado en el catálogo del entorno; se solicita evidencia narrativa mientras se registra el honor correspondiente.]", "configuration": {"min_length": 30}, "component_type": "TEXT_RESPONSE", "activity_type_id": null},
  {"label": "Plan de comportamiento", "active": true, "honor_id": null, "required": true, "created_at": "2026-08-12T15:05:54.867+00:00", "section_id": 25, "sort_order": 0, "modified_at": "2026-08-12T15:06:23.418+00:00", "component_id": 29, "instructions": "Adjuntar el plan de comportamiento elaborado (imagen o PDF).", "configuration": {"max_files": 1, "allowed_mime_types": ["image/jpeg", "image/png", "image/webp", "application/pdf"]}, "component_type": "FILE_EVIDENCE", "activity_type_id": null},
  {"label": "Diez reglas", "active": true, "honor_id": null, "required": true, "created_at": "2026-08-12T15:05:55.167+00:00", "section_id": 26, "sort_order": 0, "modified_at": "2026-08-12T15:06:23.718+00:00", "component_id": 30, "instructions": "Redactar las diez reglas de disciplina propuestas para el club.", "configuration": {"min_length": 100}, "component_type": "TEXT_RESPONSE", "activity_type_id": null},
  {"label": "Constancia de base de datos", "active": true, "honor_id": null, "required": true, "created_at": "2026-08-12T15:05:55.469+00:00", "section_id": 27, "sort_order": 0, "modified_at": "2026-08-12T15:06:24.014+00:00", "component_id": 31, "instructions": "Esta constancia referencia los datos protegidos de SACDIA; no se generan ni aceptan planillas descargables con datos de menores (Invariante 12 del motor de certificaciones).", "configuration": {"statement": "Confirmo que utilicé la base de datos institucional de SACDIA para consultar los datos de miembros y padres del club, sin exportar ni compartir planillas con datos de menores fuera del sistema."}, "component_type": "ATTESTATION", "activity_type_id": null}]$j$::jsonb)
ON CONFLICT (component_id) DO NOTHING;

\echo master_honor_requirement_groups: insert 26
INSERT INTO public.master_honor_requirement_groups
SELECT * FROM jsonb_populate_recordset(NULL::public.master_honor_requirement_groups, $j$[{"title": "Desarrollar por lo menos 7 de las siguientes especialidades:", "active": true, "group_id": 5, "created_at": "2026-06-06T23:06:10.02+00:00", "group_type": "EXPLICIT_OPTIONS", "description": null, "modified_at": "2026-06-06T23:06:10.02+00:00", "display_order": 1, "master_honor_id": 2, "minimum_required": 7, "honors_category_id": null},
  {"title": "Actividades agropecuarias", "active": true, "group_id": 8, "created_at": "2026-06-06T23:06:13.574+00:00", "group_type": "CATEGORY_COUNT", "description": "Desarrollar por lo menos 7 especialidades de la categoría de Actividades agropecuarias.", "modified_at": "2026-06-06T23:06:13.574+00:00", "display_order": 1, "master_honor_id": 1, "minimum_required": 7, "honors_category_id": 2},
  {"title": "Artes y actividades manuales", "active": true, "group_id": 9, "created_at": "2026-06-06T23:06:13.988+00:00", "group_type": "CATEGORY_COUNT", "description": "Desarrollar por lo menos 7 especialidades de la categoría de Artes y actividades manuales.", "modified_at": "2026-06-06T23:06:13.988+00:00", "display_order": 1, "master_honor_id": 4, "minimum_required": 7, "honors_category_id": 5},
  {"title": "flora", "active": true, "group_id": 10, "created_at": "2026-06-06T23:06:14.413+00:00", "group_type": "EXPLICIT_OPTIONS", "description": null, "modified_at": "2026-06-06T23:06:14.413+00:00", "display_order": 1, "master_honor_id": 5, "minimum_required": 4, "honors_category_id": null},
  {"title": "fauna", "active": true, "group_id": 11, "created_at": "2026-06-06T23:06:16.729+00:00", "group_type": "EXPLICIT_OPTIONS", "description": null, "modified_at": "2026-06-06T23:06:16.729+00:00", "display_order": 2, "master_honor_id": 5, "minimum_required": 2, "honors_category_id": null},
  {"title": "fauna doméstica", "active": true, "group_id": 12, "created_at": "2026-06-06T23:06:18.629+00:00", "group_type": "EXPLICIT_OPTIONS", "description": null, "modified_at": "2026-06-06T23:06:18.629+00:00", "display_order": 3, "master_honor_id": 5, "minimum_required": 1, "honors_category_id": null},
  {"title": "Desarrollar por lo menos 7 de las siguientes especialidades:", "active": true, "group_id": 13, "created_at": "2026-06-06T23:06:19.871+00:00", "group_type": "EXPLICIT_OPTIONS", "description": null, "modified_at": "2026-06-06T23:06:19.871+00:00", "display_order": 1, "master_honor_id": 6, "minimum_required": 7, "honors_category_id": null},
  {"title": "Crecimiento espiritual", "active": true, "group_id": 14, "created_at": "2026-06-06T23:06:22.459+00:00", "group_type": "EXPLICIT_OPTIONS", "description": null, "modified_at": "2026-06-06T23:06:22.459+00:00", "display_order": 1, "master_honor_id": 7, "minimum_required": 3, "honors_category_id": null},
  {"title": "Ministerios", "active": true, "group_id": 15, "created_at": "2026-06-06T23:06:23.432+00:00", "group_type": "EXPLICIT_OPTIONS", "description": null, "modified_at": "2026-06-06T23:06:23.432+00:00", "display_order": 2, "master_honor_id": 7, "minimum_required": 4, "honors_category_id": null},
  {"title": "Desarrollar por lo menos 7 de las siguientes especialidades:", "active": true, "group_id": 16, "created_at": "2026-06-06T23:06:25.624+00:00", "group_type": "EXPLICIT_OPTIONS", "description": null, "modified_at": "2026-06-06T23:06:25.624+00:00", "display_order": 1, "master_honor_id": 8, "minimum_required": 7, "honors_category_id": null},
  {"title": "Desarrollar las 2 siguientes especialidades:", "active": true, "group_id": 17, "created_at": "2026-06-06T23:06:28.094+00:00", "group_type": "EXPLICIT_OPTIONS", "description": null, "modified_at": "2026-06-06T23:06:28.094+00:00", "display_order": 1, "master_honor_id": 9, "minimum_required": 2, "honors_category_id": null},
  {"title": "Desarrollar por lo menos 5 de las siguientes especialidades:", "active": true, "group_id": 18, "created_at": "2026-06-06T23:06:28.509+00:00", "group_type": "EXPLICIT_OPTIONS", "description": null, "modified_at": "2026-06-06T23:06:28.509+00:00", "display_order": 2, "master_honor_id": 9, "minimum_required": 5, "honors_category_id": null},
  {"title": "Artes domésticas", "active": true, "group_id": 19, "created_at": "2026-06-06T23:06:30.448+00:00", "group_type": "CATEGORY_COUNT", "description": "Desarrollar por lo menos 7 especialidades de la categoría de Artes domésticas.", "modified_at": "2026-06-06T23:06:30.448+00:00", "display_order": 1, "master_honor_id": 10, "minimum_required": 7, "honors_category_id": 4},
  {"title": "Actividades vocacionales", "active": true, "group_id": 20, "created_at": "2026-06-06T23:06:30.901+00:00", "group_type": "CATEGORY_COUNT", "description": "Desarrollar por lo menos 7 especialidades de la categoría de Actividades vocacionales.", "modified_at": "2026-06-06T23:06:30.901+00:00", "display_order": 1, "master_honor_id": 11, "minimum_required": 7, "honors_category_id": 8},
  {"title": "Desarrollar por lo menos 7 de las siguientes especialidades:", "active": true, "group_id": 21, "created_at": "2026-06-06T23:06:31.446+00:00", "group_type": "EXPLICIT_OPTIONS", "description": null, "modified_at": "2026-06-06T23:06:31.446+00:00", "display_order": 1, "master_honor_id": 13, "minimum_required": 7, "honors_category_id": null},
  {"title": "Desarrollar por lo menos 3 de las siguientes especialidades", "active": true, "group_id": 22, "created_at": "2026-06-06T23:06:34.443+00:00", "group_type": "EXPLICIT_OPTIONS", "description": null, "modified_at": "2026-06-06T23:06:34.443+00:00", "display_order": 1, "master_honor_id": 14, "minimum_required": 3, "honors_category_id": null},
  {"title": "y por lo menos 2 de las siguientes especialidades", "active": true, "group_id": 23, "created_at": "2026-06-06T23:06:35.672+00:00", "group_type": "EXPLICIT_OPTIONS", "description": null, "modified_at": "2026-06-06T23:06:35.672+00:00", "display_order": 2, "master_honor_id": 14, "minimum_required": 2, "honors_category_id": null},
  {"title": "y por lo menos 2 de las siguientes especialidades", "active": true, "group_id": 24, "created_at": "2026-06-06T23:06:36.632+00:00", "group_type": "EXPLICIT_OPTIONS", "description": null, "modified_at": "2026-06-06T23:06:36.632+00:00", "display_order": 3, "master_honor_id": 14, "minimum_required": 2, "honors_category_id": null},
  {"title": "Desarrollar por lo menos 7 de las siguientes especialidades:", "active": true, "group_id": 25, "created_at": "2026-06-06T23:06:37.732+00:00", "group_type": "EXPLICIT_OPTIONS", "description": null, "modified_at": "2026-06-06T23:06:37.732+00:00", "display_order": 1, "master_honor_id": 15, "minimum_required": 7, "honors_category_id": null},
  {"title": "Crecimiento espiritual, actividades misioneras y herencia", "active": true, "group_id": 26, "created_at": "2026-06-06T23:06:39.095+00:00", "group_type": "CATEGORY_COUNT", "description": "Desarrollar por lo menos 7 especialidades de la categoría de Crecimiento espiritual, actividades misioneras y herencia.", "modified_at": "2026-06-06T23:06:39.095+00:00", "display_order": 1, "master_honor_id": 16, "minimum_required": 7, "honors_category_id": 6},
  {"title": "Desarrollar por lo menos 7 de las siguientes especialidades:", "active": true, "group_id": 27, "created_at": "2026-06-06T23:06:39.522+00:00", "group_type": "EXPLICIT_OPTIONS", "description": null, "modified_at": "2026-06-06T23:06:39.522+00:00", "display_order": 1, "master_honor_id": 17, "minimum_required": 7, "honors_category_id": null},
  {"title": "Desarrollar por lo menos 1 de las siguientes especialidades:", "active": true, "group_id": 28, "created_at": "2026-06-06T23:06:42.238+00:00", "group_type": "EXPLICIT_OPTIONS", "description": null, "modified_at": "2026-06-06T23:06:42.238+00:00", "display_order": 1, "master_honor_id": 18, "minimum_required": 1, "honors_category_id": null},
  {"title": "fauna silvestre", "active": true, "group_id": 29, "created_at": "2026-06-06T23:06:42.792+00:00", "group_type": "EXPLICIT_OPTIONS", "description": null, "modified_at": "2026-06-06T23:06:42.792+00:00", "display_order": 2, "master_honor_id": 18, "minimum_required": 4, "honors_category_id": null},
  {"title": "animales que son mascotas o de granja", "active": true, "group_id": 30, "created_at": "2026-06-06T23:06:44.979+00:00", "group_type": "EXPLICIT_OPTIONS", "description": null, "modified_at": "2026-06-06T23:06:44.979+00:00", "display_order": 3, "master_honor_id": 18, "minimum_required": 2, "honors_category_id": null},
  {"title": "ADRA", "active": true, "group_id": 31, "created_at": "2026-10-27T23:42:10.4+00:00", "group_type": "CATEGORY_COUNT", "description": "Desarrollar por lo menos 6 especialidades de la categoría de ADRA.", "modified_at": "2026-10-27T23:42:10.4+00:00", "display_order": 1, "master_honor_id": 3, "minimum_required": 6, "honors_category_id": 1},
  {"title": "Por lo menos 1 de las siguientes especialidades", "active": true, "group_id": 32, "created_at": "2026-10-27T23:42:10.566+00:00", "group_type": "EXPLICIT_OPTIONS", "description": null, "modified_at": "2026-10-27T23:42:10.566+00:00", "display_order": 2, "master_honor_id": 3, "minimum_required": 1, "honors_category_id": null}]$j$::jsonb)
ON CONFLICT (group_id) DO NOTHING;

\echo master_honor_requirement_options: insert 205
INSERT INTO public.master_honor_requirement_options
SELECT * FROM jsonb_populate_recordset(NULL::public.master_honor_requirement_options, $j$[{"label": "Buceo", "active": true, "group_id": 5, "option_id": 20, "created_at": "2026-06-06T23:06:10.02+00:00", "modified_at": "2026-06-06T23:06:10.02+00:00", "display_order": 1},
  {"label": "Buceo con escafandra, y/o avanzado", "active": true, "group_id": 5, "option_id": 21, "created_at": "2026-06-06T23:06:10.02+00:00", "modified_at": "2026-06-06T23:06:10.02+00:00", "display_order": 2},
  {"label": "Canotaje", "active": true, "group_id": 5, "option_id": 22, "created_at": "2026-06-06T23:06:10.02+00:00", "modified_at": "2026-06-06T23:06:10.02+00:00", "display_order": 3},
  {"label": "Clavado de trampolín", "active": true, "group_id": 5, "option_id": 23, "created_at": "2026-06-06T23:06:10.02+00:00", "modified_at": "2026-06-06T23:06:10.02+00:00", "display_order": 4},
  {"label": "Esquí acuático", "active": true, "group_id": 5, "option_id": 24, "created_at": "2026-06-06T23:06:10.02+00:00", "modified_at": "2026-06-06T23:06:10.02+00:00", "display_order": 5},
  {"label": "Kayaks", "active": true, "group_id": 5, "option_id": 25, "created_at": "2026-06-06T23:06:10.02+00:00", "modified_at": "2026-06-06T23:06:10.02+00:00", "display_order": 6},
  {"label": "Lancha a motor", "active": true, "group_id": 5, "option_id": 26, "created_at": "2026-06-06T23:06:10.02+00:00", "modified_at": "2026-06-06T23:06:10.02+00:00", "display_order": 7},
  {"label": "Natacion II", "active": true, "group_id": 5, "option_id": 27, "created_at": "2026-06-06T23:06:10.02+00:00", "modified_at": "2026-06-06T23:06:10.02+00:00", "display_order": 8},
  {"label": "Natacion III, y/o avanzado", "active": true, "group_id": 5, "option_id": 28, "created_at": "2026-06-06T23:06:10.02+00:00", "modified_at": "2026-06-06T23:06:10.02+00:00", "display_order": 9},
  {"label": "Navegación", "active": true, "group_id": 5, "option_id": 29, "created_at": "2026-06-06T23:06:10.02+00:00", "modified_at": "2026-06-06T23:06:10.02+00:00", "display_order": 10},
  {"label": "Navegación a vela", "active": true, "group_id": 5, "option_id": 30, "created_at": "2026-06-06T23:06:10.02+00:00", "modified_at": "2026-06-06T23:06:10.02+00:00", "display_order": 11},
  {"label": "Remo", "active": true, "group_id": 5, "option_id": 31, "created_at": "2026-06-06T23:06:10.02+00:00", "modified_at": "2026-06-06T23:06:10.02+00:00", "display_order": 12},
  {"label": "Socorrismo", "active": true, "group_id": 5, "option_id": 32, "created_at": "2026-06-06T23:06:10.02+00:00", "modified_at": "2026-06-06T23:06:10.02+00:00", "display_order": 13},
  {"label": "Surf a vela", "active": true, "group_id": 5, "option_id": 33, "created_at": "2026-06-06T23:06:10.02+00:00", "modified_at": "2026-06-06T23:06:10.02+00:00", "display_order": 14},
  {"label": "Árboles", "active": true, "group_id": 10, "option_id": 39, "created_at": "2026-06-06T23:06:14.413+00:00", "modified_at": "2026-06-06T23:06:14.413+00:00", "display_order": 1},
  {"label": "Arbustos", "active": true, "group_id": 10, "option_id": 40, "created_at": "2026-06-06T23:06:14.413+00:00", "modified_at": "2026-06-06T23:06:14.413+00:00", "display_order": 2},
  {"label": "Cactus, y/o avanzado", "active": true, "group_id": 10, "option_id": 41, "created_at": "2026-06-06T23:06:14.413+00:00", "modified_at": "2026-06-06T23:06:14.413+00:00", "display_order": 3},
  {"label": "Cataratas", "active": true, "group_id": 10, "option_id": 42, "created_at": "2026-06-06T23:06:14.413+00:00", "modified_at": "2026-06-06T23:06:14.413+00:00", "display_order": 4},
  {"label": "Climatología", "active": true, "group_id": 10, "option_id": 43, "created_at": "2026-06-06T23:06:14.413+00:00", "modified_at": "2026-06-06T23:06:14.413+00:00", "display_order": 5},
  {"label": "Cosmografía", "active": true, "group_id": 10, "option_id": 44, "created_at": "2026-06-06T23:06:14.413+00:00", "modified_at": "2026-06-06T23:06:14.413+00:00", "display_order": 6},
  {"label": "Helechos", "active": true, "group_id": 10, "option_id": 45, "created_at": "2026-06-06T23:06:14.413+00:00", "modified_at": "2026-06-06T23:06:14.413+00:00", "display_order": 7},
  {"label": "Hongos", "active": true, "group_id": 10, "option_id": 46, "created_at": "2026-06-06T23:06:14.413+00:00", "modified_at": "2026-06-06T23:06:14.413+00:00", "display_order": 8},
  {"label": "Meteoritos", "active": true, "group_id": 10, "option_id": 47, "created_at": "2026-06-06T23:06:14.413+00:00", "modified_at": "2026-06-06T23:06:14.413+00:00", "display_order": 9},
  {"label": "Moluscos", "active": true, "group_id": 10, "option_id": 48, "created_at": "2026-06-06T23:06:14.413+00:00", "modified_at": "2026-06-06T23:06:14.413+00:00", "display_order": 10},
  {"label": "Orquídeas", "active": true, "group_id": 10, "option_id": 49, "created_at": "2026-06-06T23:06:14.413+00:00", "modified_at": "2026-06-06T23:06:14.413+00:00", "display_order": 11},
  {"label": "Plantas caseras", "active": true, "group_id": 10, "option_id": 50, "created_at": "2026-06-06T23:06:14.413+00:00", "modified_at": "2026-06-06T23:06:14.413+00:00", "display_order": 12},
  {"label": "Palmeras", "active": true, "group_id": 10, "option_id": 51, "created_at": "2026-06-06T23:06:14.413+00:00", "modified_at": "2026-06-06T23:06:14.413+00:00", "display_order": 13},
  {"label": "Semillas, y/o avanzado", "active": true, "group_id": 10, "option_id": 52, "created_at": "2026-06-06T23:06:14.413+00:00", "modified_at": "2026-06-06T23:06:14.413+00:00", "display_order": 14},
  {"label": "Sol de medianoche", "active": true, "group_id": 10, "option_id": 53, "created_at": "2026-06-06T23:06:14.413+00:00", "modified_at": "2026-06-06T23:06:14.413+00:00", "display_order": 15},
  {"label": "Zarzos", "active": true, "group_id": 10, "option_id": 54, "created_at": "2026-06-06T23:06:14.413+00:00", "modified_at": "2026-06-06T23:06:14.413+00:00", "display_order": 16},
  {"label": "Antílopes", "active": true, "group_id": 11, "option_id": 55, "created_at": "2026-06-06T23:06:16.729+00:00", "modified_at": "2026-06-06T23:06:16.729+00:00", "display_order": 1},
  {"label": "Anfibios", "active": true, "group_id": 11, "option_id": 56, "created_at": "2026-06-06T23:06:16.729+00:00", "modified_at": "2026-06-06T23:06:16.729+00:00", "display_order": 2},
  {"label": "Arácnidos", "active": true, "group_id": 11, "option_id": 57, "created_at": "2026-06-06T23:06:16.729+00:00", "modified_at": "2026-06-06T23:06:16.729+00:00", "display_order": 3},
  {"label": "Aves, y/o avanzado", "active": true, "group_id": 11, "option_id": 58, "created_at": "2026-06-06T23:06:16.729+00:00", "modified_at": "2026-06-06T23:06:16.729+00:00", "display_order": 4},
  {"label": "Dinosaurios", "active": true, "group_id": 11, "option_id": 59, "created_at": "2026-06-06T23:06:16.729+00:00", "modified_at": "2026-06-06T23:06:16.729+00:00", "display_order": 5},
  {"label": "Insectos, y/o avanzado", "active": true, "group_id": 11, "option_id": 60, "created_at": "2026-06-06T23:06:16.729+00:00", "modified_at": "2026-06-06T23:06:16.729+00:00", "display_order": 6},
  {"label": "Lombrices", "active": true, "group_id": 11, "option_id": 61, "created_at": "2026-06-06T23:06:16.729+00:00", "modified_at": "2026-06-06T23:06:16.729+00:00", "display_order": 7},
  {"label": "Mariposas", "active": true, "group_id": 11, "option_id": 62, "created_at": "2026-06-06T23:06:16.729+00:00", "modified_at": "2026-06-06T23:06:16.729+00:00", "display_order": 8},
  {"label": "Marsupiales", "active": true, "group_id": 11, "option_id": 63, "created_at": "2026-06-06T23:06:16.729+00:00", "modified_at": "2026-06-06T23:06:16.729+00:00", "display_order": 9},
  {"label": "Murciélagos, y/o avanzado", "active": true, "group_id": 11, "option_id": 64, "created_at": "2026-06-06T23:06:16.729+00:00", "modified_at": "2026-06-06T23:06:16.729+00:00", "display_order": 10},
  {"label": "Odonatos, y/o avanzado", "active": true, "group_id": 11, "option_id": 65, "created_at": "2026-06-06T23:06:16.729+00:00", "modified_at": "2026-06-06T23:06:16.729+00:00", "display_order": 11},
  {"label": "Tiburones", "active": true, "group_id": 11, "option_id": 66, "created_at": "2026-06-06T23:06:16.729+00:00", "modified_at": "2026-06-06T23:06:16.729+00:00", "display_order": 12},
  {"label": "Vida microscópica", "active": true, "group_id": 11, "option_id": 67, "created_at": "2026-06-06T23:06:16.729+00:00", "modified_at": "2026-06-06T23:06:16.729+00:00", "display_order": 13},
  {"label": "Aves de jaula", "active": true, "group_id": 12, "option_id": 68, "created_at": "2026-06-06T23:06:18.629+00:00", "modified_at": "2026-06-06T23:06:18.629+00:00", "display_order": 1},
  {"label": "Aves domésticas", "active": true, "group_id": 12, "option_id": 69, "created_at": "2026-06-06T23:06:18.629+00:00", "modified_at": "2026-06-06T23:06:18.629+00:00", "display_order": 2},
  {"label": "Gatos", "active": true, "group_id": 12, "option_id": 70, "created_at": "2026-06-06T23:06:18.629+00:00", "modified_at": "2026-06-06T23:06:18.629+00:00", "display_order": 3},
  {"label": "Mamíferos pequeños como mascotas", "active": true, "group_id": 12, "option_id": 71, "created_at": "2026-06-06T23:06:18.629+00:00", "modified_at": "2026-06-06T23:06:18.629+00:00", "display_order": 4},
  {"label": "Peces", "active": true, "group_id": 12, "option_id": 72, "created_at": "2026-06-06T23:06:18.629+00:00", "modified_at": "2026-06-06T23:06:18.629+00:00", "display_order": 5},
  {"label": "Perros", "active": true, "group_id": 12, "option_id": 73, "created_at": "2026-06-06T23:06:18.629+00:00", "modified_at": "2026-06-06T23:06:18.629+00:00", "display_order": 6},
  {"label": "Arena", "active": true, "group_id": 13, "option_id": 74, "created_at": "2026-06-06T23:06:19.871+00:00", "modified_at": "2026-06-06T23:06:19.871+00:00", "display_order": 1},
  {"label": "Combustibles alternativos, avanzado", "active": true, "group_id": 13, "option_id": 75, "created_at": "2026-06-06T23:06:19.871+00:00", "modified_at": "2026-06-06T23:06:19.871+00:00", "display_order": 2},
  {"label": "Conservación ambiental", "active": true, "group_id": 13, "option_id": 76, "created_at": "2026-06-06T23:06:19.871+00:00", "modified_at": "2026-06-06T23:06:19.871+00:00", "display_order": 3},
  {"label": "Dunas, y/o avanzado", "active": true, "group_id": 13, "option_id": 77, "created_at": "2026-06-06T23:06:19.871+00:00", "modified_at": "2026-06-06T23:06:19.871+00:00", "display_order": 4},
  {"label": "Ecología, y/o avanzado", "active": true, "group_id": 13, "option_id": 78, "created_at": "2026-06-06T23:06:19.871+00:00", "modified_at": "2026-06-06T23:06:19.871+00:00", "display_order": 5},
  {"label": "Energía renovable", "active": true, "group_id": 13, "option_id": 79, "created_at": "2026-06-06T23:06:19.871+00:00", "modified_at": "2026-06-06T23:06:19.871+00:00", "display_order": 6},
  {"label": "Especies en peligro de extinción", "active": true, "group_id": 13, "option_id": 80, "created_at": "2026-06-06T23:06:19.871+00:00", "modified_at": "2026-06-06T23:06:19.871+00:00", "display_order": 7},
  {"label": "Fósiles", "active": true, "group_id": 13, "option_id": 81, "created_at": "2026-06-06T23:06:19.871+00:00", "modified_at": "2026-06-06T23:06:19.871+00:00", "display_order": 8},
  {"label": "Geología, y/o avanzado", "active": true, "group_id": 13, "option_id": 82, "created_at": "2026-06-06T23:06:19.871+00:00", "modified_at": "2026-06-06T23:06:19.871+00:00", "display_order": 9},
  {"label": "Mineralogía, y/o avanzado", "active": true, "group_id": 13, "option_id": 83, "created_at": "2026-06-06T23:06:19.871+00:00", "modified_at": "2026-06-06T23:06:19.871+00:00", "display_order": 10},
  {"label": "Montañas", "active": true, "group_id": 13, "option_id": 84, "created_at": "2026-06-06T23:06:19.871+00:00", "modified_at": "2026-06-06T23:06:19.871+00:00", "display_order": 11},
  {"label": "Pantanos y ciénagas, y/o avanzado", "active": true, "group_id": 13, "option_id": 85, "created_at": "2026-06-06T23:06:19.871+00:00", "modified_at": "2026-06-06T23:06:19.871+00:00", "display_order": 12},
  {"label": "Reciclaje", "active": true, "group_id": 13, "option_id": 86, "created_at": "2026-06-06T23:06:19.871+00:00", "modified_at": "2026-06-06T23:06:19.871+00:00", "display_order": 13},
  {"label": "Ríos y arroyos, y/o avanzado", "active": true, "group_id": 13, "option_id": 87, "created_at": "2026-06-06T23:06:19.871+00:00", "modified_at": "2026-06-06T23:06:19.871+00:00", "display_order": 14},
  {"label": "Silvicultura, y/o avanzado", "active": true, "group_id": 13, "option_id": 88, "created_at": "2026-06-06T23:06:19.871+00:00", "modified_at": "2026-06-06T23:06:19.871+00:00", "display_order": 15},
  {"label": "Taiga, y/o avanzado", "active": true, "group_id": 13, "option_id": 89, "created_at": "2026-06-06T23:06:19.871+00:00", "modified_at": "2026-06-06T23:06:19.871+00:00", "display_order": 16},
  {"label": "Aventura para Cristo , y/o avanzado", "active": true, "group_id": 14, "option_id": 90, "created_at": "2026-06-06T23:06:22.459+00:00", "modified_at": "2026-06-06T23:06:22.459+00:00", "display_order": 1},
  {"label": "Marcado de la Biblia, y/o avanzado", "active": true, "group_id": 14, "option_id": 91, "created_at": "2026-06-06T23:06:22.459+00:00", "modified_at": "2026-06-06T23:06:22.459+00:00", "display_order": 2},
  {"label": "Mayordomía", "active": true, "group_id": 14, "option_id": 92, "created_at": "2026-06-06T23:06:22.459+00:00", "modified_at": "2026-06-06T23:06:22.459+00:00", "display_order": 3},
  {"label": "Oración", "active": true, "group_id": 14, "option_id": 93, "created_at": "2026-06-06T23:06:22.459+00:00", "modified_at": "2026-06-06T23:06:22.459+00:00", "display_order": 4},
  {"label": "Pacificadores, y/o avanzado", "active": true, "group_id": 14, "option_id": 94, "created_at": "2026-06-06T23:06:22.459+00:00", "modified_at": "2026-06-06T23:06:22.459+00:00", "display_order": 5},
  {"label": "Santuario", "active": true, "group_id": 14, "option_id": 95, "created_at": "2026-06-06T23:06:22.459+00:00", "modified_at": "2026-06-06T23:06:22.459+00:00", "display_order": 6},
  {"label": "Arte cristiano de predicar, y/o avanzado", "active": true, "group_id": 15, "option_id": 96, "created_at": "2026-06-06T23:06:23.432+00:00", "modified_at": "2026-06-06T23:06:23.432+00:00", "display_order": 1},
  {"label": "Arte cristiano de vender", "active": true, "group_id": 15, "option_id": 97, "created_at": "2026-06-06T23:06:23.432+00:00", "modified_at": "2026-06-06T23:06:23.432+00:00", "display_order": 2},
  {"label": "Colportaje", "active": true, "group_id": 15, "option_id": 98, "created_at": "2026-06-06T23:06:23.432+00:00", "modified_at": "2026-06-06T23:06:23.432+00:00", "display_order": 3},
  {"label": "Drama cristiano", "active": true, "group_id": 15, "option_id": 99, "created_at": "2026-06-06T23:06:23.432+00:00", "modified_at": "2026-06-06T23:06:23.432+00:00", "display_order": 4},
  {"label": "Enfermería casera", "active": true, "group_id": 15, "option_id": 100, "created_at": "2026-06-06T23:06:23.432+00:00", "modified_at": "2026-06-06T23:06:23.432+00:00", "display_order": 5},
  {"label": "Enseñanza", "active": true, "group_id": 15, "option_id": 101, "created_at": "2026-06-06T23:06:23.432+00:00", "modified_at": "2026-06-06T23:06:23.432+00:00", "display_order": 6},
  {"label": "Evangelismo bíblico", "active": true, "group_id": 15, "option_id": 102, "created_at": "2026-06-06T23:06:23.432+00:00", "modified_at": "2026-06-06T23:06:23.432+00:00", "display_order": 7},
  {"label": "Evangelismo personal", "active": true, "group_id": 15, "option_id": 103, "created_at": "2026-06-06T23:06:23.432+00:00", "modified_at": "2026-06-06T23:06:23.432+00:00", "display_order": 8},
  {"label": "Lenguaje gestual, y/o avanzado", "active": true, "group_id": 15, "option_id": 104, "created_at": "2026-06-06T23:06:23.432+00:00", "modified_at": "2026-06-06T23:06:23.432+00:00", "display_order": 9},
  {"label": "Narración de historias cristianas", "active": true, "group_id": 15, "option_id": 105, "created_at": "2026-06-06T23:06:23.432+00:00", "modified_at": "2026-06-06T23:06:23.432+00:00", "display_order": 10},
  {"label": "Predícalo, y/o avanzado", "active": true, "group_id": 15, "option_id": 106, "created_at": "2026-06-06T23:06:23.432+00:00", "modified_at": "2026-06-06T23:06:23.432+00:00", "display_order": 11},
  {"label": "Testificación de menores", "active": true, "group_id": 15, "option_id": 107, "created_at": "2026-06-06T23:06:23.432+00:00", "modified_at": "2026-06-06T23:06:23.432+00:00", "display_order": 12},
  {"label": "Títeres", "active": true, "group_id": 15, "option_id": 108, "created_at": "2026-06-06T23:06:23.432+00:00", "modified_at": "2026-06-06T23:06:23.432+00:00", "display_order": 13},
  {"label": "Baloncesto", "active": true, "group_id": 16, "option_id": 109, "created_at": "2026-06-06T23:06:25.624+00:00", "modified_at": "2026-06-06T23:06:25.624+00:00", "display_order": 1},
  {"label": "Ciclismo, y/o avanzado", "active": true, "group_id": 16, "option_id": 110, "created_at": "2026-06-06T23:06:25.624+00:00", "modified_at": "2026-06-06T23:06:25.624+00:00", "display_order": 2},
  {"label": "Equitación, avanzado", "active": true, "group_id": 16, "option_id": 111, "created_at": "2026-06-06T23:06:25.624+00:00", "modified_at": "2026-06-06T23:06:25.624+00:00", "display_order": 3},
  {"label": "Esquí alpino", "active": true, "group_id": 16, "option_id": 112, "created_at": "2026-06-06T23:06:25.624+00:00", "modified_at": "2026-06-06T23:06:25.624+00:00", "display_order": 4},
  {"label": "Fútbol", "active": true, "group_id": 16, "option_id": 113, "created_at": "2026-06-06T23:06:25.624+00:00", "modified_at": "2026-06-06T23:06:25.624+00:00", "display_order": 5},
  {"label": "Fútbol bandera", "active": true, "group_id": 16, "option_id": 114, "created_at": "2026-06-06T23:06:25.624+00:00", "modified_at": "2026-06-06T23:06:25.624+00:00", "display_order": 6},
  {"label": "Gimnasia", "active": true, "group_id": 16, "option_id": 115, "created_at": "2026-06-06T23:06:25.624+00:00", "modified_at": "2026-06-06T23:06:25.624+00:00", "display_order": 7},
  {"label": "Golf", "active": true, "group_id": 16, "option_id": 116, "created_at": "2026-06-06T23:06:25.624+00:00", "modified_at": "2026-06-06T23:06:25.624+00:00", "display_order": 8},
  {"label": "Pista y campo", "active": true, "group_id": 16, "option_id": 117, "created_at": "2026-06-06T23:06:25.624+00:00", "modified_at": "2026-06-06T23:06:25.624+00:00", "display_order": 9},
  {"label": "Softbol", "active": true, "group_id": 16, "option_id": 118, "created_at": "2026-06-06T23:06:25.624+00:00", "modified_at": "2026-06-06T23:06:25.624+00:00", "display_order": 10},
  {"label": "Tenis", "active": true, "group_id": 16, "option_id": 119, "created_at": "2026-06-06T23:06:25.624+00:00", "modified_at": "2026-06-06T23:06:25.624+00:00", "display_order": 11},
  {"label": "Tiro con arco", "active": true, "group_id": 16, "option_id": 120, "created_at": "2026-06-06T23:06:25.624+00:00", "modified_at": "2026-06-06T23:06:25.624+00:00", "display_order": 12},
  {"label": "Triatlón", "active": true, "group_id": 16, "option_id": 121, "created_at": "2026-06-06T23:06:25.624+00:00", "modified_at": "2026-06-06T23:06:25.624+00:00", "display_order": 13},
  {"label": "Ultimate disc", "active": true, "group_id": 16, "option_id": 122, "created_at": "2026-06-06T23:06:25.624+00:00", "modified_at": "2026-06-06T23:06:25.624+00:00", "display_order": 14},
  {"label": "Voleibol", "active": true, "group_id": 16, "option_id": 123, "created_at": "2026-06-06T23:06:25.624+00:00", "modified_at": "2026-06-06T23:06:25.624+00:00", "display_order": 15},
  {"label": "Herencia de los pioneros adventistas", "active": true, "group_id": 17, "option_id": 124, "created_at": "2026-06-06T23:06:28.094+00:00", "modified_at": "2026-06-06T23:06:28.094+00:00", "display_order": 1},
  {"label": "Mensajera de Dios", "active": true, "group_id": 17, "option_id": 125, "created_at": "2026-06-06T23:06:28.094+00:00", "modified_at": "2026-06-06T23:06:28.094+00:00", "display_order": 2},
  {"label": "Arqueología bíblica", "active": true, "group_id": 18, "option_id": 126, "created_at": "2026-06-06T23:06:28.509+00:00", "modified_at": "2026-06-06T23:06:28.509+00:00", "display_order": 1},
  {"label": "Banderas, y/o avanzado", "active": true, "group_id": 18, "option_id": 127, "created_at": "2026-06-06T23:06:28.509+00:00", "modified_at": "2026-06-06T23:06:28.509+00:00", "display_order": 2},
  {"label": "Civismo cristiano", "active": true, "group_id": 18, "option_id": 128, "created_at": "2026-06-06T23:06:28.509+00:00", "modified_at": "2026-06-06T23:06:28.509+00:00", "display_order": 3},
  {"label": "Creacionismo, y/o avanzado", "active": true, "group_id": 18, "option_id": 129, "created_at": "2026-06-06T23:06:28.509+00:00", "modified_at": "2026-06-06T23:06:28.509+00:00", "display_order": 4},
  {"label": "Escatología", "active": true, "group_id": 18, "option_id": 130, "created_at": "2026-06-06T23:06:28.509+00:00", "modified_at": "2026-06-06T23:06:28.509+00:00", "display_order": 5},
  {"label": "Genealogía", "active": true, "group_id": 18, "option_id": 131, "created_at": "2026-06-06T23:06:28.509+00:00", "modified_at": "2026-06-06T23:06:28.509+00:00", "display_order": 6},
  {"label": "Idiomas", "active": true, "group_id": 18, "option_id": 132, "created_at": "2026-06-06T23:06:28.509+00:00", "modified_at": "2026-06-06T23:06:28.509+00:00", "display_order": 7},
  {"label": "Mejoramiento comunitario", "active": true, "group_id": 18, "option_id": 133, "created_at": "2026-06-06T23:06:28.509+00:00", "modified_at": "2026-06-06T23:06:28.509+00:00", "display_order": 8},
  {"label": "Multiculturalidad", "active": true, "group_id": 18, "option_id": 134, "created_at": "2026-06-06T23:06:28.509+00:00", "modified_at": "2026-06-06T23:06:28.509+00:00", "display_order": 9},
  {"label": "Patriotismo", "active": true, "group_id": 18, "option_id": 135, "created_at": "2026-06-06T23:06:28.509+00:00", "modified_at": "2026-06-06T23:06:28.509+00:00", "display_order": 10},
  {"label": "Vida familiar", "active": true, "group_id": 18, "option_id": 136, "created_at": "2026-06-06T23:06:28.509+00:00", "modified_at": "2026-06-06T23:06:28.509+00:00", "display_order": 11},
  {"label": "Baloncesto", "active": true, "group_id": 21, "option_id": 137, "created_at": "2026-06-06T23:06:31.446+00:00", "modified_at": "2026-06-06T23:06:31.446+00:00", "display_order": 1},
  {"label": "Cometas", "active": true, "group_id": 21, "option_id": 138, "created_at": "2026-06-06T23:06:31.446+00:00", "modified_at": "2026-06-06T23:06:31.446+00:00", "display_order": 2},
  {"label": "Educación física", "active": true, "group_id": 21, "option_id": 139, "created_at": "2026-06-06T23:06:31.446+00:00", "modified_at": "2026-06-06T23:06:31.446+00:00", "display_order": 3},
  {"label": "Ejercicios y marchas", "active": true, "group_id": 21, "option_id": 140, "created_at": "2026-06-06T23:06:31.446+00:00", "modified_at": "2026-06-06T23:06:31.446+00:00", "display_order": 4},
  {"label": "Equitación", "active": true, "group_id": 21, "option_id": 141, "created_at": "2026-06-06T23:06:31.446+00:00", "modified_at": "2026-06-06T23:06:31.446+00:00", "display_order": 5},
  {"label": "Escalada en roca", "active": true, "group_id": 21, "option_id": 142, "created_at": "2026-06-06T23:06:31.446+00:00", "modified_at": "2026-06-06T23:06:31.446+00:00", "display_order": 6},
  {"label": "Esquí de fondo", "active": true, "group_id": 21, "option_id": 143, "created_at": "2026-06-06T23:06:31.446+00:00", "modified_at": "2026-06-06T23:06:31.446+00:00", "display_order": 7},
  {"label": "Excursionismo", "active": true, "group_id": 21, "option_id": 144, "created_at": "2026-06-06T23:06:31.446+00:00", "modified_at": "2026-06-06T23:06:31.446+00:00", "display_order": 8},
  {"label": "Excursionismo sobre la nieve", "active": true, "group_id": 21, "option_id": 145, "created_at": "2026-06-06T23:06:31.446+00:00", "modified_at": "2026-06-06T23:06:31.446+00:00", "display_order": 9},
  {"label": "Exploración de cuevas", "active": true, "group_id": 21, "option_id": 146, "created_at": "2026-06-06T23:06:31.446+00:00", "modified_at": "2026-06-06T23:06:31.446+00:00", "display_order": 10},
  {"label": "Geocaching", "active": true, "group_id": 21, "option_id": 147, "created_at": "2026-06-06T23:06:31.446+00:00", "modified_at": "2026-06-06T23:06:31.446+00:00", "display_order": 11},
  {"label": "Geocaching geológica", "active": true, "group_id": 21, "option_id": 148, "created_at": "2026-06-06T23:06:31.446+00:00", "modified_at": "2026-06-06T23:06:31.446+00:00", "display_order": 12},
  {"label": "Letterboxing", "active": true, "group_id": 21, "option_id": 149, "created_at": "2026-06-06T23:06:31.446+00:00", "modified_at": "2026-06-06T23:06:31.446+00:00", "display_order": 13},
  {"label": "Monociclismo", "active": true, "group_id": 21, "option_id": 150, "created_at": "2026-06-06T23:06:31.446+00:00", "modified_at": "2026-06-06T23:06:31.446+00:00", "display_order": 14},
  {"label": "Orientación", "active": true, "group_id": 21, "option_id": 151, "created_at": "2026-06-06T23:06:31.446+00:00", "modified_at": "2026-06-06T23:06:31.446+00:00", "display_order": 15},
  {"label": "Prospección de oro", "active": true, "group_id": 21, "option_id": 152, "created_at": "2026-06-06T23:06:31.446+00:00", "modified_at": "2026-06-06T23:06:31.446+00:00", "display_order": 16},
  {"label": "Senderismo", "active": true, "group_id": 21, "option_id": 153, "created_at": "2026-06-06T23:06:31.446+00:00", "modified_at": "2026-06-06T23:06:31.446+00:00", "display_order": 17},
  {"label": "Tambores y percusión", "active": true, "group_id": 21, "option_id": 154, "created_at": "2026-06-06T23:06:31.446+00:00", "modified_at": "2026-06-06T23:06:31.446+00:00", "display_order": 18},
  {"label": "Cerebro y conducta", "active": true, "group_id": 22, "option_id": 155, "created_at": "2026-06-06T23:06:34.443+00:00", "modified_at": "2026-06-06T23:06:34.443+00:00", "display_order": 1},
  {"label": "Cuidado de niños", "active": true, "group_id": 22, "option_id": 156, "created_at": "2026-06-06T23:06:34.443+00:00", "modified_at": "2026-06-06T23:06:34.443+00:00", "display_order": 2},
  {"label": "Climatología", "active": true, "group_id": 22, "option_id": 157, "created_at": "2026-06-06T23:06:34.443+00:00", "modified_at": "2026-06-06T23:06:34.443+00:00", "display_order": 3},
  {"label": "Defensas de la sangre y del cuerpo", "active": true, "group_id": 22, "option_id": 158, "created_at": "2026-06-06T23:06:34.443+00:00", "modified_at": "2026-06-06T23:06:34.443+00:00", "display_order": 4},
  {"label": "Digestión", "active": true, "group_id": 22, "option_id": 159, "created_at": "2026-06-06T23:06:34.443+00:00", "modified_at": "2026-06-06T23:06:34.443+00:00", "display_order": 5},
  {"label": "Enfermería casera", "active": true, "group_id": 22, "option_id": 160, "created_at": "2026-06-06T23:06:34.443+00:00", "modified_at": "2026-06-06T23:06:34.443+00:00", "display_order": 6},
  {"label": "Huesos, músculos y movimientos", "active": true, "group_id": 22, "option_id": 161, "created_at": "2026-06-06T23:06:34.443+00:00", "modified_at": "2026-06-06T23:06:34.443+00:00", "display_order": 7},
  {"label": "Salud y curación", "active": true, "group_id": 22, "option_id": 162, "created_at": "2026-06-06T23:06:34.443+00:00", "modified_at": "2026-06-06T23:06:34.443+00:00", "display_order": 8},
  {"label": "Alerta roja", "active": true, "group_id": 23, "option_id": 163, "created_at": "2026-06-06T23:06:35.672+00:00", "modified_at": "2026-06-06T23:06:35.672+00:00", "display_order": 1},
  {"label": "Primeros auxilios I", "active": true, "group_id": 23, "option_id": 164, "created_at": "2026-06-06T23:06:35.672+00:00", "modified_at": "2026-06-06T23:06:35.672+00:00", "display_order": 2},
  {"label": "Primeros auxilios II", "active": true, "group_id": 23, "option_id": 165, "created_at": "2026-06-06T23:06:35.672+00:00", "modified_at": "2026-06-06T23:06:35.672+00:00", "display_order": 3},
  {"label": "Primeros auxilios II, avanzado", "active": true, "group_id": 23, "option_id": 166, "created_at": "2026-06-06T23:06:35.672+00:00", "modified_at": "2026-06-06T23:06:35.672+00:00", "display_order": 4},
  {"label": "Reanimación cardiopulmonar (RCP)", "active": true, "group_id": 23, "option_id": 167, "created_at": "2026-06-06T23:06:35.672+00:00", "modified_at": "2026-06-06T23:06:35.672+00:00", "display_order": 5},
  {"label": "Rescate básico", "active": true, "group_id": 23, "option_id": 168, "created_at": "2026-06-06T23:06:35.672+00:00", "modified_at": "2026-06-06T23:06:35.672+00:00", "display_order": 6},
  {"label": "Física", "active": true, "group_id": 24, "option_id": 169, "created_at": "2026-06-06T23:06:36.632+00:00", "modified_at": "2026-06-06T23:06:36.632+00:00", "display_order": 1},
  {"label": "Óptica", "active": true, "group_id": 24, "option_id": 170, "created_at": "2026-06-06T23:06:36.632+00:00", "modified_at": "2026-06-06T23:06:36.632+00:00", "display_order": 2},
  {"label": "Química", "active": true, "group_id": 24, "option_id": 171, "created_at": "2026-06-06T23:06:36.632+00:00", "modified_at": "2026-06-06T23:06:36.632+00:00", "display_order": 3},
  {"label": "Vida microscópica", "active": true, "group_id": 24, "option_id": 172, "created_at": "2026-06-06T23:06:36.632+00:00", "modified_at": "2026-06-06T23:06:36.632+00:00", "display_order": 4},
  {"label": "Virus", "active": true, "group_id": 24, "option_id": 173, "created_at": "2026-06-06T23:06:36.632+00:00", "modified_at": "2026-06-06T23:06:36.632+00:00", "display_order": 5},
  {"label": "Computadoras, y/o avanzado", "active": true, "group_id": 25, "option_id": 174, "created_at": "2026-06-06T23:06:37.732+00:00", "modified_at": "2026-06-06T23:06:37.732+00:00", "display_order": 1},
  {"label": "Ingeniería", "active": true, "group_id": 25, "option_id": 175, "created_at": "2026-06-06T23:06:37.732+00:00", "modified_at": "2026-06-06T23:06:37.732+00:00", "display_order": 2},
  {"label": "Inteligencia artificial", "active": true, "group_id": 25, "option_id": 176, "created_at": "2026-06-06T23:06:37.732+00:00", "modified_at": "2026-06-06T23:06:37.732+00:00", "display_order": 3},
  {"label": "Internet, y/o avanzado", "active": true, "group_id": 25, "option_id": 177, "created_at": "2026-06-06T23:06:37.732+00:00", "modified_at": "2026-06-06T23:06:37.732+00:00", "display_order": 4},
  {"label": "Procesar texto", "active": true, "group_id": 25, "option_id": 178, "created_at": "2026-06-06T23:06:37.732+00:00", "modified_at": "2026-06-06T23:06:37.732+00:00", "display_order": 5},
  {"label": "Redes sociales", "active": true, "group_id": 25, "option_id": 179, "created_at": "2026-06-06T23:06:37.732+00:00", "modified_at": "2026-06-06T23:06:37.732+00:00", "display_order": 6},
  {"label": "Video", "active": true, "group_id": 25, "option_id": 180, "created_at": "2026-06-06T23:06:37.732+00:00", "modified_at": "2026-06-06T23:06:37.732+00:00", "display_order": 7},
  {"label": "Arte de acampar", "active": true, "group_id": 27, "option_id": 181, "created_at": "2026-06-06T23:06:39.522+00:00", "modified_at": "2026-06-06T23:06:39.522+00:00", "display_order": 1},
  {"label": "Campamento IV", "active": true, "group_id": 27, "option_id": 182, "created_at": "2026-06-06T23:06:39.522+00:00", "modified_at": "2026-06-06T23:06:39.522+00:00", "display_order": 2},
  {"label": "Campamento en invierno", "active": true, "group_id": 27, "option_id": 183, "created_at": "2026-06-06T23:06:39.522+00:00", "modified_at": "2026-06-06T23:06:39.522+00:00", "display_order": 3},
  {"label": "Cocinando en olla holandesa", "active": true, "group_id": 27, "option_id": 184, "created_at": "2026-06-06T23:06:39.522+00:00", "modified_at": "2026-06-06T23:06:39.522+00:00", "display_order": 4},
  {"label": "Excursionismo", "active": true, "group_id": 27, "option_id": 185, "created_at": "2026-06-06T23:06:39.522+00:00", "modified_at": "2026-06-06T23:06:39.522+00:00", "display_order": 5},
  {"label": "Fogatas y cocina al aire libre", "active": true, "group_id": 27, "option_id": 186, "created_at": "2026-06-06T23:06:39.522+00:00", "modified_at": "2026-06-06T23:06:39.522+00:00", "display_order": 6},
  {"label": "Liderazgo al aire libre", "active": true, "group_id": 27, "option_id": 187, "created_at": "2026-06-06T23:06:39.522+00:00", "modified_at": "2026-06-06T23:06:39.522+00:00", "display_order": 7},
  {"label": "Liderazgo en la naturaleza", "active": true, "group_id": 27, "option_id": 188, "created_at": "2026-06-06T23:06:39.522+00:00", "modified_at": "2026-06-06T23:06:39.522+00:00", "display_order": 8},
  {"label": "Nudos", "active": true, "group_id": 27, "option_id": 189, "created_at": "2026-06-06T23:06:39.522+00:00", "modified_at": "2026-06-06T23:06:39.522+00:00", "display_order": 9},
  {"label": "Orientación", "active": true, "group_id": 27, "option_id": 190, "created_at": "2026-06-06T23:06:39.522+00:00", "modified_at": "2026-06-06T23:06:39.522+00:00", "display_order": 10},
  {"label": "Pionerismo", "active": true, "group_id": 27, "option_id": 191, "created_at": "2026-06-06T23:06:39.522+00:00", "modified_at": "2026-06-06T23:06:39.522+00:00", "display_order": 11},
  {"label": "Plantas silvestres comestibles", "active": true, "group_id": 27, "option_id": 192, "created_at": "2026-06-06T23:06:39.522+00:00", "modified_at": "2026-06-06T23:06:39.522+00:00", "display_order": 12},
  {"label": "Senderismo", "active": true, "group_id": 27, "option_id": 193, "created_at": "2026-06-06T23:06:39.522+00:00", "modified_at": "2026-06-06T23:06:39.522+00:00", "display_order": 13},
  {"label": "Seguridad en campamentos", "active": true, "group_id": 27, "option_id": 194, "created_at": "2026-06-06T23:06:39.522+00:00", "modified_at": "2026-06-06T23:06:39.522+00:00", "display_order": 14},
  {"label": "Supervivencia en clima frío", "active": true, "group_id": 27, "option_id": 195, "created_at": "2026-06-06T23:06:39.522+00:00", "modified_at": "2026-06-06T23:06:39.522+00:00", "display_order": 15},
  {"label": "Tiendas de campaña", "active": true, "group_id": 27, "option_id": 196, "created_at": "2026-06-06T23:06:39.522+00:00", "modified_at": "2026-06-06T23:06:39.522+00:00", "display_order": 16},
  {"label": "Vida primitiva", "active": true, "group_id": 27, "option_id": 197, "created_at": "2026-06-06T23:06:39.522+00:00", "modified_at": "2026-06-06T23:06:39.522+00:00", "display_order": 17},
  {"label": "Cetáceaos O Mamíferos marinos", "active": true, "group_id": 28, "option_id": 198, "created_at": "2026-06-06T23:06:42.238+00:00", "modified_at": "2026-06-06T23:06:42.238+00:00", "display_order": 1},
  {"label": "Especies en peligro de extinción", "active": true, "group_id": 28, "option_id": 199, "created_at": "2026-06-06T23:06:42.238+00:00", "modified_at": "2026-06-06T23:06:42.238+00:00", "display_order": 2},
  {"label": "Mamíferos", "active": true, "group_id": 28, "option_id": 200, "created_at": "2026-06-06T23:06:42.238+00:00", "modified_at": "2026-06-06T23:06:42.238+00:00", "display_order": 3},
  {"label": "Algas marinas", "active": true, "group_id": 29, "option_id": 201, "created_at": "2026-06-06T23:06:42.792+00:00", "modified_at": "2026-06-06T23:06:42.792+00:00", "display_order": 1},
  {"label": "Anfibios", "active": true, "group_id": 29, "option_id": 202, "created_at": "2026-06-06T23:06:42.792+00:00", "modified_at": "2026-06-06T23:06:42.792+00:00", "display_order": 2},
  {"label": "Antílopes", "active": true, "group_id": 29, "option_id": 203, "created_at": "2026-06-06T23:06:42.792+00:00", "modified_at": "2026-06-06T23:06:42.792+00:00", "display_order": 3},
  {"label": "Arácnidos", "active": true, "group_id": 29, "option_id": 204, "created_at": "2026-06-06T23:06:42.792+00:00", "modified_at": "2026-06-06T23:06:42.792+00:00", "display_order": 4},
  {"label": "Aves, y/o avanzado", "active": true, "group_id": 29, "option_id": 205, "created_at": "2026-06-06T23:06:42.792+00:00", "modified_at": "2026-06-06T23:06:42.792+00:00", "display_order": 5},
  {"label": "Dinosaurios O Fósiles", "active": true, "group_id": 29, "option_id": 206, "created_at": "2026-06-06T23:06:42.792+00:00", "modified_at": "2026-06-06T23:06:42.792+00:00", "display_order": 6},
  {"label": "Insectos, y/o avanzado", "active": true, "group_id": 29, "option_id": 207, "created_at": "2026-06-06T23:06:42.792+00:00", "modified_at": "2026-06-06T23:06:42.792+00:00", "display_order": 7},
  {"label": "Invertebrados marinos", "active": true, "group_id": 29, "option_id": 208, "created_at": "2026-06-06T23:06:42.792+00:00", "modified_at": "2026-06-06T23:06:42.792+00:00", "display_order": 8},
  {"label": "Lombrices", "active": true, "group_id": 29, "option_id": 209, "created_at": "2026-06-06T23:06:42.792+00:00", "modified_at": "2026-06-06T23:06:42.792+00:00", "display_order": 9},
  {"label": "Mariposas", "active": true, "group_id": 29, "option_id": 210, "created_at": "2026-06-06T23:06:42.792+00:00", "modified_at": "2026-06-06T23:06:42.792+00:00", "display_order": 10},
  {"label": "Marsupiales", "active": true, "group_id": 29, "option_id": 211, "created_at": "2026-06-06T23:06:42.792+00:00", "modified_at": "2026-06-06T23:06:42.792+00:00", "display_order": 11},
  {"label": "Murciélagos, y/o avanzado", "active": true, "group_id": 29, "option_id": 212, "created_at": "2026-06-06T23:06:42.792+00:00", "modified_at": "2026-06-06T23:06:42.792+00:00", "display_order": 12},
  {"label": "Odonatos, y/o avanzado", "active": true, "group_id": 29, "option_id": 213, "created_at": "2026-06-06T23:06:42.792+00:00", "modified_at": "2026-06-06T23:06:42.792+00:00", "display_order": 13},
  {"label": "Tiburones", "active": true, "group_id": 29, "option_id": 214, "created_at": "2026-06-06T23:06:42.792+00:00", "modified_at": "2026-06-06T23:06:42.792+00:00", "display_order": 14},
  {"label": "Vida microscópica", "active": true, "group_id": 29, "option_id": 215, "created_at": "2026-06-06T23:06:42.792+00:00", "modified_at": "2026-06-06T23:06:42.792+00:00", "display_order": 15},
  {"label": "Animales Domésticos", "active": true, "group_id": 30, "option_id": 216, "created_at": "2026-06-06T23:06:44.979+00:00", "modified_at": "2026-06-06T23:06:44.979+00:00", "display_order": 1},
  {"label": "Aves domésticas", "active": true, "group_id": 30, "option_id": 217, "created_at": "2026-06-06T23:06:44.979+00:00", "modified_at": "2026-06-06T23:06:44.979+00:00", "display_order": 2},
  {"label": "Aves de jaula O Loros y cacatúas", "active": true, "group_id": 30, "option_id": 218, "created_at": "2026-06-06T23:06:44.979+00:00", "modified_at": "2026-06-06T23:06:44.979+00:00", "display_order": 3},
  {"label": "Cuidado y entrenamiento de perros", "active": true, "group_id": 30, "option_id": 219, "created_at": "2026-06-06T23:06:44.979+00:00", "modified_at": "2026-06-06T23:06:44.979+00:00", "display_order": 4},
  {"label": "Gatos", "active": true, "group_id": 30, "option_id": 220, "created_at": "2026-06-06T23:06:44.979+00:00", "modified_at": "2026-06-06T23:06:44.979+00:00", "display_order": 5},
  {"label": "Mamíferos pequeños como mascotas", "active": true, "group_id": 30, "option_id": 221, "created_at": "2026-06-06T23:06:44.979+00:00", "modified_at": "2026-06-06T23:06:44.979+00:00", "display_order": 6},
  {"label": "Perros", "active": true, "group_id": 30, "option_id": 222, "created_at": "2026-06-06T23:06:44.979+00:00", "modified_at": "2026-06-06T23:06:44.979+00:00", "display_order": 7},
  {"label": "Peces", "active": true, "group_id": 30, "option_id": 223, "created_at": "2026-06-06T23:06:44.979+00:00", "modified_at": "2026-06-06T23:06:44.979+00:00", "display_order": 8},
  {"label": "Reptiles, y/o avanzado", "active": true, "group_id": 30, "option_id": 224, "created_at": "2026-06-06T23:06:44.979+00:00", "modified_at": "2026-06-06T23:06:44.979+00:00", "display_order": 9},
  {"label": "Herencia cultural", "active": true, "group_id": 32, "option_id": 225, "created_at": "2026-10-27T23:42:10.566+00:00", "modified_at": "2026-10-27T23:42:10.566+00:00", "display_order": 1},
  {"label": "Idiomas", "active": true, "group_id": 32, "option_id": 226, "created_at": "2026-10-27T23:42:10.566+00:00", "modified_at": "2026-10-27T23:42:10.566+00:00", "display_order": 2},
  {"label": "Multiculturalidad", "active": true, "group_id": 32, "option_id": 227, "created_at": "2026-10-27T23:42:10.566+00:00", "modified_at": "2026-10-27T23:42:10.566+00:00", "display_order": 3},
  {"label": "Temperancia", "active": true, "group_id": 32, "option_id": 228, "created_at": "2026-10-27T23:42:10.566+00:00", "modified_at": "2026-10-27T23:42:10.566+00:00", "display_order": 4},
  {"label": "Testificación de menores", "active": true, "group_id": 32, "option_id": 229, "created_at": "2026-10-27T23:42:10.566+00:00", "modified_at": "2026-10-27T23:42:10.566+00:00", "display_order": 5}]$j$::jsonb)
ON CONFLICT (option_id) DO NOTHING;

\echo master_honor_requirement_option_honors: insert 243
INSERT INTO public.master_honor_requirement_option_honors
SELECT * FROM jsonb_populate_recordset(NULL::public.master_honor_requirement_option_honors, $j$[{"active": true, "honor_id": 22, "option_id": 20, "created_at": "2026-06-06T23:06:10.02+00:00", "modified_at": "2026-06-06T23:06:10.02+00:00", "option_honor_id": 22},
  {"active": true, "honor_id": 23, "option_id": 21, "created_at": "2026-06-06T23:06:10.02+00:00", "modified_at": "2026-06-06T23:06:10.02+00:00", "option_honor_id": 23},
  {"active": true, "honor_id": 24, "option_id": 21, "created_at": "2026-06-06T23:06:10.02+00:00", "modified_at": "2026-06-06T23:06:10.02+00:00", "option_honor_id": 24},
  {"active": true, "honor_id": 30, "option_id": 22, "created_at": "2026-06-06T23:06:10.02+00:00", "modified_at": "2026-06-06T23:06:10.02+00:00", "option_honor_id": 25},
  {"active": true, "honor_id": 36, "option_id": 23, "created_at": "2026-06-06T23:06:10.02+00:00", "modified_at": "2026-06-06T23:06:10.02+00:00", "option_honor_id": 26},
  {"active": true, "honor_id": 55, "option_id": 24, "created_at": "2026-06-06T23:06:10.02+00:00", "modified_at": "2026-06-06T23:06:10.02+00:00", "option_honor_id": 27},
  {"active": true, "honor_id": 76, "option_id": 25, "created_at": "2026-06-06T23:06:10.02+00:00", "modified_at": "2026-06-06T23:06:10.02+00:00", "option_honor_id": 28},
  {"active": true, "honor_id": 77, "option_id": 26, "created_at": "2026-06-06T23:06:10.02+00:00", "modified_at": "2026-06-06T23:06:10.02+00:00", "option_honor_id": 29},
  {"active": true, "honor_id": 88, "option_id": 27, "created_at": "2026-06-06T23:06:10.02+00:00", "modified_at": "2026-06-06T23:06:10.02+00:00", "option_honor_id": 30},
  {"active": true, "honor_id": 89, "option_id": 28, "created_at": "2026-06-06T23:06:10.02+00:00", "modified_at": "2026-06-06T23:06:10.02+00:00", "option_honor_id": 31},
  {"active": true, "honor_id": 90, "option_id": 28, "created_at": "2026-06-06T23:06:10.02+00:00", "modified_at": "2026-06-06T23:06:10.02+00:00", "option_honor_id": 32},
  {"active": true, "honor_id": 91, "option_id": 29, "created_at": "2026-06-06T23:06:10.02+00:00", "modified_at": "2026-06-06T23:06:10.02+00:00", "option_honor_id": 33},
  {"active": true, "honor_id": 92, "option_id": 30, "created_at": "2026-06-06T23:06:10.02+00:00", "modified_at": "2026-06-06T23:06:10.02+00:00", "option_honor_id": 34},
  {"active": true, "honor_id": 108, "option_id": 31, "created_at": "2026-06-06T23:06:10.02+00:00", "modified_at": "2026-06-06T23:06:10.02+00:00", "option_honor_id": 35},
  {"active": true, "honor_id": 116, "option_id": 32, "created_at": "2026-06-06T23:06:10.02+00:00", "modified_at": "2026-06-06T23:06:10.02+00:00", "option_honor_id": 36},
  {"active": true, "honor_id": 120, "option_id": 33, "created_at": "2026-06-06T23:06:10.02+00:00", "modified_at": "2026-06-06T23:06:10.02+00:00", "option_honor_id": 37},
  {"active": true, "honor_id": 453, "option_id": 39, "created_at": "2026-06-06T23:06:14.413+00:00", "modified_at": "2026-06-06T23:06:14.413+00:00", "option_honor_id": 43},
  {"active": true, "honor_id": 455, "option_id": 40, "created_at": "2026-06-06T23:06:14.413+00:00", "modified_at": "2026-06-06T23:06:14.413+00:00", "option_honor_id": 44},
  {"active": true, "honor_id": 473, "option_id": 41, "created_at": "2026-06-06T23:06:14.413+00:00", "modified_at": "2026-06-06T23:06:14.413+00:00", "option_honor_id": 45},
  {"active": true, "honor_id": 474, "option_id": 41, "created_at": "2026-06-06T23:06:14.413+00:00", "modified_at": "2026-06-06T23:06:14.413+00:00", "option_honor_id": 46},
  {"active": true, "honor_id": 478, "option_id": 42, "created_at": "2026-06-06T23:06:14.413+00:00", "modified_at": "2026-06-06T23:06:14.413+00:00", "option_honor_id": 47},
  {"active": true, "honor_id": 485, "option_id": 43, "created_at": "2026-06-06T23:06:14.413+00:00", "modified_at": "2026-06-06T23:06:14.413+00:00", "option_honor_id": 48},
  {"active": true, "honor_id": 492, "option_id": 44, "created_at": "2026-06-06T23:06:14.413+00:00", "modified_at": "2026-06-06T23:06:14.413+00:00", "option_honor_id": 49},
  {"active": true, "honor_id": 515, "option_id": 45, "created_at": "2026-06-06T23:06:14.413+00:00", "modified_at": "2026-06-06T23:06:14.413+00:00", "option_honor_id": 50},
  {"active": true, "honor_id": 518, "option_id": 46, "created_at": "2026-06-06T23:06:14.413+00:00", "modified_at": "2026-06-06T23:06:14.413+00:00", "option_honor_id": 51},
  {"active": true, "honor_id": 535, "option_id": 47, "created_at": "2026-06-06T23:06:14.413+00:00", "modified_at": "2026-06-06T23:06:14.413+00:00", "option_honor_id": 52},
  {"active": true, "honor_id": 538, "option_id": 48, "created_at": "2026-06-06T23:06:14.413+00:00", "modified_at": "2026-06-06T23:06:14.413+00:00", "option_honor_id": 53},
  {"active": true, "honor_id": 546, "option_id": 49, "created_at": "2026-06-06T23:06:14.413+00:00", "modified_at": "2026-06-06T23:06:14.413+00:00", "option_honor_id": 54},
  {"active": true, "honor_id": 556, "option_id": 50, "created_at": "2026-06-06T23:06:14.413+00:00", "modified_at": "2026-06-06T23:06:14.413+00:00", "option_honor_id": 55},
  {"active": true, "honor_id": 548, "option_id": 51, "created_at": "2026-06-06T23:06:14.413+00:00", "modified_at": "2026-06-06T23:06:14.413+00:00", "option_honor_id": 56},
  {"active": true, "honor_id": 567, "option_id": 52, "created_at": "2026-06-06T23:06:14.413+00:00", "modified_at": "2026-06-06T23:06:14.413+00:00", "option_honor_id": 57},
  {"active": true, "honor_id": 568, "option_id": 52, "created_at": "2026-06-06T23:06:14.413+00:00", "modified_at": "2026-06-06T23:06:14.413+00:00", "option_honor_id": 58},
  {"active": true, "honor_id": 570, "option_id": 53, "created_at": "2026-06-06T23:06:14.413+00:00", "modified_at": "2026-06-06T23:06:14.413+00:00", "option_honor_id": 59},
  {"active": true, "honor_id": 575, "option_id": 54, "created_at": "2026-06-06T23:06:14.413+00:00", "modified_at": "2026-06-06T23:06:14.413+00:00", "option_honor_id": 60},
  {"active": true, "honor_id": 450, "option_id": 55, "created_at": "2026-06-06T23:06:16.729+00:00", "modified_at": "2026-06-06T23:06:16.729+00:00", "option_honor_id": 61},
  {"active": true, "honor_id": 444, "option_id": 56, "created_at": "2026-06-06T23:06:16.729+00:00", "modified_at": "2026-06-06T23:06:16.729+00:00", "option_honor_id": 62},
  {"active": true, "honor_id": 452, "option_id": 57, "created_at": "2026-06-06T23:06:16.729+00:00", "modified_at": "2026-06-06T23:06:16.729+00:00", "option_honor_id": 63},
  {"active": true, "honor_id": 460, "option_id": 58, "created_at": "2026-06-06T23:06:16.729+00:00", "modified_at": "2026-06-06T23:06:16.729+00:00", "option_honor_id": 64},
  {"active": true, "honor_id": 461, "option_id": 58, "created_at": "2026-06-06T23:06:16.729+00:00", "modified_at": "2026-06-06T23:06:16.729+00:00", "option_honor_id": 65},
  {"active": true, "honor_id": 496, "option_id": 59, "created_at": "2026-06-06T23:06:16.729+00:00", "modified_at": "2026-06-06T23:06:16.729+00:00", "option_honor_id": 66},
  {"active": true, "honor_id": 521, "option_id": 60, "created_at": "2026-06-06T23:06:16.729+00:00", "modified_at": "2026-06-06T23:06:16.729+00:00", "option_honor_id": 67},
  {"active": true, "honor_id": 522, "option_id": 60, "created_at": "2026-06-06T23:06:16.729+00:00", "modified_at": "2026-06-06T23:06:16.729+00:00", "option_honor_id": 68},
  {"active": true, "honor_id": 526, "option_id": 61, "created_at": "2026-06-06T23:06:16.729+00:00", "modified_at": "2026-06-06T23:06:16.729+00:00", "option_honor_id": 69},
  {"active": true, "honor_id": 533, "option_id": 62, "created_at": "2026-06-06T23:06:16.729+00:00", "modified_at": "2026-06-06T23:06:16.729+00:00", "option_honor_id": 70},
  {"active": true, "honor_id": 534, "option_id": 63, "created_at": "2026-06-06T23:06:16.729+00:00", "modified_at": "2026-06-06T23:06:16.729+00:00", "option_honor_id": 71},
  {"active": true, "honor_id": 542, "option_id": 64, "created_at": "2026-06-06T23:06:16.729+00:00", "modified_at": "2026-06-06T23:06:16.729+00:00", "option_honor_id": 72},
  {"active": true, "honor_id": 543, "option_id": 64, "created_at": "2026-06-06T23:06:16.729+00:00", "modified_at": "2026-06-06T23:06:16.729+00:00", "option_honor_id": 73},
  {"active": true, "honor_id": 544, "option_id": 65, "created_at": "2026-06-06T23:06:16.729+00:00", "modified_at": "2026-06-06T23:06:16.729+00:00", "option_honor_id": 74},
  {"active": true, "honor_id": 545, "option_id": 65, "created_at": "2026-06-06T23:06:16.729+00:00", "modified_at": "2026-06-06T23:06:16.729+00:00", "option_honor_id": 75},
  {"active": true, "honor_id": 573, "option_id": 66, "created_at": "2026-06-06T23:06:16.729+00:00", "modified_at": "2026-06-06T23:06:16.729+00:00", "option_honor_id": 76},
  {"active": true, "honor_id": 574, "option_id": 67, "created_at": "2026-06-06T23:06:16.729+00:00", "modified_at": "2026-06-06T23:06:16.729+00:00", "option_honor_id": 77},
  {"active": true, "honor_id": 464, "option_id": 68, "created_at": "2026-06-06T23:06:18.629+00:00", "modified_at": "2026-06-06T23:06:18.629+00:00", "option_honor_id": 78},
  {"active": true, "honor_id": 463, "option_id": 69, "created_at": "2026-06-06T23:06:18.629+00:00", "modified_at": "2026-06-06T23:06:18.629+00:00", "option_honor_id": 79},
  {"active": true, "honor_id": 510, "option_id": 70, "created_at": "2026-06-06T23:06:18.629+00:00", "modified_at": "2026-06-06T23:06:18.629+00:00", "option_honor_id": 80},
  {"active": true, "honor_id": 532, "option_id": 71, "created_at": "2026-06-06T23:06:18.629+00:00", "modified_at": "2026-06-06T23:06:18.629+00:00", "option_honor_id": 81},
  {"active": true, "honor_id": 552, "option_id": 72, "created_at": "2026-06-06T23:06:18.629+00:00", "modified_at": "2026-06-06T23:06:18.629+00:00", "option_honor_id": 82},
  {"active": true, "honor_id": 554, "option_id": 73, "created_at": "2026-06-06T23:06:18.629+00:00", "modified_at": "2026-06-06T23:06:18.629+00:00", "option_honor_id": 83},
  {"active": true, "honor_id": 457, "option_id": 74, "created_at": "2026-06-06T23:06:19.871+00:00", "modified_at": "2026-06-06T23:06:19.871+00:00", "option_honor_id": 84},
  {"active": true, "honor_id": 487, "option_id": 75, "created_at": "2026-06-06T23:06:19.871+00:00", "modified_at": "2026-06-06T23:06:19.871+00:00", "option_honor_id": 85},
  {"active": true, "honor_id": 488, "option_id": 75, "created_at": "2026-06-06T23:06:19.871+00:00", "modified_at": "2026-06-06T23:06:19.871+00:00", "option_honor_id": 86},
  {"active": true, "honor_id": 489, "option_id": 76, "created_at": "2026-06-06T23:06:19.871+00:00", "modified_at": "2026-06-06T23:06:19.871+00:00", "option_honor_id": 87},
  {"active": true, "honor_id": 497, "option_id": 77, "created_at": "2026-06-06T23:06:19.871+00:00", "modified_at": "2026-06-06T23:06:19.871+00:00", "option_honor_id": 88},
  {"active": true, "honor_id": 498, "option_id": 77, "created_at": "2026-06-06T23:06:19.871+00:00", "modified_at": "2026-06-06T23:06:19.871+00:00", "option_honor_id": 89},
  {"active": true, "honor_id": 499, "option_id": 78, "created_at": "2026-06-06T23:06:19.871+00:00", "modified_at": "2026-06-06T23:06:19.871+00:00", "option_honor_id": 90},
  {"active": true, "honor_id": 500, "option_id": 78, "created_at": "2026-06-06T23:06:19.871+00:00", "modified_at": "2026-06-06T23:06:19.871+00:00", "option_honor_id": 91},
  {"active": true, "honor_id": 501, "option_id": 79, "created_at": "2026-06-06T23:06:19.871+00:00", "modified_at": "2026-06-06T23:06:19.871+00:00", "option_honor_id": 92},
  {"active": true, "honor_id": 502, "option_id": 80, "created_at": "2026-06-06T23:06:19.871+00:00", "modified_at": "2026-06-06T23:06:19.871+00:00", "option_honor_id": 93},
  {"active": true, "honor_id": 664, "option_id": 81, "created_at": "2026-06-06T23:06:19.871+00:00", "modified_at": "2026-06-06T23:06:19.871+00:00", "option_honor_id": 94},
  {"active": true, "honor_id": 512, "option_id": 82, "created_at": "2026-06-06T23:06:19.871+00:00", "modified_at": "2026-06-06T23:06:19.871+00:00", "option_honor_id": 95},
  {"active": true, "honor_id": 513, "option_id": 82, "created_at": "2026-06-06T23:06:19.871+00:00", "modified_at": "2026-06-06T23:06:19.871+00:00", "option_honor_id": 96},
  {"active": true, "honor_id": 536, "option_id": 83, "created_at": "2026-06-06T23:06:19.871+00:00", "modified_at": "2026-06-06T23:06:19.871+00:00", "option_honor_id": 97},
  {"active": true, "honor_id": 537, "option_id": 83, "created_at": "2026-06-06T23:06:19.871+00:00", "modified_at": "2026-06-06T23:06:19.871+00:00", "option_honor_id": 98},
  {"active": true, "honor_id": 541, "option_id": 84, "created_at": "2026-06-06T23:06:19.871+00:00", "modified_at": "2026-06-06T23:06:19.871+00:00", "option_honor_id": 99},
  {"active": true, "honor_id": 550, "option_id": 85, "created_at": "2026-06-06T23:06:19.871+00:00", "modified_at": "2026-06-06T23:06:19.871+00:00", "option_honor_id": 100},
  {"active": true, "honor_id": 551, "option_id": 85, "created_at": "2026-06-06T23:06:19.871+00:00", "modified_at": "2026-06-06T23:06:19.871+00:00", "option_honor_id": 101},
  {"active": true, "honor_id": 561, "option_id": 86, "created_at": "2026-06-06T23:06:19.871+00:00", "modified_at": "2026-06-06T23:06:19.871+00:00", "option_honor_id": 102},
  {"active": true, "honor_id": 565, "option_id": 87, "created_at": "2026-06-06T23:06:19.871+00:00", "modified_at": "2026-06-06T23:06:19.871+00:00", "option_honor_id": 103},
  {"active": true, "honor_id": 566, "option_id": 87, "created_at": "2026-06-06T23:06:19.871+00:00", "modified_at": "2026-06-06T23:06:19.871+00:00", "option_honor_id": 104},
  {"active": true, "honor_id": 213, "option_id": 88, "created_at": "2026-06-06T23:06:19.871+00:00", "modified_at": "2026-06-06T23:06:19.871+00:00", "option_honor_id": 105},
  {"active": true, "honor_id": 705, "option_id": 88, "created_at": "2026-06-06T23:06:19.871+00:00", "modified_at": "2026-06-06T23:06:19.871+00:00", "option_honor_id": 106},
  {"active": true, "honor_id": 571, "option_id": 89, "created_at": "2026-06-06T23:06:19.871+00:00", "modified_at": "2026-06-06T23:06:19.871+00:00", "option_honor_id": 107},
  {"active": true, "honor_id": 572, "option_id": 89, "created_at": "2026-06-06T23:06:19.871+00:00", "modified_at": "2026-06-06T23:06:19.871+00:00", "option_honor_id": 108},
  {"active": true, "honor_id": 646, "option_id": 90, "created_at": "2026-06-06T23:06:22.459+00:00", "modified_at": "2026-06-06T23:06:22.459+00:00", "option_honor_id": 109},
  {"active": true, "honor_id": 647, "option_id": 90, "created_at": "2026-06-06T23:06:22.459+00:00", "modified_at": "2026-06-06T23:06:22.459+00:00", "option_honor_id": 110},
  {"active": true, "honor_id": 409, "option_id": 91, "created_at": "2026-06-06T23:06:22.459+00:00", "modified_at": "2026-06-06T23:06:22.459+00:00", "option_honor_id": 111},
  {"active": true, "honor_id": 410, "option_id": 91, "created_at": "2026-06-06T23:06:22.459+00:00", "modified_at": "2026-06-06T23:06:22.459+00:00", "option_honor_id": 112},
  {"active": true, "honor_id": 411, "option_id": 92, "created_at": "2026-06-06T23:06:22.459+00:00", "modified_at": "2026-06-06T23:06:22.459+00:00", "option_honor_id": 113},
  {"active": true, "honor_id": 418, "option_id": 93, "created_at": "2026-06-06T23:06:22.459+00:00", "modified_at": "2026-06-06T23:06:22.459+00:00", "option_honor_id": 114},
  {"active": true, "honor_id": 420, "option_id": 94, "created_at": "2026-06-06T23:06:22.459+00:00", "modified_at": "2026-06-06T23:06:22.459+00:00", "option_honor_id": 115},
  {"active": true, "honor_id": 421, "option_id": 94, "created_at": "2026-06-06T23:06:22.459+00:00", "modified_at": "2026-06-06T23:06:22.459+00:00", "option_honor_id": 116},
  {"active": true, "honor_id": 432, "option_id": 95, "created_at": "2026-06-06T23:06:22.459+00:00", "modified_at": "2026-06-06T23:06:22.459+00:00", "option_honor_id": 117},
  {"active": true, "honor_id": 369, "option_id": 96, "created_at": "2026-06-06T23:06:23.432+00:00", "modified_at": "2026-06-06T23:06:23.432+00:00", "option_honor_id": 118},
  {"active": true, "honor_id": 370, "option_id": 96, "created_at": "2026-06-06T23:06:23.432+00:00", "modified_at": "2026-06-06T23:06:23.432+00:00", "option_honor_id": 119},
  {"active": true, "honor_id": 144, "option_id": 97, "created_at": "2026-06-06T23:06:23.432+00:00", "modified_at": "2026-06-06T23:06:23.432+00:00", "option_honor_id": 120},
  {"active": true, "honor_id": 383, "option_id": 98, "created_at": "2026-06-06T23:06:23.432+00:00", "modified_at": "2026-06-06T23:06:23.432+00:00", "option_honor_id": 121},
  {"active": true, "honor_id": 389, "option_id": 99, "created_at": "2026-06-06T23:06:23.432+00:00", "modified_at": "2026-06-06T23:06:23.432+00:00", "option_honor_id": 122},
  {"active": true, "honor_id": 582, "option_id": 100, "created_at": "2026-06-06T23:06:23.432+00:00", "modified_at": "2026-06-06T23:06:23.432+00:00", "option_honor_id": 123},
  {"active": true, "honor_id": 173, "option_id": 101, "created_at": "2026-06-06T23:06:23.432+00:00", "modified_at": "2026-06-06T23:06:23.432+00:00", "option_honor_id": 124},
  {"active": true, "honor_id": 174, "option_id": 102, "created_at": "2026-06-06T23:06:23.432+00:00", "modified_at": "2026-06-06T23:06:23.432+00:00", "option_honor_id": 125},
  {"active": true, "honor_id": 394, "option_id": 103, "created_at": "2026-06-06T23:06:23.432+00:00", "modified_at": "2026-06-06T23:06:23.432+00:00", "option_honor_id": 126},
  {"active": true, "honor_id": 407, "option_id": 104, "created_at": "2026-06-06T23:06:23.432+00:00", "modified_at": "2026-06-06T23:06:23.432+00:00", "option_honor_id": 127},
  {"active": true, "honor_id": 408, "option_id": 104, "created_at": "2026-06-06T23:06:23.432+00:00", "modified_at": "2026-06-06T23:06:23.432+00:00", "option_honor_id": 128},
  {"active": true, "honor_id": 417, "option_id": 105, "created_at": "2026-06-06T23:06:23.432+00:00", "modified_at": "2026-06-06T23:06:23.432+00:00", "option_honor_id": 129},
  {"active": true, "honor_id": 425, "option_id": 106, "created_at": "2026-06-06T23:06:23.432+00:00", "modified_at": "2026-06-06T23:06:23.432+00:00", "option_honor_id": 130},
  {"active": true, "honor_id": 426, "option_id": 106, "created_at": "2026-06-06T23:06:23.432+00:00", "modified_at": "2026-06-06T23:06:23.432+00:00", "option_honor_id": 131},
  {"active": true, "honor_id": 435, "option_id": 107, "created_at": "2026-06-06T23:06:23.432+00:00", "modified_at": "2026-06-06T23:06:23.432+00:00", "option_honor_id": 132},
  {"active": true, "honor_id": 436, "option_id": 108, "created_at": "2026-06-06T23:06:23.432+00:00", "modified_at": "2026-06-06T23:06:23.432+00:00", "option_honor_id": 133},
  {"active": true, "honor_id": 19, "option_id": 109, "created_at": "2026-06-06T23:06:25.624+00:00", "modified_at": "2026-06-06T23:06:25.624+00:00", "option_honor_id": 134},
  {"active": true, "honor_id": 33, "option_id": 110, "created_at": "2026-06-06T23:06:25.624+00:00", "modified_at": "2026-06-06T23:06:25.624+00:00", "option_honor_id": 135},
  {"active": true, "honor_id": 34, "option_id": 110, "created_at": "2026-06-06T23:06:25.624+00:00", "modified_at": "2026-06-06T23:06:25.624+00:00", "option_honor_id": 136},
  {"active": true, "honor_id": 49, "option_id": 111, "created_at": "2026-06-06T23:06:25.624+00:00", "modified_at": "2026-06-06T23:06:25.624+00:00", "option_honor_id": 137},
  {"active": true, "honor_id": 50, "option_id": 111, "created_at": "2026-06-06T23:06:25.624+00:00", "modified_at": "2026-06-06T23:06:25.624+00:00", "option_honor_id": 138},
  {"active": true, "honor_id": 57, "option_id": 112, "created_at": "2026-06-06T23:06:25.624+00:00", "modified_at": "2026-06-06T23:06:25.624+00:00", "option_honor_id": 139},
  {"active": true, "honor_id": 63, "option_id": 113, "created_at": "2026-06-06T23:06:25.624+00:00", "modified_at": "2026-06-06T23:06:25.624+00:00", "option_honor_id": 140},
  {"active": true, "honor_id": 64, "option_id": 114, "created_at": "2026-06-06T23:06:25.624+00:00", "modified_at": "2026-06-06T23:06:25.624+00:00", "option_honor_id": 141},
  {"active": true, "honor_id": 71, "option_id": 115, "created_at": "2026-06-06T23:06:25.624+00:00", "modified_at": "2026-06-06T23:06:25.624+00:00", "option_honor_id": 142},
  {"active": true, "honor_id": 73, "option_id": 116, "created_at": "2026-06-06T23:06:25.624+00:00", "modified_at": "2026-06-06T23:06:25.624+00:00", "option_honor_id": 143},
  {"active": true, "honor_id": 102, "option_id": 117, "created_at": "2026-06-06T23:06:25.624+00:00", "modified_at": "2026-06-06T23:06:25.624+00:00", "option_honor_id": 144},
  {"active": true, "honor_id": 118, "option_id": 118, "created_at": "2026-06-06T23:06:25.624+00:00", "modified_at": "2026-06-06T23:06:25.624+00:00", "option_honor_id": 145},
  {"active": true, "honor_id": 126, "option_id": 119, "created_at": "2026-06-06T23:06:25.624+00:00", "modified_at": "2026-06-06T23:06:25.624+00:00", "option_honor_id": 146},
  {"active": true, "honor_id": 129, "option_id": 120, "created_at": "2026-06-06T23:06:25.624+00:00", "modified_at": "2026-06-06T23:06:25.624+00:00", "option_honor_id": 147},
  {"active": true, "honor_id": 132, "option_id": 121, "created_at": "2026-06-06T23:06:25.624+00:00", "modified_at": "2026-06-06T23:06:25.624+00:00", "option_honor_id": 148},
  {"active": true, "honor_id": 135, "option_id": 122, "created_at": "2026-06-06T23:06:25.624+00:00", "modified_at": "2026-06-06T23:06:25.624+00:00", "option_honor_id": 149},
  {"active": true, "honor_id": 140, "option_id": 123, "created_at": "2026-06-06T23:06:25.624+00:00", "modified_at": "2026-06-06T23:06:25.624+00:00", "option_honor_id": 150},
  {"active": true, "honor_id": 400, "option_id": 124, "created_at": "2026-06-06T23:06:28.094+00:00", "modified_at": "2026-06-06T23:06:28.094+00:00", "option_honor_id": 151},
  {"active": true, "honor_id": 413, "option_id": 125, "created_at": "2026-06-06T23:06:28.094+00:00", "modified_at": "2026-06-06T23:06:28.094+00:00", "option_honor_id": 152},
  {"active": true, "honor_id": 368, "option_id": 126, "created_at": "2026-06-06T23:06:28.509+00:00", "modified_at": "2026-06-06T23:06:28.509+00:00", "option_honor_id": 153},
  {"active": true, "honor_id": 375, "option_id": 127, "created_at": "2026-06-06T23:06:28.509+00:00", "modified_at": "2026-06-06T23:06:28.509+00:00", "option_honor_id": 154},
  {"active": true, "honor_id": 376, "option_id": 127, "created_at": "2026-06-06T23:06:28.509+00:00", "modified_at": "2026-06-06T23:06:28.509+00:00", "option_honor_id": 155},
  {"active": true, "honor_id": 382, "option_id": 128, "created_at": "2026-06-06T23:06:28.509+00:00", "modified_at": "2026-06-06T23:06:28.509+00:00", "option_honor_id": 156},
  {"active": true, "honor_id": 384, "option_id": 129, "created_at": "2026-06-06T23:06:28.509+00:00", "modified_at": "2026-06-06T23:06:28.509+00:00", "option_honor_id": 157},
  {"active": true, "honor_id": 385, "option_id": 129, "created_at": "2026-06-06T23:06:28.509+00:00", "modified_at": "2026-06-06T23:06:28.509+00:00", "option_honor_id": 158},
  {"active": true, "honor_id": 390, "option_id": 130, "created_at": "2026-06-06T23:06:28.509+00:00", "modified_at": "2026-06-06T23:06:28.509+00:00", "option_honor_id": 159},
  {"active": true, "honor_id": 278, "option_id": 131, "created_at": "2026-06-06T23:06:28.509+00:00", "modified_at": "2026-06-06T23:06:28.509+00:00", "option_honor_id": 160},
  {"active": true, "honor_id": 403, "option_id": 132, "created_at": "2026-06-06T23:06:28.509+00:00", "modified_at": "2026-06-06T23:06:28.509+00:00", "option_honor_id": 161},
  {"active": true, "honor_id": 680, "option_id": 133, "created_at": "2026-06-06T23:06:28.509+00:00", "modified_at": "2026-06-06T23:06:28.509+00:00", "option_honor_id": 162},
  {"active": true, "honor_id": 416, "option_id": 134, "created_at": "2026-06-06T23:06:28.509+00:00", "modified_at": "2026-06-06T23:06:28.509+00:00", "option_honor_id": 163},
  {"active": true, "honor_id": 423, "option_id": 135, "created_at": "2026-06-06T23:06:28.509+00:00", "modified_at": "2026-06-06T23:06:28.509+00:00", "option_honor_id": 164},
  {"active": true, "honor_id": 439, "option_id": 136, "created_at": "2026-06-06T23:06:28.509+00:00", "modified_at": "2026-06-06T23:06:28.509+00:00", "option_honor_id": 165},
  {"active": true, "honor_id": 19, "option_id": 137, "created_at": "2026-06-06T23:06:31.446+00:00", "modified_at": "2026-06-06T23:06:31.446+00:00", "option_honor_id": 166},
  {"active": true, "honor_id": 39, "option_id": 138, "created_at": "2026-06-06T23:06:31.446+00:00", "modified_at": "2026-06-06T23:06:31.446+00:00", "option_honor_id": 167},
  {"active": true, "honor_id": 46, "option_id": 139, "created_at": "2026-06-06T23:06:31.446+00:00", "modified_at": "2026-06-06T23:06:31.446+00:00", "option_honor_id": 168},
  {"active": true, "honor_id": 47, "option_id": 140, "created_at": "2026-06-06T23:06:31.446+00:00", "modified_at": "2026-06-06T23:06:31.446+00:00", "option_honor_id": 169},
  {"active": true, "honor_id": 49, "option_id": 141, "created_at": "2026-06-06T23:06:31.446+00:00", "modified_at": "2026-06-06T23:06:31.446+00:00", "option_honor_id": 170},
  {"active": true, "honor_id": 51, "option_id": 142, "created_at": "2026-06-06T23:06:31.446+00:00", "modified_at": "2026-06-06T23:06:31.446+00:00", "option_honor_id": 171},
  {"active": true, "honor_id": 58, "option_id": 143, "created_at": "2026-06-06T23:06:31.446+00:00", "modified_at": "2026-06-06T23:06:31.446+00:00", "option_honor_id": 172},
  {"active": true, "honor_id": 60, "option_id": 144, "created_at": "2026-06-06T23:06:31.446+00:00", "modified_at": "2026-06-06T23:06:31.446+00:00", "option_honor_id": 173},
  {"active": true, "honor_id": 114, "option_id": 145, "created_at": "2026-06-06T23:06:31.446+00:00", "modified_at": "2026-06-06T23:06:31.446+00:00", "option_honor_id": 174},
  {"active": true, "honor_id": 660, "option_id": 146, "created_at": "2026-06-06T23:06:31.446+00:00", "modified_at": "2026-06-06T23:06:31.446+00:00", "option_honor_id": 175},
  {"active": true, "honor_id": 67, "option_id": 147, "created_at": "2026-06-06T23:06:31.446+00:00", "modified_at": "2026-06-06T23:06:31.446+00:00", "option_honor_id": 176},
  {"active": true, "honor_id": 665, "option_id": 148, "created_at": "2026-06-06T23:06:31.446+00:00", "modified_at": "2026-06-06T23:06:31.446+00:00", "option_honor_id": 177},
  {"active": true, "honor_id": 78, "option_id": 149, "created_at": "2026-06-06T23:06:31.446+00:00", "modified_at": "2026-06-06T23:06:31.446+00:00", "option_honor_id": 178},
  {"active": true, "honor_id": 85, "option_id": 150, "created_at": "2026-06-06T23:06:31.446+00:00", "modified_at": "2026-06-06T23:06:31.446+00:00", "option_honor_id": 179},
  {"active": true, "honor_id": 95, "option_id": 151, "created_at": "2026-06-06T23:06:31.446+00:00", "modified_at": "2026-06-06T23:06:31.446+00:00", "option_honor_id": 180},
  {"active": true, "honor_id": 103, "option_id": 152, "created_at": "2026-06-06T23:06:31.446+00:00", "modified_at": "2026-06-06T23:06:31.446+00:00", "option_honor_id": 181},
  {"active": true, "honor_id": 112, "option_id": 153, "created_at": "2026-06-06T23:06:31.446+00:00", "modified_at": "2026-06-06T23:06:31.446+00:00", "option_honor_id": 182},
  {"active": true, "honor_id": 709, "option_id": 154, "created_at": "2026-06-06T23:06:31.446+00:00", "modified_at": "2026-06-06T23:06:31.446+00:00", "option_honor_id": 183},
  {"active": true, "honor_id": 579, "option_id": 155, "created_at": "2026-06-06T23:06:34.443+00:00", "modified_at": "2026-06-06T23:06:34.443+00:00", "option_honor_id": 184},
  {"active": true, "honor_id": 386, "option_id": 156, "created_at": "2026-06-06T23:06:34.443+00:00", "modified_at": "2026-06-06T23:06:34.443+00:00", "option_honor_id": 185},
  {"active": true, "honor_id": 485, "option_id": 157, "created_at": "2026-06-06T23:06:34.443+00:00", "modified_at": "2026-06-06T23:06:34.443+00:00", "option_honor_id": 186},
  {"active": true, "honor_id": 605, "option_id": 158, "created_at": "2026-06-06T23:06:34.443+00:00", "modified_at": "2026-06-06T23:06:34.443+00:00", "option_honor_id": 187},
  {"active": true, "honor_id": 581, "option_id": 159, "created_at": "2026-06-06T23:06:34.443+00:00", "modified_at": "2026-06-06T23:06:34.443+00:00", "option_honor_id": 188},
  {"active": true, "honor_id": 582, "option_id": 160, "created_at": "2026-06-06T23:06:34.443+00:00", "modified_at": "2026-06-06T23:06:34.443+00:00", "option_honor_id": 189},
  {"active": true, "honor_id": 591, "option_id": 161, "created_at": "2026-06-06T23:06:34.443+00:00", "modified_at": "2026-06-06T23:06:34.443+00:00", "option_honor_id": 190},
  {"active": true, "honor_id": 603, "option_id": 162, "created_at": "2026-06-06T23:06:34.443+00:00", "modified_at": "2026-06-06T23:06:34.443+00:00", "option_honor_id": 191},
  {"active": true, "honor_id": 576, "option_id": 163, "created_at": "2026-06-06T23:06:35.672+00:00", "modified_at": "2026-06-06T23:06:35.672+00:00", "option_honor_id": 192},
  {"active": true, "honor_id": 596, "option_id": 164, "created_at": "2026-06-06T23:06:35.672+00:00", "modified_at": "2026-06-06T23:06:35.672+00:00", "option_honor_id": 193},
  {"active": true, "honor_id": 597, "option_id": 165, "created_at": "2026-06-06T23:06:35.672+00:00", "modified_at": "2026-06-06T23:06:35.672+00:00", "option_honor_id": 194},
  {"active": true, "honor_id": 597, "option_id": 166, "created_at": "2026-06-06T23:06:35.672+00:00", "modified_at": "2026-06-06T23:06:35.672+00:00", "option_honor_id": 195},
  {"active": true, "honor_id": 598, "option_id": 166, "created_at": "2026-06-06T23:06:35.672+00:00", "modified_at": "2026-06-06T23:06:35.672+00:00", "option_honor_id": 196},
  {"active": true, "honor_id": 601, "option_id": 167, "created_at": "2026-06-06T23:06:35.672+00:00", "modified_at": "2026-06-06T23:06:35.672+00:00", "option_honor_id": 197},
  {"active": true, "honor_id": 602, "option_id": 168, "created_at": "2026-06-06T23:06:35.672+00:00", "modified_at": "2026-06-06T23:06:35.672+00:00", "option_honor_id": 198},
  {"active": true, "honor_id": 583, "option_id": 169, "created_at": "2026-06-06T23:06:36.632+00:00", "modified_at": "2026-06-06T23:06:36.632+00:00", "option_honor_id": 199},
  {"active": true, "honor_id": 593, "option_id": 170, "created_at": "2026-06-06T23:06:36.632+00:00", "modified_at": "2026-06-06T23:06:36.632+00:00", "option_honor_id": 200},
  {"active": true, "honor_id": 600, "option_id": 171, "created_at": "2026-06-06T23:06:36.632+00:00", "modified_at": "2026-06-06T23:06:36.632+00:00", "option_honor_id": 201},
  {"active": true, "honor_id": 574, "option_id": 172, "created_at": "2026-06-06T23:06:36.632+00:00", "modified_at": "2026-06-06T23:06:36.632+00:00", "option_honor_id": 202},
  {"active": true, "honor_id": 608, "option_id": 173, "created_at": "2026-06-06T23:06:36.632+00:00", "modified_at": "2026-06-06T23:06:36.632+00:00", "option_honor_id": 203},
  {"active": true, "honor_id": 157, "option_id": 174, "created_at": "2026-06-06T23:06:37.732+00:00", "modified_at": "2026-06-06T23:06:37.732+00:00", "option_honor_id": 204},
  {"active": true, "honor_id": 158, "option_id": 174, "created_at": "2026-06-06T23:06:37.732+00:00", "modified_at": "2026-06-06T23:06:37.732+00:00", "option_honor_id": 205},
  {"active": true, "honor_id": 181, "option_id": 175, "created_at": "2026-06-06T23:06:37.732+00:00", "modified_at": "2026-06-06T23:06:37.732+00:00", "option_honor_id": 206},
  {"active": true, "honor_id": 182, "option_id": 176, "created_at": "2026-06-06T23:06:37.732+00:00", "modified_at": "2026-06-06T23:06:37.732+00:00", "option_honor_id": 207},
  {"active": true, "honor_id": 183, "option_id": 177, "created_at": "2026-06-06T23:06:37.732+00:00", "modified_at": "2026-06-06T23:06:37.732+00:00", "option_honor_id": 208},
  {"active": true, "honor_id": 184, "option_id": 177, "created_at": "2026-06-06T23:06:37.732+00:00", "modified_at": "2026-06-06T23:06:37.732+00:00", "option_honor_id": 209},
  {"active": true, "honor_id": 201, "option_id": 178, "created_at": "2026-06-06T23:06:37.732+00:00", "modified_at": "2026-06-06T23:06:37.732+00:00", "option_honor_id": 210},
  {"active": true, "honor_id": 206, "option_id": 179, "created_at": "2026-06-06T23:06:37.732+00:00", "modified_at": "2026-06-06T23:06:37.732+00:00", "option_honor_id": 211},
  {"active": true, "honor_id": 220, "option_id": 180, "created_at": "2026-06-06T23:06:37.732+00:00", "modified_at": "2026-06-06T23:06:37.732+00:00", "option_honor_id": 212},
  {"active": true, "honor_id": 18, "option_id": 181, "created_at": "2026-06-06T23:06:39.522+00:00", "modified_at": "2026-06-06T23:06:39.522+00:00", "option_honor_id": 213},
  {"active": true, "honor_id": 28, "option_id": 182, "created_at": "2026-06-06T23:06:39.522+00:00", "modified_at": "2026-06-06T23:06:39.522+00:00", "option_honor_id": 214},
  {"active": true, "honor_id": 29, "option_id": 183, "created_at": "2026-06-06T23:06:39.522+00:00", "modified_at": "2026-06-06T23:06:39.522+00:00", "option_honor_id": 215},
  {"active": true, "honor_id": 37, "option_id": 184, "created_at": "2026-06-06T23:06:39.522+00:00", "modified_at": "2026-06-06T23:06:39.522+00:00", "option_honor_id": 216},
  {"active": true, "honor_id": 60, "option_id": 185, "created_at": "2026-06-06T23:06:39.522+00:00", "modified_at": "2026-06-06T23:06:39.522+00:00", "option_honor_id": 217},
  {"active": true, "honor_id": 62, "option_id": 186, "created_at": "2026-06-06T23:06:39.522+00:00", "modified_at": "2026-06-06T23:06:39.522+00:00", "option_honor_id": 218},
  {"active": true, "honor_id": 80, "option_id": 187, "created_at": "2026-06-06T23:06:39.522+00:00", "modified_at": "2026-06-06T23:06:39.522+00:00", "option_honor_id": 219},
  {"active": true, "honor_id": 82, "option_id": 188, "created_at": "2026-06-06T23:06:39.522+00:00", "modified_at": "2026-06-06T23:06:39.522+00:00", "option_honor_id": 220},
  {"active": true, "honor_id": 93, "option_id": 189, "created_at": "2026-06-06T23:06:39.522+00:00", "modified_at": "2026-06-06T23:06:39.522+00:00", "option_honor_id": 221},
  {"active": true, "honor_id": 95, "option_id": 190, "created_at": "2026-06-06T23:06:39.522+00:00", "modified_at": "2026-06-06T23:06:39.522+00:00", "option_honor_id": 222},
  {"active": true, "honor_id": 101, "option_id": 191, "created_at": "2026-06-06T23:06:39.522+00:00", "modified_at": "2026-06-06T23:06:39.522+00:00", "option_honor_id": 223},
  {"active": true, "honor_id": 557, "option_id": 192, "created_at": "2026-06-06T23:06:39.522+00:00", "modified_at": "2026-06-06T23:06:39.522+00:00", "option_honor_id": 224},
  {"active": true, "honor_id": 112, "option_id": 193, "created_at": "2026-06-06T23:06:39.522+00:00", "modified_at": "2026-06-06T23:06:39.522+00:00", "option_honor_id": 225},
  {"active": true, "honor_id": 110, "option_id": 194, "created_at": "2026-06-06T23:06:39.522+00:00", "modified_at": "2026-06-06T23:06:39.522+00:00", "option_honor_id": 226},
  {"active": true, "honor_id": 119, "option_id": 195, "created_at": "2026-06-06T23:06:39.522+00:00", "modified_at": "2026-06-06T23:06:39.522+00:00", "option_honor_id": 227},
  {"active": true, "honor_id": 128, "option_id": 196, "created_at": "2026-06-06T23:06:39.522+00:00", "modified_at": "2026-06-06T23:06:39.522+00:00", "option_honor_id": 228},
  {"active": true, "honor_id": 139, "option_id": 197, "created_at": "2026-06-06T23:06:39.522+00:00", "modified_at": "2026-06-06T23:06:39.522+00:00", "option_honor_id": 229},
  {"active": true, "honor_id": 479, "option_id": 198, "created_at": "2026-06-06T23:06:42.238+00:00", "modified_at": "2026-06-06T23:06:42.238+00:00", "option_honor_id": 230},
  {"active": true, "honor_id": 531, "option_id": 198, "created_at": "2026-06-06T23:06:42.238+00:00", "modified_at": "2026-06-06T23:06:42.238+00:00", "option_honor_id": 231},
  {"active": true, "honor_id": 502, "option_id": 199, "created_at": "2026-06-06T23:06:42.238+00:00", "modified_at": "2026-06-06T23:06:42.238+00:00", "option_honor_id": 232},
  {"active": true, "honor_id": 529, "option_id": 200, "created_at": "2026-06-06T23:06:42.238+00:00", "modified_at": "2026-06-06T23:06:42.238+00:00", "option_honor_id": 233},
  {"active": true, "honor_id": 443, "option_id": 201, "created_at": "2026-06-06T23:06:42.792+00:00", "modified_at": "2026-06-06T23:06:42.792+00:00", "option_honor_id": 234},
  {"active": true, "honor_id": 444, "option_id": 202, "created_at": "2026-06-06T23:06:42.792+00:00", "modified_at": "2026-06-06T23:06:42.792+00:00", "option_honor_id": 235},
  {"active": true, "honor_id": 450, "option_id": 203, "created_at": "2026-06-06T23:06:42.792+00:00", "modified_at": "2026-06-06T23:06:42.792+00:00", "option_honor_id": 236},
  {"active": true, "honor_id": 452, "option_id": 204, "created_at": "2026-06-06T23:06:42.792+00:00", "modified_at": "2026-06-06T23:06:42.792+00:00", "option_honor_id": 237},
  {"active": true, "honor_id": 460, "option_id": 205, "created_at": "2026-06-06T23:06:42.792+00:00", "modified_at": "2026-06-06T23:06:42.792+00:00", "option_honor_id": 238},
  {"active": true, "honor_id": 461, "option_id": 205, "created_at": "2026-06-06T23:06:42.792+00:00", "modified_at": "2026-06-06T23:06:42.792+00:00", "option_honor_id": 239},
  {"active": true, "honor_id": 496, "option_id": 206, "created_at": "2026-06-06T23:06:42.792+00:00", "modified_at": "2026-06-06T23:06:42.792+00:00", "option_honor_id": 240},
  {"active": true, "honor_id": 664, "option_id": 206, "created_at": "2026-06-06T23:06:42.792+00:00", "modified_at": "2026-06-06T23:06:42.792+00:00", "option_honor_id": 241},
  {"active": true, "honor_id": 521, "option_id": 207, "created_at": "2026-06-06T23:06:42.792+00:00", "modified_at": "2026-06-06T23:06:42.792+00:00", "option_honor_id": 242},
  {"active": true, "honor_id": 522, "option_id": 207, "created_at": "2026-06-06T23:06:42.792+00:00", "modified_at": "2026-06-06T23:06:42.792+00:00", "option_honor_id": 243},
  {"active": true, "honor_id": 523, "option_id": 208, "created_at": "2026-06-06T23:06:42.792+00:00", "modified_at": "2026-06-06T23:06:42.792+00:00", "option_honor_id": 244},
  {"active": true, "honor_id": 526, "option_id": 209, "created_at": "2026-06-06T23:06:42.792+00:00", "modified_at": "2026-06-06T23:06:42.792+00:00", "option_honor_id": 245},
  {"active": true, "honor_id": 533, "option_id": 210, "created_at": "2026-06-06T23:06:42.792+00:00", "modified_at": "2026-06-06T23:06:42.792+00:00", "option_honor_id": 246},
  {"active": true, "honor_id": 534, "option_id": 211, "created_at": "2026-06-06T23:06:42.792+00:00", "modified_at": "2026-06-06T23:06:42.792+00:00", "option_honor_id": 247},
  {"active": true, "honor_id": 542, "option_id": 212, "created_at": "2026-06-06T23:06:42.792+00:00", "modified_at": "2026-06-06T23:06:42.792+00:00", "option_honor_id": 248},
  {"active": true, "honor_id": 543, "option_id": 212, "created_at": "2026-06-06T23:06:42.792+00:00", "modified_at": "2026-06-06T23:06:42.792+00:00", "option_honor_id": 249},
  {"active": true, "honor_id": 544, "option_id": 213, "created_at": "2026-06-06T23:06:42.792+00:00", "modified_at": "2026-06-06T23:06:42.792+00:00", "option_honor_id": 250},
  {"active": true, "honor_id": 545, "option_id": 213, "created_at": "2026-06-06T23:06:42.792+00:00", "modified_at": "2026-06-06T23:06:42.792+00:00", "option_honor_id": 251},
  {"active": true, "honor_id": 573, "option_id": 214, "created_at": "2026-06-06T23:06:42.792+00:00", "modified_at": "2026-06-06T23:06:42.792+00:00", "option_honor_id": 252},
  {"active": true, "honor_id": 574, "option_id": 215, "created_at": "2026-06-06T23:06:42.792+00:00", "modified_at": "2026-06-06T23:06:42.792+00:00", "option_honor_id": 253},
  {"active": true, "honor_id": 446, "option_id": 216, "created_at": "2026-06-06T23:06:44.979+00:00", "modified_at": "2026-06-06T23:06:44.979+00:00", "option_honor_id": 254},
  {"active": true, "honor_id": 463, "option_id": 217, "created_at": "2026-06-06T23:06:44.979+00:00", "modified_at": "2026-06-06T23:06:44.979+00:00", "option_honor_id": 255},
  {"active": true, "honor_id": 464, "option_id": 218, "created_at": "2026-06-06T23:06:44.979+00:00", "modified_at": "2026-06-06T23:06:44.979+00:00", "option_honor_id": 256},
  {"active": true, "honor_id": 528, "option_id": 218, "created_at": "2026-06-06T23:06:44.979+00:00", "modified_at": "2026-06-06T23:06:44.979+00:00", "option_honor_id": 257},
  {"active": true, "honor_id": 495, "option_id": 219, "created_at": "2026-06-06T23:06:44.979+00:00", "modified_at": "2026-06-06T23:06:44.979+00:00", "option_honor_id": 258},
  {"active": true, "honor_id": 510, "option_id": 220, "created_at": "2026-06-06T23:06:44.979+00:00", "modified_at": "2026-06-06T23:06:44.979+00:00", "option_honor_id": 259},
  {"active": true, "honor_id": 532, "option_id": 221, "created_at": "2026-06-06T23:06:44.979+00:00", "modified_at": "2026-06-06T23:06:44.979+00:00", "option_honor_id": 260},
  {"active": true, "honor_id": 554, "option_id": 222, "created_at": "2026-06-06T23:06:44.979+00:00", "modified_at": "2026-06-06T23:06:44.979+00:00", "option_honor_id": 261},
  {"active": true, "honor_id": 552, "option_id": 223, "created_at": "2026-06-06T23:06:44.979+00:00", "modified_at": "2026-06-06T23:06:44.979+00:00", "option_honor_id": 262},
  {"active": true, "honor_id": 563, "option_id": 224, "created_at": "2026-06-06T23:06:44.979+00:00", "modified_at": "2026-06-06T23:06:44.979+00:00", "option_honor_id": 263},
  {"active": true, "honor_id": 564, "option_id": 224, "created_at": "2026-06-06T23:06:44.979+00:00", "modified_at": "2026-06-06T23:06:44.979+00:00", "option_honor_id": 264},
  {"active": true, "honor_id": 284, "option_id": 225, "created_at": "2026-10-27T23:42:10.566+00:00", "modified_at": "2026-10-27T23:42:10.566+00:00", "option_honor_id": 265},
  {"active": true, "honor_id": 403, "option_id": 226, "created_at": "2026-10-27T23:42:10.566+00:00", "modified_at": "2026-10-27T23:42:10.566+00:00", "option_honor_id": 266},
  {"active": true, "honor_id": 416, "option_id": 227, "created_at": "2026-10-27T23:42:10.566+00:00", "modified_at": "2026-10-27T23:42:10.566+00:00", "option_honor_id": 267},
  {"active": true, "honor_id": 434, "option_id": 228, "created_at": "2026-10-27T23:42:10.566+00:00", "modified_at": "2026-10-27T23:42:10.566+00:00", "option_honor_id": 268},
  {"active": true, "honor_id": 435, "option_id": 229, "created_at": "2026-10-27T23:42:10.566+00:00", "modified_at": "2026-10-27T23:42:10.566+00:00", "option_honor_id": 269}]$j$::jsonb)
ON CONFLICT (option_honor_id) DO NOTHING;

-- ----------------------------------------------------------------------
-- 2. Geography
-- ----------------------------------------------------------------------

\echo countries: insert 1
INSERT INTO public.countries
SELECT * FROM jsonb_populate_recordset(NULL::public.countries, $j$[{"name": "Estados Unidos", "active": false, "country_id": 39, "created_at": "2026-03-29T00:24:36.284+00:00", "modified_at": "2026-06-24T19:36:50.888+00:00", "abbreviation": "US", "age_of_majority": 18, "age_reference_timezone": null, "minor_self_login_min_age": 13}]$j$::jsonb)
ON CONFLICT (country_id) DO NOTHING;

\echo local_fields: update 4
UPDATE public.local_fields AS target
SET name = source.name, active = source.active, timezone = source.timezone, modified_at = now()
FROM jsonb_to_recordset($j$[{"local_field_id": 4, "name": "Asociación Centro de Veracruz", "active": true, "timezone": "America/Mexico_City"},
  {"local_field_id": 5, "name": "Asociación de los Tuxtlas", "active": true, "timezone": "America/Mexico_City"},
  {"local_field_id": 10, "name": "Asociación Pacífico Sur", "active": false, "timezone": null},
  {"local_field_id": 9, "name": "Asociación del Istmo", "active": false, "timezone": null}]$j$::jsonb) AS source(local_field_id integer, name varchar, active boolean, timezone varchar)
WHERE target.local_field_id = source.local_field_id
  AND (target.name, target.active, target.timezone) IS DISTINCT FROM (source.name, source.active, source.timezone);

\echo districts: insert 3
INSERT INTO public.districts
SELECT * FROM jsonb_populate_recordset(NULL::public.districts, $j$[{"name": "Distrito Santiago Tuxtla", "active": true, "created_at": "2026-09-07T21:05:56.041+00:00", "modified_at": "2026-09-07T21:05:56.041+00:00", "local_field_id": 5, "districlub_type_id": 23},
  {"name": "Distrito San Andres Tuxtla", "active": true, "created_at": "2026-09-07T21:05:57.896+00:00", "modified_at": "2026-09-07T21:05:57.896+00:00", "local_field_id": 5, "districlub_type_id": 24},
  {"name": "Distrito Catemaco", "active": true, "created_at": "2026-09-07T21:05:59.482+00:00", "modified_at": "2026-09-07T21:05:59.482+00:00", "local_field_id": 5, "districlub_type_id": 25}]$j$::jsonb)
ON CONFLICT (districlub_type_id) DO NOTHING;

\echo churches: insert 3
INSERT INTO public.churches
SELECT * FROM jsonb_populate_recordset(NULL::public.churches, $j$[{"name": "Iglesia Central Santiago", "active": true, "church_id": 3, "created_at": "2026-09-07T21:05:56.499+00:00", "modified_at": "2026-09-07T21:05:56.499+00:00", "districlub_type_id": 23},
  {"name": "Iglesia Central San Andres", "active": true, "church_id": 4, "created_at": "2026-09-07T21:05:58.294+00:00", "modified_at": "2026-09-07T21:05:58.294+00:00", "districlub_type_id": 24},
  {"name": "Iglesia Central Catemaco", "active": true, "church_id": 5, "created_at": "2026-09-07T21:05:59.888+00:00", "modified_at": "2026-09-07T21:05:59.888+00:00", "districlub_type_id": 25}]$j$::jsonb)
ON CONFLICT (church_id) DO NOTHING;

\echo coordination_zones: insert 1
INSERT INTO public.coordination_zones
SELECT * FROM jsonb_populate_recordset(NULL::public.coordination_zones, $j$[{"name": "Zona Veracruz", "active": true, "zone_id": 1, "created_at": "2026-06-18T18:24:28.968+00:00", "description": "Clubes de la zona Veracruz", "modified_at": "2026-06-18T18:24:28.968+00:00", "local_field_id": 4}]$j$::jsonb)
ON CONFLICT (zone_id) DO NOTHING;

\echo coordination_zone_districts: insert 4
INSERT INTO public.coordination_zone_districts
SELECT * FROM jsonb_populate_recordset(NULL::public.coordination_zone_districts, $j$[{"active": true, "zone_id": 1, "created_at": "2026-06-18T18:24:37.31+00:00", "modified_at": "2026-06-18T18:24:37.31+00:00", "zone_district_id": 1, "districlub_type_id": 1},
  {"active": true, "zone_id": 1, "created_at": "2026-06-18T18:24:45.024+00:00", "modified_at": "2026-06-18T18:24:45.024+00:00", "zone_district_id": 2, "districlub_type_id": 17},
  {"active": true, "zone_id": 1, "created_at": "2026-06-18T18:24:48.93+00:00", "modified_at": "2026-06-18T18:24:48.93+00:00", "zone_district_id": 3, "districlub_type_id": 8},
  {"active": true, "zone_id": 1, "created_at": "2026-06-18T18:24:57.316+00:00", "modified_at": "2026-06-18T18:24:57.316+00:00", "zone_district_id": 4, "districlub_type_id": 6}]$j$::jsonb)
ON CONFLICT (zone_district_id) DO NOTHING;

-- ----------------------------------------------------------------------
-- 3. Catalogs that already have rows and need adjustments
-- ----------------------------------------------------------------------

\echo classes: update 9
UPDATE public.classes AS target
SET active = source.active, description = source.description, min_duration_years = source.min_duration_years, max_duration_years = source.max_duration_years, advanced_enabled = source.advanced_enabled, modified_at = now()
FROM jsonb_to_recordset($j$[{"class_id": 8, "active": true, "description": null, "min_duration_years": 1, "max_duration_years": 1, "advanced_enabled": true},
  {"class_id": 11, "active": true, "description": null, "min_duration_years": 1, "max_duration_years": 1, "advanced_enabled": true},
  {"class_id": 7, "active": true, "description": null, "min_duration_years": 1, "max_duration_years": 1, "advanced_enabled": true},
  {"class_id": 9, "active": true, "description": null, "min_duration_years": 1, "max_duration_years": 1, "advanced_enabled": true},
  {"class_id": 10, "active": true, "description": null, "min_duration_years": 1, "max_duration_years": 1, "advanced_enabled": true},
  {"class_id": 12, "active": true, "description": null, "min_duration_years": 1, "max_duration_years": 1, "advanced_enabled": true},
  {"class_id": 15, "active": false, "description": null, "min_duration_years": 2, "max_duration_years": 3, "advanced_enabled": false},
  {"class_id": 14, "active": false, "description": "", "min_duration_years": 2, "max_duration_years": 3, "advanced_enabled": false},
  {"class_id": 13, "active": true, "description": null, "min_duration_years": 2, "max_duration_years": 3, "advanced_enabled": false}]$j$::jsonb) AS source(class_id integer, active boolean, description text, min_duration_years integer, max_duration_years integer, advanced_enabled boolean)
WHERE target.class_id = source.class_id
  AND (target.active, target.description, target.min_duration_years, target.max_duration_years, target.advanced_enabled) IS DISTINCT FROM (source.active, source.description, source.min_duration_years, source.max_duration_years, source.advanced_enabled);

\echo class_sections: update 13
UPDATE public.class_sections AS target
SET name = source.name, requirement_track = source.requirement_track, required_for_investiture = source.required_for_investiture, modified_at = now()
FROM jsonb_to_recordset($j$[{"section_id": 54, "name": "Aprender versículos de memoria y hacer reflexión", "requirement_track": "ADVANCED", "required_for_investiture": false},
  {"section_id": 55, "name": "Dedicar por lo menos cinco horas en servicio a la comunidad", "requirement_track": "ADVANCED", "required_for_investiture": false},
  {"section_id": 56, "name": "Ampliar la parte histórica con preguntas adicionales", "requirement_track": "ADVANCED", "required_for_investiture": false},
  {"section_id": 57, "name": "Caminar ocho kilómetros y llevar un diario", "requirement_track": "ADVANCED", "required_for_investiture": false},
  {"section_id": 58, "name": "Identificar 12 pájaros", "requirement_track": "ADVANCED", "required_for_investiture": false},
  {"section_id": 60, "name": "Identificar y describir 12 árboles", "requirement_track": "ADVANCED", "required_for_investiture": false},
  {"section_id": 59, "name": "Comentar el plan de 5 días", "requirement_track": "ADVANCED", "required_for_investiture": false},
  {"section_id": 61, "name": "Hacer diferentes fuegos y describir su uso", "requirement_track": "ADVANCED", "required_for_investiture": false},
  {"section_id": 62, "name": "Cocinar comida de campamento sin utensilios", "requirement_track": "ADVANCED", "required_for_investiture": false},
  {"section_id": 63, "name": "Preparar una tabla con quince nudos diferentes", "requirement_track": "ADVANCED", "required_for_investiture": false},
  {"section_id": 178, "name": "Uso de la pañoleta", "requirement_track": "ADVANCED", "required_for_investiture": false},
  {"section_id": 177, "name": "Actividades complementarias de hogar, hospitalidad, arreglos florales y manejo del dinero", "requirement_track": "ADVANCED", "required_for_investiture": false},
  {"section_id": 201, "name": "Requisitos básicos generales de la tarjeta de Aves Madrugadoras", "requirement_track": "BASIC", "required_for_investiture": true}]$j$::jsonb) AS source(section_id integer, name varchar, requirement_track public.class_requirement_track_enum, required_for_investiture boolean)
WHERE target.section_id = source.section_id
  AND (target.name, target.requirement_track, target.required_for_investiture) IS DISTINCT FROM (source.name, source.requirement_track, source.required_for_investiture);

\echo class_honors: insert 7
INSERT INTO public.class_honors
SELECT * FROM jsonb_populate_recordset(NULL::public.class_honors, $j$[{"active": true, "class_id": 7, "honor_id": 554, "module_id": null, "created_at": "2026-08-11T22:22:51.667+00:00", "modified_at": "2026-08-11T22:22:51.667+00:00", "relation_type": "RECOMMENDED", "class_honor_id": 292},
  {"active": true, "class_id": 7, "honor_id": 510, "module_id": null, "created_at": "2026-08-11T22:22:57.83+00:00", "modified_at": "2026-08-11T22:22:57.83+00:00", "relation_type": "RECOMMENDED", "class_honor_id": 293},
  {"active": true, "class_id": 7, "honor_id": 529, "module_id": null, "created_at": "2026-08-11T22:23:26.018+00:00", "modified_at": "2026-08-11T22:23:26.018+00:00", "relation_type": "RECOMMENDED", "class_honor_id": 295},
  {"active": true, "class_id": 7, "honor_id": 460, "module_id": null, "created_at": "2026-08-11T22:23:31.834+00:00", "modified_at": "2026-08-11T22:23:31.834+00:00", "relation_type": "RECOMMENDED", "class_honor_id": 296},
  {"active": true, "class_id": 7, "honor_id": 86, "module_id": 5, "created_at": "2026-08-11T22:22:45.068+00:00", "modified_at": "2026-08-28T19:56:52.861+00:00", "relation_type": "REQUIRED", "class_honor_id": 291},
  {"active": true, "class_id": 13, "honor_id": 16, "module_id": 95, "created_at": "2026-08-28T19:58:52.769+00:00", "modified_at": "2026-08-28T19:58:52.769+00:00", "relation_type": "RECOMMENDED", "class_honor_id": 297},
  {"active": true, "class_id": 13, "honor_id": 424, "module_id": 94, "created_at": "2026-08-28T19:59:23.552+00:00", "modified_at": "2026-08-28T19:59:23.552+00:00", "relation_type": "RECOMMENDED", "class_honor_id": 298}]$j$::jsonb)
ON CONFLICT (class_honor_id) DO NOTHING;

\echo master_honors: update 18
UPDATE public.master_honors AS target
SET master_image = source.master_image, active = source.active, philosophy = source.philosophy, notes = source.notes, modified_at = now()
FROM jsonb_to_recordset($j$[{"master_honor_id": 12, "master_image": "12", "active": false, "philosophy": null, "notes": null},
  {"master_honor_id": 14, "master_image": "https://cdn.sacdia.com/master-honors/Health_Master_Award.png", "active": true, "philosophy": null, "notes": null},
  {"master_honor_id": 9, "master_image": "https://cdn.sacdia.com/master-honors/Family%2C_Origins_and_Heritage_Master_Award.png", "active": true, "philosophy": null, "notes": "Cada división puede sustituir una especialidad específica que se dirige a la herencia específica dentro de su división (por ejemplo, Folclore Maorí para la División del Pacífico Sur o Herencia Adventista Afroamericana dentro para la División Norteamericana)"},
  {"master_honor_id": 6, "master_image": "https://cdn.sacdia.com/master-honors/Conservation_Master_Award.png", "active": true, "philosophy": "Las especialidades de la Maestría en Conservación enfatizan flora, bioma y temas que se enfocan en el entorno.", "notes": null},
  {"master_honor_id": 7, "master_image": "https://cdn.sacdia.com/master-honors/Spiritual_Growth_and_Ministries_Master_Award.png", "active": true, "philosophy": null, "notes": null},
  {"master_honor_id": 13, "master_image": "https://cdn.sacdia.com/master-honors/Recreation_Master_Award.png", "active": true, "philosophy": "La Maestría en Recreación consiste de especialidades de actividades al aire libre ue no involucran premios o situaciones de ganar vs. perder. Como hay una Maestría en Vida Primitiva, no se incluye aquí el arte de acampar. Como hay una Maestría Acuática, esta maestría sólo incluye deportes y recreación terrestres.", "notes": null},
  {"master_honor_id": 4, "master_image": "https://cdn.sacdia.com/master-honors/Artisan_Master_Award.png", "active": true, "philosophy": null, "notes": null},
  {"master_honor_id": 16, "master_image": "https://cdn.sacdia.com/master-honors/witnessing-master-award_orig.png", "active": true, "philosophy": null, "notes": null},
  {"master_honor_id": 3, "master_image": "https://cdn.sacdia.com/master-honors/adra-master-award.png", "active": true, "philosophy": null, "notes": null},
  {"master_honor_id": 1, "master_image": "https://cdn.sacdia.com/master-honors/Farming_Master_Award.png", "active": true, "philosophy": null, "notes": null},
  {"master_honor_id": 2, "master_image": "https://cdn.sacdia.com/master-honors/Aquatic_Master_Award.png", "active": true, "philosophy": "Las especialidades de la Maestría en Acuática enfatizan las especialidades que involucran la recreación acuática.", "notes": "Seguridad Básica en el Agua, Natación I y su nivel avanzado son cursos de natación introductorios y por eso no se incluyen en esta lista."},
  {"master_honor_id": 5, "master_image": "https://cdn.sacdia.com/master-honors/Naturalist_Master_Award.png", "active": true, "philosophy": "La Maestría en Ciencias Naturales consiste de especialidades del segundo libro de Dios, la naturaleza. Anima a los Conquistadores a explorar una gran variedad de flora y fauna.", "notes": "Algunas especialidades de flora se encuentran en la lista de la Maestría en Conservación en vez de aquí por su enfoque fuerte en la conservación."},
  {"master_honor_id": 15, "master_image": "https://cdn.sacdia.com/master-honors/Modern_Technology_Master_Award.png", "active": true, "philosophy": null, "notes": null},
  {"master_honor_id": 18, "master_image": "https://cdn.sacdia.com/master-honors/Zoology_Master_Award.png", "active": true, "philosophy": null, "notes": null},
  {"master_honor_id": 17, "master_image": "https://cdn.sacdia.com/master-honors/Wilderness_Master_Award.png", "active": true, "philosophy": null, "notes": null},
  {"master_honor_id": 11, "master_image": "https://cdn.sacdia.com/master-honors/Technician_Master_Award.png", "active": true, "philosophy": null, "notes": null},
  {"master_honor_id": 10, "master_image": "https://cdn.sacdia.com/master-honors/Homemaking_Master_Award.png", "active": true, "philosophy": null, "notes": null},
  {"master_honor_id": 8, "master_image": "https://cdn.sacdia.com/master-honors/Sportsman_Master_Award.png", "active": true, "philosophy": "La Maestría en Deportes consiste de especialidades que involucran un premio o una situación de ganar vs. perder.", "notes": null}]$j$::jsonb) AS source(master_honor_id integer, master_image text, active boolean, philosophy text, notes text)
WHERE target.master_honor_id = source.master_honor_id
  AND (target.master_image, target.active, target.philosophy, target.notes) IS DISTINCT FROM (source.master_image, source.active, source.philosophy, source.notes);

\echo honors_categories: update 2
UPDATE public.honors_categories AS target
SET name = source.name, modified_at = now()
FROM jsonb_to_recordset($j$[{"honor_category_id": 3, "name": "Salud y Ciencia"},
  {"honor_category_id": 8, "name": "Artes Vocacionales"}]$j$::jsonb) AS source(honor_category_id integer, name varchar)
WHERE target.honor_category_id = source.honor_category_id
  AND target.name IS DISTINCT FROM source.name;

\echo honors_categories_translations: insert 3
INSERT INTO public.honors_categories_translations
SELECT * FROM jsonb_populate_recordset(NULL::public.honors_categories_translations, $j$[{"id": 1, "name": "ADRA", "locale": "en", "created_at": "2026-04-26T23:23:02.989+00:00", "updated_at": "2026-04-26T23:23:02.989+00:00", "description": "Honors related to ADRA (Adventist Development and Relief Agency) activities", "honor_category_id": 1},
  {"id": 2, "name": "ADRA", "locale": "pt-BR", "created_at": "2026-04-26T23:23:02.989+00:00", "updated_at": "2026-04-26T23:23:02.989+00:00", "description": "Especialidades relacionadas com as atividades da ADRA (Agência Adventista de Desenvolvimento e Recursos Assistenciais)", "honor_category_id": 1},
  {"id": 3, "name": "ADRA", "locale": "fr", "created_at": "2026-04-26T23:23:02.989+00:00", "updated_at": "2026-04-26T23:23:02.989+00:00", "description": "Spécialités liées aux activités de l'ADRA (Agence Adventiste d'Aide et de Développement)", "honor_category_id": 1}]$j$::jsonb)
ON CONFLICT (id) DO NOTHING;

\echo scoring_categories: update 4
UPDATE public.scoring_categories AS target
SET max_points = source.max_points, active = source.active, modified_at = now()
FROM jsonb_to_recordset($j$[{"scoring_category_id": 1, "max_points": 10, "active": true},
  {"scoring_category_id": 2, "max_points": 10, "active": true},
  {"scoring_category_id": 3, "max_points": 20, "active": false},
  {"scoring_category_id": 4, "max_points": 20, "active": false}]$j$::jsonb) AS source(scoring_category_id integer, max_points integer, active boolean)
WHERE target.scoring_category_id = source.scoring_category_id
  AND (target.max_points, target.active) IS DISTINCT FROM (source.max_points, source.active);

\echo scoring_categories: insert 1
INSERT INTO public.scoring_categories
SELECT * FROM jsonb_populate_recordset(NULL::public.scoring_categories, $j$[{"name": "Uniforme", "active": true, "origin_id": 1, "created_at": "2026-05-09T00:00:56.16+00:00", "max_points": 10, "modified_at": "2026-06-01T00:56:17.007+00:00", "origin_level": "DIVISION", "scoring_mode": "numeric", "scoring_category_id": 5}]$j$::jsonb)
ON CONFLICT (scoring_category_id) DO NOTHING;

\echo scoring_categories_translations: insert 3
INSERT INTO public.scoring_categories_translations
SELECT * FROM jsonb_populate_recordset(NULL::public.scoring_categories_translations, $j$[{"id": 1, "name": "Uniforme", "locale": "pt-BR", "created_at": "2026-05-09T00:02:20.656+00:00", "updated_at": "2026-05-09T00:02:20.656+00:00", "scoring_category_id": 5},
  {"id": 2, "name": "Uniform", "locale": "en", "created_at": "2026-05-09T00:02:20.739+00:00", "updated_at": "2026-05-09T00:02:20.739+00:00", "scoring_category_id": 5},
  {"id": 3, "name": "L'uniforme", "locale": "fr", "created_at": "2026-05-09T00:02:20.817+00:00", "updated_at": "2026-05-09T00:02:20.817+00:00", "scoring_category_id": 5}]$j$::jsonb)
ON CONFLICT (id) DO NOTHING;

\echo material_categories: update 2
UPDATE public.material_categories AS target
SET icon = source.icon, sort_order = source.sort_order, updated_at = now()
FROM jsonb_to_recordset($j$[{"slug": "insignias", "icon": "pin", "sort_order": 1},
  {"slug": "uniforme", "icon": "shirt", "sort_order": 2}]$j$::jsonb) AS source(slug varchar, icon varchar, sort_order integer)
WHERE target.slug = source.slug
  AND (target.icon, target.sort_order) IS DISTINCT FROM (source.icon, source.sort_order);

\echo material_categories: insert 1
INSERT INTO public.material_categories
SELECT * FROM jsonb_populate_recordset(NULL::public.material_categories, $j$[{"id": "48c13791-0e04-4a68-8e71-317e34fc7fc3", "icon": "Book", "slug": "material", "label": "Material", "active": true, "created_at": "2026-05-14T21:37:28.224+00:00", "sort_order": 3, "updated_at": "2026-05-14T21:37:28.224+00:00"}]$j$::jsonb)
ON CONFLICT (id) DO NOTHING;

\echo relationship_types: insert 2
INSERT INTO public.relationship_types
SELECT * FROM jsonb_populate_recordset(NULL::public.relationship_types, $j$[{"name": "Tutor Legal", "active": true, "created_at": "2026-03-29T00:24:34.967+00:00", "description": "Tutor legal asignado por autoridad competente", "modified_at": "2026-03-29T00:24:34.967+00:00", "relationship_type_id": "df28c090-9a76-4e9c-b586-51c3f15c9fdb"},
  {"name": "Otro", "active": true, "created_at": "2026-03-29T00:24:34.967+00:00", "description": "Otro tipo de relación", "modified_at": "2026-03-29T00:24:34.967+00:00", "relationship_type_id": "56276130-a522-4dc0-b278-47bb837c9ca6"}]$j$::jsonb)
ON CONFLICT (relationship_type_id) DO NOTHING;

\echo roles: update 21
UPDATE public.roles AS target
SET description = source.description, modified_at = now()
FROM jsonb_to_recordset($j$[{"role_name": "super-admin", "description": "Super administrador"},
  {"role_name": "pastor", "description": "Pastor"},
  {"role_name": "member", "description": "Miembro de club"},
  {"role_name": "zone-coordinator", "description": "Coordinador de zona"},
  {"role_name": "director-dia", "description": "Director de división"},
  {"role_name": "director-union", "description": "Director de unión"},
  {"role_name": "director", "description": "Director de club"},
  {"role_name": "deputy-director", "description": "Subdirector o subdirectora de club"},
  {"role_name": "secretary-treasurer", "description": "Secretario tesorero"},
  {"role_name": "treasurer", "description": "Tesorero de club"},
  {"role_name": "secretary", "description": "Secretario"},
  {"role_name": "counselor", "description": "Consejero de club"},
  {"role_name": "director-lf", "description": "Director de campo local"},
  {"role_name": "assistant-lf", "description": "Asistente de campo local"},
  {"role_name": "admin", "description": "Administrador"},
  {"role_name": "coordinator", "description": "Coordinador de clubes"},
  {"role_name": "general-coordinator", "description": "Coordinador general del campo local"},
  {"role_name": "assistant-dia", "description": "Asistente de división"},
  {"role_name": "assistant-union", "description": "Asistente de unión"},
  {"role_name": "user", "description": "Usuario del sistema"},
  {"role_name": "instructor", "description": "Instructor"}]$j$::jsonb) AS source(role_name varchar, description varchar)
WHERE target.role_name = source.role_name
  AND target.description IS DISTINCT FROM source.description;

\echo system_config: insert 1
INSERT INTO public.system_config
SELECT * FROM jsonb_populate_recordset(NULL::public.system_config, $j$[{"config_key": "notifications.category_settings", "updated_at": "2026-10-28T15:40:01.09+00:00", "config_type": "json", "description": "Global notification category delivery settings (mobileEnabled + defaultEnabled per category).", "config_value": "{\"investiture\":{\"mobileEnabled\":true,\"defaultEnabled\":true},\"validation\":{\"mobileEnabled\":true,\"defaultEnabled\":true},\"requests\":{\"mobileEnabled\":true,\"defaultEnabled\":true},\"activities\":{\"mobileEnabled\":true,\"defaultEnabled\":true},\"camporees\":{\"mobileEnabled\":true,\"defaultEnabled\":true},\"achievements\":{\"mobileEnabled\":true,\"defaultEnabled\":true},\"approvals\":{\"mobileEnabled\":true,\"defaultEnabled\":true},\"invitations\":{\"mobileEnabled\":true,\"defaultEnabled\":true},\"reminders\":{\"mobileEnabled\":true,\"defaultEnabled\":true}}"}]$j$::jsonb)
ON CONFLICT (config_key) DO NOTHING;

\echo camporee_event_types: update 1
UPDATE public.camporee_event_types AS target
SET active = source.active, modified_at = now()
FROM jsonb_to_recordset($j$[{"code": "technical", "active": false}]$j$::jsonb) AS source(code varchar, active boolean)
WHERE target.code = source.code
  AND target.active IS DISTINCT FROM source.active;

\echo allergies: update 2
UPDATE public.allergies AS target
SET active = source.active, description = source.description, modified_at = now()
FROM jsonb_to_recordset($j$[{"name": "Acacia", "active": true, "description": "Reacción alérgica al polen de la acacia, árbol común en zonas urbanas"},
  {"name": "Abedul", "active": false, "description": "Alergia al polen del árbol de abedul, común en primavera."}]$j$::jsonb) AS source(name text, active boolean, description text)
WHERE target.name = source.name
  AND (target.active, target.description) IS DISTINCT FROM (source.active, source.description);

\echo medicines: update 2
UPDATE public.medicines AS target
SET active = source.active, description = source.description, modified_at = now()
FROM jsonb_to_recordset($j$[{"name": "Guanfacina", "active": true, "description": "Agonista alfa-2 para hipertensión y TDAH."},
  {"name": "Acarbosa", "active": true, "description": "Inhibidor alfa-glucosidasa para diabetes tipo 2"}]$j$::jsonb) AS source(name varchar, active boolean, description varchar)
WHERE target.name = source.name
  AND (target.active, target.description) IS DISTINCT FROM (source.active, source.description);

CREATE TEMP TABLE missing_row (table_name text, id text) ON COMMIT DROP;
INSERT INTO missing_row SELECT 'activity_types', e.id FROM jsonb_array_elements_text('[3, 2, 1]'::jsonb) AS e(id)
WHERE NOT EXISTS (SELECT 1 FROM public.activity_types x WHERE x.activity_type_id::text = e.id);
INSERT INTO missing_row SELECT 'achievement_categories', e.id FROM jsonb_array_elements_text('[1, 2, 3, 4, 5, 6]'::jsonb) AS e(id)
WHERE NOT EXISTS (SELECT 1 FROM public.achievement_categories x WHERE x.achievement_category_id::text = e.id);
INSERT INTO missing_row SELECT 'achievements', e.id FROM jsonb_array_elements_text('[14, 15, 21, 13, 16, 17, 18, 19, 25, 1, 2, 3, 4, 7, 10, 8, 6, 5, 20, 22, 23, 24, 9, 11, 12]'::jsonb) AS e(id)
WHERE NOT EXISTS (SELECT 1 FROM public.achievements x WHERE x.achievement_id::text = e.id);
INSERT INTO missing_row SELECT 'ranking_tiers', e.id FROM jsonb_array_elements_text('["6d5ba6a4-2c3c-46b5-a7f0-591ad00f5ac9", "a46629a8-3cef-4f97-9c3d-056fb7971bd9", "11aec6e9-2e25-440c-82ec-ca2c5c4acc2e", "7b56a686-d0b6-4556-a388-ee2102f90ba8"]'::jsonb) AS e(id)
WHERE NOT EXISTS (SELECT 1 FROM public.ranking_tiers x WHERE x.ranking_tier_id::text = e.id);
INSERT INTO missing_row SELECT 'resource_categories', e.id FROM jsonb_array_elements_text('[1, 2, 3, 4]'::jsonb) AS e(id)
WHERE NOT EXISTS (SELECT 1 FROM public.resource_categories x WHERE x.resource_category_id::text = e.id);
INSERT INTO missing_row SELECT 'inventory_categories', e.id FROM jsonb_array_elements_text('[2, 3, 4, 5, 6, 7, 8, 1]'::jsonb) AS e(id)
WHERE NOT EXISTS (SELECT 1 FROM public.inventory_categories x WHERE x.inventory_category_id::text = e.id);
INSERT INTO missing_row SELECT 'certifications', e.id FROM jsonb_array_elements_text('[2]'::jsonb) AS e(id)
WHERE NOT EXISTS (SELECT 1 FROM public.certifications x WHERE x.certification_id::text = e.id);
INSERT INTO missing_row SELECT 'certification_versions', e.id FROM jsonb_array_elements_text('[2]'::jsonb) AS e(id)
WHERE NOT EXISTS (SELECT 1 FROM public.certification_versions x WHERE x.certification_version_id::text = e.id);
INSERT INTO missing_row SELECT 'certification_eligibility_rules', e.id FROM jsonb_array_elements_text('[4, 5, 6]'::jsonb) AS e(id)
WHERE NOT EXISTS (SELECT 1 FROM public.certification_eligibility_rules x WHERE x.eligibility_rule_id::text = e.id);
INSERT INTO missing_row SELECT 'certification_modules', e.id FROM jsonb_array_elements_text('[5, 6, 7, 8, 9, 10, 11, 12]'::jsonb) AS e(id)
WHERE NOT EXISTS (SELECT 1 FROM public.certification_modules x WHERE x.module_id::text = e.id);
INSERT INTO missing_row SELECT 'certification_sections', e.id FROM jsonb_array_elements_text('[9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27]'::jsonb) AS e(id)
WHERE NOT EXISTS (SELECT 1 FROM public.certification_sections x WHERE x.section_id::text = e.id);
INSERT INTO missing_row SELECT 'certification_requirement_components', e.id FROM jsonb_array_elements_text('[9, 10, 19, 11, 12, 13, 14, 15, 16, 17, 18, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31]'::jsonb) AS e(id)
WHERE NOT EXISTS (SELECT 1 FROM public.certification_requirement_components x WHERE x.component_id::text = e.id);
INSERT INTO missing_row SELECT 'master_honor_requirement_groups', e.id FROM jsonb_array_elements_text('[5, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32]'::jsonb) AS e(id)
WHERE NOT EXISTS (SELECT 1 FROM public.master_honor_requirement_groups x WHERE x.group_id::text = e.id);
INSERT INTO missing_row SELECT 'master_honor_requirement_options', e.id FROM jsonb_array_elements_text('[20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49, 50, 51, 52, 53, 54, 55, 56, 57, 58, 59, 60, 61, 62, 63, 64, 65, 66, 67, 68, 69, 70, 71, 72, 73, 74, 75, 76, 77, 78, 79, 80, 81, 82, 83, 84, 85, 86, 87, 88, 89, 90, 91, 92, 93, 94, 95, 96, 97, 98, 99, 100, 101, 102, 103, 104, 105, 106, 107, 108, 109, 110, 111, 112, 113, 114, 115, 116, 117, 118, 119, 120, 121, 122, 123, 124, 125, 126, 127, 128, 129, 130, 131, 132, 133, 134, 135, 136, 137, 138, 139, 140, 141, 142, 143, 144, 145, 146, 147, 148, 149, 150, 151, 152, 153, 154, 155, 156, 157, 158, 159, 160, 161, 162, 163, 164, 165, 166, 167, 168, 169, 170, 171, 172, 173, 174, 175, 176, 177, 178, 179, 180, 181, 182, 183, 184, 185, 186, 187, 188, 189, 190, 191, 192, 193, 194, 195, 196, 197, 198, 199, 200, 201, 202, 203, 204, 205, 206, 207, 208, 209, 210, 211, 212, 213, 214, 215, 216, 217, 218, 219, 220, 221, 222, 223, 224, 225, 226, 227, 228, 229]'::jsonb) AS e(id)
WHERE NOT EXISTS (SELECT 1 FROM public.master_honor_requirement_options x WHERE x.option_id::text = e.id);
INSERT INTO missing_row SELECT 'master_honor_requirement_option_honors', e.id FROM jsonb_array_elements_text('[22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 43, 44, 45, 46, 47, 48, 49, 50, 51, 52, 53, 54, 55, 56, 57, 58, 59, 60, 61, 62, 63, 64, 65, 66, 67, 68, 69, 70, 71, 72, 73, 74, 75, 76, 77, 78, 79, 80, 81, 82, 83, 84, 85, 86, 87, 88, 89, 90, 91, 92, 93, 94, 95, 96, 97, 98, 99, 100, 101, 102, 103, 104, 105, 106, 107, 108, 109, 110, 111, 112, 113, 114, 115, 116, 117, 118, 119, 120, 121, 122, 123, 124, 125, 126, 127, 128, 129, 130, 131, 132, 133, 134, 135, 136, 137, 138, 139, 140, 141, 142, 143, 144, 145, 146, 147, 148, 149, 150, 151, 152, 153, 154, 155, 156, 157, 158, 159, 160, 161, 162, 163, 164, 165, 166, 167, 168, 169, 170, 171, 172, 173, 174, 175, 176, 177, 178, 179, 180, 181, 182, 183, 184, 185, 186, 187, 188, 189, 190, 191, 192, 193, 194, 195, 196, 197, 198, 199, 200, 201, 202, 203, 204, 205, 206, 207, 208, 209, 210, 211, 212, 213, 214, 215, 216, 217, 218, 219, 220, 221, 222, 223, 224, 225, 226, 227, 228, 229, 230, 231, 232, 233, 234, 235, 236, 237, 238, 239, 240, 241, 242, 243, 244, 245, 246, 247, 248, 249, 250, 251, 252, 253, 254, 255, 256, 257, 258, 259, 260, 261, 262, 263, 264, 265, 266, 267, 268, 269]'::jsonb) AS e(id)
WHERE NOT EXISTS (SELECT 1 FROM public.master_honor_requirement_option_honors x WHERE x.option_honor_id::text = e.id);
INSERT INTO missing_row SELECT 'countries', e.id FROM jsonb_array_elements_text('[39]'::jsonb) AS e(id)
WHERE NOT EXISTS (SELECT 1 FROM public.countries x WHERE x.country_id::text = e.id);
INSERT INTO missing_row SELECT 'districts', e.id FROM jsonb_array_elements_text('[23, 24, 25]'::jsonb) AS e(id)
WHERE NOT EXISTS (SELECT 1 FROM public.districts x WHERE x.districlub_type_id::text = e.id);
INSERT INTO missing_row SELECT 'churches', e.id FROM jsonb_array_elements_text('[3, 4, 5]'::jsonb) AS e(id)
WHERE NOT EXISTS (SELECT 1 FROM public.churches x WHERE x.church_id::text = e.id);
INSERT INTO missing_row SELECT 'coordination_zones', e.id FROM jsonb_array_elements_text('[1]'::jsonb) AS e(id)
WHERE NOT EXISTS (SELECT 1 FROM public.coordination_zones x WHERE x.zone_id::text = e.id);
INSERT INTO missing_row SELECT 'coordination_zone_districts', e.id FROM jsonb_array_elements_text('[1, 2, 3, 4]'::jsonb) AS e(id)
WHERE NOT EXISTS (SELECT 1 FROM public.coordination_zone_districts x WHERE x.zone_district_id::text = e.id);
INSERT INTO missing_row SELECT 'class_honors', e.id FROM jsonb_array_elements_text('[292, 293, 295, 296, 291, 297, 298]'::jsonb) AS e(id)
WHERE NOT EXISTS (SELECT 1 FROM public.class_honors x WHERE x.class_honor_id::text = e.id);
INSERT INTO missing_row SELECT 'honors_categories_translations', e.id FROM jsonb_array_elements_text('[1, 2, 3]'::jsonb) AS e(id)
WHERE NOT EXISTS (SELECT 1 FROM public.honors_categories_translations x WHERE x.id::text = e.id);
INSERT INTO missing_row SELECT 'scoring_categories', e.id FROM jsonb_array_elements_text('[5]'::jsonb) AS e(id)
WHERE NOT EXISTS (SELECT 1 FROM public.scoring_categories x WHERE x.scoring_category_id::text = e.id);
INSERT INTO missing_row SELECT 'scoring_categories_translations', e.id FROM jsonb_array_elements_text('[1, 2, 3]'::jsonb) AS e(id)
WHERE NOT EXISTS (SELECT 1 FROM public.scoring_categories_translations x WHERE x.id::text = e.id);
INSERT INTO missing_row SELECT 'material_categories', e.id FROM jsonb_array_elements_text('["48c13791-0e04-4a68-8e71-317e34fc7fc3"]'::jsonb) AS e(id)
WHERE NOT EXISTS (SELECT 1 FROM public.material_categories x WHERE x.id::text = e.id);
INSERT INTO missing_row SELECT 'relationship_types', e.id FROM jsonb_array_elements_text('["df28c090-9a76-4e9c-b586-51c3f15c9fdb", "56276130-a522-4dc0-b278-47bb837c9ca6"]'::jsonb) AS e(id)
WHERE NOT EXISTS (SELECT 1 FROM public.relationship_types x WHERE x.relationship_type_id::text = e.id);
INSERT INTO missing_row SELECT 'system_config', e.id FROM jsonb_array_elements_text('["notifications.category_settings"]'::jsonb) AS e(id)
WHERE NOT EXISTS (SELECT 1 FROM public.system_config x WHERE x.config_key::text = e.id);
DO $$
DECLARE detail text;
BEGIN
  SELECT string_agg(table_name || ' ' || id, ', ') INTO detail FROM missing_row;
  IF detail IS NOT NULL THEN
    RAISE EXCEPTION 'Rows missing after the sync: %', detail;
  END IF;
END $$;

\if :{?apply}
-- Sequences are not transactional, so they only move when applying.
SELECT 'activity_types' AS table_name, setval(pg_get_serial_sequence('public.activity_types', 'activity_type_id'), GREATEST((SELECT max(activity_type_id) FROM public.activity_types), nextval(pg_get_serial_sequence('public.activity_types', 'activity_type_id'))));
SELECT 'achievement_categories' AS table_name, setval(pg_get_serial_sequence('public.achievement_categories', 'achievement_category_id'), GREATEST((SELECT max(achievement_category_id) FROM public.achievement_categories), nextval(pg_get_serial_sequence('public.achievement_categories', 'achievement_category_id'))));
SELECT 'achievements' AS table_name, setval(pg_get_serial_sequence('public.achievements', 'achievement_id'), GREATEST((SELECT max(achievement_id) FROM public.achievements), nextval(pg_get_serial_sequence('public.achievements', 'achievement_id'))));
SELECT 'resource_categories' AS table_name, setval(pg_get_serial_sequence('public.resource_categories', 'resource_category_id'), GREATEST((SELECT max(resource_category_id) FROM public.resource_categories), nextval(pg_get_serial_sequence('public.resource_categories', 'resource_category_id'))));
SELECT 'inventory_categories' AS table_name, setval(pg_get_serial_sequence('public.inventory_categories', 'inventory_category_id'), GREATEST((SELECT max(inventory_category_id) FROM public.inventory_categories), nextval(pg_get_serial_sequence('public.inventory_categories', 'inventory_category_id'))));
SELECT 'certifications' AS table_name, setval(pg_get_serial_sequence('public.certifications', 'certification_id'), GREATEST((SELECT max(certification_id) FROM public.certifications), nextval(pg_get_serial_sequence('public.certifications', 'certification_id'))));
SELECT 'certification_versions' AS table_name, setval(pg_get_serial_sequence('public.certification_versions', 'certification_version_id'), GREATEST((SELECT max(certification_version_id) FROM public.certification_versions), nextval(pg_get_serial_sequence('public.certification_versions', 'certification_version_id'))));
SELECT 'certification_eligibility_rules' AS table_name, setval(pg_get_serial_sequence('public.certification_eligibility_rules', 'eligibility_rule_id'), GREATEST((SELECT max(eligibility_rule_id) FROM public.certification_eligibility_rules), nextval(pg_get_serial_sequence('public.certification_eligibility_rules', 'eligibility_rule_id'))));
SELECT 'certification_modules' AS table_name, setval(pg_get_serial_sequence('public.certification_modules', 'module_id'), GREATEST((SELECT max(module_id) FROM public.certification_modules), nextval(pg_get_serial_sequence('public.certification_modules', 'module_id'))));
SELECT 'certification_sections' AS table_name, setval(pg_get_serial_sequence('public.certification_sections', 'section_id'), GREATEST((SELECT max(section_id) FROM public.certification_sections), nextval(pg_get_serial_sequence('public.certification_sections', 'section_id'))));
SELECT 'certification_requirement_components' AS table_name, setval(pg_get_serial_sequence('public.certification_requirement_components', 'component_id'), GREATEST((SELECT max(component_id) FROM public.certification_requirement_components), nextval(pg_get_serial_sequence('public.certification_requirement_components', 'component_id'))));
SELECT 'master_honor_requirement_groups' AS table_name, setval(pg_get_serial_sequence('public.master_honor_requirement_groups', 'group_id'), GREATEST((SELECT max(group_id) FROM public.master_honor_requirement_groups), nextval(pg_get_serial_sequence('public.master_honor_requirement_groups', 'group_id'))));
SELECT 'master_honor_requirement_options' AS table_name, setval(pg_get_serial_sequence('public.master_honor_requirement_options', 'option_id'), GREATEST((SELECT max(option_id) FROM public.master_honor_requirement_options), nextval(pg_get_serial_sequence('public.master_honor_requirement_options', 'option_id'))));
SELECT 'master_honor_requirement_option_honors' AS table_name, setval(pg_get_serial_sequence('public.master_honor_requirement_option_honors', 'option_honor_id'), GREATEST((SELECT max(option_honor_id) FROM public.master_honor_requirement_option_honors), nextval(pg_get_serial_sequence('public.master_honor_requirement_option_honors', 'option_honor_id'))));
SELECT 'countries' AS table_name, setval(pg_get_serial_sequence('public.countries', 'country_id'), GREATEST((SELECT max(country_id) FROM public.countries), nextval(pg_get_serial_sequence('public.countries', 'country_id'))));
SELECT 'districts' AS table_name, setval(pg_get_serial_sequence('public.districts', 'districlub_type_id'), GREATEST((SELECT max(districlub_type_id) FROM public.districts), nextval(pg_get_serial_sequence('public.districts', 'districlub_type_id'))));
SELECT 'churches' AS table_name, setval(pg_get_serial_sequence('public.churches', 'church_id'), GREATEST((SELECT max(church_id) FROM public.churches), nextval(pg_get_serial_sequence('public.churches', 'church_id'))));
SELECT 'coordination_zones' AS table_name, setval(pg_get_serial_sequence('public.coordination_zones', 'zone_id'), GREATEST((SELECT max(zone_id) FROM public.coordination_zones), nextval(pg_get_serial_sequence('public.coordination_zones', 'zone_id'))));
SELECT 'coordination_zone_districts' AS table_name, setval(pg_get_serial_sequence('public.coordination_zone_districts', 'zone_district_id'), GREATEST((SELECT max(zone_district_id) FROM public.coordination_zone_districts), nextval(pg_get_serial_sequence('public.coordination_zone_districts', 'zone_district_id'))));
SELECT 'class_honors' AS table_name, setval(pg_get_serial_sequence('public.class_honors', 'class_honor_id'), GREATEST((SELECT max(class_honor_id) FROM public.class_honors), nextval(pg_get_serial_sequence('public.class_honors', 'class_honor_id'))));
SELECT 'honors_categories_translations' AS table_name, setval(pg_get_serial_sequence('public.honors_categories_translations', 'id'), GREATEST((SELECT max(id) FROM public.honors_categories_translations), nextval(pg_get_serial_sequence('public.honors_categories_translations', 'id'))));
SELECT 'scoring_categories' AS table_name, setval(pg_get_serial_sequence('public.scoring_categories', 'scoring_category_id'), GREATEST((SELECT max(scoring_category_id) FROM public.scoring_categories), nextval(pg_get_serial_sequence('public.scoring_categories', 'scoring_category_id'))));
SELECT 'scoring_categories_translations' AS table_name, setval(pg_get_serial_sequence('public.scoring_categories_translations', 'id'), GREATEST((SELECT max(id) FROM public.scoring_categories_translations), nextval(pg_get_serial_sequence('public.scoring_categories_translations', 'id'))));
COMMIT;
\echo APPLIED
\else
ROLLBACK;
\echo DRY RUN: nothing was saved. Add -v apply=1 to apply.
\endif
