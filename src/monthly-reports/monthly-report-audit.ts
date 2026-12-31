/**
 * audit_logs row written each time a club saves data of a monthly report.
 * Monthly reports are delivered by the system, so this event is the club's own
 * use of the report: the annual folder's operational usage score reads it.
 */
export const MONTHLY_REPORT_AUDIT_ENTITY = 'monthly_report';
export const MONTHLY_REPORT_MANUAL_DATA_CAPTURED = 'MANUAL_DATA_CAPTURED';

/**
 * A territorial admin delivered a late month on the club's behalf ("Generate
 * and deliver now", `delivered_via = 'manual'`).
 */
export const MONTHLY_REPORT_DELIVERED_LATE = 'DELIVERED_LATE';
