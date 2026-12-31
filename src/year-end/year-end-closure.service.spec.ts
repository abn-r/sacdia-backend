jest.mock('../investiture-requests/investiture-year-close', () => ({
  ...jest.requireActual('../investiture-requests/investiture-year-close'),
  closePendingInvestitureAuthorizations: jest.fn(async () => 0),
}));
jest.mock('../investiture-requests/investiture-request-lock', () => ({
  ...jest.requireActual('../investiture-requests/investiture-request-lock'),
  lockInvestitureAuthorizationYear: jest.fn(async () => undefined),
}));

import { YearEndClosureService, readSteps } from './year-end-closure.service';
import { commitYearClosing } from './year-end-commit';
import { YearEndCronService } from './year-end-cron.service';
import { YearCutCronService } from '../year-cut/year-cut-cron.service';
import {
  createFakePrisma,
  matches,
  type FakePrisma,
} from './fake-prisma.testing';
import { MemberOfMonthService } from '../member-of-month/member-of-month.service';
import { YEAR_END_REASONS, YEAR_END_STEP_KEYS } from './year-end-closure.types';

const d = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
/** 00:00 of 2027-01-01 in Mexico City. */
const CLOSING_RUN = new Date('2027-01-01T06:00:00.000Z');

function seed(
  overrides: { years?: Record<string, any>[] } = {},
): Record<string, Record<string, any>[]> {
  return {
    ecclesiastical_years: overrides.years ?? [
      {
        year_id: 1,
        start_date: d('2026-01-01'),
        end_date: d('2026-12-31'),
        active: true,
      },
      {
        year_id: 2,
        start_date: d('2027-01-01'),
        end_date: d('2027-12-31'),
        active: false,
      },
    ],
    clubs: [{ club_id: 100, active: true, local_field_id: 10 }],
    club_sections: [
      {
        club_section_id: 200,
        active: true,
        main_club_id: 100,
        clubs: { local_field_id: 10, active: true },
      },
      {
        club_section_id: 201,
        active: true,
        main_club_id: 100,
        clubs: { local_field_id: 10, active: true },
      },
    ],
    club_enrollments: [
      {
        club_enrollment_id: 'e-active',
        club_section_id: 200,
        ecclesiastical_year_id: 1,
        status: 'active',
      },
      {
        club_enrollment_id: 'e-pending',
        club_section_id: 201,
        ecclesiastical_year_id: 1,
        status: 'pending_validation',
      },
    ],
    monthly_reports: [
      {
        monthly_report_id: 'r-nov',
        club_enrollment_id: 'e-active',
        year: 2026,
        month: 11,
        status: 'draft',
      },
      {
        monthly_report_id: 'r-oct',
        club_enrollment_id: 'e-active',
        year: 2026,
        month: 10,
        status: 'submitted',
        delivered_via: 'cut',
      },
      {
        monthly_report_id: 'r-pending-jun',
        club_enrollment_id: 'e-pending',
        year: 2026,
        month: 6,
        status: 'draft',
      },
    ],
    annual_folders: [
      {
        annual_folder_id: 'f-1',
        club_enrollment_id: 'e-active',
        folder_template_id: 'tpl-1',
        status: 'submitted',
        hierarchy_context_id: null,
        total_earned_points: 60,
        total_max_points: 0,
        progress_percentage: 0,
      },
      {
        annual_folder_id: 'f-2',
        club_enrollment_id: 'e-pending',
        status: 'open',
        hierarchy_context_id: null,
      },
    ],
    annual_folder_section_evaluations: [
      { evaluation_id: 'ev-1', annual_folder_id: 'f-1', status: 'SUBMITTED' },
      {
        evaluation_id: 'ev-2',
        annual_folder_id: 'f-1',
        status: 'PREAPPROVED_LF',
        earned_points: 40,
        lf_approved_at: new Date('2026-06-01T00:00:00Z'),
      },
      {
        evaluation_id: 'ev-3',
        annual_folder_id: 'f-1',
        status: 'VALIDATED',
        earned_points: 60,
        lf_approved_at: new Date('2026-06-02T00:00:00Z'),
      },
    ],
    folder_template_sections: [
      { section_id: 'tsec-1', folder_template_id: 'tpl-1', max_points: 100 },
      { section_id: 'tsec-2', folder_template_id: 'tpl-1', max_points: 100 },
    ],
    club_role_assignments: [
      {
        assignment_id: 'cra-pending',
        user_id: 'u1',
        ecclesiastical_year_id: 1,
        status: 'pending',
        active: false,
        club_section_id: 200,
      },
      {
        assignment_id: 'cra-inactive',
        user_id: 'u2',
        ecclesiastical_year_id: 1,
        status: 'inactive',
        active: false,
        club_section_id: 200,
      },
      {
        assignment_id: 'cra-designated',
        user_id: 'u3',
        ecclesiastical_year_id: 1,
        status: 'designated',
        active: false,
        club_section_id: 200,
      },
      {
        assignment_id: 'cra-active',
        user_id: 'u4',
        ecclesiastical_year_id: 1,
        status: 'active',
        active: true,
        club_section_id: 200,
      },
    ],
    role_assignment_requests: [
      { request_id: 'rar-1', status: 'pending', created_at: d('2026-11-01') },
    ],
    club_transfer_requests: [
      { request_id: 'ctr-1', status: 'pending', created_at: d('2026-11-01') },
    ],
    enrollments: [
      {
        enrollment_id: 1,
        ecclesiastical_year_id: 1,
        record_kind: 'OPERATIONAL',
        investiture_status: 'CLUB_APPROVED',
        submitted_for_validation: true,
        locked_for_validation: true,
      },
      {
        enrollment_id: 2,
        ecclesiastical_year_id: 1,
        record_kind: 'OPERATIONAL',
        investiture_status: 'INVESTIDO',
      },
    ],
    class_section_progress: [
      { progress_id: 1, enrollment_id: 1, status: 'SUBMITTED' },
      { progress_id: 2, enrollment_id: 1, status: 'VALIDATED' },
    ],
    institutional_certificate_requests: [
      {
        request_id: 'icr-1',
        ecclesiastical_year_id: 1,
        status: 'PENDING_REVIEW',
        active: true,
        revision: 0,
      },
    ],
    insurance_cycle_configs: [
      {
        insurance_cycle_config_id: 50,
        ecclesiastical_year_id: 1,
        local_field_id: 10,
      },
    ],
    field_payment_orders: [
      {
        field_payment_order_id: 'o-issued',
        purpose: 'INSURANCE',
        insurance_cycle_config_id: 50,
        status: 'ISSUED',
        expires_at: d('2027-02-01'),
        local_field_id: 10,
      },
      {
        field_payment_order_id: 'o-proof',
        purpose: 'INSURANCE',
        insurance_cycle_config_id: 50,
        status: 'PROOF_SUBMITTED',
        expires_at: d('2027-02-01'),
        local_field_id: 10,
      },
      {
        field_payment_order_id: 'o-lapsed',
        purpose: 'INSURANCE',
        insurance_cycle_config_id: 50,
        status: 'ISSUED',
        expires_at: d('2026-06-01'),
        local_field_id: 10,
      },
      {
        field_payment_order_id: 'o-paid',
        purpose: 'INSURANCE',
        insurance_cycle_config_id: 50,
        status: 'APPROVED',
        expires_at: d('2026-06-01'),
        local_field_id: 10,
      },
    ],
    field_payment_order_lines: [
      {
        line_id: 'l-1',
        field_payment_order_id: 'o-issued',
        active_guard: true,
      },
      { line_id: 'l-2', field_payment_order_id: 'o-proof', active_guard: true },
      {
        line_id: 'l-3',
        field_payment_order_id: 'o-lapsed',
        active_guard: true,
      },
      { line_id: 'l-4', field_payment_order_id: 'o-paid', active_guard: true },
    ],
    field_payment_order_proofs: [
      {
        proof_id: 'p-1',
        field_payment_order_id: 'o-proof',
        status: 'SUBMITTED',
      },
    ],
    insurance_purchases: [
      {
        insurance_purchase_id: 'pu-pending',
        insurance_cycle_config_id: 50,
        status: 'PENDING_CONFIRMATION',
      },
      {
        insurance_purchase_id: 'pu-ok',
        insurance_cycle_config_id: 50,
        status: 'CONFIRMED',
      },
    ],
    insurance_coverage_slots: [
      { insurance_coverage_slot_id: 's-1', insurance_purchase_id: 'pu-ok' },
    ],
    insurance_assignments: [
      {
        insurance_assignment_id: 'a-pending',
        insurance_coverage_slot_id: 's-1',
        status: 'PENDING_CONFIRMATION',
        valid_until: d('2026-12-31'),
      },
      {
        insurance_assignment_id: 'a-active',
        insurance_coverage_slot_id: 's-1',
        status: 'ACTIVE',
        valid_until: d('2026-12-31'),
      },
    ],
    insurance_reassignment_requests: [
      {
        request_id: 'rr-1',
        insurance_assignment_id: 'a-active',
        status: 'PENDING',
      },
    ],
    director_succession_plans: [
      {
        succession_id: 'sp-1',
        target_ecclesiastical_year_id: 1,
        status: 'blocked',
        club_section_id: 200,
        scheduled_local_field_id: 10,
        version: 1,
        block_code: null,
      },
      {
        succession_id: 'sp-2',
        target_ecclesiastical_year_id: 2,
        status: 'scheduled',
        club_section_id: 201,
        scheduled_local_field_id: 10,
        version: 1,
        block_code: null,
      },
    ],
    investiture_authorization_people: [
      {
        person_id: 'ip-1',
        status: 'PENDING',
        request: { ecclesiastical_year_id: 1, club_section_id: 200 },
      },
    ],
  };
}

