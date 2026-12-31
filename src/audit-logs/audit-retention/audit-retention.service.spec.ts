import { gunzipSync } from 'node:zlib';
import { StorageBucketAlias } from '../../common/services/file-storage.service';
import {
  AUDIT_RETENTION_CHUNK_ROWS,
  AUDIT_RETENTION_MAX_PARTS_PER_RUN,
  AuditRetentionService,
} from './audit-retention.service';

const NOW = new Date('2026-12-18T09:30:00.000Z');
const CUTOFF = new Date('2024-12-18T09:30:00.000Z');

type Row = { audit_log_id: bigint; created_at: Date; event_key: string | null };

function row(id: number, iso: string, eventKey: string | null = null): Row {
  return {
    audit_log_id: BigInt(id),
    created_at: new Date(iso),
    event_key: eventKey,
  };
}

/**
 * In-memory audit_logs: findFirst/findMany honour the where of the service
 * (event_key null, created_at window) so a critical row can never be returned.
 */
function setup(
  rows: Row[],
  config: Record<string, unknown> = {
    AUDIT_RETENTION_ENABLED: true,
    AUDIT_RETENTION_MONTHS: 24,
  },
) {
  const store = [...rows];
  const matches = (r: Row, where: any) => {
    if (where.event_key === null && r.event_key !== null) return false;
    const c = where.created_at ?? {};
    if (c.lt && !(r.created_at < c.lt)) return false;
    if (c.gte && !(r.created_at >= c.gte)) return false;
    return true;
  };
  const events: string[] = [];
  const tx = {
    $executeRaw: jest.fn(
      async (strings: TemplateStringsArray, ...values: any[]) => {
        const sql = strings.join('?');
        if (sql.includes('SET LOCAL')) {
          events.push('set_local');
          return 0;
        }
        events.push('delete');
        const [ids, cutoff] = values as [string[], Date];
        const doomed = store.filter(
          (r) =>
            ids.includes(r.audit_log_id.toString()) &&
            r.event_key === null &&
            r.created_at < cutoff,
        );
        for (const d of doomed) store.splice(store.indexOf(d), 1);
        return doomed.length;
      },
    ),
  };
  const prisma: any = {
    audit_logs: {
      findFirst: jest.fn(async ({ where }: any) => {
        const found = store
          .filter((r) => matches(r, where))
          .sort((a, b) => a.created_at.getTime() - b.created_at.getTime());
        return found[0] ? { created_at: found[0].created_at } : null;
      }),
      findMany: jest.fn(async ({ where, take }: any) =>
        store
          .filter((r) => matches(r, where))
          .sort((a, b) => Number(a.audit_log_id - b.audit_log_id))
          .slice(0, take),
      ),
    },
    $transaction: jest.fn(async (fn: (t: any) => unknown) => fn(tx)),
  };
  const uploaded: { alias: string; key: string; body: Buffer; opts: any }[] =
    [];
  const fileStorage: any = {
    upload: jest.fn(async (alias, key, body, opts) => {
      events.push('upload');
      uploaded.push({ alias, key, body, opts });
      return { key: `audit-logs/archive/${key}`, url: 'x' };
    }),
    getObjectInfo: jest.fn(async (_alias, _key) => ({
      size: uploaded[uploaded.length - 1].body.byteLength,
      contentType: 'application/gzip',
    })),
  };
  const auditLogs = { recordEvent: jest.fn().mockResolvedValue(undefined) };
  const configService = { get: (k: string) => config[k] };
  const service = new AuditRetentionService(
    prisma,
    auditLogs as any,
    configService as any,
    fileStorage,
  );
  return {
    service,
    store,
    prisma,
    tx,
    fileStorage,
    auditLogs,
    uploaded,
    events,
  };
}

