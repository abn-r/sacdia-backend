import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AuditLogsService } from '../audit-logs.service';
import {
  FILE_STORAGE_SERVICE,
  StorageBucketAlias,
} from '../../common/services/file-storage.service';
import type { FileStorageService } from '../../common/services/file-storage.service';
import { PrismaService } from '../../prisma/prisma.service';
import {
  buildArchiveKey,
  buildRunId,
  gzipNdjson,
  monthWindowUtc,
  parseBooleanFlag,
  parseRetentionMonths,
  subtractMonthsUtc,
} from './audit-retention.util';

export const AUDIT_RETENTION_JOB = 'audit-logs-retention';

/** Rows per exported file (one NDJSON.gz object = one chunk). */
export const AUDIT_RETENTION_CHUNK_ROWS = 5000;
/** Rows per DELETE statement (one transaction each). */
export const AUDIT_RETENTION_DELETE_BATCH = 1000;
/** Files per run: a backlog drains over several nights (20 x 5000 rows). */
export const AUDIT_RETENTION_MAX_PARTS_PER_RUN = 20;

export interface AuditRetentionResult {
  /** Rows deleted from the database (what cron_run_log counts). */
  itemsProcessed: number;
  enabled: boolean;
  skipped_reason?: 'disabled' | 'invalid_months';
  cutoff: string | null;
  months: number | null;
  run_id: string | null;
  rows_archived: number;
  rows_deleted: number;
  keys: string[];
  failures: string[];
}

const emptyResult = (
  extra: Partial<AuditRetentionResult>,
): AuditRetentionResult => ({
  itemsProcessed: 0,
  enabled: false,
  cutoff: null,
  months: null,
  run_id: null,
  rows_archived: 0,
  rows_deleted: 0,
  keys: [],
  failures: [],
  ...extra,
});

/**
 * Retention of audit_logs (Fase 3).
 *
 * - Normal events (event_key IS NULL) older than AUDIT_RETENTION_MONTHS are
 *   exported to R2 (NDJSON gzip, one file per chunk of one UTC month) and only
 *   then deleted.
 * - Critical events (event_key IS NOT NULL) are NEVER selected or deleted.
 * - The append-only trigger is opened per transaction with
 *   `SET LOCAL sacdia.audit_purge = 'on'` (migration 20261218120000); the
 *   trigger itself still refuses a DELETE of a row with event_key.
 * - If the upload (or its size check) fails, nothing of that chunk is deleted
 *   and the run stops: the next run retries it. If a delete fails after the
 *   upload, the rows stay and the next run exports them again under a new run
 *   id (a duplicate file, never a loss).
 */
@Injectable()
export class AuditRetentionService {
  private readonly logger = new Logger(AuditRetentionService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditLogs: AuditLogsService,
    private readonly config: ConfigService,
    @Inject(FILE_STORAGE_SERVICE)
    private readonly fileStorage: FileStorageService,
  ) {}

  /** The months to keep when the job is on and valid; otherwise why it does not run. */
  private resolveSettings():
    { months: number } | { skipped: 'disabled' | 'invalid_months' } {
    if (!parseBooleanFlag(this.config.get('AUDIT_RETENTION_ENABLED'))) {
      return { skipped: 'disabled' };
    }
    const months = parseRetentionMonths(
      this.config.get('AUDIT_RETENTION_MONTHS'),
    );
    if (months === null) {
      this.logger.warn(
        `AUDIT_RETENTION_MONTHS="${String(
          this.config.get('AUDIT_RETENTION_MONTHS'),
        )}" is not a positive integer: audit retention is disabled`,
      );
      return { skipped: 'invalid_months' };
    }
    return { months };
  }

