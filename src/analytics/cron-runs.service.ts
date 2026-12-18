import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';

export interface CronRecentRun {
  job_name: string;
  run_id: number;
  started_at: Date;
  ended_at: Date | null;
  status: string;
  duration_ms: number | null;
  items_processed: number | null;
  error_message: string | null;
  /** 'manual' when a super-admin ran it on demand, otherwise 'scheduled'. */
  trigger: 'manual' | 'scheduled';
  /** user_id of the super-admin of a manual run; null for scheduled runs. */
  triggered_by: string | null;
}

/** Row as the recent-runs query returns it (trigger still raw metadata). */
type CronRecentRunRow = Omit<CronRecentRun, 'trigger' | 'triggered_by'> & {
  trigger?: string | null;
  triggered_by?: string | null;
};

export interface CronJobStats {
  job_name: string;
  avg_duration_ms_30d: number | null;
  failure_rate_7d: number | null;
  last_success: Date | null;
  last_failure: Date | null;
  total_runs_7d: number;
  failures_7d: number;
  /** Failed runs newer than the last completed one (skipped/running ignored). */
  consecutive_failures: number;
}

export interface CronRunsSummaryDto {
  recent: CronRecentRun[];
  stats: CronJobStats[];
}

export interface CronHistoryItem {
  run_id: number;
  job_name: string;
  started_at: Date;
  ended_at: Date | null;
  duration_ms: number | null;
  status: string;
  items_processed: number | null;
  error_message: string | null;
  metadata: Record<string, unknown> | null;
}

export interface CronHistoryPage {
  total: number;
  page: number;
  limit: number;
  items: CronHistoryItem[];
}

@Injectable()
export class CronRunsService {
  constructor(private readonly prisma: PrismaService) {}

  async getSummary(): Promise<CronRunsSummaryDto> {
    const recentRows = await this.prisma.$queryRaw<CronRecentRunRow[]>`
      SELECT DISTINCT ON (job_name)
        job_name, run_id, started_at, ended_at, status,
        duration_ms, items_processed, error_message,
        metadata->>'trigger' AS trigger,
        metadata->>'triggered_by' AS triggered_by
      FROM cron_run_log
      ORDER BY job_name, started_at DESC
    `;

    // Streak = failed rows newer than the job's last completed row (30 days
    // when it never completed). skipped/running rows are neither counted nor
    // do they break it, same as CronAlertService.checkConsecutiveFailures.
    const stats = await this.prisma.$queryRaw<CronJobStats[]>`
      WITH last_ok AS (
        SELECT job_name, MAX(started_at) AS completed_at
        FROM cron_run_log
        WHERE status = 'completed'
        GROUP BY job_name
      )
      SELECT
        l.job_name,
        AVG(l.duration_ms) FILTER (WHERE l.started_at > NOW() - INTERVAL '30 days') AS avg_duration_ms_30d,
        (COUNT(*) FILTER (WHERE l.status='failed' AND l.started_at > NOW() - INTERVAL '7 days')::float /
          NULLIF(COUNT(*) FILTER (WHERE l.started_at > NOW() - INTERVAL '7 days'), 0)) AS failure_rate_7d,
        MAX(l.started_at) FILTER (WHERE l.status='completed') AS last_success,
        MAX(l.started_at) FILTER (WHERE l.status='failed') AS last_failure,
        COUNT(*) FILTER (WHERE l.started_at > NOW() - INTERVAL '7 days')::int AS total_runs_7d,
        COUNT(*) FILTER (WHERE l.status='failed' AND l.started_at > NOW() - INTERVAL '7 days')::int AS failures_7d,
        COUNT(*) FILTER (
          WHERE l.status='failed'
            AND l.started_at > COALESCE(o.completed_at, NOW() - INTERVAL '30 days')
        )::int AS consecutive_failures
      FROM cron_run_log l
      LEFT JOIN last_ok o ON o.job_name = l.job_name
      GROUP BY l.job_name, o.completed_at
    `;

    const recent = recentRows.map(
      ({ trigger, triggered_by, ...run }): CronRecentRun => {
        const manual = trigger === 'manual';
        return {
          ...run,
          trigger: manual ? 'manual' : 'scheduled',
          triggered_by: manual ? (triggered_by ?? null) : null,
        };
      },
    );

    return { recent, stats };
  }

  async getHistory(params: {
    jobName?: string;
    status?: string;
    since?: string;
    until?: string;
    page?: number;
    limit?: number;
  }): Promise<CronHistoryPage> {
    const page = Math.max(1, params.page ?? 1);
    const limit = Math.min(Math.max(1, params.limit ?? 20), 100);
    const skip = (page - 1) * limit;

    const where: Prisma.cron_run_logWhereInput = {
      ...(params.jobName && { job_name: params.jobName }),
      ...(params.status && { status: params.status }),
      ...((params.since || params.until) && {
        started_at: {
          ...(params.since && { gte: new Date(params.since) }),
          ...(params.until && { lte: new Date(params.until) }),
        },
      }),
    };

    const [total, rows] = await Promise.all([
      this.prisma.cron_run_log.count({ where }),
      this.prisma.cron_run_log.findMany({
        where,
        orderBy: { started_at: 'desc' },
        skip,
        take: limit,
        select: {
          run_id: true,
          job_name: true,
          started_at: true,
          ended_at: true,
          duration_ms: true,
          status: true,
          items_processed: true,
          error_message: true,
          metadata: true,
        },
      }),
    ]);

    return {
      total,
      page,
      limit,
      items: rows.map((r) => ({
        run_id: r.run_id,
        job_name: r.job_name,
        started_at: r.started_at,
        ended_at: r.ended_at,
        duration_ms: r.duration_ms,
        status: r.status,
        items_processed: r.items_processed,
        error_message: r.error_message,
        metadata: (r.metadata as Record<string, unknown> | null) ?? null,
      })),
    };
  }
}
