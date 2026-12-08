import type { I18nService } from 'nestjs-i18n';
import {
  reportsToday,
  type ReportPeriod,
  type YearMonth,
} from './periodic-report-period';
import type {
  PeriodicPdfFigure,
  PeriodicPdfMonthState,
  PeriodicReportPdfInput,
} from './periodic-report-pdf.renderer';

/** App locale → BCP 47 locale for numbers, dates and month names. */
const BCP47: Record<string, string> = {
  es: 'es-MX',
  'pt-BR': 'pt-BR',
  en: 'en-US',
  fr: 'fr-FR',
};

export function pdfIntlLocale(locale: string): string {
  return BCP47[locale] ?? 'es-MX';
}

/** Translator bound to the `periodic_report_pdf` namespace. */
export function periodicPdfTranslator(
  i18n: I18nService,
  locale: string,
): PeriodicReportPdfInput['t'] {
  return (key, args) =>
    i18n.translate(`periodic_report_pdf.${key}`, { lang: locale, args });
}

const key = ({ year, month }: YearMonth) => year * 100 + month;

/**
 * Where each month of the period stands: delivered when its monthly report
 * was submitted; otherwise not applicable (before the section existed),
 * missing (past), the month in course, or still to come.
 * `applicable` is undefined on reports computed before the per-section change.
 */
export function periodMonthStates(
  period: ReportPeriod,
  applicable: YearMonth[] | undefined,
  covered: YearMonth[] | undefined,
  today: Date = reportsToday(),
): { year: number; month: number; state: PeriodicPdfMonthState }[] {
  const applicableKeys = applicable ? new Set(applicable.map(key)) : null;
  const coveredKeys = new Set((covered ?? []).map(key));
  const todayKey = today.getUTCFullYear() * 100 + today.getUTCMonth() + 1;
  return period.months.map((m) => {
    const k = key(m);
    let state: PeriodicPdfMonthState;
    if (applicableKeys && !applicableKeys.has(k)) state = 'not_applicable';
    else if (coveredKeys.has(k)) state = 'delivered';
    else if (k === todayKey) state = 'current';
    else if (k > todayKey) state = 'upcoming';
    else state = 'missing';
    return { ...m, state };
  });
}

/** "julio", lower case, in the PDF locale. */
export function pdfMonthName(locale: string, year: number, month: number) {
  return new Date(Date.UTC(year, month - 1, 15)).toLocaleString(locale, {
    month: 'long',
    timeZone: 'UTC',
  });
}

/** A count figure; null (no monthly report) prints a dash. */
export function countFigure(
  label: string,
  value: number | null | undefined,
  locale: string,
): PeriodicPdfFigure {
  return {
    label,
    value:
      value === null || value === undefined
        ? null
        : value.toLocaleString(locale, { maximumFractionDigits: 0 }),
  };
}

/** A yes/no figure; null prints a dash. */
export function flagFigure(
  label: string,
  value: boolean | null | undefined,
  t: PeriodicReportPdfInput['t'],
): PeriodicPdfFigure {
  return {
    label,
    value:
      value === null || value === undefined
        ? null
        : value
          ? t('meetings.yes')
          : t('meetings.no'),
  };
}

/** Last day of the period as a UTC-midnight date, for "Saldo al …". */
export function periodLastDay(period: ReportPeriod): Date {
  return new Date(period.endExclusiveDate.getTime() - 24 * 60 * 60 * 1000);
}
