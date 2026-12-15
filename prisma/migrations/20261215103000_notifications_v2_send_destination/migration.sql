-- Notifications V2: where a manual send went and for how many people (2026-12-15).
-- Additive, NULL columns (metadata only). CHECKs added NOT VALID then validated.
ALTER TABLE notification_logs
  ADD COLUMN IF NOT EXISTS dest_level VARCHAR(20),
  ADD COLUMN IF NOT EXISTS dest_path VARCHAR(120),
  ADD COLUMN IF NOT EXISTS audience VARCHAR(20),
  ADD COLUMN IF NOT EXISTS dest_club_type_id INTEGER,
  ADD COLUMN IF NOT EXISTS recipient_count INTEGER;
ALTER TABLE notification_logs ADD CONSTRAINT notification_logs_dest_level_check
  CHECK (dest_level IS NULL OR dest_level IN ('system','division','union','local_field','club','club_section','user')) NOT VALID;
ALTER TABLE notification_logs VALIDATE CONSTRAINT notification_logs_dest_level_check;
ALTER TABLE notification_logs ADD CONSTRAINT notification_logs_audience_check
  CHECK (audience IS NULL OR audience IN ('membership','board','counselors','parents')) NOT VALID;
ALTER TABLE notification_logs VALIDATE CONSTRAINT notification_logs_audience_check;

-- Backfill manual history (deterministic).
UPDATE notification_logs SET dest_level = 'system', dest_path = '/'
WHERE source = 'admin:broadcast' AND dest_level IS NULL;

UPDATE notification_logs l
SET dest_level = 'club_section',
    dest_path = '/d:' || u.division_id || '/u:' || u.union_id || '/lf:' || lf.local_field_id
                || '/c:' || c.club_id || '/s:' || cs.club_section_id
FROM club_sections cs
JOIN clubs c ON c.club_id = cs.main_club_id
JOIN local_fields lf ON lf.local_field_id = c.local_field_id
JOIN unions u ON u.union_id = lf.union_id
WHERE l.source = 'admin:club_send' AND l.target_type = 'club_section' AND l.dest_level IS NULL
  AND l.target_id ~ '^[0-9]+$' AND cs.club_section_id = l.target_id::int;

UPDATE notification_logs l
SET dest_level = 'user',
    dest_path = '/d:' || un.division_id || '/u:' || un.union_id || '/lf:' || lf.local_field_id
FROM users us
JOIN local_fields lf ON lf.local_field_id = us.local_field_id
JOIN unions un ON un.union_id = lf.union_id
WHERE l.source = 'admin:manual_send' AND l.target_type = 'user' AND l.dest_level IS NULL
  AND l.target_id ~* '^[0-9a-f-]{36}$' AND us.user_id = l.target_id::uuid;
UPDATE notification_logs SET dest_level = 'user'
WHERE source = 'admin:manual_send' AND target_type = 'user' AND dest_level IS NULL;

UPDATE notification_logs l SET recipient_count = d.c
FROM (SELECT log_id, COUNT(*)::int AS c FROM notification_deliveries GROUP BY log_id) d
WHERE d.log_id = l.log_id AND l.source LIKE 'admin:%' AND l.recipient_count IS NULL;
