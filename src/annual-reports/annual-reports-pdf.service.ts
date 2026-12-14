import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { I18nService } from 'nestjs-i18n';
import { TranslationService } from '../common/services/translation.service';
import {
  AppNotFoundException,
  AppBadRequestException,
} from '../common/errors/app.exception';
import { ErrorCode } from '../common/errors/error-codes';
import { resolveSectionKind } from '../common/pdf/brand-logos';
import { collapseYearLabel } from './year-label';
import { AnnualComputedData } from './annual-reports.service';
import { buildAnnualReportDownloadFilename } from '../monthly-reports/monthly-report-download-filename';
import { ecclesiasticalYearPeriod } from '../reports/periodic-report-period';
import { renderPeriodicReportPdf } from '../reports/periodic-report-pdf.renderer';
import {
  countFigure,
  flagFigure,
  pdfIntlLocale,
  pdfMonthName,
  periodLastDay,
  periodMonthStates,
  periodicPdfTranslator,
} from '../reports/periodic-report-pdf.input';

function annualYearLabel(report: {
  computed_data: unknown;
  ecclesiastical_year: { start_date: Date; end_date: Date } | null;
}): string | null {
  const computed = report.computed_data;
  if (computed && typeof computed === 'object' && !Array.isArray(computed)) {
    const label = (computed as { year_label?: unknown }).year_label;
    if (typeof label === 'string' && label.trim()) {
      return collapseYearLabel(label);
    }
  }

  const start = report.ecclesiastical_year?.start_date;
  const end = report.ecclesiastical_year?.end_date;
  if (!(start instanceof Date) || !(end instanceof Date)) return null;

  const startYear = start.getUTCFullYear();
  const endYear = end.getUTCFullYear();
  return startYear === endYear ? String(startYear) : `${startYear}-${endYear}`;
}

