import {
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Request,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { Request as ExpressRequest } from 'express';
import { JwtAuthGuard, GlobalRolesGuard } from '../../common/guards';
import { GlobalRoles } from '../../common/decorators';
import { SkipPermissions } from '../../common/decorators/skip-permissions.decorator';
import { namedThrottle } from '../../config/throttler.helpers';
import {
  AdminCronJobsService,
  type CronJobRunResult,
} from './admin-cron-jobs.service';
import type { CronJobListItem } from './cron-job.registry';
import { GlobalRole } from '../../common/authorization/roles';

/**
 * Scheduled jobs on demand ("Ejecutar ahora").
 *
 * The catalog (GET) is readable by admin and assistant-admin; running a job
 * is super-admin only. Roles are declared per method so the POST can never be
 * widened by a class-level change. No `@ActingScope` anywhere: a guardian acting for a
 * dependent, a supervised teen and a linked device are denied by default
 * (admin routes are "never-scope").
 */
@ApiTags('admin')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, GlobalRolesGuard)
@SkipPermissions()
@Controller('admin/cron-jobs')
export class AdminCronJobsController {
  constructor(private readonly cronJobsService: AdminCronJobsService) {}

  @Get()
  @GlobalRoles(GlobalRole.ADMIN, GlobalRole.SUPER_ADMIN)
  @ApiOperation({
    summary:
      'List the scheduled jobs that can be run on demand (admin, super-admin)',
    description:
      'Allowlist of every @Cron job with its cron expression (5 fields), time zone and `next_run_at` (ISO 8601 UTC from the live scheduler; null when unknown). `runnable` is false when the owning provider is not running in this app.',
  })
  @ApiOkResponse({
    description: 'Allowlisted jobs',
    schema: {
      type: 'object',
      properties: {
        status: { type: 'string', example: 'success' },
        data: {
          type: 'object',
          properties: {
            jobs: {
              type: 'array',
              items: {
                type: 'object',
                required: [
                  'job_name',
                  'schedule',
                  'time_zone',
                  'runnable',
                  'description',
                  'next_run_at',
                ],
                properties: {
                  job_name: { type: 'string' },
                  schedule: {
                    type: 'string',
                    description: 'Standard 5-field cron expression',
                  },
                  time_zone: {
                    type: 'string',
                    nullable: true,
                    description:
                      'IANA time zone of the @Cron; null when the job sets none (server time zone)',
                  },
                  runnable: { type: 'boolean' },
                  description: { type: 'string' },
                  next_run_at: {
                    type: 'string',
                    format: 'date-time',
                    nullable: true,
                    description:
                      'Next scheduled tick (ISO 8601 UTC); null when the job is not scheduled in this app',
                  },
                },
              },
            },
          },
        },
      },
    },
  })
  @ApiResponse({
    status: 403,
    description: 'Caller is not an admin or super-admin',
  })
  list(): { status: 'success'; data: { jobs: CronJobListItem[] } } {
    return { status: 'success', data: { jobs: this.cronJobsService.list() } };
  }

  @Post(':jobName/run')
  @GlobalRoles(GlobalRole.SUPER_ADMIN)
  @HttpCode(200)
  @Throttle(namedThrottle({ ttl: 60000, limit: 10 }))
  @ApiOperation({
    summary: 'Run a scheduled job now (super-admin)',
    description:
      'Runs the job through the same entry point the scheduler uses (same distributed lock, same cron_run_log row, marked metadata.trigger = manual) and waits for it to finish. A job whose lock is held, or that is already running manually, returns status "skipped". Jobs backed by a queue return "enqueued": true and finish in the worker. The action is audited as admin.cron_job.run.',
  })
  @ApiParam({ name: 'jobName', description: 'Name from GET /admin/cron-jobs' })
  @ApiOkResponse({ description: 'Result of the run' })
  @ApiResponse({ status: 403, description: 'Caller is not a super-admin' })
  @ApiResponse({
    status: 404,
    description: 'CRON_JOB_NOT_FOUND: unknown or non-allowlisted job',
  })
  async run(
    @Param('jobName') jobName: string,
    @Request() req: ExpressRequest & { user: { sub: string } },
  ): Promise<{ status: 'success'; data: CronJobRunResult }> {
    const data = await this.cronJobsService.run(jobName, req.user.sub);
    return { status: 'success', data };
  }
}
