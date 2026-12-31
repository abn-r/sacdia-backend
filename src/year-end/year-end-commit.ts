import type { Prisma } from '@prisma/client';
import { lockInvestitureAuthorizationYear } from '../investiture-requests/investiture-request-lock';
import { closePendingInvestitureAuthorizations } from '../investiture-requests/investiture-year-close';
import { recalcAnnualFolderTotals } from '../annual-folders/folder-totals';
import { dueOrdersWhere } from '../field-payment-orders/state-machine';
import {
  CLASS_VALIDATION_CHAIN_STATUSES,
  OPEN_FOLDER_SECTION_STATUSES,
  UNEVALUATED_FOLDER_STATUSES,
  YEAR_END_ORDER_CANCEL_REASON,
  YEAR_END_ORDER_UNREVIEWED_PROOF_REASON,
  YEAR_END_REASONS,
  YEAR_END_SUCCESSION_BLOCK_CODE,
} from './year-end-closure.types';
import {
  dayAfterYear,
  yearClosesAt,
  type YearBounds,
} from './year-end-schedule';

type Tx = Prisma.TransactionClient;

export interface YearEndCommitContext {
  now: Date;
  /** Hierarchy snapshot per annual folder, taken before the transaction. */
  folderContexts: Map<string, string | null>;
}

export interface CancelledSuccession {
  succession_id: string;
  club_section_id: number;
  local_field_id: number;
}

export interface YearEndCommitResult {
  counts: Record<string, number>;
  /** Users whose club assignments changed: their authorization cache is stale. */
  affectedUserIds: string[];
  nextYearId: number | null;
  /** Unreviewed insurance proofs cancelled, per local field (D3 notice). */
  cancelledProofsByLocalField: Record<string, number>;
  cancelledSuccessions: CancelledSuccession[];
}

/**
 * The closing transaction (contract §3.5 plus every item of group B that has
 * a year): after it nothing of the year stays open. Runs as a whole or not
 * at all, so a retry repeats it from the start.
 */