@Injectable()
export class AnnualReportsPdfService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly i18n: I18nService,
    private readonly translationService: TranslationService,
  ) {}

  /**
   * Generates a PDF buffer for the given annual report.
   * Uses the stored computed_data, or `liveComputed` (a draft never
   * computed, read without storing it).
   */
  async generatePdf(
    reportId: number,
    liveComputed?: AnnualComputedData | null,
  ): Promise<Buffer> {
    const report = await this.prisma.annual_reports.findUnique({
      where: { annual_report_id: reportId },
      include: {
        club: {
          include: {
            churches: { select: { name: true } },
            districts: { select: { name: true } },
            local_fields: { select: { name: true } },
          },
        },
        club_section: {
          select: {
            created_at: true,
            club_types: { select: { name: true } },
          },
        },
        ecclesiastical_year: true,
      },
    });

    if (!report) {
      throw new AppNotFoundException(ErrorCode.ANNUAL_REPORT_NOT_FOUND);
    }

    const computedData = liveComputed ?? report.computed_data;
    if (!computedData) {
      throw new AppBadRequestException(ErrorCode.ANNUAL_REPORT_PDF_NOT_READY);
    }

    const locale = this.translationService.getCurrentLocale();
    const intlLocale = pdfIntlLocale(locale);
    const t = periodicPdfTranslator(this.i18n, locale);

    const computed = computedData as unknown as AnnualComputedData;
    const monthly = computed.monthly_data;
    const sectionName =
      report.club_section?.club_types?.name ?? computed.section?.name ?? '';
    const sectionKind = resolveSectionKind(sectionName);
    const period = ecclesiasticalYearPeriod(report.ecclesiastical_year);
    const first = period.months[0];
    const last = period.months[period.months.length - 1];
    const monthYear = (m: { year: number; month: number }) =>
      t('subtitle.month_year', {
        month: pdfMonthName(intlLocale, m.year, m.month),
        year: m.year,
      });
    const label = annualYearLabel(report) ?? String(first.year);
    const finances = computed.finances;
    const masterGuides = sectionKind === 'master_guides';
    const months = periodMonthStates(
      period,
      computed.months_applicable,
      monthly?.months_covered,
    );
    const owedMonths = months.filter((m) => m.state !== 'not_applicable');

    return renderPeriodicReportPdf({
      kind: 'annual',
      locale: intlLocale,
      t,
      section: { name: sectionName, kind: sectionKind },
      subtitle: t('subtitle.annual', {
        label,
        from: monthYear(first),
        to: monthYear(last),
      }),
      shortTitle: t('short.annual', { label }),
      status: {
        finalized: report.status !== 'draft',
        date:
          report.status !== 'draft'
            ? (report.finalized_at ?? report.modified_at)
            : (report.auto_generated_at ?? report.modified_at),
      },
      generatedAt: new Date(),
      club: {
        name: report.club?.name ?? null,
        church: report.club?.churches?.name ?? null,
        district: report.club?.districts?.name ?? null,
        localField: report.club?.local_fields?.name ?? null,
      },
      enabledAt: report.club_section?.created_at ?? null,
      summary: {
        members: computed.member_count ?? 0,
        activities: computed.activities?.total ?? 0,
        baptized: { count: monthly?.baptized_this_year ?? null, target: null },
        honors: {
          completed: computed.honors?.completed ?? 0,
          started: computed.honors?.started ?? 0,
        },
        closingBalance: finances?.total_balance ?? null,
      },
      months,
      finances: {
        months: finances?.months ?? null,
        income: finances?.income ?? 0,
        expenses: finances?.expenses ?? 0,
        net: finances?.balance ?? 0,
        transactions: finances?.transactions ?? 0,
        opening: finances?.opening_balance ?? null,
        closing: finances?.total_balance ?? null,
        periodEnd: periodLastDay(period),
      },
      board: computed.directiva ?? [],
      staff: computed.staff ?? null,
      meetings: [
        countFigure(
          t('meetings.planning'),
          monthly?.planning_meetings,
          intlLocale,
        ),
        masterGuides
          ? {
              label: t('meetings.parents'),
              value: t('meetings.not_applicable'),
              muted: true,
            }
          : countFigure(
              t('meetings.parents'),
              monthly?.parent_meetings,
              intlLocale,
            ),
        {
          label: t('meetings.months_reported'),
          value: t('meetings.of', {
            count: (computed.months_reported ?? 0).toLocaleString(intlLocale),
            total: owedMonths.length.toLocaleString(intlLocale),
          }),
        },
        countFigure(
          t('meetings.camporees'),
          monthly?.camporees_attended,
          intlLocale,
        ),
        countFigure(
          t('meetings.total_baptized'),
          monthly?.total_baptized,
          intlLocale,
        ),
        flagFigure(
          t('meetings.investitures'),
          monthly?.all_investitures_completed,
          t,
        ),
      ],
      activities: {
        items: computed.activities?.items ?? null,
        total: computed.activities?.total ?? 0,
      },
      topAchievers: computed.top_achievers ?? [],
      stories: [
        {
          label: t('stories.achievements'),
          items: monthly?.annual_achievements_description ?? null,
        },
        {
          label: t('stories.community_service'),
          items: monthly?.community_service_description ?? null,
        },
      ],
    });
  }

  async resolveDownloadFilename(reportId: number): Promise<string> {
    const report = await this.prisma.annual_reports.findUnique({
      where: { annual_report_id: reportId },
      select: {
        computed_data: true,
        ecclesiastical_year: {
          select: { start_date: true, end_date: true },
        },
        club: { select: { name: true } },
        // One report per section: the type of ITS section, not every type of the club.
        club_section: {
          select: { club_types: { select: { name: true } } },
        },
      },
    });

    if (!report) {
      return `informe-anual-${reportId}.pdf`;
    }

    return buildAnnualReportDownloadFilename({
      clubName: report.club?.name,
      clubTypes: [report.club_section?.club_types?.name],
      yearLabel: annualYearLabel(report),
    });
  }
}