  async runRetention(now: Date = new Date()): Promise<AuditRetentionResult> {
    const settings = this.resolveSettings();
    if ('skipped' in settings) {
      return emptyResult({ skipped_reason: settings.skipped });
    }

    const { months } = settings;
    const cutoff = subtractMonthsUtc(now, months);
    const runId = buildRunId(now);
    const result = emptyResult({
      enabled: true,
      cutoff: cutoff.toISOString(),
      months,
      run_id: runId,
    });
    const partsByMonth = new Map<string, number>();

    for (let parts = 0; parts < AUDIT_RETENTION_MAX_PARTS_PER_RUN; parts += 1) {
      const oldest = await this.prisma.audit_logs.findFirst({
        where: { event_key: null, created_at: { lt: cutoff } },
        orderBy: { created_at: 'asc' },
        select: { created_at: true },
      });
      if (!oldest) break;

      const window = monthWindowUtc(oldest.created_at);
      const upper = window.end < cutoff ? window.end : cutoff;
      const rows = await this.prisma.audit_logs.findMany({
        where: {
          event_key: null,
          created_at: { gte: window.start, lt: upper },
        },
        orderBy: { audit_log_id: 'asc' },
        take: AUDIT_RETENTION_CHUNK_ROWS,
      });
      if (rows.length === 0) break;

      const monthKey = `${window.year}-${window.month}`;
      const part = (partsByMonth.get(monthKey) ?? 0) + 1;
      partsByMonth.set(monthKey, part);

      let key: string;
      try {
        key = await this.archive(rows, buildArchiveKey(window, runId, part));
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        result.failures.push(`upload ${monthKey} part ${part}: ${reason}`);
        this.logger.error(
          `Audit retention: export of ${monthKey} part ${part} failed, nothing deleted: ${reason}`,
        );
        break;
      }
      result.keys.push(key);
      result.rows_archived += rows.length;

      let deleted: number;
      try {
        deleted = await this.purge(
          rows.map((row) => row.audit_log_id),
          cutoff,
        );
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        result.failures.push(`delete ${monthKey} part ${part}: ${reason}`);
        this.logger.error(
          `Audit retention: delete of ${monthKey} part ${part} failed (exported to ${key}): ${reason}`,
        );
        break;
      }
      result.rows_deleted += deleted;
      if (deleted === 0) break;
    }

    result.itemsProcessed = result.rows_deleted;
    await this.recordSummary(result);
    if (result.failures.length > 0) {
      throw new Error(
        `Audit retention incomplete (${result.rows_deleted} deleted, ${result.rows_archived} archived): ${result.failures.join('; ')}`,
      );
    }
    return result;
  }

  /** Uploads one chunk and confirms the stored size. Returns the object key. */
  private async archive(
    rows: Parameters<typeof gzipNdjson>[0],
    relativeKey: string,
  ): Promise<string> {
    const body = gzipNdjson(rows);
    const uploaded = await this.fileStorage.upload(
      StorageBucketAlias.AUDIT_ARCHIVE,
      relativeKey,
      body,
      { contentType: 'application/gzip', overwrite: false },
    );
    const info = await this.fileStorage.getObjectInfo(
      StorageBucketAlias.AUDIT_ARCHIVE,
      uploaded.key,
    );
    if (!info || info.size !== body.byteLength) {
      throw new Error(
        `archive object ${uploaded.key} missing or size mismatch (expected ${body.byteLength})`,
      );
    }
    return uploaded.key;
  }

  /**
   * Deletes exactly the exported ids, in batches. Each batch is one
   * transaction: SET LOCAL and the DELETE share the connection, and the marker
   * disappears with the transaction. The WHERE re-checks event_key and the
   * cutoff, so a critical or recent row is never removed even by a wrong id.
   */
  private async purge(ids: readonly bigint[], cutoff: Date): Promise<number> {
    let deleted = 0;
    for (let i = 0; i < ids.length; i += AUDIT_RETENTION_DELETE_BATCH) {
      const batch = ids
        .slice(i, i + AUDIT_RETENTION_DELETE_BATCH)
        .map((id) => id.toString());
      deleted += await this.prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SET LOCAL sacdia.audit_purge = 'on'`;
        return tx.$executeRaw`DELETE FROM audit_logs
          WHERE audit_log_id = ANY(${batch}::bigint[])
            AND event_key IS NULL
            AND created_at < ${cutoff}`;
      });
    }
    return deleted;
  }

  private async recordSummary(result: AuditRetentionResult): Promise<void> {
    if (result.rows_archived === 0 && result.failures.length === 0) return;
    await this.auditLogs.recordEvent({
      entity_type: 'cron_job',
      entity_id: AUDIT_RETENTION_JOB,
      action: 'audit.retention.run',
      actor_kind: 'system',
      result: result.failures.length > 0 ? 'failed' : 'succeeded',
      summary: `Retención de auditoría: ${result.rows_archived} archivadas, ${result.rows_deleted} eliminadas`,
      changes: {
        run_id: result.run_id,
        cutoff: result.cutoff,
        months: result.months,
        rows_archived: result.rows_archived,
        rows_deleted: result.rows_deleted,
        keys: result.keys,
        failures: result.failures,
      },
    });
  }
}