function build(prisma: FakePrisma) {
  const monthlyReports = {
    getOrCreateDraft: jest.fn(
      async (enrollmentId: string, month: number, year: number) => {
        const found = await prisma.monthly_reports.findFirst({
          where: { club_enrollment_id: enrollmentId, month, year },
        });
        if (found) return found;
        return prisma.monthly_reports.create({
          data: {
            club_enrollment_id: enrollmentId,
            month,
            year,
            status: 'draft',
          },
        });
      },
    ),
    generate: jest.fn(async (reportId: string) => {
      const report = await prisma.monthly_reports.findUnique({
        where: { monthly_report_id: reportId },
      });
      if (report.status !== 'draft')
        throw new Error('MONTHLY_REPORT_NOT_DRAFT');
      await prisma.monthly_reports.update({
        where: { monthly_report_id: reportId },
        data: { status: 'generated' },
      });
    }),
    deliverAutomatically: jest.fn(async (reportId: string, via: string) => {
      const { count } = await prisma.monthly_reports.updateMany({
        where: { monthly_report_id: reportId, status: 'generated' },
        data: { status: 'submitted', delivered_via: via },
      });
      return count === 1;
    }),
    sendClosingDeliveredNotice: jest.fn(async () => ({ itemsProcessed: 1 })),
  };
  // The real section selection over the fake tables; monthly reports carry
  // their enrollment's section, as the Prisma relation filter expects.
  const momPrisma = {
    club_sections: prisma.club_sections,
    member_of_month_evaluations: prisma.member_of_month_evaluations,
    ecclesiastical_years: prisma.ecclesiastical_years,
    club_enrollments: prisma.club_enrollments,
    monthly_reports: {
      findMany: async ({ where }: { where: Record<string, unknown> }) => {
        const sectionOf = new Map(
          rows(prisma, 'club_enrollments').map((row) => [
            row.club_enrollment_id,
            row.club_section_id,
          ]),
        );
        return rows(prisma, 'monthly_reports')
          .map((row) => ({
            ...row,
            club_enrollment: {
              club_section_id: sectionOf.get(row.club_enrollment_id),
            },
          }))
          .filter((row) => matches(row, where));
      },
    },
  };
  const memberOfMonth = {
    findSectionsToEvaluate: jest.fn((year: number, month: number) =>
      MemberOfMonthService.prototype.findSectionsToEvaluate.call(
        { prisma: momPrisma },
        year,
        month,
      ),
    ),
    runEvaluation: jest.fn(
      async (sectionId: number, month: number, year: number) => {
        await prisma.member_of_month_evaluations.create({
          data: { club_section_id: sectionId, month, year, source: 'year_end' },
        });
        return { winners: [] };
      },
    ),
  };
  const ok = { success: 1, skipped: 0, errors: 0, failures: [] };
  const annualReports = {
    freezeYearReports: jest.fn(async () => ok),
    freezeSectionYear: jest.fn(async () => true),
  };
  const quarterlyReports = {
    freezeYearQuarters: jest.fn(async () => ok),
    freezeSectionQuarter: jest.fn(async () => true),
  };
  const financePeriod = {
    closeMonthForClub: jest.fn(
      async (clubId: number, year: number, month: number) => {
        try {
          return await prisma.financePeriodClosing.create({
            data: { club_id: clubId, year, month },
          });
        } catch {
          return null;
        }
      },
    ),
  };
  const notifications = {
    sendToGlobalRole: jest.fn(async () => undefined),
    sendToSectionRole: jest.fn(async () => undefined),
  };
  const i18n = { translate: jest.fn((key: string) => key) };
  const catalogCache = {
    invalidateMany: jest.fn(async () => undefined),
    bumpEpoch: jest.fn(async () => undefined),
  };
  const authorizationContext = {
    invalidateUserAuthorizationCache: jest.fn(async () => undefined),
  };
  const years = { invalidateCurrentYearCache: jest.fn() };

  const service = new YearEndClosureService(
    prisma as never,
    years as never,
    monthlyReports as never,
    memberOfMonth as never,
    annualReports as never,
    quarterlyReports as never,
    financePeriod as never,
    notifications as never,
    i18n as never,
    catalogCache as never,
    authorizationContext as never,
  );
  service.retryDelayMs = 0;
  jest.spyOn((service as any).logger, 'warn').mockImplementation();
  jest.spyOn((service as any).logger, 'error').mockImplementation();
  jest.spyOn((service as any).logger, 'log').mockImplementation();
  return {
    service,
    monthlyReports,
    memberOfMonth,
    annualReports,
    quarterlyReports,
    financePeriod,
    notifications,
    authorizationContext,
    years,
  };
}