describe('AuditRetentionService', () => {
  it('does nothing when AUDIT_RETENTION_ENABLED is off', async () => {
    const ctx = setup([row(1, '2020-01-01T00:00:00Z')], {
      AUDIT_RETENTION_ENABLED: false,
    });

    const result = await ctx.service.runRetention(NOW);

    expect(result).toMatchObject({
      enabled: false,
      skipped_reason: 'disabled',
    });
    expect(ctx.prisma.audit_logs.findFirst).not.toHaveBeenCalled();
    expect(ctx.fileStorage.upload).not.toHaveBeenCalled();
    expect(ctx.store).toHaveLength(1);
  });

  it.each([0, -2, 'abc'])(
    'is disabled with a warning when AUDIT_RETENTION_MONTHS=%p',
    async (months) => {
      const ctx = setup([row(1, '2020-01-01T00:00:00Z')], {
        AUDIT_RETENTION_ENABLED: true,
        AUDIT_RETENTION_MONTHS: months,
      });
      const warn = jest
        .spyOn((ctx.service as any).logger, 'warn')
        .mockImplementation(() => undefined);

      const result = await ctx.service.runRetention(NOW);

      expect(result.skipped_reason).toBe('invalid_months');
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('disabled'));
      expect(ctx.fileStorage.upload).not.toHaveBeenCalled();
      expect(ctx.store).toHaveLength(1);
    },
  );

  it('uses now minus 24 months as the cutoff and never touches newer rows', async () => {
    const ctx = setup([
      row(1, '2024-12-18T09:29:59.999Z'),
      row(2, '2024-12-18T09:30:00.000Z'),
      row(3, '2026-12-01T00:00:00Z'),
    ]);

    const result = await ctx.service.runRetention(NOW);

    expect(result.cutoff).toBe(CUTOFF.toISOString());
    expect(ctx.store.map((r) => Number(r.audit_log_id))).toEqual([2, 3]);
  });

  it('exports one month per file, oldest first, then deletes; run id and key are built from the run', async () => {
    const ctx = setup([
      row(10, '2024-02-10T00:00:00Z'),
      row(11, '2024-01-31T23:59:59Z'),
      row(12, '2024-01-05T00:00:00Z'),
    ]);

    const result = await ctx.service.runRetention(NOW);

    expect(ctx.uploaded.map((u) => u.key)).toEqual([
      '2024/01/20261218T093000Z-part-1.ndjson.gz',
      '2024/02/20261218T093000Z-part-1.ndjson.gz',
    ]);
    expect(ctx.uploaded[0].alias).toBe(StorageBucketAlias.AUDIT_ARCHIVE);
    expect(ctx.uploaded[0].opts).toEqual({
      contentType: 'application/gzip',
      overwrite: false,
    });
    const jan = gunzipSync(ctx.uploaded[0].body)
      .toString('utf-8')
      .trimEnd()
      .split('\n')
      .map((l) => JSON.parse(l));
    expect(jan.map((r) => r.audit_log_id)).toEqual(['11', '12']);
    expect(result).toMatchObject({
      itemsProcessed: 3,
      rows_archived: 3,
      rows_deleted: 3,
      failures: [],
      keys: [
        'audit-logs/archive/2024/01/20261218T093000Z-part-1.ndjson.gz',
        'audit-logs/archive/2024/02/20261218T093000Z-part-1.ndjson.gz',
      ],
    });
    expect(ctx.store).toHaveLength(0);
  });

  it('uploads BEFORE deleting, and verifies the stored size', async () => {
    const ctx = setup([row(1, '2024-01-05T00:00:00Z')]);

    await ctx.service.runRetention(NOW);

    expect(ctx.events).toEqual(['upload', 'set_local', 'delete']);
    expect(ctx.fileStorage.getObjectInfo).toHaveBeenCalledTimes(1);
  });

  it('upload fails -> nothing is deleted, the failure is recorded and the run reports failed', async () => {
    const ctx = setup([
      row(1, '2024-01-05T00:00:00Z'),
      row(2, '2024-02-05T00:00:00Z'),
    ]);
    ctx.fileStorage.upload.mockRejectedValueOnce(new Error('R2 down'));
    jest.spyOn((ctx.service as any).logger, 'error').mockImplementation();

    await expect(ctx.service.runRetention(NOW)).rejects.toThrow(/R2 down/);

    expect(ctx.tx.$executeRaw).not.toHaveBeenCalled();
    expect(ctx.prisma.$transaction).not.toHaveBeenCalled();
    expect(ctx.store).toHaveLength(2);
    // stops at the first failure (no second month attempted)
    expect(ctx.fileStorage.upload).toHaveBeenCalledTimes(1);
    expect(ctx.auditLogs.recordEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        result: 'failed',
        changes: expect.objectContaining({
          rows_deleted: 0,
          failures: [expect.stringContaining('R2 down')],
        }),
      }),
    );
  });

  it('size mismatch of the stored object counts as an upload failure: nothing deleted', async () => {
    const ctx = setup([row(1, '2024-01-05T00:00:00Z')]);
    ctx.fileStorage.getObjectInfo.mockResolvedValueOnce({
      size: 1,
      contentType: null,
    });
    jest.spyOn((ctx.service as any).logger, 'error').mockImplementation();

    await expect(ctx.service.runRetention(NOW)).rejects.toThrow(
      /size mismatch/,
    );

    expect(ctx.prisma.$transaction).not.toHaveBeenCalled();
    expect(ctx.store).toHaveLength(1);
  });

  it('a missing archive object after upload (null) is also a failure', async () => {
    const ctx = setup([row(1, '2024-01-05T00:00:00Z')]);
    ctx.fileStorage.getObjectInfo.mockResolvedValueOnce(null);
    jest.spyOn((ctx.service as any).logger, 'error').mockImplementation();

    await expect(ctx.service.runRetention(NOW)).rejects.toThrow();
    expect(ctx.store).toHaveLength(1);
  });

  it('critical rows (event_key) are never selected, exported or deleted', async () => {
    const ctx = setup([
      row(1, '2020-01-01T00:00:00Z', 'club.created:1'),
      row(2, '2020-01-02T00:00:00Z'),
    ]);

    const result = await ctx.service.runRetention(NOW);

    const exported = gunzipSync(ctx.uploaded[0].body).toString('utf-8');
    expect(exported).not.toContain('club.created:1');
    expect(result.rows_deleted).toBe(1);
    expect(ctx.store.map((r) => r.event_key)).toEqual(['club.created:1']);
    // every query filters event_key = NULL
    for (const call of [
      ...ctx.prisma.audit_logs.findFirst.mock.calls,
      ...ctx.prisma.audit_logs.findMany.mock.calls,
    ]) {
      expect(call[0].where.event_key).toBeNull();
    }
  });

  it('the DELETE re-checks event_key and the cutoff, and a wrong id cannot remove a critical row', async () => {
    const ctx = setup([
      row(1, '2020-01-01T00:00:00Z', 'k'),
      row(2, '2020-01-02T00:00:00Z'),
    ]);
    // Simulate the SELECT wrongly returning the critical row as well.
    ctx.prisma.audit_logs.findMany.mockResolvedValueOnce([
      ctx.store[0],
      ctx.store[1],
    ]);

    await ctx.service.runRetention(NOW);

    const sql = (
      ctx.tx.$executeRaw.mock.calls[1][0] as TemplateStringsArray
    ).join('?');
    expect(sql).toContain('audit_log_id = ANY(');
    expect(sql).toContain('event_key IS NULL');
    expect(sql).toContain('created_at <');
    expect(ctx.store.map((r) => r.event_key)).toEqual(['k']);
  });

  it('SET LOCAL and the DELETE run inside the same transaction callback', async () => {
    const ctx = setup([row(1, '2024-01-05T00:00:00Z')]);

    await ctx.service.runRetention(NOW);

    expect(ctx.prisma.$transaction).toHaveBeenCalledTimes(1);
    const [setCall, deleteCall] = ctx.tx.$executeRaw.mock.calls;
    expect((setCall[0] as TemplateStringsArray).join('?')).toContain(
      "SET LOCAL sacdia.audit_purge = 'on'",
    );
    expect((deleteCall[0] as TemplateStringsArray).join('?')).toContain(
      'DELETE FROM audit_logs',
    );
    // both ran on the tx client; nothing used the root client
    expect(ctx.prisma.$executeRaw).toBeUndefined();
  });

  it('a delete failure keeps the rows, reports it and does not loop', async () => {
    const ctx = setup([row(1, '2024-01-05T00:00:00Z')]);
    ctx.prisma.$transaction.mockRejectedValueOnce(new Error('trigger refused'));
    jest.spyOn((ctx.service as any).logger, 'error').mockImplementation();

    await expect(ctx.service.runRetention(NOW)).rejects.toThrow(
      /trigger refused/,
    );

    expect(ctx.store).toHaveLength(1);
    expect(ctx.fileStorage.upload).toHaveBeenCalledTimes(1);
  });

  it('is safe to re-run: the second run finds nothing and writes no event', async () => {
    const ctx = setup([row(1, '2024-01-05T00:00:00Z')]);
    await ctx.service.runRetention(NOW);
    ctx.fileStorage.upload.mockClear();
    ctx.auditLogs.recordEvent.mockClear();

    const second = await ctx.service.runRetention(NOW);

    expect(second).toMatchObject({ rows_archived: 0, rows_deleted: 0 });
    expect(ctx.fileStorage.upload).not.toHaveBeenCalled();
    expect(ctx.auditLogs.recordEvent).not.toHaveBeenCalled();
  });

  it('bounds a run to the maximum number of files so a backlog drains over several nights', async () => {
    const many: Row[] = Array.from(
      {
        length:
          AUDIT_RETENTION_CHUNK_ROWS * (AUDIT_RETENTION_MAX_PARTS_PER_RUN + 2),
      },
      (_, i) => row(i + 1, '2020-01-01T00:00:00Z'),
    );
    const ctx = setup(many);

    const result = await ctx.service.runRetention(NOW);

    expect(ctx.fileStorage.upload).toHaveBeenCalledTimes(
      AUDIT_RETENTION_MAX_PARTS_PER_RUN,
    );
    expect(result.rows_deleted).toBe(
      AUDIT_RETENTION_CHUNK_ROWS * AUDIT_RETENTION_MAX_PARTS_PER_RUN,
    );
    expect(ctx.store).toHaveLength(AUDIT_RETENTION_CHUNK_ROWS * 2);
    // parts of the same month are numbered 1..n in the key
    expect(ctx.uploaded[1].key).toBe(
      '2020/01/20261218T093000Z-part-2.ndjson.gz',
    );
  });

  it('writes one summary audit event with the counts, keys and cutoff', async () => {
    const ctx = setup([row(1, '2024-01-05T00:00:00Z')]);

    await ctx.service.runRetention(NOW);

    expect(ctx.auditLogs.recordEvent).toHaveBeenCalledTimes(1);
    expect(ctx.auditLogs.recordEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        entity_type: 'cron_job',
        entity_id: 'audit-logs-retention',
        action: 'audit.retention.run',
        actor_kind: 'system',
        result: 'succeeded',
        changes: expect.objectContaining({
          cutoff: CUTOFF.toISOString(),
          months: 24,
          rows_archived: 1,
          rows_deleted: 1,
          keys: [
            'audit-logs/archive/2024/01/20261218T093000Z-part-1.ndjson.gz',
          ],
        }),
      }),
    );
  });
});
