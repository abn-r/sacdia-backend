/**
 * Steps of the automatic year-end closing, in the contract's order (§3):
 * Member of the month of the closing month, monthly reports, annual and
 * quarterly freeze, finance period, the closing transaction and the notices.
 */
export const YEAR_END_STEP_KEYS = [
  'member_of_month',
  'monthly_reports',
  'periodic_reports',
  'finance_period',
  'commit',
  'notices',
] as const;

export type YearEndStepKey = (typeof YEAR_END_STEP_KEYS)[number];

export type YearEndStepStatus = 'pending' | 'done' | 'failed';

export interface YearEndStepFailure {
  /** What failed: `section:12`, `{enrollmentId}:2026:12`, `club:4`, `step`. */
  ref: string;
  reason: string;
}

export interface YearEndStepState {
  key: YearEndStepKey;
  status: YearEndStepStatus;
  attempts: number;
  counts: Record<string, number>;
  /** Items that failed; retried by ref on the next runs (H2). */
  failures: YearEndStepFailure[];
  finished_at: string | null;
  /** Data a later step needs (the notices read what the commit cancelled). */
  details?: Record<string, unknown>;
}

export type YearEndClosureStatus = 'running' | 'completed' | 'failed';

export interface YearEndStepOutcome {
  counts: Record<string, number>;
  failures: YearEndStepFailure[];
  details?: Record<string, unknown>;
}

/** Final texts written on what the closing closes (kept in Spanish, like the rest of the stored reasons). */
export const YEAR_END_REASONS = {
  membershipRequest: 'Cerrada por cierre de año',
  notEnrolled: 'Cerrado por cierre de año: no inscrito',
  designated: 'Cancelado por cierre de año: no cumplió requisitos',
  request: 'Rechazada por cierre de año',
  classValidation: 'Devuelta por cierre de año',
  certificate: 'Rechazada por cierre de año',
  insurance: 'Rechazada por cierre de año',
} as const;

/** `director_succession_plans.block_code` of a plan cancelled by the closing. */
export const YEAR_END_SUCCESSION_BLOCK_CODE = 'YEAR_END_CANCELLED';

/** `field_payment_orders.cancel_reason` values written by the closing. */
export const YEAR_END_ORDER_CANCEL_REASON = 'year_end';
export const YEAR_END_ORDER_UNREVIEWED_PROOF_REASON =
  'year_end_unreviewed_proof';

/** Monthly report final state for an enrollment that was never validated. */
export const MONTHLY_REPORT_CLOSED_UNDELIVERED = 'closed_undelivered';

/** Class validation chain statuses (D2): returned to IN_PROGRESS at the closing. */
export const CLASS_VALIDATION_CHAIN_STATUSES = [
  'SUBMITTED_FOR_VALIDATION',
  'CLUB_APPROVED',
  'COORDINATOR_APPROVED',
  'FIELD_APPROVED',
] as const;

/** Annual folder section evaluations still open (B1). */
export const OPEN_FOLDER_SECTION_STATUSES = [
  'PENDING',
  'SUBMITTED',
  'PREAPPROVED_LF',
] as const;

/** Annual folders sent but not evaluated (D1). */
export const UNEVALUATED_FOLDER_STATUSES = ['submitted', 'under_evaluation'];

export const YEAR_END_AUDIT_ENTITY = 'ecclesiastical_year';