export async function commitYearClosing(
  tx: Tx,
  year: YearBounds,
  ctx: YearEndCommitContext,
): Promise<YearEndCommitResult> {
  const yearId = year.year_id;
  const now = ctx.now;
  const closesAt = yearClosesAt(year);
  const counts: Record<string, number> = {};
  const affectedUsers = new Set<string>();

  // A3: pending investiture authorizations -> CLOSED_YEAR.
  await lockInvestitureAuthorizationYear(tx, yearId);
  counts.investitures = await closePendingInvestitureAuthorizations(
    tx,
    { ecclesiastical_year_id: yearId },
    [yearId],
  );

  // A2 + B1 + D1: annual folders and their open section evaluations.
  const enrollments = await tx.club_enrollments.findMany({
    where: { ecclesiastical_year_id: yearId },
    select: { club_enrollment_id: true, status: true },
  });
  const enrollmentIds = enrollments.map((row) => row.club_enrollment_id);
  const folders =
    enrollmentIds.length > 0
      ? await tx.annual_folders.findMany({
          where: { club_enrollment_id: { in: enrollmentIds } },
          select: { annual_folder_id: true, status: true },
        })
      : [];
  const openFolders = folders.filter((folder) => folder.status !== 'closed');
  counts.folders = 0;
  counts.folders_unevaluated = openFolders.filter((folder) =>
    UNEVALUATED_FOLDER_STATUSES.includes(folder.status),
  ).length;
  for (const folder of openFolders) {
    const closed = await tx.annual_folders.updateMany({
      where: {
        annual_folder_id: folder.annual_folder_id,
        status: { not: 'closed' },
      },
      data: { status: 'closed', closed_at: now },
    });
    counts.folders += closed.count;
    const contextId = ctx.folderContexts.get(folder.annual_folder_id);
    if (contextId) {
      await tx.annual_folders.updateMany({
        where: {
          annual_folder_id: folder.annual_folder_id,
          hierarchy_context_id: null,
        },
        data: { hierarchy_context_id: contextId },
      });
    }
  }
  // Folders with a section the field validated and the union has not
  // confirmed: the year end moves it to CLOSED_YEAR and it keeps its points
  // (D4), so their stored totals are recalculated with the same rule.
  const foldersWithFieldValidated =
    folders.length > 0
      ? await tx.annual_folder_section_evaluations.findMany({
          where: {
            annual_folder_id: {
              in: folders.map((folder) => folder.annual_folder_id),
            },
            status: 'PREAPPROVED_LF',
          },
          select: { annual_folder_id: true },
          distinct: ['annual_folder_id'],
        })
      : [];
  counts.folder_sections =
    folders.length > 0
      ? (
          await tx.annual_folder_section_evaluations.updateMany({
            where: {
              annual_folder_id: {
                in: folders.map((folder) => folder.annual_folder_id),
              },
              status: { in: [...OPEN_FOLDER_SECTION_STATUSES] },
            },
            data: { status: 'CLOSED_YEAR' },
          })
        ).count
      : 0;
  for (const { annual_folder_id } of foldersWithFieldValidated) {
    await recalcAnnualFolderTotals(tx, annual_folder_id);
  }

  // A1: every enrollment of the year.
  counts.enrollments = (
    await tx.club_enrollments.updateMany({
      where: { ecclesiastical_year_id: yearId, status: { not: 'closed' } },
      data: { status: 'closed', closed_at: now },
    })
  ).count;

  // B6: membership requests of the year.
  const pending = await tx.club_role_assignments.findMany({
    where: { ecclesiastical_year_id: yearId, status: 'pending' },
    select: { assignment_id: true, user_id: true },
  });
  counts.membership_requests = (
    await tx.club_role_assignments.updateMany({
      where: {
        assignment_id: { in: pending.map((row) => row.assignment_id) },
        status: 'pending',
      },
      data: {
        status: 'expired',
        rejection_reason: YEAR_END_REASONS.membershipRequest,
        modified_at: now,
      },
    })
  ).count;
  pending.forEach((row) => affectedUsers.add(row.user_id));

  // B7: people not enrolled in the year, and directors designated but never
  // activated (D5). Active cargos are ended by the year cut.
  const notEnrolled = await tx.club_role_assignments.findMany({
    where: { ecclesiastical_year_id: yearId, status: 'inactive' },
    select: { assignment_id: true, user_id: true },
  });
  counts.not_enrolled = (
    await tx.club_role_assignments.updateMany({
      where: {
        assignment_id: { in: notEnrolled.map((row) => row.assignment_id) },
        status: 'inactive',
      },
      data: {
        status: 'ended',
        active: false,
        end_date: year.end_date,
        rejection_reason: YEAR_END_REASONS.notEnrolled,
        modified_at: now,
      },
    })
  ).count;
  notEnrolled.forEach((row) => affectedUsers.add(row.user_id));

  const designated = await tx.club_role_assignments.findMany({
    where: { ecclesiastical_year_id: yearId, status: 'designated' },
    select: { assignment_id: true, user_id: true },
  });
  counts.designated = (
    await tx.club_role_assignments.updateMany({
      where: {
        assignment_id: { in: designated.map((row) => row.assignment_id) },
        status: 'designated',
      },
      data: {
        status: 'cancelled',
        active: false,
        rejection_reason: YEAR_END_REASONS.designated,
        modified_at: now,
      },
    })
  ).count;
  designated.forEach((row) => affectedUsers.add(row.user_id));

  // B8 + B9: role and transfer requests carry no year; the ones sent before
  // the year closed belong to it.
  counts.role_requests = (
    await tx.role_assignment_requests.updateMany({
      where: { status: 'pending', created_at: { lt: closesAt } },
      data: {
        status: 'rejected',
        comment: YEAR_END_REASONS.request,
        reviewed_at: now,
      },
    })
  ).count;
  counts.transfer_requests = (
    await tx.club_transfer_requests.updateMany({
      where: { status: 'pending', created_at: { lt: closesAt } },
      data: {
        status: 'rejected',
        review_comment: YEAR_END_REASONS.request,
        reviewed_at: now,
      },
    })
  ).count;

  // B10 + D2: class validations in review go back to "In progress"; the
  // progress is kept (the class belongs to the person and moves on).
  const classEnrollments = await tx.enrollments.findMany({
    where: { ecclesiastical_year_id: yearId, record_kind: 'OPERATIONAL' },
    select: { enrollment_id: true },
  });
  counts.class_validations = (
    await tx.enrollments.updateMany({
      where: {
        ecclesiastical_year_id: yearId,
        record_kind: 'OPERATIONAL',
        investiture_status: { in: [...CLASS_VALIDATION_CHAIN_STATUSES] },
      },
      data: {
        investiture_status: 'IN_PROGRESS',
        submitted_for_validation: false,
        locked_for_validation: false,
        rejection_reason: YEAR_END_REASONS.classValidation,
        modified_at: now,
      },
    })
  ).count;
  counts.class_sections =
    classEnrollments.length > 0
      ? (
          await tx.class_section_progress.updateMany({
            where: {
              enrollment_id: {
                in: classEnrollments.map((row) => row.enrollment_id),
              },
              status: 'SUBMITTED',
            },
            data: {
              status: 'PENDING',
              rejection_reason: YEAR_END_REASONS.classValidation,
              modified_at: now,
            },
          })
        ).count
      : 0;

  // B13: institutional certificate requests of the year.
  const certificates = await tx.institutional_certificate_requests.findMany({
    where: {
      ecclesiastical_year_id: yearId,
      status: 'PENDING_REVIEW',
      active: true,
    },
    select: { request_id: true, revision: true },
  });
  counts.certificate_requests = 0;
  for (const request of certificates) {
    const rejected = await tx.institutional_certificate_requests.updateMany({
      where: {
        request_id: request.request_id,
        status: 'PENDING_REVIEW',
        revision: request.revision,
      },
      data: {
        status: 'REJECTED',
        decision_reason: YEAR_END_REASONS.certificate,
        reviewed_at: now,
        revision: request.revision + 1,
      },
    });
    if (rejected.count !== 1) continue;
    await tx.institutional_certificate_request_events.create({
      data: {
        request_id: request.request_id,
        action: 'REQUEST_REJECTED_YEAR_END',
        performed_by_id: null,
        comment: YEAR_END_REASONS.certificate,
        revision: request.revision + 1,
      },
    });
    counts.certificate_requests += 1;
  }

  // B11 + B12 + D3: insurance of the year.
  const insurance = await closeInsurance(tx, year, now);
  Object.assign(counts, insurance.counts);

  // A7 + D5: director successions of the year that never activated.
  const plans = await tx.director_succession_plans.findMany({
    where: {
      target_ecclesiastical_year_id: yearId,
      status: { in: ['scheduled', 'blocked'] },
    },
    select: {
      succession_id: true,
      club_section_id: true,
      scheduled_local_field_id: true,
      version: true,
      block_code: true,
    },
  });
  const cancelledSuccessions: CancelledSuccession[] = [];
  for (const plan of plans) {
    const cancelled = await tx.director_succession_plans.updateMany({
      where: {
        succession_id: plan.succession_id,
        status: { in: ['scheduled', 'blocked'] },
      },
      data: {
        status: 'cancelled',
        block_code: plan.block_code ?? YEAR_END_SUCCESSION_BLOCK_CODE,
        version: plan.version + 1,
        modified_at: now,
      },
    });
    if (cancelled.count !== 1) continue;
    cancelledSuccessions.push({
      succession_id: plan.succession_id,
      club_section_id: plan.club_section_id,
      local_field_id: plan.scheduled_local_field_id,
    });
  }
  counts.successions = cancelledSuccessions.length;

  // The year itself, then the year that covers E + 1 when it exists.
  await tx.ecclesiastical_years.update({
    where: { year_id: yearId },
    data: { active: false, modified_at: now },
  });
  const nextYearId = await activateYearCovering(tx, dayAfterYear(year), now);

  return {
    counts,
    affectedUserIds: [...affectedUsers],
    nextYearId,
    cancelledProofsByLocalField: insurance.cancelledProofsByLocalField,
    cancelledSuccessions,
  };
}

