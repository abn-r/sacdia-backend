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
import { QuarterlyComputedData } from './quarterly-reports.service';
import { buildQuarterlyReportDownloadFilename } from '../monthly-reports/monthly-report-download-filename';
import { ecclesiasticalQuarterPeriod } from '../reports/periodic-report-period';
import { ecclesiasticalYearName } from '../common/services/ecclesiastical-year.service';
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

@Injectable()
export class QuarterlyReportsPdfService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly i18n: I18nService,
    private readonly translationService: TranslationService,
  ) {}

  /**
   * Generates a PDF buffer for the given quarterly report.
   * Uses the stored computed_data, or `liveComputed` (a draft never
   * computed, read without storing it).
   */
  async generatePdf(
    reportId: number,
    liveComputed?: QuarterlyComputedData | null,
  ): Promise<Buffer> {
    const report = await this.prisma.quarterly_reports.findUnique({
      where: { quarterly_report_id: reportId },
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
        ecclesiastical_year: {
          select: { start_date: true, end_date: true },
        },
      },
    });

    if (!report) {
      throw new AppNotFoundException(ErrorCode.QUARTERLY_REPORT_NOT_FOUND);
    }

    const computedData = liveComputed ?? report.computed_data;
    if (!computedData) {
      throw new AppBadRequestException(
        ErrorCode.QUARTERLY_REPORT_PDF_NOT_READY,
      );
    }

    const locale = this.translationService.getCurrentLocale();
    const intlLocale = pdfIntlLocale(locale);
    const t = periodicPdfTranslator(this.i18n, locale);

    const computed = computedData as unknown as QuarterlyComputedData;
    const monthly = computed.monthly_data;
    const sectionName =
      report.club_section?.club_types?.name ?? computed.section?.name ?? '';
    const sectionKind = resolveSectionKind(sectionName);
    const period = ecclesiasticalQuarterPeriod(
      report.ecclesiastical_year,
      report.quarter,
    );
    const yearLabel = ecclesiasticalYearName(report.ecclesiastical_year);
    const first = period.months[0];
    const last = period.months[period.months.length - 1];
    const finances = computed.finances;
    const masterGuides = sectionKind === 'master_guides';

    return renderPeriodicReportPdf({
      kind: 'quarterly',
      locale: intlLocale,
      t,
      section: { name: sectionName, kind: sectionKind },
      subtitle: t('subtitle.quarterly', {
        ordinal: t(`quarter_ordinal.${report.quarter}`),
        year: yearLabel,
        from: pdfMonthName(intlLocale, first.year, first.month),
        to: pdfMonthName(intlLocale, last.year, last.month),
      }),
      shortTitle: t('short.quarterly', {
        quarter: report.quarter,
        year: yearLabel,
      }),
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
        baptized: {
          count: monthly?.baptized_this_quarter ?? null,
          target: monthly?.soul_target ?? null,
        },
        honors: {
          completed: computed.honors?.completed ?? 0,
          started: computed.honors?.started ?? 0,
        },
        closingBalance: finances?.total_balance ?? null,
      },
      months: periodMonthStates(
        period,
        computed.months_applicable,
        monthly?.months_covered,
      ),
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
        countFigure(
          t('meetings.youth_council'),
          monthly?.youth_council_attendance,
          intlLocale,
        ),
        countFigure(
          t('meetings.church_board'),
          monthly?.church_board_attendance,
          intlLocale,
        ),
        countFigure(
          t('meetings.camporees'),
          monthly?.camporees_attended,
          intlLocale,
        ),
        flagFigure(
          t('meetings.certificates'),
          monthly?.certificates_delivered,
          t,
        ),
      ],
      activities: {
        items: computed.activities?.items ?? null,
        total: computed.activities?.total ?? 0,
      },
      stories: [
        {
          label: t('stories.participation'),
          items: monthly?.club_participation_description ?? null,
        },
        {
          label: t('stories.community_service'),
          items: monthly?.community_service_description ?? null,
        },
      ],
    });
  }

  async resolveDownloadFilename(reportId: number): Promise<string> {
    const report = await this.prisma.quarterly_reports.findUnique({
      where: { quarterly_report_id: reportId },
      select: {
        year: true,
        quarter: true,
        club: { select: { name: true } },
        // One report per section: the type of ITS section, not every type of the club.
        club_section: {
          select: { club_types: { select: { name: true } } },
        },
      },
    });

    if (!report) {
      return `informe-trimestral-${reportId}.pdf`;
    }

    return buildQuarterlyReportDownloadFilename({
      clubName: report.club?.name,
      clubTypes: [report.club_section?.club_types?.name],
      quarter: report.quarter,
      year: report.year,
    });
  }
}
