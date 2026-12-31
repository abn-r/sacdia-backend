import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from 'pg';
import { assertLoopbackDatabaseUrl } from '../common/testing/loopback-database-url';

const migrationDir = (name: string) =>
  join(__dirname, '..', '..', 'prisma', 'migrations', name, 'migration.sql');
const appendOnly = readFileSync(
  migrationDir('20261217190000_audit_logs_append_only'),
  'utf8',
);
const migration = readFileSync(
  migrationDir('20261218120000_audit_logs_retention_purge'),
  'utf8',
);

const databaseUrl = process.env.AUTHORIZATION_P0_INTEGRATION_DATABASE_URL;
if (process.env.ALLOW_AUTHORIZATION_P0_INTEGRATION_DB === '1' && databaseUrl) {
  assertLoopbackDatabaseUrl(
    databaseUrl,
    'AUDIT_LOGS_RETENTION_MIGRATION_TEST_DATABASE_MUST_BE_LOOPBACK',
  );
}
const dbIt =
  process.env.ALLOW_AUTHORIZATION_P0_INTEGRATION_DB === '1' && databaseUrl
    ? it
    : it.skip;

describe('audit_logs retention purge migration', () => {
  describe('SQL contract (no database needed)', () => {
    it('allows a DELETE only with the explicit marker AND event_key IS NULL', () => {
      expect(migration).toContain("TG_OP = 'DELETE'");
      expect(migration).toContain(
        "current_setting('sacdia.audit_purge', true) = 'on'",
      );
      expect(migration).toContain('OLD.event_key IS NULL');
      expect(migration).toContain('RETURN OLD;');
    });

    it('keeps the UPDATE rule of the append-only migration unchanged', () => {
      for (const fragment of [
        "TG_OP = 'UPDATE'",
        'OLD.club_id IS NOT NULL',
        'NEW.club_id IS NULL',
        "(to_jsonb(NEW) - 'club_id') = (to_jsonb(OLD) - 'club_id')",
        "RAISE EXCEPTION 'audit_logs is append-only'",
      ]) {
        expect(appendOnly).toContain(fragment);
        expect(migration).toContain(fragment);
      }
    });

    it('does not disable the trigger and does not block TRUNCATE', () => {
      expect(migration).not.toMatch(/DISABLE\s+TRIGGER/i);
      expect(migration).not.toMatch(/session_replication_role/i);
      expect(migration).not.toMatch(/CREATE TRIGGER[^;]*TRUNCATE/i);
    });

    it('is one transaction and re-runnable', () => {
      expect(migration.trim().startsWith('BEGIN;')).toBe(true);
      expect(migration.trim().endsWith('COMMIT;')).toBe(true);
      expect(migration).toContain('CREATE OR REPLACE FUNCTION');
      expect(migration).toContain(
        'DROP TRIGGER IF EXISTS trg_audit_logs_append_only ON audit_logs',
      );
    });
  });

  dbIt(
    'deletes a normal row only inside a marked transaction, never a critical one',
    async () => {
      if (!databaseUrl) throw new Error('integration URL required');
      const schema = `audit_purge_${randomBytes(6).toString('hex')}`;
      const client = new Client({ connectionString: databaseUrl });
      await client.connect();
      try {
        await client.query(`CREATE SCHEMA ${schema}; SET search_path=${schema},public;
          CREATE TABLE clubs (club_id SERIAL PRIMARY KEY);
          CREATE TABLE audit_logs (
            audit_log_id BIGSERIAL PRIMARY KEY,
            entity_type VARCHAR(50) NOT NULL,
            entity_id VARCHAR(64) NOT NULL,
            action VARCHAR(64) NOT NULL,
            club_id INT REFERENCES clubs (club_id) ON DELETE SET NULL,
            summary VARCHAR(500),
            event_key VARCHAR(160) UNIQUE,
            created_at TIMESTAMPTZ NOT NULL DEFAULT now()
          );
          INSERT INTO clubs DEFAULT VALUES;
          INSERT INTO audit_logs (entity_type, entity_id, action, club_id, event_key)
            VALUES ('a', 'normal', 'X', 1, NULL), ('a', 'critical', 'X', NULL, 'k1');
          ${appendOnly}
          ${migration}`);

        // No marker: still append-only.
        await expect(
          client.query(`DELETE FROM audit_logs WHERE entity_id = 'normal'`),
        ).rejects.toThrow('audit_logs is append-only');
        // Marker with a critical row: refused.
        await client.query('BEGIN');
        await client.query(`SET LOCAL sacdia.audit_purge = 'on'`);
        await expect(
          client.query(`DELETE FROM audit_logs WHERE entity_id = 'critical'`),
        ).rejects.toThrow('audit_logs is append-only');
        await client.query('ROLLBACK');
        // Marker with a normal row: allowed.
        await client.query('BEGIN');
        await client.query(`SET LOCAL sacdia.audit_purge = 'on'`);
        await client.query(`DELETE FROM audit_logs WHERE entity_id = 'normal'`);
        await client.query('COMMIT');
        // The marker died with the transaction.
        await expect(
          client.query(`DELETE FROM audit_logs WHERE entity_id = 'critical'`),
        ).rejects.toThrow('audit_logs is append-only');
        // UPDATE stays closed even with the marker.
        await client.query('BEGIN');
        await client.query(`SET LOCAL sacdia.audit_purge = 'on'`);
        await expect(
          client.query(`UPDATE audit_logs SET summary = 'x'`),
        ).rejects.toThrow('audit_logs is append-only');
        await client.query('ROLLBACK');

        await expect(
          client.query(`SELECT entity_id FROM audit_logs`),
        ).resolves.toMatchObject({ rows: [{ entity_id: 'critical' }] });
      } finally {
        await client.query('ROLLBACK').catch(() => undefined);
        await client.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
        await client.end();
      }
    },
  );
});
