import { JobsOverviewService } from './jobs-overview.service';
import { MASTER_HONORS_QUEUE } from '../honors/master-honors.constants';
import { CERTIFICATE_OCR_QUEUE } from '../certificate-bulk-imports/ocr/certificate-ocr.queue';

function queueWith(failed: unknown[]) {
  return {
    getJobCounts: jest.fn().mockResolvedValue({}),
    getFailed: jest.fn().mockResolvedValue(failed),
  };
}

describe('JobsOverviewService.getOverview', () => {
  it('sanitizes failed_reason at the API boundary', async () => {
    const raw =
      'Invalid `prisma.users.findMany()` invocation in\n/Users/x/src/notifications.processor.ts:940:30\n\n→ 940 await x\nUnknown argument `foo`.';
    const notifications = queueWith([
      {
        id: '1',
        name: 'send',
        failedReason: raw,
        attemptsMade: 3,
        finishedOn: 1700000000000,
      },
      { id: '2', name: 'n', attemptsMade: 1, finishedOn: 1600000000000 },
    ]);
    const empty = queueWith([]);
    const svc = new JobsOverviewService(
      notifications as never,
      empty as never,
      empty as never,
      empty as never,
      empty as never,
      empty as never,
    );

    const { recent_failed } = await svc.getOverview();

    expect(recent_failed).toHaveLength(2);
    expect(recent_failed[0].failed_reason).toContain('Unknown argument');
    expect(recent_failed[0].failed_reason).not.toMatch(/\/Users|\.ts|940/);
    expect(recent_failed[1].failed_reason).toBeNull();
  });
});

describe('JobsOverviewService (six queues)', () => {
  function build(
    overrides: Partial<Record<string, ReturnType<typeof queueWith>>> = {},
  ) {
    const names = [
      'notifications',
      'emails',
      'achievements',
      'background-jobs',
      MASTER_HONORS_QUEUE,
      CERTIFICATE_OCR_QUEUE,
    ];
    const q = Object.fromEntries(
      names.map((n) => [n, overrides[n] ?? queueWith([])]),
    );
    // Constructor order: notifications, achievements, email, background, honors, ocr.
    const svc = new JobsOverviewService(
      q['notifications'] as never,
      q['achievements'] as never,
      q['emails'] as never,
      q['background-jobs'] as never,
      q[MASTER_HONORS_QUEUE] as never,
      q[CERTIFICATE_OCR_QUEUE] as never,
    );
    return { svc, q };
  }

  it('lists the six queues in the documented order', async () => {
    const { svc } = build();
    const { queues } = await svc.getOverview();
    expect(queues.map((x) => x.name)).toEqual([
      'notifications',
      'emails',
      'achievements',
      'background-jobs',
      'master-honors',
      'certificate-import-ocr',
    ]);
  });

  it('caps recent_failed at 50, newest first', async () => {
    const jobs = Array.from({ length: 20 }, (_, i) => ({
      id: String(i),
      name: 'j',
      attemptsMade: 1,
      finishedOn: 1700000000000 + i * 1000,
    }));
    const { svc, q } = build({
      notifications: queueWith(jobs),
      emails: queueWith(jobs),
      [MASTER_HONORS_QUEUE]: queueWith(jobs),
    });
    const { recent_failed } = await svc.getOverview();
    expect(q['notifications'].getFailed).toHaveBeenCalledWith(0, 19);
    expect(recent_failed).toHaveLength(50);
    const stamps = recent_failed.map((f) => f.timestamp ?? '');
    expect(stamps).toEqual([...stamps].sort().reverse());
  });

  it.each([MASTER_HONORS_QUEUE, CERTIFICATE_OCR_QUEUE])(
    'retries a failed job of %s and reports its health',
    async (name) => {
      const retry = jest.fn();
      const target = {
        ...queueWith([]),
        isPaused: jest.fn().mockResolvedValue(false),
        getJob: jest.fn().mockResolvedValue({
          getState: jest.fn().mockResolvedValue('failed'),
          retry,
        }),
      };
      const { svc } = build({ [name]: target });
      await svc.retryFailedJob(name, '7');
      expect(retry).toHaveBeenCalled();
      await expect(svc.getQueueHealth(name)).resolves.toMatchObject({
        name,
        paused: false,
      });
    },
  );
});
