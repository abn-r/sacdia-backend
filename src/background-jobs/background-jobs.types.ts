/**
 * Shared type definitions for the consolidated background-jobs BullMQ queue.
 *
 * All low-priority, non-notification, non-achievement background work is
 * funnelled through a single `background-jobs` queue so that Redis admin
 * tooling, analytics, and processor registration stay cohesive.
 */

import type { ManualTriggerPayload } from '../common/services/cron-run-context';

export const BACKGROUND_JOBS_QUEUE = 'background-jobs';

/**
 * Discriminated job-name constants.
 * Using a const-object pattern so TypeScript can narrow on `job.name` in
 * switch statements while also exporting a union type for exhaustiveness checks.
 */
export const BackgroundJobName = {
  MONTHLY_REPORTS_AUTO_GENERATE: 'monthly-reports.auto-generate',
  MONTHLY_REPORT_PDF: 'monthly-reports.pdf',
  FINANCE_PERIOD_CLOSE_MONTH: 'finance-period.close-month',
  FINANCE_REMINDER: 'finance-reminder.month-end',
  INSURANCE_DEADLINE_REMINDER: 'insurance-deadline-reminder.hourly',
  RANKINGS_RECALCULATE: 'rankings.recalculate',
  DATA_EXPORT_GENERATE: 'data-export.generate',
  AUDIT_LOGS_RETENTION: 'audit-logs.retention',
} as const;

export type BackgroundJobName =
  (typeof BackgroundJobName)[keyof typeof BackgroundJobName];

// ---------------------------------------------------------------------------
// Per-job payload interfaces
// ---------------------------------------------------------------------------

export interface MonthlyReportsAutoGeneratePayload extends ManualTriggerPayload {
  triggeredAt: string; // ISO 8601
}

export interface MonthlyReportPdfPayload {
  reportId: string;
  action: 'generate' | 'regenerate';
  requestedBy?: string;
  triggeredAt: string; // ISO 8601
}

export interface FinancePeriodCloseMonthPayload extends ManualTriggerPayload {
  triggeredAt: string; // ISO 8601
  year: number;
  month: number;
}

export interface FinanceReminderPayload extends ManualTriggerPayload {
  triggeredAt: string; // ISO 8601
  year: number;
  month: number;
}

export interface InsuranceDeadlineReminderPayload extends ManualTriggerPayload {
  /** ISO 8601 instant of the cron tick: moments are computed from it, not from when the job runs. */
  triggeredAt: string;
}

export interface RankingsRecalculatePayload extends ManualTriggerPayload {
  triggeredAt: string; // ISO 8601
  yearId?: number;
  mode?: 'full' | 'delta';
  includeMemberRankings?: boolean;
}

export interface DataExportGeneratePayload {
  exportId: string;
  userId: string;
}

export interface AuditLogsRetentionPayload extends ManualTriggerPayload {
  triggeredAt: string; // ISO 8601
}

// ---------------------------------------------------------------------------
// Discriminated-union payload map — allows typed job.data per job.name
// ---------------------------------------------------------------------------

export type BackgroundJobPayloadMap = {
  [BackgroundJobName.MONTHLY_REPORTS_AUTO_GENERATE]: MonthlyReportsAutoGeneratePayload;
  [BackgroundJobName.MONTHLY_REPORT_PDF]: MonthlyReportPdfPayload;
  [BackgroundJobName.FINANCE_PERIOD_CLOSE_MONTH]: FinancePeriodCloseMonthPayload;
  [BackgroundJobName.FINANCE_REMINDER]: FinanceReminderPayload;
  [BackgroundJobName.INSURANCE_DEADLINE_REMINDER]: InsuranceDeadlineReminderPayload;
  [BackgroundJobName.RANKINGS_RECALCULATE]: RankingsRecalculatePayload;
  [BackgroundJobName.DATA_EXPORT_GENERATE]: DataExportGeneratePayload;
  [BackgroundJobName.AUDIT_LOGS_RETENTION]: AuditLogsRetentionPayload;
};

// ---------------------------------------------------------------------------
// CronRunLogger key mapping
// data-export and monthly-reports.pdf are NOT cron jobs, so they have no cron key.
// ---------------------------------------------------------------------------

export const MAP_JOB_TO_CRON_KEY: Partial<Record<BackgroundJobName, string>> = {
  [BackgroundJobName.MONTHLY_REPORTS_AUTO_GENERATE]:
    'monthly-reports-auto-generate',
  [BackgroundJobName.FINANCE_PERIOD_CLOSE_MONTH]: 'finance-period-closing',
  [BackgroundJobName.FINANCE_REMINDER]: 'finance-month-end-reminder',
  [BackgroundJobName.INSURANCE_DEADLINE_REMINDER]:
    'insurance-deadline-reminder',
  [BackgroundJobName.RANKINGS_RECALCULATE]: 'rankings-recalculate',
  [BackgroundJobName.AUDIT_LOGS_RETENTION]: 'audit-logs-retention',
};
