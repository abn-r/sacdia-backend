import { ecclesiasticalYearName } from '../common/services/ecclesiastical-year.service';

type InvestitureEnrollment = {
  investiture_date: Date | null;
  ecclesiastical_year?: { start_date: Date; end_date?: Date | null } | null;
};

/**
 * Label of the year a Guia Mayor (GM-01) enrollment was invested: the
 * calendar year of `investiture_date`, else the name of the enrollment's
 * ecclesiastical year (`2008-2009`). Shared by the club role candidates and
 * the institutional certificate detail.
 */
export function guideMajorInvestitureYearLabel(
  enrollment: InvestitureEnrollment,
): string | null {
  if (enrollment.investiture_date) {
    return String(enrollment.investiture_date.getUTCFullYear());
  }
  return enrollment.ecclesiastical_year
    ? ecclesiasticalYearName(enrollment.ecclesiastical_year)
    : null;
}

/**
 * Numeric form of the same calculation: the calendar year of
 * `investiture_date`, else the closing year of the ecclesiastical year.
 */
export function guideMajorInvestitureYear(
  enrollment: InvestitureEnrollment,
): number | null {
  if (enrollment.investiture_date) {
    return enrollment.investiture_date.getUTCFullYear();
  }
  const year = enrollment.ecclesiastical_year;
  if (!year) return null;
  return (year.end_date ?? year.start_date).getUTCFullYear();
}
