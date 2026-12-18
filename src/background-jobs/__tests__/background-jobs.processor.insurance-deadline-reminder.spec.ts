import { Job } from 'bullmq';
import { BackgroundJobsProcessor } from '../background-jobs.processor';
import {
  BackgroundJobName,
  MAP_JOB_TO_CRON_KEY,
} from '../background-jobs.types';

describe('BackgroundJobsProcessor — insurance deadline reminder', () => {
  const insuranceReminder = { runDeadlineReminders: jest.fn() };
  const financeReminder = { runMonthEndReminders: jest.fn() };
  let processor: BackgroundJobsProcessor;

  beforeEach(() => {
    jest.clearAllMocks();
    processor = new BackgroundJobsProcessor(
      {} as never,
      {} as never,
      financeReminder as never,
      {} as never,
      {} as never,
      {} as never,
      { refreshYear: jest.fn() } as never,
      insuranceReminder as never,
      { runRetention: jest.fn() } as never,
    );
  });

  it('runs the reminders for the instant of the cron tick, not the processing time', async () => {
    insuranceReminder.runDeadlineReminders.mockResolvedValue({
      itemsProcessed: 3,
    });

    const result = await processor.process({
      id: 'insurance-deadline-reminder-2027-03-24T16',
      name: BackgroundJobName.INSURANCE_DEADLINE_REMINDER,
      data: { triggeredAt: '2027-03-24T16:00:00.000Z' },
      attemptsMade: 1,
      opts: { attempts: 3 },
    } as unknown as Job<unknown>);

    expect(insuranceReminder.runDeadlineReminders).toHaveBeenCalledWith(
      new Date('2027-03-24T16:00:00.000Z'),
    );
    expect(financeReminder.runMonthEndReminders).not.toHaveBeenCalled();
    expect(result).toEqual({ itemsProcessed: 3 });
  });

  it('maps the job to its cron key for exhausted-retry logging', () => {
    expect(
      MAP_JOB_TO_CRON_KEY[BackgroundJobName.INSURANCE_DEADLINE_REMINDER],
    ).toBe('insurance-deadline-reminder');
  });
});
