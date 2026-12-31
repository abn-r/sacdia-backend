-- ============================================================================
-- SACDIA System Config Seed
-- ============================================================================
-- Idempotent: INSERT ... ON CONFLICT DO UPDATE refreshes description and
-- config_type only; config_value is NEVER overwritten, so re-running the seed
-- keeps the values an admin set from the panel (Configuración).
-- Run with: /opt/homebrew/opt/libpq/bin/psql "$DATABASE_URL" -f prisma/seeds/system-config.seed.sql
--
-- Depends on: system_config table (Wave 3 migration must run first)
-- ============================================================================

BEGIN;

INSERT INTO system_config (config_key, config_value, description, config_type) VALUES
  ('investiture.min_approval_percentage', '80', 'Porcentaje mínimo de requisitos aprobados para ser apto a investidura', 'int'),
  ('reports.auto_generate_day', '5', 'Día del mes para autogenerar reportes mensuales', 'int'),
  ('reports.auto_generate_enabled', 'true', 'Habilitar/deshabilitar autogeneración de reportes', 'boolean'),
  ('reports.quarterly_auto_generate_enabled', 'true', 'Enable quarterly reports auto-generation cron job', 'boolean'),
  ('reports.annual_auto_generate_enabled', 'true', 'Enable annual reports auto-generation cron job', 'boolean'),
  ('reports.periodic_freeze_grace_days', '15', 'Days after a quarter or ecclesiastical year ends before its report is frozen (finalized)', 'int'),
  ('scoring.category_max_points_cap', '20', 'Cap global de puntos máximos permitido por categoría de scoring', 'number')
ON CONFLICT (config_key) DO UPDATE SET
  description = EXCLUDED.description,
  config_type = EXCLUDED.config_type;

COMMIT;

-- ============================================================================
-- Verification
-- ============================================================================
SELECT config_key, config_value, config_type, description
FROM system_config
ORDER BY config_key;
