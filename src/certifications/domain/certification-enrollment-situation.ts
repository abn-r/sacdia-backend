import type { CertificationEnrollmentStatus } from './certification-definition.types';

/**
 * "Situation" of an enrollment for the panel follow-up list: one situation per
 * person, by urgency (what waits on us first). Ported from the approved mockup
 * (`E.sit`, `E.since`).
 */
export const ENROLLMENT_SITUATIONS = [
  'revision',
  'participante',
  'parado',
  'avanzando',
  'cerrado',
] as const;

export type EnrollmentSituation = (typeof ENROLLMENT_SITUATIONS)[number];

/** Days without any activity after which an open enrollment is "parado". */
export const STALE_DAYS = 30;

const DAY_MS = 24 * 60 * 60 * 1000;

export const CLOSED_ENROLLMENT_STATUSES: readonly CertificationEnrollmentStatus[] =
  ['CERTIFIED', 'WITHDRAWN', 'EXPIRED'];

export type SituationInput = {
  status: CertificationEnrollmentStatus;
  lastActivityAt: Date;
  /** Count of SUBMITTED requirements of the enrollment's version. */
  submittedRequirements: number;
  /** Count of CHANGES_REQUESTED requirements of the enrollment's version. */
  changesRequestedRequirements: number;
  /** Oldest `submitted_at` among SUBMITTED requirements. */
  oldestSubmittedAt: Date | null;
  /** Oldest `reviewed_at` among CHANGES_REQUESTED requirements. */
  oldestChangesReviewedAt: Date | null;
  enrollmentSubmittedAt: Date | null;
  enrollmentApprovedAt: Date | null;
  readyAt: Date | null;
  /** Last CLOSEOUT_CHANGES_REQUESTED event (or `modified_at` when absent). */
  closeoutReturnedAt: Date | null;
};

export function computeSituation(
  input: Pick<
    SituationInput,
    | 'status'
    | 'lastActivityAt'
    | 'submittedRequirements'
    | 'changesRequestedRequirements'
  >,
  now: Date = new Date(),
): EnrollmentSituation {
  const { status } = input;
  if (CLOSED_ENROLLMENT_STATUSES.includes(status)) return 'cerrado';
  if (
    status === 'SUBMITTED_FOR_FINAL_REVIEW' ||
    status === 'APPROVED' ||
    input.submittedRequirements > 0
  ) {
    return 'revision';
  }
  if (
    status === 'CHANGES_REQUESTED' ||
    status === 'READY_FOR_CLOSEOUT' ||
    input.changesRequestedRequirements > 0
  ) {
    return 'participante';
  }
  if (now.getTime() - input.lastActivityAt.getTime() >= STALE_DAYS * DAY_MS) {
    return 'parado';
  }
  return 'avanzando';
}

/** Since when the current thing waits (our review, the participant, or idle). */
export function computeWaitingSince(
  situation: EnrollmentSituation,
  input: SituationInput,
): Date {
  switch (situation) {
    case 'revision':
      if (input.status === 'SUBMITTED_FOR_FINAL_REVIEW') {
        return input.enrollmentSubmittedAt ?? input.lastActivityAt;
      }
      if (input.status === 'APPROVED') {
        return input.enrollmentApprovedAt ?? input.lastActivityAt;
      }
      return input.oldestSubmittedAt ?? input.lastActivityAt;
    case 'participante':
      if (input.status === 'CHANGES_REQUESTED') {
        return input.closeoutReturnedAt ?? input.lastActivityAt;
      }
      if (input.status === 'READY_FOR_CLOSEOUT') {
        return input.readyAt ?? input.lastActivityAt;
      }
      return input.oldestChangesReviewedAt ?? input.lastActivityAt;
    default:
      return input.lastActivityAt;
  }
}

export function maxDate(...dates: (Date | null | undefined)[]): Date | null {
  let best: Date | null = null;
  for (const date of dates) {
    if (date && (!best || date.getTime() > best.getTime())) best = date;
  }
  return best;
}

export function minDate(...dates: (Date | null | undefined)[]): Date | null {
  let best: Date | null = null;
  for (const date of dates) {
    if (date && (!best || date.getTime() < best.getTime())) best = date;
  }
  return best;
}
