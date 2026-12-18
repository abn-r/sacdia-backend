import {
  BackgroundJobName,
  MAP_JOB_TO_CRON_KEY,
} from '../../background-jobs/background-jobs.types';
import { AuditRetentionCronService } from './audit-retention-cron.service';

function setup(withQueue = true, acquired = true) {
  const retention = { runRetention: jest.fn().mockResolvedValue({}) };
  const lock = {
    tryAcquire: jest.fn().mockResolvedValue(acquired),
    release: jest.fn().mockResolvedValue(undefined),
  };
  const cronLogger = {
    track: jest.fn(async (_n: string, fn: () => Promise<unknown>) => fn()),
    trackSkipped: jest.fn().mockResolvedValue(undefined),
  };
  const queue = { add: jest.fn().mockResolvedValue(undefined) };
  const service = new AuditRetentionCronService(
    retention as any,
    lock as any,
    cronLogger as any,
    (withQueue ? queue : null) as any,
  );
  return { service, retention, lock, cronLogger, queue };
}

describe('AuditRetentionCronService', () => {
  it('enqueues the retention job with retries and releases the lock', async () => {
    const { service, queue, lock, retention } = setup();

    await service.handleRetention();

    expect(queue.add).toHaveBeenCalledWith(
      BackgroundJobName.AUDIT_LOGS_RETENTION,
      expect.objectContaining({ triggeredAt: expect.any(String) }),
      expect.objectContaining({ attempts: 5 }),
    );
    expect(retention.runRetention).not.toHaveBeenCalled();
    expect(lock.release).toHaveBeenCalledWith('cron:audit-logs-retention');
  });

  it('runs directly under the cron key when there is no queue', async () => {
    const { service, cronLogger, retention } = setup(false);

    await service.handleRetention();

    expect(cronLogger.track).toHaveBeenCalledWith(
      'audit-logs-retention',
      expect.any(Function),
    );
    expect(retention.runRetention).toHaveBeenCalledTimes(1);
  });

  it('skips and logs when another instance holds the lock', async () => {
    const { service, queue, cronLogger } = setup(true, false);

    await service.handleRetention();

    expect(queue.add).not.toHaveBeenCalled();
    expect(cronLogger.trackSkipped).toHaveBeenCalledWith(
      'audit-logs-retention',
      'lock_not_acquired',
    );
  });

  it('maps the job to the cron key', () => {
    expect(MAP_JOB_TO_CRON_KEY[BackgroundJobName.AUDIT_LOGS_RETENTION]).toBe(
      'audit-logs-retention',
    );
  });
});