async function closeInsurance(
  tx: Tx,
  year: YearBounds,
  now: Date,
): Promise<{
  counts: Record<string, number>;
  cancelledProofsByLocalField: Record<string, number>;
}> {
  const counts = {
    insurance_orders_expired: 0,
    insurance_orders_cancelled: 0,
    insurance_proofs_cancelled: 0,
    insurance_purchases: 0,
    insurance_assignments_rejected: 0,
    insurance_assignments_expired: 0,
    insurance_reassignments: 0,
  };
  const cancelledProofsByLocalField: Record<string, number> = {};

  const cycles = await tx.insurance_cycle_configs.findMany({
    where: { ecclesiastical_year_id: year.year_id },
    select: { insurance_cycle_config_id: true },
  });
  const cycleIds = cycles.map((cycle) => cycle.insurance_cycle_config_id);
  if (cycleIds.length === 0) {
    return { counts, cancelledProofsByLocalField };
  }

  const orderScope = {
    purpose: 'INSURANCE' as const,
    insurance_cycle_config_id: { in: cycleIds },
  };

  // Lapsed orders are expired (their real state), the rest are cancelled.
  const due = await tx.field_payment_orders.findMany({
    where: { ...orderScope, ...dueOrdersWhere(now) },
    select: { field_payment_order_id: true },
  });
  if (due.length > 0) {
    const ids = due.map((order) => order.field_payment_order_id);
    counts.insurance_orders_expired = (
      await tx.field_payment_orders.updateMany({
        where: { field_payment_order_id: { in: ids }, ...dueOrdersWhere(now) },
        data: { status: 'EXPIRED', expired_at: now },
      })
    ).count;
    await tx.field_payment_order_lines.updateMany({
      where: { field_payment_order_id: { in: ids } },
      data: { active_guard: false },
    });
  }

  const open = await tx.field_payment_orders.findMany({
    where: {
      ...orderScope,
      status: { in: ['ISSUED', 'PROOF_REJECTED', 'PROOF_SUBMITTED'] },
    },
    select: {
      field_payment_order_id: true,
      status: true,
      local_field_id: true,
    },
  });
  for (const order of open) {
    const unreviewedProof = order.status === 'PROOF_SUBMITTED';
    const cancelled = await tx.field_payment_orders.updateMany({
      where: {
        field_payment_order_id: order.field_payment_order_id,
        status: order.status,
      },
      data: {
        status: 'CANCELLED',
        cancelled_at: now,
        cancelled_by_id: null,
        cancel_reason: unreviewedProof
          ? YEAR_END_ORDER_UNREVIEWED_PROOF_REASON
          : YEAR_END_ORDER_CANCEL_REASON,
      },
    });
    if (cancelled.count !== 1) continue;
    await tx.field_payment_order_lines.updateMany({
      where: { field_payment_order_id: order.field_payment_order_id },
      data: { active_guard: false },
    });
    if (unreviewedProof) {
      counts.insurance_proofs_cancelled += 1;
      const key = String(order.local_field_id);
      cancelledProofsByLocalField[key] =
        (cancelledProofsByLocalField[key] ?? 0) + 1;
    } else {
      counts.insurance_orders_cancelled += 1;
    }
  }

  counts.insurance_purchases = (
    await tx.insurance_purchases.updateMany({
      where: {
        insurance_cycle_config_id: { in: cycleIds },
        status: 'PENDING_CONFIRMATION',
      },
      data: {
        status: 'REJECTED',
        rejection_reason: YEAR_END_REASONS.insurance,
        reviewed_at: now,
      },
    })
  ).count;

  const purchases = await tx.insurance_purchases.findMany({
    where: { insurance_cycle_config_id: { in: cycleIds } },
    select: { insurance_purchase_id: true },
  });
  const slots =
    purchases.length > 0
      ? await tx.insurance_coverage_slots.findMany({
          where: {
            insurance_purchase_id: {
              in: purchases.map((purchase) => purchase.insurance_purchase_id),
            },
          },
          select: { insurance_coverage_slot_id: true },
        })
      : [];
  const assignments =
    slots.length > 0
      ? await tx.insurance_assignments.findMany({
          where: {
            insurance_coverage_slot_id: {
              in: slots.map((slot) => slot.insurance_coverage_slot_id),
            },
          },
          select: { insurance_assignment_id: true },
        })
      : [];
  const assignmentIds = assignments.map(
    (assignment) => assignment.insurance_assignment_id,
  );
  if (assignmentIds.length > 0) {
    counts.insurance_assignments_rejected = (
      await tx.insurance_assignments.updateMany({
        where: {
          insurance_assignment_id: { in: assignmentIds },
          status: 'PENDING_CONFIRMATION',
        },
        data: {
          status: 'REJECTED',
          release_reason: YEAR_END_REASONS.insurance,
        },
      })
    ).count;
    counts.insurance_assignments_expired = (
      await tx.insurance_assignments.updateMany({
        where: {
          insurance_assignment_id: { in: assignmentIds },
          status: 'ACTIVE',
          valid_until: { lte: year.end_date },
        },
        data: { status: 'EXPIRED' },
      })
    ).count;
    counts.insurance_reassignments = (
      await tx.insurance_reassignment_requests.updateMany({
        where: {
          insurance_assignment_id: { in: assignmentIds },
          status: 'PENDING',
        },
        data: {
          status: 'REJECTED',
          review_comment: YEAR_END_REASONS.insurance,
          reviewed_at: now,
        },
      })
    ).count;
  }

  return { counts, cancelledProofsByLocalField };
}

/**
 * Activates the year that covers `day` (E + 1) and deactivates any other
 * active one. Returns its id, or null when no year covers that day yet.
 */
export async function activateYearCovering(
  db: Pick<Tx, 'ecclesiastical_years'>,
  day: Date,
  now: Date,
): Promise<number | null> {
  const next = await db.ecclesiastical_years.findFirst({
    where: { start_date: { lte: day }, end_date: { gte: day } },
    orderBy: { start_date: 'asc' },
    select: { year_id: true, active: true },
  });
  if (!next) return null;
  await db.ecclesiastical_years.updateMany({
    where: { active: true, year_id: { not: next.year_id } },
    data: { active: false, modified_at: now },
  });
  if (!next.active) {
    await db.ecclesiastical_years.update({
      where: { year_id: next.year_id },
      data: { active: true, modified_at: now },
    });
  }
  return next.year_id;
}