const rows = (prisma: FakePrisma, model: string) => prisma.model(model).all();
const byId = (prisma: FakePrisma, model: string, key: string, id: unknown) =>
  rows(prisma, model).find((row) => row[key] === id)!;

describe('YearEndClosureService', () => {
  it('closes a January-December year in order and leaves nothing of group B open', async () => {
    const prisma = createFakePrisma(seed());
    const ctx = build(prisma);

    const summary = await ctx.service.runDueClosings(CLOSING_RUN);

    expect(summary).toEqual({ closed: 1, failed: 0, leftoversRetried: 0 });
    const closure = byId(prisma, 'year_end_closures', 'year_id', 1);
    expect(closure.status).toBe('completed');
    expect(closure.actor_kind).toBe('system');
    expect(
      readSteps(closure.steps).map((step) => [step.key, step.status]),
    ).toEqual(YEAR_END_STEP_KEYS.map((key) => [key, 'done']));
    expect(closure.next_year_id).toBe(2);
    expect(closure.totals).toEqual({
      enrollments: 2,
      folders: 2,
      reports_delivered: 2,
      undelivered: 12,
    });

    // 1. Member of the month of December: only the section that operates it
    // (the pending one has no December report).
    expect(ctx.memberOfMonth.runEvaluation.mock.calls).toEqual([
      [200, 12, 2026, { source: 'year_end' }],
    ]);
    // 2. Monthly: December created and delivered, November delivered;
    // every month of the pending enrollment closed undelivered.
    const active = rows(prisma, 'monthly_reports').filter(
      (row) => row.club_enrollment_id === 'e-active',
    );
    expect(
      active
        .map((row) => [row.month, row.status, row.delivered_via])
        .sort((a, b) => (a[0] as number) - (b[0] as number)),
    ).toEqual([
      [10, 'submitted', 'cut'],
      [11, 'submitted', 'year_end'],
      [12, 'submitted', 'year_end'],
    ]);
    const pending = rows(prisma, 'monthly_reports').filter(
      (row) => row.club_enrollment_id === 'e-pending',
    );
    expect(pending).toHaveLength(12);
    expect(new Set(pending.map((row) => row.status))).toEqual(
      new Set(['closed_undelivered']),
    );
    // 3 and 4.
    expect(ctx.annualReports.freezeYearReports).toHaveBeenCalledTimes(1);
    expect(ctx.quarterlyReports.freezeYearQuarters).toHaveBeenCalledTimes(1);
    expect(rows(prisma, 'financePeriodClosing')).toEqual([
      expect.objectContaining({ club_id: 100, year: 2026, month: 12 }),
    ]);

    // 5. Nothing of the year stays open.
    expect(rows(prisma, 'club_enrollments').map((row) => row.status)).toEqual([
      'closed',
      'closed',
    ]);
    expect(rows(prisma, 'annual_folders').map((row) => row.status)).toEqual([
      'closed',
      'closed',
    ]);
    expect(
      rows(prisma, 'annual_folder_section_evaluations').map(
        (row) => row.status,
      ),
    ).toEqual(['CLOSED_YEAR', 'CLOSED_YEAR', 'VALIDATED']);
    // The section the field validated (PREAPPROVED_LF) keeps its 40 points
    // when the year end closes it: the folder total is recalculated with the
    // V1 rule (VALIDATED + PREAPPROVED_LF + CLOSED_YEAR with lf_approved_at).
    expect(
      byId(prisma, 'annual_folders', 'annual_folder_id', 'f-1'),
    ).toMatchObject({
      total_earned_points: 100,
      total_max_points: 200,
      progress_percentage: 50,
    });
    const cra = (id: string) =>
      byId(prisma, 'club_role_assignments', 'assignment_id', id);
    expect(cra('cra-pending').status).toBe('expired');
    expect(cra('cra-inactive')).toMatchObject({
      status: 'ended',
      rejection_reason: YEAR_END_REASONS.notEnrolled,
    });
    expect(cra('cra-designated')).toMatchObject({
      status: 'cancelled',
      rejection_reason: YEAR_END_REASONS.designated,
    });
    expect(cra('cra-active').status).toBe('active');
    expect(rows(prisma, 'role_assignment_requests')[0].status).toBe('rejected');
    expect(rows(prisma, 'club_transfer_requests')[0].status).toBe('rejected');
    expect(byId(prisma, 'enrollments', 'enrollment_id', 1)).toMatchObject({
      investiture_status: 'IN_PROGRESS',
      submitted_for_validation: false,
      locked_for_validation: false,
      rejection_reason: YEAR_END_REASONS.classValidation,
    });
    expect(
      byId(prisma, 'enrollments', 'enrollment_id', 2).investiture_status,
    ).toBe('INVESTIDO');
    expect(
      rows(prisma, 'class_section_progress').map((row) => row.status),
    ).toEqual(['PENDING', 'VALIDATED']);
    expect(rows(prisma, 'institutional_certificate_requests')[0]).toMatchObject(
      {
        status: 'REJECTED',
        revision: 1,
      },
    );
    expect(
      rows(prisma, 'institutional_certificate_request_events'),
    ).toHaveLength(1);
    const order = (id: string) =>
      byId(prisma, 'field_payment_orders', 'field_payment_order_id', id);
    expect(order('o-issued')).toMatchObject({
      status: 'CANCELLED',
      cancel_reason: 'year_end',
    });
    expect(order('o-proof')).toMatchObject({
      status: 'CANCELLED',
      cancel_reason: 'year_end_unreviewed_proof',
    });
    expect(order('o-lapsed').status).toBe('EXPIRED');
    expect(order('o-paid').status).toBe('APPROVED');
    expect(rows(prisma, 'field_payment_order_proofs')[0].status).toBe(
      'SUBMITTED',
    );
    expect(
      rows(prisma, 'field_payment_order_lines').map((row) => row.active_guard),
    ).toEqual([false, false, false, true]);
    expect(
      rows(prisma, 'insurance_purchases').map((row) => row.status),
    ).toEqual(['REJECTED', 'CONFIRMED']);
    expect(
      rows(prisma, 'insurance_assignments').map((row) => row.status),
    ).toEqual(['REJECTED', 'EXPIRED']);
    expect(rows(prisma, 'insurance_reassignment_requests')[0].status).toBe(
      'REJECTED',
    );
    expect(
      rows(prisma, 'director_succession_plans').map((row) => row.status),
    ).toEqual(['cancelled', 'scheduled']);
    expect(
      rows(prisma, 'ecclesiastical_years').map((row) => row.active),
    ).toEqual([false, true]);
    expect(ctx.years.invalidateCurrentYearCache).toHaveBeenCalled();
    expect(
      ctx.authorizationContext.invalidateUserAuthorizationCache,
    ).toHaveBeenCalledWith('u3');

    // 6. Notices.
    expect(ctx.monthlyReports.sendClosingDeliveredNotice).toHaveBeenCalledWith(
      1,
    );
    expect(ctx.notifications.sendToGlobalRole).toHaveBeenCalledWith(
      ['director-lf', 'assistant-lf'],
      'notifications.notifications.year_end.insurance_proofs_cancelled_title',
      expect.any(String),
      expect.any(Object),
      10,
      'admin:year_end_insurance_proofs_cancelled',
    );
    expect(ctx.notifications.sendToSectionRole).toHaveBeenCalledWith(
      200,
      expect.any(Array),
      'notifications.notifications.year_end.succession_cancelled_title',
      expect.any(String),
      expect.objectContaining({ successionId: 'sp-1' }),
      'admin:year_end_succession_cancelled',
    );
  });

  it('does not close a year before 00:00 of the day after its end', async () => {
    const prisma = createFakePrisma(seed());
    const ctx = build(prisma);

    const summary = await ctx.service.runDueClosings(
      new Date('2027-01-01T05:59:00.000Z'),
    );

    expect(summary.closed).toBe(0);
    expect(rows(prisma, 'year_end_closures')).toHaveLength(0);
    expect(ctx.memberOfMonth.runEvaluation).not.toHaveBeenCalled();
  });

  it('is idempotent: a second run duplicates nothing', async () => {
    const prisma = createFakePrisma(seed());
    const ctx = build(prisma);
    await ctx.service.runDueClosings(CLOSING_RUN);
    const reports = rows(prisma, 'monthly_reports').length;
    const audit = rows(prisma, 'audit_logs').length;
    const sent = ctx.notifications.sendToGlobalRole.mock.calls.length;

    const again = await ctx.service.runDueClosings(
      new Date('2027-01-02T06:00:00.000Z'),
    );
    const forced = await ctx.service.closeYear(
      { year_id: 1, start_date: d('2026-01-01'), end_date: d('2026-12-31') },
      new Date('2027-01-02T06:00:00.000Z'),
    );

    expect(again).toEqual({ closed: 0, failed: 0, leftoversRetried: 0 });
    expect(forced).toBe('completed');
    expect(ctx.memberOfMonth.runEvaluation).toHaveBeenCalledTimes(1);
    expect(ctx.monthlyReports.getOrCreateDraft).toHaveBeenCalledTimes(1);
    expect(ctx.financePeriod.closeMonthForClub).toHaveBeenCalledTimes(1);
    expect(rows(prisma, 'monthly_reports')).toHaveLength(reports);
    expect(rows(prisma, 'audit_logs')).toHaveLength(audit);
    expect(ctx.notifications.sendToGlobalRole).toHaveBeenCalledTimes(sent);
    expect(ctx.monthlyReports.sendClosingDeliveredNotice).toHaveBeenCalledTimes(
      1,
    );
  });

  it('the closing transaction run twice changes nothing the second time', async () => {
    const prisma = createFakePrisma(seed());
    const year = {
      year_id: 1,
      start_date: d('2026-01-01'),
      end_date: d('2026-12-31'),
    };
    const ctx = { now: CLOSING_RUN, folderContexts: new Map() };

    await prisma.$transaction((tx: never) => commitYearClosing(tx, year, ctx));
    const second = await prisma.$transaction((tx: never) =>
      commitYearClosing(tx, year, ctx),
    );

    expect(Object.values(second.counts).every((count) => count === 0)).toBe(
      true,
    );
    expect(second.nextYearId).toBe(2);
    expect(second.cancelledSuccessions).toEqual([]);
    expect(second.cancelledProofsByLocalField).toEqual({});
  });

  it('retries an item that fails once inside the same run', async () => {
    const prisma = createFakePrisma(seed());
    const ctx = build(prisma);
    ctx.memberOfMonth.runEvaluation.mockRejectedValueOnce(new Error('timeout'));

    await ctx.service.runDueClosings(CLOSING_RUN);

    const step = readSteps(
      byId(prisma, 'year_end_closures', 'year_id', 1).steps,
    ).find((candidate) => candidate.key === 'member_of_month')!;
    expect(step).toMatchObject({ status: 'done', attempts: 2, failures: [] });
    expect(step.counts).toEqual({ evaluated: 1, with_winners: 0 });
    expect(rows(prisma, 'member_of_month_evaluations')).toHaveLength(1);
  });

  it('step 1 evaluates only the sections that operate the closing month', async () => {
    const data = seed();
    // 202: no enrollment of the year. 201 (pending) gets a December report.
    data.club_sections.push({
      club_section_id: 202,
      active: true,
      main_club_id: 100,
      clubs: { local_field_id: 10, active: true },
    });
    data.monthly_reports.push({
      monthly_report_id: 'r-pending-dec',
      club_enrollment_id: 'e-pending',
      year: 2026,
      month: 12,
      status: 'draft',
    });
    const prisma = createFakePrisma(data);
    const ctx = build(prisma);

    await ctx.service.runDueClosings(CLOSING_RUN);

    expect(
      ctx.memberOfMonth.runEvaluation.mock.calls.map((call) => call[0]),
    ).toEqual([200, 201]);
    expect(
      rows(prisma, 'member_of_month_evaluations')
        .map((row) => row.club_section_id)
        .sort(),
    ).toEqual([200, 201]);
  });

  it('a failed step stops the closing, and the next run resumes it without repeating the finished steps', async () => {
    const prisma = createFakePrisma(seed());
    const ctx = build(prisma);
    const clubs = prisma.model('clubs');
    clubs.findMany
      .mockRejectedValueOnce(new Error('db down'))
      .mockRejectedValueOnce(new Error('db down'))
      .mockRejectedValueOnce(new Error('db down'));

    const first = await ctx.service.runDueClosings(CLOSING_RUN);

    expect(first).toEqual({ closed: 0, failed: 1, leftoversRetried: 0 });
    let closure = byId(prisma, 'year_end_closures', 'year_id', 1);
    expect(closure.status).toBe('failed');
    expect(
      readSteps(closure.steps).map((step) => [step.key, step.status]),
    ).toEqual([
      ['member_of_month', 'done'],
      ['monthly_reports', 'done'],
      ['periodic_reports', 'done'],
      ['finance_period', 'failed'],
      ['commit', 'pending'],
      ['notices', 'pending'],
    ]);
    expect(rows(prisma, 'club_enrollments')[0].status).toBe('active');
    expect(rows(prisma, 'ecclesiastical_years')[0].active).toBe(true);

    const second = await ctx.service.runDueClosings(
      new Date('2027-01-02T06:00:00.000Z'),
    );

    expect(second.closed).toBe(1);
    closure = byId(prisma, 'year_end_closures', 'year_id', 1);
    expect(closure.status).toBe('completed');
    const finance = readSteps(closure.steps).find(
      (step) => step.key === 'finance_period',
    )!;
    expect(finance).toMatchObject({ status: 'done', attempts: 4 });
    expect(ctx.memberOfMonth.runEvaluation).toHaveBeenCalledTimes(1);
    expect(ctx.monthlyReports.getOrCreateDraft).toHaveBeenCalledTimes(1);
    expect(ctx.annualReports.freezeYearReports).toHaveBeenCalledTimes(1);
  });

  it('a closing transaction that fails rolls back and is retried', async () => {
    const prisma = createFakePrisma(seed());
    const ctx = build(prisma);
    prisma
      .model('director_succession_plans')
      .findMany.mockRejectedValueOnce(new Error('deadlock'));

    await ctx.service.runDueClosings(CLOSING_RUN);

    const commit = readSteps(
      byId(prisma, 'year_end_closures', 'year_id', 1).steps,
    ).find((step) => step.key === 'commit')!;
    expect(commit).toMatchObject({ status: 'done', attempts: 2 });
    expect(commit.counts.enrollments).toBe(2);
    expect(
      rows(prisma, 'audit_logs').filter(
        (row) => row.action === 'YEAR_END_CLOSED',
      ),
    ).toHaveLength(1);
  });

  it('keeps the year memory when the closing transaction never commits', async () => {
    const prisma = createFakePrisma(seed());
    const ctx = build(prisma);
    prisma
      .model('director_succession_plans')
      .findMany.mockRejectedValue(new Error('deadlock'));

    await ctx.service.runDueClosings(CLOSING_RUN);

    expect(ctx.years.invalidateCurrentYearCache).not.toHaveBeenCalled();
  });

  it('keeps a report that will not generate as a failure and retries it by ref on later days', async () => {
    const prisma = createFakePrisma(seed());
    const ctx = build(prisma);
    ctx.monthlyReports.generate.mockImplementation(async (reportId: string) => {
      const report = await prisma.monthly_reports.findUnique({
        where: { monthly_report_id: reportId },
      });
      if (report.month === 12) throw new Error('R2_UPLOAD_FAILED');
      await prisma.monthly_reports.update({
        where: { monthly_report_id: reportId },
        data: { status: 'generated' },
      });
    });

    await ctx.service.runDueClosings(CLOSING_RUN);

    let monthly = readSteps(
      byId(prisma, 'year_end_closures', 'year_id', 1).steps,
    ).find((step) => step.key === 'monthly_reports')!;
    expect(byId(prisma, 'year_end_closures', 'year_id', 1).status).toBe(
      'completed',
    );
    expect(monthly.status).toBe('done');
    expect(monthly.failures).toEqual([
      { ref: 'e-active:2026:12', reason: 'R2_UPLOAD_FAILED' },
    ]);

    ctx.monthlyReports.generate.mockImplementation(async (reportId: string) => {
      await prisma.monthly_reports.update({
        where: { monthly_report_id: reportId },
        data: { status: 'generated' },
      });
    });
    const next = await ctx.service.runDueClosings(
      new Date('2027-01-02T06:00:00.000Z'),
    );

    expect(next.leftoversRetried).toBe(1);
    monthly = readSteps(
      byId(prisma, 'year_end_closures', 'year_id', 1).steps,
    ).find((step) => step.key === 'monthly_reports')!;
    expect(monthly.failures).toEqual([]);
    expect(
      rows(prisma, 'monthly_reports').find(
        (row) => row.club_enrollment_id === 'e-active' && row.month === 12,
      ),
    ).toMatchObject({ status: 'submitted', delivered_via: 'year_end' });
  });

  it('closes an October-September year at 00:00 of October 1st', async () => {
    const prisma = createFakePrisma(
      seed({
        years: [
          {
            year_id: 1,
            start_date: d('2025-10-01'),
            end_date: d('2026-09-30'),
            active: true,
          },
          {
            year_id: 2,
            start_date: d('2026-10-01'),
            end_date: d('2027-09-30'),
            active: false,
          },
        ],
      }),
    );
    const ctx = build(prisma);

    expect(
      (await ctx.service.runDueClosings(new Date('2026-10-01T05:59:00.000Z')))
        .closed,
    ).toBe(0);
    const summary = await ctx.service.runDueClosings(
      new Date('2026-10-01T06:00:00.000Z'),
    );

    expect(summary.closed).toBe(1);
    expect(ctx.memberOfMonth.runEvaluation).toHaveBeenCalledWith(200, 9, 2026, {
      source: 'year_end',
    });
    expect(ctx.monthlyReports.getOrCreateDraft).toHaveBeenCalledWith(
      'e-active',
      9,
      2026,
    );
    expect(ctx.financePeriod.closeMonthForClub).toHaveBeenCalledWith(
      100,
      2026,
      9,
    );
    const pendingMonths = rows(prisma, 'monthly_reports')
      .filter((row) => row.club_enrollment_id === 'e-pending')
      .map((row) => `${row.year}-${row.month}`);
    expect(pendingMonths).toHaveLength(12);
    expect(pendingMonths).toEqual(
      expect.arrayContaining(['2025-10', '2025-12', '2026-1', '2026-9']),
    );
    expect(pendingMonths).not.toContain('2026-10');
    expect(
      rows(prisma, 'ecclesiastical_years').map((row) => row.active),
    ).toEqual([false, true]);
  });

  it('closes even when the next year does not exist; activation waits', async () => {
    const prisma = createFakePrisma(
      seed({
        years: [
          {
            year_id: 1,
            start_date: d('2026-01-01'),
            end_date: d('2026-12-31'),
            active: true,
          },
        ],
      }),
    );
    const ctx = build(prisma);

    await ctx.service.runDueClosings(CLOSING_RUN);

    const closure = byId(prisma, 'year_end_closures', 'year_id', 1);
    expect(closure.status).toBe('completed');
    expect(closure.next_year_id).toBeNull();
    expect(closure.next_year_activated_at).toBeNull();
    expect(
      rows(prisma, 'ecclesiastical_years').every((row) => !row.active),
    ).toBe(true);
  });
});

