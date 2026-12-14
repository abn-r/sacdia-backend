/** Spanish month names, lowercase, January first (as they read mid-sentence). */
export const SPANISH_MONTHS = [
  'enero',
  'febrero',
  'marzo',
  'abril',
  'mayo',
  'junio',
  'julio',
  'agosto',
  'septiembre',
  'octubre',
  'noviembre',
  'diciembre',
] as const;

/** Lowercase Spanish name of a 1-12 month; the number itself when out of range. */
export function spanishMonthName(month: number): string {
  return SPANISH_MONTHS[month - 1] ?? String(month);
}
