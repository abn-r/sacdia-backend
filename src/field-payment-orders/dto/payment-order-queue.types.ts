import type { FieldPaymentOrderStatus } from '../state-machine';

/** Contract of `GET /payment-orders/queue` (panel). */
export type PaymentOrderQueueViewerScope = {
  level: 'all' | 'division' | 'union' | 'local_field' | 'sections';
  id: number | null;
};

export type PaymentOrderQueueViewer = {
  access: 'review' | 'read';
  /** = `actor.canReview`. */
  can_review: boolean;
  scope: PaymentOrderQueueViewerScope;
};

export type PaymentOrderQueueCounts = {
  to_review: number;
  awaiting_payment: number;
  rejected: number;
  all: number;
};

/** A club with at least one order in the actor's read scope. */
export type PaymentOrderQueueClub = { club_id: number; name: string };

export type PaymentOrderQueueOrigin =
  | { kind: 'local_camporee'; id: number; name: string }
  | { kind: 'union_camporee'; id: number; name: string }
  | { kind: 'insurance_cycle'; id: number; name: string }
  | null;

export type PaymentOrderQueueItem = {
  field_payment_order_id: string;
  folio_reference: string;
  purpose: 'INSURANCE' | 'CAMPOREE';
  status: FieldPaymentOrderStatus;
  club: { club_id: number; name: string };
  section: { club_section_id: number; club_type_name: string };
  local_field: { local_field_id: number; name: string };
  origin: PaymentOrderQueueOrigin;
  beneficiary_count: number;
  total_centavos: number;
  currency: string;
  created_at: string;
  expires_at: string;
  proof_submitted_at: string | null;
  last_rejection: { rejected_at: string; reason: string | null } | null;
  rejected_expires_at: string | null;
  waiting_since: string;
  waiting_days: number;
  viewer_can_approve: boolean;
};

export type PaymentOrderQueueMeta = {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
};