describe('YearEndClosureService advance notices', () => {
  it('tells the local field 30 and 7 days before, once per window', async () => {
    const prisma = createFakePrisma(seed());
    const ctx = build(prisma);

    expect(
      await ctx.service.sendAdvanceNotices(
        new Date('2026-11-30T12:00:00.000Z'),
      ),
    ).toBe(0);
    expect(
      await ctx.service.sendAdvanceNotices(
        new Date('2026-12-01T12:00:00.000Z'),
      ),
    ).toBe(1);
    expect(
      await ctx.service.sendAdvanceNotices(
        new Date('2026-12-10T12:00:00.000Z'),
      ),
    ).toBe(0);
    expect(
      await ctx.service.sendAdvanceNotices(
        new Date('2026-12-24T12:00:00.000Z'),
      ),
    ).toBe(1);
    expect(
      await ctx.service.sendAdvanceNotices(
        new Date('2026-12-30T12:00:00.000Z'),
      ),
    ).toBe(0);

    const calls = ctx.notifications.sendToGlobalRole.mock.calls;
    expect(calls).toHaveLength(2);
    expect(calls[0]).toEqual([
      ['director-lf', 'assistant-lf'],
      'notifications.notifications.year_end.advance_title',
      'notifications.notifications.year_end.advance_body',
      expect.objectContaining({ window: 'd30' }),
      10,
      'admin:year_end_advance_notice',
    ]);
    expect(calls[1][3]).toEqual(expect.objectContaining({ window: 'd7' }));
    expect(ctx.service['i18n'].translate).toHaveBeenCalledWith(
      'notifications.notifications.year_end.item_folders_one',
      { lang: 'es', args: { count: 1 } },
    );
    expect(ctx.service['i18n'].translate).toHaveBeenCalledWith(
      'notifications.notifications.year_end.item_insurance_proofs_one',
      { lang: 'es', args: { count: 1 } },
    );
  });

  it('tells the super admin once when the year starting at E + 1 does not exist', async () => {
    const prisma = createFakePrisma(
      seed({
        years: [
          {
            year_id: 1,
            start_date: d('2026-01-01'),
            end_date: d('2026-12-31'),
            active: true,
          },
        ],
      }),
    );
    const ctx = build(prisma);

    await ctx.service.sendAdvanceNotices(new Date('2026-12-01T12:00:00.000Z'));
    await ctx.service.sendAdvanceNotices(new Date('2026-12-24T12:00:00.000Z'));

    const superAdmin = ctx.notifications.sendToGlobalRole.mock.calls.filter(
      (call: unknown[]) => (call[0] as string[]).includes('super-admin'),
    );
    expect(superAdmin).toHaveLength(1);
    expect(superAdmin[0][5]).toBe('admin:year_end_missing_next_year');
  });
});

