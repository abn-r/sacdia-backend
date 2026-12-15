-- Manual history list and its destination filter (2026-12-15).
-- CREATE INDEX CONCURRENTLY cannot run inside a transaction: own folder.
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_notification_logs_manual_created
  ON notification_logs (created_at DESC) WHERE source LIKE 'admin:%';
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_notification_logs_manual_dest_path
  ON notification_logs (dest_path varchar_pattern_ops) WHERE source LIKE 'admin:%';
