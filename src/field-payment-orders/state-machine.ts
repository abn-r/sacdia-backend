import { AppUnprocessableEntityException } from '../common/errors/app.exception';
import { ErrorCode } from '../common/errors/error-codes';

export type FieldPaymentOrderStatus =
  | 'ISSUED'
  | 'PROOF_SUBMITTED'
  | 'APPROVED'
  | 'PROOF_REJECTED'
  | 'CANCELLED'
  | 'EXPIRED';

export const ACTIVE_ORDER_STATUSES: FieldPaymentOrderStatus[] = [
  'ISSUED',
  'PROOF_SUBMITTED',
  'PROOF_REJECTED',
];

export const ALLOWED_TRANSITIONS: Record<
  FieldPaymentOrderStatus,
  FieldPaymentOrderStatus[]
> = {
  ISSUED: ['PROOF_SUBMITTED', 'CANCELLED', 'EXPIRED'],
  PROOF_SUBMITTED: ['APPROVED', 'PROOF_REJECTED'],
  PROOF_REJECTED: ['PROOF_SUBMITTED', 'CANCELLED', 'EXPIRED'],
  APPROVED: [],
  CANCELLED: [],
  EXPIRED: [],
};

/**
 * Statuses that lapse on `expires_at`: ISSUED (issue date + N days) and
 * PROOF_REJECTED (last rejection + N days). PROOF_SUBMITTED never expires.
 */
export const EXPIRABLE_ORDER_STATUSES = ['ISSUED', 'PROOF_REJECTED'] as const;

/** The single "is this order due" condition (in-memory form). */
export function isOrderDue(
  order: { status: string; expires_at: Date },
  now: Date = new Date(),
): boolean {
  return (
    (EXPIRABLE_ORDER_STATUSES as readonly string[]).includes(order.status) &&
    order.expires_at < now
  );
}

/** The same condition as a Prisma `where` fragment. */
export function dueOrdersWhere(now: Date) {
  return {
    status: { in: [...EXPIRABLE_ORDER_STATUSES] },
    expires_at: { lt: now },
  };
}

export function canTransition(
  from: FieldPaymentOrderStatus,
  to: FieldPaymentOrderStatus,
): boolean {
  return ALLOWED_TRANSITIONS[from]?.includes(to) ?? false;
}

export function assertTransition(
  from: FieldPaymentOrderStatus,
  to: FieldPaymentOrderStatus,
): void {
  if (!canTransition(from, to)) {
    throw new AppUnprocessableEntityException(
      ErrorCode.FIELD_PAYMENT_ORDER_INVALID_TRANSITION,
      { from, to },
    );
  }
}
