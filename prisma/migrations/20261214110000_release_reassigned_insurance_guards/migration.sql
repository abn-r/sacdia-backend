-- Seguros: a person whose coverage was reassigned can be insured again in the
-- same ecclesiastical year (product decision of 2026-12-14).
--
-- Reassignment now frees `active_guard` on the former holder's paid
-- (APPROVED) INSURANCE line. This backfill does the same for reassignments
-- executed before the change: the line's assignment is RELEASED and still
-- belongs to the line's beneficiary. The order stays APPROVED; only the guard
-- behind `uq_field_payment_order_lines_active_beneficiary` is released.
--
-- Data only. Idempotent: a second run matches no rows.

UPDATE field_payment_order_lines l
SET active_guard = false
FROM field_payment_orders o, insurance_assignments a
WHERE o.field_payment_order_id = l.field_payment_order_id
  AND a.insurance_assignment_id = l.insurance_assignment_id
  AND l.purpose = 'INSURANCE'
  AND l.active_guard
  AND o.status = 'APPROVED'
  AND a.status = 'RELEASED'
  AND a.user_id = l.beneficiary_user_id;
