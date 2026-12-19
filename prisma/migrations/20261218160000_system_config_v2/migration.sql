-- Configuración V2: rows for the keys the code reads with a built-in default
-- but that never had a row (so the panel can show and edit them), and a
-- corrected description for the field payment orders list.
-- Idempotent: ON CONFLICT DO NOTHING keeps any value an admin already set.
-- Also removes investiture.min_monthly_reports and
-- ranking.finance_closing_deadline_day: no process reads them.

INSERT INTO "system_config" ("config_key", "config_value", "description", "config_type")
VALUES
    ('reports.reminders_enabled', 'true',
     'Habilitar/deshabilitar los recordatorios de reportes mensuales a los directivos', 'boolean'),
    ('ranking.activities_registered_target', '12',
     'Cantidad de actividades registradas en el año que equivale al 100 % del puntaje de actividades en el Progreso anual', 'integer'),
    ('activity_reminder_minutes_before', '60',
     'Minutos de anticipación con que se avisa de una actividad próxima a los miembros del club', 'integer'),
    ('camporee_orders.expiry_days', '15',
     'Días para expirar órdenes de pago de camporee emitidas sin comprobante', 'integer'),
    ('membership.pending_timeout_days', '8',
     'Días que una solicitud de ingreso al club espera respuesta antes de expirar', 'integer')
ON CONFLICT ("config_key") DO NOTHING;

UPDATE "system_config"
   SET "description" = 'Lista JSON de ids de campos locales que cobran los camporees con órdenes de pago territoriales'
 WHERE "config_key" = 'field_payment_orders_v1';

DELETE FROM "system_config"
 WHERE "config_key" IN ('investiture.min_monthly_reports', 'ranking.finance_closing_deadline_day');
