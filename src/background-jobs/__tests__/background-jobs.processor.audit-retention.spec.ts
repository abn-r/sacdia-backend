import { Job } from 'bullmq';
import { BackgroundJobsProcessor } from '../background-jobs.processor';
import { BackgroundJobName } from '../background-jobs.types';

describe('BackgroundJobsProcessor — audit logs retention', () => {
  const retention = { runRetention: jest.fn() };
  const cronLogger = {
    track: jest.fn(async (_k: string, fn: () => Promise<unknown>) => fn()),
    trackSkipped: jest.fn(),
  };
  let processor: BackgroundJobsProcessor;

  beforeEach(() => {
    jest.clearAllMocks();
    processor = new BackgroundJobsProcessor(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      cronLogger as never,
      { refreshYear: jest.fn() } as never,
      {} as never,
      retention as never,
    );
  });

  it('dispatches audit-logs.retention to the retention service under its cron key', async () => {
    retention.runRetention.mockResolvedValue({ itemsProcessed: 7 });

    const result = await processor.process({
      id: 'job-1',
      name: BackgroundJobName.AUDIT_LOGS_RETENTION,
      data: { triggeredAt: '2026-12-18T09:30:00.000Z' },
      attemptsMade: 0,
      opts: { attempts: 5 },
    } as unknown as Job<unknown>);

    expect(cronLogger.track).toHaveBeenCalledWith(
      'audit-logs-retention',
      expect.any(Function),
      { bull_job_id: 'job-1', triggered_at: '2026-12-18T09:30:00.000Z' },
    );
    expect(retention.runRetention).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ itemsProcessed: 7 });
  });

  it('rejects an unknown job name (exhaustive switch default)', async () => {
    await expect(
      processor.process({
        id: 'x',
        name: 'nope',
        data: {},
        attemptsMade: 0,
        opts: {},
      } as unknown as Job<unknown>),
    ).rejects.toThrow(/Unknown background job name/);
  });
});
