import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from 'pg';
import { assertLoopbackDatabaseUrl } from '../common/testing/loopback-database-url';

const migration = readFileSync(
  join(
    __dirname,
    '..',
    '..',
    'prisma',
    'migrations',
    '20261217190000_audit_logs_append_only',
    'migration.sql',
  ),
  'utf8',
);

const databaseUrl = process.env.AUTHORIZATION_P0_INTEGRATION_DATABASE_URL;
if (process.env.ALLOW_AUTHORIZATION_P0_INTEGRATION_DB === '1' && databaseUrl) {
  assertLoopbackDatabaseUrl(
    databaseUrl,
    'AUDIT_LOGS_APPEND_ONLY_MIGRATION_TEST_DATABASE_MUST_BE_LOOPBACK',
  );
}
const dbIt =
  process.env.ALLOW_AUTHORIZATION_P0_INTEGRATION_DB === '1' && databaseUrl
    ? it
    : it.skip;

/** audit_logs with the club FK of the real schema (ON DELETE SET NULL). */
const createAuditLogs = (client: Client, schema: string) =>
  client.query(`CREATE SCHEMA ${schema}; SET search_path=${schema},public;
    CREATE TABLE clubs (club_id SERIAL PRIMARY KEY);
    CREATE TABLE audit_logs (
      audit_log_id BIGSERIAL PRIMARY KEY,
      entity_type VARCHAR(50) NOT NULL,
      entity_id VARCHAR(64) NOT NULL,
      action VARCHAR(64) NOT NULL,
      club_id INT REFERENCES clubs (club_id) ON DELETE SET NULL,
      actor_user_id UUID,
      summary VARCHAR(500),
      changes JSONB,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      result VARCHAR(32) NOT NULL DEFAULT 'succeeded',
      source VARCHAR(24) NOT NULL DEFAULT 'service',
      request_context JSONB
    );`);

describe('audit_logs append-only migration', () => {
  describe('SQL contract (no database needed)', () => {
    it('rejects UPDATE and DELETE row by row, before the write', () => {
      expect(migration).toMatch(
        /CREATE TRIGGER trg_audit_logs_append_only\s+BEFORE UPDATE OR DELETE ON audit_logs\s+FOR EACH ROW/,
      );
      expect(migration).toContain(
        "RAISE EXCEPTION 'audit_logs is append-only'",
      );
    });

    it('allows only the club_id value -> NULL change of the FK ON DELETE SET NULL', () => {
      expect(migration).toContain('OLD.club_id IS NOT NULL');
      expect(migration).toContain('NEW.club_id IS NULL');
      expect(migration).toContain(
        "(to_jsonb(NEW) - 'club_id') = (to_jsonb(OLD) - 'club_id')",
      );
    });

    it('does not block TRUNCATE (the Postgres suites rely on it) and runs in one transaction', () => {
      expect(migration).not.toMatch(/(BEFORE|AFTER)[^;]*TRUNCATE/i);
      expect(migration.trim().startsWith('BEGIN;')).toBe(true);
      expect(migration.trim().endsWith('COMMIT;')).toBe(true);
    });

    it('is re-runnable (function replaced, trigger dropped first)', () => {
      expect(migration).toContain('CREATE OR REPLACE FUNCTION');
      expect(migration).toContain(
        'DROP TRIGGER IF EXISTS trg_audit_logs_append_only ON audit_logs',
      );
    });
  });

  dbIt(
    'accepts INSERT, rejects DELETE and UPDATE, and lets the club FK null club_id',
    async () => {
      if (!databaseUrl) throw new Error('integration URL required');
      const schema = `audit_append_${randomBytes(6).toString('hex')}`;
      const client = new Client({ connectionString: databaseUrl });
      await client.connect();
      try {
        await createAuditLogs(client, schema);
        await client.query(
          `SET search_path=${schema},public; INSERT INTO clubs DEFAULT VALUES;
           INSERT INTO audit_logs (entity_type, entity_id, action, club_id, summary)
           VALUES ('club', '1', 'UPDATED', 1, 'original');
           ${migration}`,
        );

        await expect(
          client.query(
            `INSERT INTO audit_logs (entity_type, entity_id, action)
             VALUES ('auth', '-', 'LOGIN_FAILED')`,
          ),
        ).resolves.toBeDefined();

        await expect(
          client.query(`DELETE FROM audit_logs WHERE entity_id = '1'`),
        ).rejects.toThrow('audit_logs is append-only');
        await expect(
          client.query(
            `UPDATE audit_logs SET summary = 'edited' WHERE entity_id = '1'`,
          ),
        ).rejects.toThrow('audit_logs is append-only');
        // club_id to NULL together with any other change is still an edit.
        await expect(
          client.query(
            `UPDATE audit_logs SET club_id = NULL, summary = 'edited' WHERE entity_id = '1'`,
          ),
        ).rejects.toThrow('audit_logs is append-only');
        // NULL -> value is not the FK action either.
        await expect(
          client.query(
            `UPDATE audit_logs SET club_id = 1 WHERE entity_type = 'auth'`,
          ),
        ).rejects.toThrow('audit_logs is append-only');

        // The FK's own ON DELETE SET NULL goes through.
        await client.query(`DELETE FROM clubs WHERE club_id = 1`);
        await expect(
          client.query(
            `SELECT club_id, summary FROM audit_logs WHERE entity_id = '1'`,
          ),
        ).resolves.toMatchObject({
          rows: [{ club_id: null, summary: 'original' }],
        });

        // TRUNCATE stays available.
        await expect(
          client.query('TRUNCATE audit_logs'),
        ).resolves.toBeDefined();
      } finally {
        await client.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
        await client.end();
      }
    },
  );
});