describe('year-end closing and year cut order', () => {
  const lock = () => ({
    tryAcquire: jest.fn(async () => true),
    release: jest.fn(async () => undefined),
  });
  const cronLogger = () => ({
    track: jest.fn(async (_name: string, fn: () => Promise<unknown>) => fn()),
    trackSkipped: jest.fn(async () => undefined),
  });

  it('the closing cron runs the year cut right after a year closes', async () => {
    const prisma = createFakePrisma(seed());
    const ctx = build(prisma);
    const statusAtCut: string[] = [];
    const yearCut = {
      applyCut: jest.fn(async () => {
        statusAtCut.push(
          byId(prisma, 'year_end_closures', 'year_id', 1).status,
        );
      }),
    };
    const cron = new YearEndCronService(
      ctx.service,
      yearCut as never,
      lock() as never,
      cronLogger() as never,
    );

    await cron.handleYearEnd(CLOSING_RUN);

    expect(yearCut.applyCut).toHaveBeenCalledWith(CLOSING_RUN);
    expect(statusAtCut).toEqual(['completed']);
  });

  it('the year cut waits while a year that ended has no completed closing', async () => {
    const prisma = createFakePrisma(seed());
    const ctx = build(prisma);
    const yearCut = {
      applyCut: jest.fn(async () => ({
        ended: 0,
        activated: 0,
        returnedNotEnrolled: 0,
        typeGraduatesEnrolled: 0,
        investiturePendingClosed: 0,
        usersInvalidated: 0,
      })),
    };
    const logger = cronLogger();
    const cutCron = new YearCutCronService(
      yearCut as never,
      lock() as never,
      logger as never,
      prisma as never,
    );
    const cutRun = new Date('2027-01-01T06:05:00.000Z');

    await cutCron.handleYearCut(cutRun);
    expect(yearCut.applyCut).not.toHaveBeenCalled();
    expect(logger.trackSkipped).toHaveBeenCalledWith(
      'ecclesiastical-year-cut',
      'year_end_closing_pending',
    );

    await ctx.service.runDueClosings(CLOSING_RUN);
    await cutCron.handleYearCut(cutRun);
    expect(yearCut.applyCut).toHaveBeenCalledWith(cutRun);
  });
});
