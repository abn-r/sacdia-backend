import { loadPdfKit } from '../common/utils/pdfkit-loader';
import {
  loadBrandLogos,
  loadSectionLogo,
  type SectionKind,
} from '../common/pdf/brand-logos';
import { registerPdfFonts, type PdfFontWeight } from '../common/pdf/pdf-fonts';
import { ClubRole } from '../common/authorization/roles';
import { PDF_ICONS, type PdfIconName } from './periodic-report-pdf-icons';
import { PERIODIC_REPORTS_TIMEZONE } from './periodic-report-period';
import type {
  PeriodicActivityItem,
  PeriodicFinanceMonth,
} from './periodic-report-data.service';
import type { MonthlyTextEntry } from './periodic-monthly-data';

// ============================================================
// Input
// ============================================================

/** State of one month of the period, as the summary prints it. */
export type PeriodicPdfMonthState =
  'delivered' | 'missing' | 'current' | 'upcoming' | 'not_applicable';

export interface PeriodicPdfBoardMember {
  role: string;
  name: string;
  gender: string | null;
}

export interface PeriodicPdfFigure {
  label: string;
  /** Already formatted; null prints a dash. */
  value: string | null;
  /** Prints the value muted (e.g. "No aplica"). */
  muted?: boolean;
}

/**
 * Everything the quarterly and annual PDFs print, already read from the
 * report: the renderer only lays it out and formats numbers and dates.
 */
export interface PeriodicReportPdfInput {
  kind: 'quarterly' | 'annual';
  /** BCP 47 locale for numbers, dates and month names. */
  locale: string;
  /** Translator bound to the `periodic_report_pdf` namespace. */
  t: (key: string, args?: Record<string, unknown>) => string;
  section: { name: string; kind: SectionKind | null };
  /** "Informe trimestral · tercer trimestre de 2026 · julio a septiembre". */
  subtitle: string;
  /** "Informe trimestral T3 2026": running header and footer. */
  shortTitle: string;
  status: { finalized: boolean; date: Date | null };
  generatedAt: Date;
  club: {
    name: string | null;
    church: string | null;
    district: string | null;
    localField: string | null;
  };
  /** First applicable month is later than the period start: the section started mid-period. */
  enabledAt: Date | null;
  summary: {
    members: number;
    activities: number;
    baptized: { count: number | null; target: number | null };
    honors: { completed: number; started: number };
    closingBalance: number | null;
  };
  months: { year: number; month: number; state: PeriodicPdfMonthState }[];
  finances: {
    /** Null on reports computed before the month breakdown existed. */
    months: PeriodicFinanceMonth[] | null;
    income: number;
    expenses: number;
    net: number;
    transactions: number;
    opening: number | null;
    closing: number | null;
    /** Last day of the period (UTC midnight) for "Saldo al …". */
    periodEnd: Date;
  };
  board: PeriodicPdfBoardMember[];
  staff: { counselors: number; instructors: number } | null;
  meetings: PeriodicPdfFigure[];
  activities: { items: PeriodicActivityItem[] | null; total: number };
  stories: { label: string; items: MonthlyTextEntry[] | null }[];
  topAchievers?: { name: string; honors_count: number }[];
}

// ============================================================
// Geometry (pt) and palette, from the mockup's CSS
// ============================================================

const MM = 72 / 25.4;
const PX = 0.75;
const PAGE_W = 612;
const PAGE_H = 792;
const PAD_T = 10 * MM;
const PAD_X = 12 * MM;
const PAD_B = 8 * MM;
const LEFT = PAD_X;
const WIDTH = PAGE_W - PAD_X * 2;
const FOOTER_TEXT = 7;
const FOOTER_RULE_Y = PAGE_H - PAD_B - FOOTER_TEXT * 1.3 - 2.4 * MM;
/** Content never goes below this line. */
const BOTTOM = FOOTER_RULE_Y - 4 * MM;
const SECTION_GAP = 5 * MM;
const RADIUS = 1.6 * MM;
const HAIR = 0.25 * MM;
const RULE = 0.35 * MM;

const C = {
  p: '#0073ea',
  pd: '#005cc0',
  pl: '#e0efff',
  s: '#4fbf9f',
  sd: '#1e6b55',
  sl: '#e0f5ef',
  a: '#fbbd5e',
  ad: '#8a5a00',
  al: '#fff4e0',
  i: '#0b6699',
  il: '#e6f4fb',
  tx: '#0f172a',
  tx2: '#64748b',
  tx3: '#94a3b8',
  bd: '#e2e8f0',
  sf: '#f8fafc',
} as const;

type Doc = PDFKit.PDFDocument;
type Fonts = Record<PdfFontWeight, string>;

// ============================================================
// Entry point
// ============================================================

/** Lays out a quarterly or annual report as the approved two-page PDF. */
export function renderPeriodicReportPdf(
  input: PeriodicReportPdfInput,
): Promise<Buffer> {
  const PDFDocument = loadPdfKit();
  const doc: Doc = new PDFDocument({
    size: 'LETTER',
    margin: 0,
    autoFirstPage: false,
    bufferPages: true,
    info: {
      Title: `${input.section.name} · ${input.shortTitle} · ${input.club.name ?? ''}`,
      Author: 'SACDIA',
      Subject: input.shortTitle,
    },
  });

  const chunks: Buffer[] = [];
  doc.on('data', (chunk: Buffer) => chunks.push(chunk));
  const ready = new Promise<Buffer>((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });

  new PeriodicReportLayout(doc, input).draw();
  doc.end();
  return ready;
}

// ============================================================
// Layout
// ============================================================

class PeriodicReportLayout {
  private readonly fonts: Fonts;
  private readonly logos = loadBrandLogos();
  private readonly sectionLogo: Buffer | null;
  private readonly t: PeriodicReportPdfInput['t'];
  private y = 0;

  constructor(
    private readonly doc: Doc,
    private readonly input: PeriodicReportPdfInput,
  ) {
    this.fonts = registerPdfFonts(doc);
    this.sectionLogo = loadSectionLogo(input.section.kind);
    this.t = input.t;
  }

  draw(): void {
    this.doc.addPage({ size: 'LETTER', margin: 0 });
    this.drawMasthead();
    this.drawTitle();
    this.drawInfo();
    this.drawSummary();
    this.drawFinances();
    this.drawBoard();
    this.drawMeetings();

    // The quarterly fits the mockup's two pages: what the section did starts
    // page 2. The annual's twelve months already push page 1 over, so it
    // keeps flowing instead of leaving a mostly empty page behind.
    if (this.input.kind === 'quarterly') this.newPage();
    this.drawActivities();
    if (this.input.topAchievers && this.input.topAchievers.length > 0) {
      this.drawTopAchievers();
    }
    this.drawStories();

    this.drawFooters();
  }

  // ── Text primitives ──────────────────────────────────────

  private font(weight: PdfFontWeight, size: number, color: string = C.tx) {
    this.doc.font(this.fonts[weight]).fontSize(size).fillColor(color);
    return this.doc;
  }

  /** One line, clipped with an ellipsis if it does not fit. */
  private line(
    text: string,
    x: number,
    y: number,
    width: number,
    align: 'left' | 'right' | 'center' = 'left',
  ) {
    this.doc.text(text, x, y, {
      width,
      align,
      lineBreak: false,
      ellipsis: true,
      height: this.doc.currentLineHeight(true),
    });
  }

  private textHeight(text: string, width: number): number {
    return this.doc.heightOfString(text, { width, lineGap: 0 });
  }

  /** Ascent of the current font per point of size. */
  private ascent(): number {
    const font = (this.doc as unknown as { _font?: { ascender?: number } })
      ._font;
    return (font?.ascender ?? 900) / 1000;
  }

  private icon(
    name: PdfIconName,
    x: number,
    y: number,
    size: number,
    color: string,
  ) {
    const doc = this.doc;
    doc.save();
    doc.translate(x, y).scale(size / 24);
    doc.lineWidth(1.5).lineCap('round').lineJoin('round').strokeColor(color);
    for (const d of PDF_ICONS[name]) doc.path(d).stroke();
    doc.restore();
  }

  private frame(x: number, y: number, w: number, h: number) {
    this.doc
      .roundedRect(x, y, w, h, RADIUS)
      .lineWidth(HAIR)
      .strokeColor(C.bd)
      .stroke();
  }

  /** Fills `rect` clipped to the rounded frame around it. */
  private fillInFrame(
    frame: [number, number, number, number],
    rect: [number, number, number, number],
    color: string,
  ) {
    const doc = this.doc;
    doc.save();
    doc.roundedRect(...frame, RADIUS).clip();
    doc.rect(...rect).fill(color);
    doc.restore();
  }

  private hline(
    x1: number,
    x2: number,
    y: number,
    color: string = C.bd,
    width = HAIR,
  ) {
    this.doc
      .moveTo(x1, y)
      .lineTo(x2, y)
      .lineWidth(width)
      .strokeColor(color)
      .stroke();
  }

  private vline(x: number, y1: number, y2: number) {
    this.doc
      .moveTo(x, y1)
      .lineTo(x, y2)
      .lineWidth(HAIR)
      .strokeColor(C.bd)
      .stroke();
  }

  // ── Pages ────────────────────────────────────────────────

  /** Starts a page with the compact running header. */
  private newPage() {
    this.doc.addPage({ size: 'LETTER', margin: 0 });
    this.drawRunningHeader();
  }

  /** Breaks the page when `height` does not fit; true when it broke. */
  private ensure(height: number): boolean {
    if (this.y + height <= BOTTOM) return false;
    this.newPage();
    return true;
  }

  private drawMasthead() {
    const doc = this.doc;
    const top = PAD_T;
    const logoH = 13 * MM;
    if (this.logos.iasd) {
      doc.image(this.logos.iasd, LEFT, top, {
        fit: [46.5 * MM, logoH],
        valign: 'center',
      });
    }

    // SACDIA brand: app icon, name and tagline, right aligned.
    const iconSize = 11 * MM;
    this.font('bold', 13, C.pd);
    const nameW = doc.widthOfString('SACDIA', { characterSpacing: 0.78 });
    this.font('regular', 6.8, C.tx2);
    const tagW = Math.max(
      doc.widthOfString(this.t('brand.tagline_1')),
      doc.widthOfString(this.t('brand.tagline_2')),
    );
    const textW = Math.max(nameW, tagW);
    const textX = LEFT + WIDTH - textW;
    const iconX = textX - 2.5 * MM - iconSize;
    const iconY = top + (logoH - iconSize) / 2;
    if (this.logos.sacdia) {
      doc.save();
      doc.roundedRect(iconX, iconY, iconSize, iconSize, iconSize * 0.22).clip();
      doc.image(this.logos.sacdia, iconX, iconY, {
        width: iconSize,
        height: iconSize,
      });
      doc.restore();
    }
    const nameY = top + logoH / 2 - 11;
    this.font('bold', 13, C.pd);
    doc.text('SACDIA', textX, nameY, {
      lineBreak: false,
      characterSpacing: 0.78,
    });
    this.font('regular', 6.8, C.tx2);
    doc.text(this.t('brand.tagline_1'), textX, nameY + 13 + 0.8 * MM, {
      lineBreak: false,
    });
    doc.text(this.t('brand.tagline_2'), textX, nameY + 13 + 0.8 * MM + 8.2, {
      lineBreak: false,
    });

    this.y = top + logoH + 3.5 * MM;
    this.hline(LEFT, LEFT + WIDTH, this.y, C.p, RULE);
  }

  private drawRunningHeader() {
    const doc = this.doc;
    const top = PAD_T;
    const h = 7 * MM;
    if (this.logos.iasd) {
      doc.image(this.logos.iasd, LEFT, top, {
        fit: [25 * MM, h],
        valign: 'center',
      });
    }
    const appSize = 22 * PX;
    if (this.logos.sacdia) {
      const x = LEFT + WIDTH - appSize;
      const y = top + (h - appSize) / 2;
      doc.save();
      doc.roundedRect(x, y, appSize, appSize, appSize * 0.22).clip();
      doc.image(this.logos.sacdia, x, y, { width: appSize, height: appSize });
      doc.restore();
    }

    // Centre: section mark and "Club · Sección · Informe trimestral T3 2026".
    this.font('regular', 7.5, C.tx2);
    const label = this.footerLabel();
    const mark = 14 * PX;
    const textW = Math.min(doc.widthOfString(label), WIDTH - 2 * 30 * MM);
    const groupW = (this.sectionLogo ? mark + 1.6 * MM : 0) + textW;
    let x = LEFT + (WIDTH - groupW) / 2;
    const textY = top + (h - 7.5 * 1.2) / 2;
    if (this.sectionLogo) {
      doc.image(this.sectionLogo, x, top + (h - mark) / 2, {
        fit: [mark, mark],
        align: 'center',
        valign: 'center',
      });
      x += mark + 1.6 * MM;
    }
    this.font('regular', 7.5, C.tx2);
    this.line(label, x, textY, textW);

    this.y = top + h + 2.5 * MM;
    this.hline(LEFT, LEFT + WIDTH, this.y, C.p, RULE);
  }

  private footerLabel(): string {
    return [
      this.input.club.name,
      this.input.section.name,
      this.input.shortTitle,
    ]
      .filter((part): part is string => !!part)
      .join(' · ');
  }

  private drawFooters() {
    const doc = this.doc;
    const range = doc.bufferedPageRange();
    const generated = this.t('footer.generated', {
      date: this.dateTime(this.input.generatedAt),
    });
    const label = this.footerLabel();
    for (let i = range.start; i < range.start + range.count; i++) {
      doc.switchToPage(i);
      this.hline(LEFT, LEFT + WIDTH, FOOTER_RULE_Y, C.p, RULE);
      const textY = FOOTER_RULE_Y + 2.4 * MM;
      const right = `${generated} · ${this.t('footer.page', {
        current: i - range.start + 1,
        total: range.count,
      })}`;
      this.font('regular', FOOTER_TEXT, C.tx2);
      const rightW = doc.widthOfString(right);
      doc.text(right, LEFT + WIDTH - rightW, textY, { lineBreak: false });

      const mark = 14 * PX;
      let x = LEFT;
      if (this.logos.sacdia) {
        doc.save();
        doc.roundedRect(x, textY - 1.5, mark, mark, mark * 0.22).clip();
        doc.image(this.logos.sacdia, x, textY - 1.5, {
          width: mark,
          height: mark,
        });
        doc.restore();
        x += mark + 1.6 * MM;
      }
      this.font('regular', FOOTER_TEXT, C.tx2);
      this.line(label, x, textY, LEFT + WIDTH - rightW - 4 * MM - x);
    }
  }

  // ── Page 1 ───────────────────────────────────────────────

  private drawTitle() {
    const doc = this.doc;
    const top = this.y + 5 * MM;
    const logo = 52 * PX;
    const gap = 3.5 * MM;

    // Status stamp, right, aligned to the bottom of the title.
    const status = this.input.status;
    const stampTitle = status.finalized
      ? this.t('status.finalized')
      : this.t('status.draft');
    const stampDate = status.date
      ? status.finalized
        ? this.date(status.date)
        : this.t('status.calculated', { date: this.date(status.date) })
      : '';
    this.font('semibold', 9);
    const stampTextW = Math.max(
      doc.widthOfString(stampTitle),
      (this.font('regular', 8), doc.widthOfString(stampDate)),
    );
    const iconSize = 14 * PX;
    const padY = 1.8 * MM;
    const padX = 3 * MM;
    const hasIcon = status.finalized;
    const stampW = padX * 2 + (hasIcon ? iconSize + 2 * MM : 0) + stampTextW;
    const stampH = padY * 2 + 9 * 1.15 + (stampDate ? 8 * 1.15 : 0);

    const textX = LEFT + (this.sectionLogo ? logo + gap : 0);
    const textW = LEFT + WIDTH - stampW - 6 * MM - textX;
    this.font('bold', 23, C.pd);
    const h1H = 23;
    this.font('regular', 11, C.tx2);
    const subH = this.textHeight(this.input.subtitle, textW);
    const blockH = Math.max(h1H + 1.6 * MM + subH, this.sectionLogo ? logo : 0);

    if (this.sectionLogo) {
      doc.image(this.sectionLogo, LEFT, top + (blockH - logo) / 2, {
        fit: [logo, logo],
        align: 'center',
        valign: 'center',
      });
    }
    const textTop = top + (blockH - (h1H + 1.6 * MM + subH)) / 2;
    this.font('bold', 23, C.pd);
    this.line(this.input.section.name, textX, textTop - 2, textW);
    this.font('regular', 11, C.tx2);
    doc.text(this.input.subtitle, textX, textTop + h1H + 1.6 * MM, {
      width: textW,
      lineGap: 0,
    });

    const stampX = LEFT + WIDTH - stampW;
    const stampY = top + blockH - stampH;
    this.doc
      .roundedRect(stampX, stampY, stampW, stampH, RADIUS)
      .lineWidth(0.3 * MM)
      .strokeColor(C.bd)
      .stroke();
    let sx = stampX + padX;
    if (hasIcon) {
      this.icon('lock', sx, stampY + (stampH - iconSize) / 2, iconSize, C.tx2);
      sx += iconSize + 2 * MM;
    }
    this.font('semibold', 9, C.tx);
    doc.text(stampTitle, sx, stampY + padY, { lineBreak: false });
    if (stampDate) {
      this.font('regular', 8, C.tx2);
      doc.text(stampDate, sx, stampY + padY + 9 * 1.15, { lineBreak: false });
    }

    this.y = top + blockH;
  }

  private drawInfo() {
    const input = this.input;
    const director = this.directorOf(ClubRole.DIRECTOR);
    const directorLabel =
      director === null
        ? this.t('info.section_director')
        : director.female
          ? this.t('info.section_director_f')
          : this.t('info.section_director_m');
    const unassigned = this.t('board.unassigned');

    // Four columns: Club | Iglesia (2) | Distrito ; Campo local (2) | Director/a de la sección (2).
    const rows: {
      icon: PdfIconName;
      tone: 'p' | 's' | 'i';
      label: string;
      value: string | null;
      span: number;
    }[][] = [
      [
        {
          icon: 'users',
          tone: 'p',
          label: this.t('info.club'),
          value: input.club.name,
          span: 1,
        },
        {
          icon: 'church',
          tone: 'p',
          label: this.t('info.church'),
          value: input.club.church,
          span: 2,
        },
        {
          icon: 'pin',
          tone: 's',
          label: this.t('info.district'),
          value: input.club.district,
          span: 1,
        },
      ],
      [
        {
          icon: 'map',
          tone: 's',
          label: this.t('info.local_field'),
          value: input.club.localField,
          span: 2,
        },
        {
          icon: 'user',
          tone: 'i',
          label: directorLabel,
          value: director?.names ?? unassigned,
          span: 2,
        },
      ],
    ];
    const tones = {
      p: { bg: C.pl, fg: C.pd },
      s: { bg: C.sl, fg: C.sd },
      i: { bg: C.il, fg: C.i },
    };

    const top = this.y + 4 * MM;
    const col = WIDTH / 4;
    const cellH = 2 * MM * 2 + 7 * MM;
    const circle = 7 * MM;
    this.frame(LEFT, top, WIDTH, cellH * rows.length);

    rows.forEach((row, r) => {
      const y = top + r * cellH;
      if (r > 0) this.hline(LEFT, LEFT + WIDTH, y);
      let x = LEFT;
      row.forEach((cell, c) => {
        const w = col * cell.span;
        if (c > 0) this.vline(x, y, y + cellH);
        const cx = x + 2.5 * MM;
        const cy = y + (cellH - circle) / 2;
        const tone = tones[cell.tone];
        this.doc
          .circle(cx + circle / 2, cy + circle / 2, circle / 2)
          .fill(tone.bg);
        const iconSize = 15 * PX;
        this.icon(
          cell.icon,
          cx + (circle - iconSize) / 2,
          cy + (circle - iconSize) / 2,
          iconSize,
          tone.fg,
        );
        const tx = cx + circle + 2 * MM;
        const tw = x + w - 2.5 * MM - tx;
        const textTop = y + (cellH - (7 * 1.2 + 9 * 1.25)) / 2;
        this.font('regular', 7, C.tx2);
        this.line(cell.label, tx, textTop, tw);
        const muted = cell.value === null || cell.value === unassigned;
        this.font('semibold', 9, muted ? C.tx3 : C.tx);
        this.line(cell.value ?? '—', tx, textTop + 7 * 1.2, tw);
        x += w;
      });
    });

    this.y = top + cellH * rows.length;
  }

  /** Section header band: tinted bar, bold title, optional note on the right. */
  private sectionBar(title: string, aside?: string) {
    const doc = this.doc;
    const h = 1.9 * MM * 2 + 11.5;
    doc.roundedRect(LEFT, this.y, WIDTH, h, RADIUS).fill(C.pl);
    this.font('bold', 11.5, C.pd);
    doc.text(title, LEFT + 3 * MM, this.y + 1.9 * MM, { lineBreak: false });
    if (aside) {
      this.font('regular', 8, C.pd);
      doc.fillOpacity(0.8);
      const w = doc.widthOfString(aside);
      doc.text(aside, LEFT + WIDTH - 3 * MM - w, this.y + 1.9 * MM + 2.6, {
        lineBreak: false,
      });
      doc.fillOpacity(1);
    }
    this.y += h + 2.6 * MM;
  }

  private startSection(title: string, bodyHeight: number, aside?: string) {
    this.y += SECTION_GAP;
    // Never strand a band at the bottom of a page.
    if (this.ensure(1.9 * MM * 2 + 11.5 + 2.6 * MM + bodyHeight))
      this.y += SECTION_GAP;
    this.sectionBar(title, aside);
  }

  private drawSummary() {
    const doc = this.doc;
    const input = this.input;
    const kpis = this.kpis();
    const months = input.months;
    const perRow = months.length > 3 ? 4 : 3;
    const monthRows = Math.ceil(months.length / perRow);
    const monthH = 2 * MM * 2 + 8 * 1.3;

    const unit = WIDTH / 5.25;
    const widths = [unit, unit, unit, unit, unit * 1.25];
    const padX = 3 * MM;
    const padY = 2.6 * MM;
    this.font('regular', 7.5);
    const kpiH =
      padY * 2 +
      Math.max(
        ...kpis.map(
          (k, i) =>
            16 +
            0.6 * MM +
            this.textHeight(k.label, widths[i] - padX * 2) +
            (k.meter ? 1 * MM + 1.4 * MM : 0),
        ),
      );
    const note = this.partialNote();
    this.startSection(
      input.kind === 'quarterly'
        ? this.t('summary.title_quarterly')
        : this.t('summary.title_annual'),
      kpiH + 3 * MM + monthH * monthRows + (note ? 12 : 0),
    );

    // KPI strip.
    const top = this.y;
    this.frame(LEFT, top, WIDTH, kpiH);
    let x = LEFT;
    kpis.forEach((kpi, i) => {
      const w = widths[i];
      if (i > 0) this.vline(x, top, top + kpiH);
      const cx = x + padX;
      const cw = w - padX * 2;
      let cy = top + padY;
      this.font('bold', 16, C.tx);
      doc.text(kpi.value, cx, cy, { lineBreak: false });
      if (kpi.of) {
        // Same baseline as the figure: shift by the ascent difference.
        const valueW = doc.widthOfString(kpi.value);
        const ascent = this.ascent();
        this.font('medium', 9, C.tx2);
        doc.text(kpi.of, cx + valueW + 1 * MM, cy + ascent * (16 - 9), {
          lineBreak: false,
        });
      }
      cy += 16 + 0.6 * MM;
      this.font('regular', 7.5, C.tx2);
      doc.text(kpi.label, cx, cy, { width: cw, lineGap: 0 });
      cy += this.textHeight(kpi.label, cw);
      if (kpi.meter) {
        const my = cy + 1 * MM;
        const mh = 1.4 * MM;
        const track = kpi.meter.tone === 's' ? C.sl : C.pl;
        const fill = kpi.meter.tone === 's' ? C.s : C.p;
        doc.roundedRect(cx, my, cw, mh, mh / 2).fill(track);
        const ratio = Math.max(0, Math.min(1, kpi.meter.ratio));
        if (ratio > 0)
          doc
            .roundedRect(cx, my, Math.max(mh, cw * ratio), mh, mh / 2)
            .fill(fill);
      }
      x += w;
    });
    this.y = top + kpiH;

    // One cell per month: was its monthly report delivered?
    const gridTop = this.y + 3 * MM;
    const cellW = WIDTH / perRow;
    this.frame(LEFT, gridTop, WIDTH, monthH * monthRows);
    months.forEach((m, i) => {
      const r = Math.floor(i / perRow);
      const c = i % perRow;
      const cx = LEFT + c * cellW;
      const cy = gridTop + r * monthH;
      if (c > 0) this.vline(cx, cy, cy + monthH);
      if (r > 0 && c === 0) this.hline(LEFT, LEFT + WIDTH, cy);
      const textY = cy + (monthH - 8 * 1.2) / 2;
      const state = this.monthState(m.state);
      this.font(state.weight, 8.5, state.color);
      const w = doc.widthOfString(state.label);
      const right = cx + cellW - 2.6 * MM;
      const tickW = m.state === 'delivered' ? 12 * PX + 1 * MM : 0;
      // Twelve months share four columns: the month name alone fits there.
      this.font('regular', 8, C.tx2);
      this.line(
        perRow > 3
          ? this.monthName(m.year, m.month, true)
          : this.t('summary.month_report', {
              month: this.monthName(m.year, m.month, false),
            }),
        cx + 2.6 * MM,
        textY,
        right - w - tickW - 2 * MM - (cx + 2.6 * MM),
      );
      this.font(state.weight, 8.5, state.color);
      doc.text(state.label, right - w, textY - 0.5, { lineBreak: false });
      if (m.state === 'delivered') {
        const s = 12 * PX;
        this.icon(
          'tick',
          right - w - 1 * MM - s,
          textY - 0.5 + (8.5 * 1.2 - s) / 2,
          s,
          C.sd,
        );
      }
    });
    this.y = gridTop + monthH * monthRows;

    if (note) {
      this.font('regular', 7, C.tx2);
      doc.text(note, LEFT, this.y + 1.4 * MM, { width: WIDTH, lineGap: 0 });
      this.y += 1.4 * MM + this.textHeight(note, WIDTH);
    }
  }

  private kpis(): {
    value: string;
    of?: string;
    label: string;
    meter?: { ratio: number; tone: 'p' | 's' };
  }[] {
    const s = this.input.summary;
    const quarterly = this.input.kind === 'quarterly';
    // A goal of zero is no goal: print the count alone, without a meter.
    const target =
      quarterly && s.baptized.target !== null && s.baptized.target > 0
        ? s.baptized.target
        : null;
    return [
      { value: this.integer(s.members), label: this.t('summary.members') },
      {
        value: this.integer(s.activities),
        label: this.t('summary.activities'),
      },
      {
        value: s.baptized.count === null ? '—' : this.integer(s.baptized.count),
        of:
          target !== null
            ? this.t('summary.of', { total: this.integer(target) })
            : undefined,
        label:
          target !== null
            ? this.t('summary.baptized_target')
            : quarterly
              ? this.t('summary.baptized_quarter')
              : this.t('summary.baptized_year'),
        meter:
          target !== null
            ? { ratio: (s.baptized.count ?? 0) / target, tone: 'p' }
            : undefined,
      },
      {
        value: this.integer(s.honors.completed),
        of: this.t('summary.of', { total: this.integer(s.honors.started) }),
        label: this.t('summary.honors'),
        meter:
          s.honors.started > 0
            ? { ratio: s.honors.completed / s.honors.started, tone: 's' }
            : { ratio: 0, tone: 's' },
      },
      {
        value: s.closingBalance === null ? '—' : this.money(s.closingBalance),
        label: this.t('summary.closing_balance'),
      },
    ];
  }

  private monthState(state: PeriodicPdfMonthState): {
    label: string;
    color: string;
    weight: PdfFontWeight;
  } {
    switch (state) {
      case 'delivered':
        return {
          label: this.t('summary.delivered'),
          color: C.sd,
          weight: 'medium',
        };
      case 'missing':
        return {
          label: this.t('summary.missing'),
          color: C.ad,
          weight: 'medium',
        };
      case 'current':
        return {
          label: this.t('summary.current'),
          color: C.tx2,
          weight: 'regular',
        };
      case 'upcoming':
        return {
          label: this.t('summary.upcoming'),
          color: C.tx3,
          weight: 'regular',
        };
      default:
        return {
          label: this.t('summary.not_applicable'),
          color: C.tx3,
          weight: 'regular',
        };
    }
  }

  /** "Guías Mayores se habilitó el 3 sep 2026; este informe cubre solo septiembre." */
  private partialNote(): string | null {
    const enabledAt = this.input.enabledAt;
    const applicable = this.input.months.filter(
      (m) => m.state !== 'not_applicable',
    );
    if (
      !enabledAt ||
      applicable.length === 0 ||
      applicable.length === this.input.months.length
    ) {
      return null;
    }
    const names = applicable.map((m) => this.monthName(m.year, m.month, false));
    const months =
      names.length === 1
        ? names[0]
        : this.t('summary.months_range', {
            from: names[0],
            to: names[names.length - 1],
          });
    return this.t('summary.partial_note', {
      section: this.input.section.name,
      date: this.date(enabledAt),
      months,
    });
  }

  private drawFinances() {
    const doc = this.doc;
    const f = this.input.finances;
    const months = f.months;
    const boxW = 52 * MM;
    const gap = 4 * MM;
    const tableW = WIDTH - boxW - gap;
    // Twelve months need tighter rows to keep the table on one page.
    const padY = (months?.length ?? 0) > 6 ? 1 * MM : 1.5 * MM;
    const padX = 2 * MM;
    const headH = padY * 2 + 7.5 * 1.3;
    const rowH = padY * 2 + 9 * 1.25 + 0.7 * MM + 1.1 * MM;
    const footH = padY * 2 + 9 * 1.3;
    const rows = months ?? [];
    const tableH = headH + rowH * rows.length + footH;

    this.startSection(
      this.t('finances.title'),
      Math.min(tableH, 120),
      this.t('finances.section_only', { section: this.input.section.name }),
    );

    // Columns: month | income | expenses | net | movements.
    const colW = [0, 26 * MM, 26 * MM, 24 * MM, 12 * MM];
    colW[0] = tableW - colW.slice(1).reduce((a, b) => a + b, 0);
    const colX = colW.reduce<number[]>(
      (acc, w, i) => [...acc, i === 0 ? LEFT : acc[i - 1] + colW[i - 1]],
      [],
    );
    const right = (i: number) => colX[i] + colW[i] - padX;

    let y = this.y;
    let broke = false;
    const header = () => {
      doc.rect(LEFT, y, tableW, headH).fill(C.sf);
      this.font('semibold', 7.5, C.tx2);
      const labels = [
        this.t('finances.month'),
        this.t('finances.income'),
        this.t('finances.expenses'),
        this.t('finances.net'),
        this.t('finances.transactions'),
      ];
      labels.forEach((label, i) => {
        if (i === 0)
          doc.text(label, colX[0] + padX, y + padY, { lineBreak: false });
        else {
          const w = doc.widthOfString(label);
          doc.text(label, right(i) - w, y + padY, { lineBreak: false });
        }
      });
      y += headH;
      this.hline(LEFT, LEFT + tableW, y);
    };
    header();
    // Balance box beside the table, on the table's first page.
    const balanceBottom = this.drawBalanceBox(
      LEFT + tableW + gap,
      this.y,
      boxW,
    );

    const max = Math.max(
      1,
      ...rows.map((m) => Math.max(m.income ?? 0, m.expenses ?? 0)),
    );
    const barMax = 22 * MM;
    const amount = (value: number, i: number, rowTop: number, bar: string) => {
      this.font('regular', 9, C.tx);
      const text = this.money(value);
      const w = doc.widthOfString(text);
      doc.text(text, right(i) - w, rowTop + padY, { lineBreak: false });
      const bw = Math.max(0, (value / max) * barMax);
      if (bw > 0) {
        const bh = 1.1 * MM;
        const by = rowTop + padY + 9 * 1.25 + 0.7 * MM;
        doc
          .roundedRect(
            right(i) - Math.max(bw, bh),
            by,
            Math.max(bw, bh),
            bh,
            bh / 2,
          )
          .fill(bar);
      }
    };
    const net = (
      value: number,
      i: number,
      rowTop: number,
      weight: PdfFontWeight,
    ) => {
      this.font(weight, 9, value > 0 ? C.sd : C.tx);
      const text = this.signedMoney(value);
      const w = doc.widthOfString(text);
      doc.text(text, right(i) - w, rowTop + padY, { lineBreak: false });
    };

    const breakTable = () => {
      this.newPage();
      broke = true;
      y = this.y + SECTION_GAP;
      header();
    };
    for (const m of rows) {
      if (y + rowH > BOTTOM) breakTable();
      this.font('medium', 9, C.tx);
      doc.text(
        this.monthName(m.year, m.month, true),
        colX[0] + padX,
        y + padY,
        { lineBreak: false },
      );
      if (!m.applicable || m.income === null) {
        this.font('regular', 9, C.tx3);
        const label = this.t('finances.not_enabled');
        const w = doc.widthOfString(label);
        doc.text(label, right(4) - w, y + padY, { lineBreak: false });
      } else {
        amount(m.income, 1, y, C.p);
        amount(m.expenses ?? 0, 2, y, C.a);
        net(m.net ?? 0, 3, y, 'regular');
        this.font('regular', 9, C.tx);
        const tx = this.integer(m.transactions ?? 0);
        doc.text(tx, right(4) - doc.widthOfString(tx), y + padY, {
          lineBreak: false,
        });
      }
      y += rowH;
      this.hline(LEFT, LEFT + tableW, y);
    }

    // Totals of the period, never cut from the table into the footer.
    if (y + footH > BOTTOM) breakTable();
    this.hline(LEFT, LEFT + tableW, y, C.tx, RULE);
    this.font('bold', 9, C.tx);
    doc.text(
      this.input.kind === 'quarterly'
        ? this.t('finances.total_quarterly')
        : this.t('finances.total_annual'),
      colX[0] + padX,
      y + padY,
      { lineBreak: false },
    );
    [f.income, f.expenses].forEach((value, k) => {
      this.font('bold', 9, C.tx);
      const text = this.money(value);
      doc.text(text, right(k + 1) - doc.widthOfString(text), y + padY, {
        lineBreak: false,
      });
    });
    net(f.net, 3, y, 'bold');
    this.font('bold', 9, C.tx);
    const totalTx = this.integer(f.transactions);
    doc.text(totalTx, right(4) - doc.widthOfString(totalTx), y + padY, {
      lineBreak: false,
    });
    y += footH;

    this.y = broke ? y : Math.max(y, balanceBottom);
  }

  /** Opening, result and closing balance; returns its bottom edge. */
  private drawBalanceBox(x: number, top: number, w: number): number {
    const doc = this.doc;
    const f = this.input.finances;
    const padX = 2.6 * MM;
    const padY = 2 * MM;
    const rows: {
      label: string;
      value: string;
      end?: boolean;
      positive?: boolean;
    }[] = [
      {
        label: this.t('finances.opening'),
        value: f.opening === null ? '—' : this.money(f.opening),
      },
      {
        label: this.t('finances.result'),
        value: this.signedMoney(f.net),
        positive: f.net > 0,
      },
      {
        label: this.t('finances.closing', {
          date: this.date(f.periodEnd, true),
        }),
        value: f.closing === null ? '—' : this.money(f.closing),
        end: true,
      },
    ];
    const heights = rows.map((row) => {
      this.font(row.end ? 'bold' : 'semibold', row.end ? 11 : 9);
      const valueW = doc.widthOfString(row.value);
      this.font('regular', 7.5);
      const labelH = this.textHeight(row.label, w - padX * 2 - valueW - 2 * MM);
      return padY * 2 + Math.max(labelH, (row.end ? 11 : 9) * 1.2);
    });
    const total = heights.reduce((a, b) => a + b, 0);
    let y = top;
    rows.forEach((row, i) => {
      const h = heights[i];
      if (row.end) this.fillInFrame([x, top, w, total], [x, y, w, h], C.pl);
      if (i > 0) this.hline(x, x + w, y);
      const valueSize = row.end ? 11 : 9;
      this.font(
        row.end ? 'bold' : 'semibold',
        valueSize,
        row.end ? C.pd : row.positive ? C.sd : C.tx,
      );
      const valueW = doc.widthOfString(row.value);
      doc.text(
        row.value,
        x + w - padX - valueW,
        y + (h - valueSize * 1.2) / 2,
        { lineBreak: false },
      );
      this.font('regular', 7.5, row.end ? C.pd : C.tx2);
      const labelW = w - padX * 2 - valueW - 2 * MM;
      const labelH = this.textHeight(row.label, labelW);
      doc.text(row.label, x + padX, y + (h - labelH) / 2, {
        width: labelW,
        lineGap: 0,
      });
      y += h;
    });
    this.frame(x, top, w, total);
    return top + total;
  }

  private drawBoard() {
    const doc = this.doc;
    const rows = this.boardRows();
    const rowH = 1.7 * MM * 2 + 9 * 1.3;
    const perCol = Math.ceil(rows.length / 2);
    this.startSection(this.t('board.title'), rowH * perCol);
    const colGap = 6 * MM;
    const colW = (WIDTH - colGap) / 2;
    rows.forEach((row, i) => {
      const r = Math.floor(i / 2);
      const c = i % 2;
      const x = LEFT + c * (colW + colGap);
      const y = this.y + r * rowH;
      this.font('semibold', 9, row.muted ? C.tx3 : C.tx);
      const value = row.value;
      const vw = Math.min(doc.widthOfString(value), colW * 0.62);
      this.line(value, x + colW - vw, y + 1.7 * MM, vw, 'right');
      this.font('regular', 9, C.tx2);
      this.line(row.label, x, y + 1.7 * MM, colW - vw - 2 * MM);
      this.hline(x, x + colW, y + rowH);
    });
    this.y += rowH * perCol;
  }

  private boardRows(): { label: string; value: string; muted?: boolean }[] {
    const unassigned = this.t('board.unassigned');
    const rows: { label: string; value: string; muted?: boolean }[] = [];
    const push = (role: string, always: boolean) => {
      const holder = this.directorOf(role);
      if (!holder && !always) return;
      rows.push({
        label: this.t(`board.roles.${role}.${holder?.female ? 'f' : 'm'}`),
        value: holder?.names ?? unassigned,
        muted: !holder,
      });
    };
    push(ClubRole.DIRECTOR, true);
    push(ClubRole.DEPUTY_DIRECTOR, true);
    const hasSecretary = !!this.directorOf(ClubRole.SECRETARY);
    const hasTreasurer = !!this.directorOf(ClubRole.TREASURER);
    const hasBoth = !!this.directorOf(ClubRole.SECRETARY_TREASURER);
    // One person can hold both posts; then the separate rows are not owed.
    if (hasBoth && !hasSecretary && !hasTreasurer) {
      push(ClubRole.SECRETARY_TREASURER, true);
    } else {
      push(ClubRole.SECRETARY, true);
      push(ClubRole.TREASURER, true);
      push(ClubRole.SECRETARY_TREASURER, false);
    }
    const staff = this.input.staff;
    if (staff) {
      const instructors = this.input.section.kind === 'master_guides';
      const count = instructors ? staff.instructors : staff.counselors;
      rows.push({
        label: instructors
          ? this.t('board.instructors')
          : this.t('board.counselors'),
        value:
          count === 0
            ? unassigned
            : count === 1
              ? this.t('board.assigned_one')
              : this.t('board.assigned', { count }),
        muted: count === 0,
      });
    }
    return rows;
  }

  /** Holders of a board role; feminine title only when all of them are women. */
  private directorOf(role: string): { names: string; female: boolean } | null {
    const holders = this.input.board.filter((m) => m.role === role && m.name);
    if (holders.length === 0) return null;
    const names = [...new Set(holders.map((m) => m.name))].join(', ');
    return { names, female: holders.every((m) => /^f/i.test(m.gender ?? '')) };
  }

  private drawMeetings() {
    const doc = this.doc;
    const figures = this.input.meetings;
    const perRow = 3;
    const rowsN = Math.ceil(figures.length / perRow);
    const cellH = 2 * MM * 2 + 10 * 1.25;
    this.startSection(this.t('meetings.title'), cellH * rowsN);
    const top = this.y;
    const cellW = WIDTH / perRow;
    this.frame(LEFT, top, WIDTH, cellH * rowsN);
    figures.forEach((fig, i) => {
      const r = Math.floor(i / perRow);
      const c = i % perRow;
      const x = LEFT + c * cellW;
      const y = top + r * cellH;
      if (c > 0) this.vline(x, y, y + cellH);
      if (r > 0 && c === 0) this.hline(LEFT, LEFT + WIDTH, y);
      const value = fig.value ?? '—';
      const muted = fig.muted || fig.value === null;
      this.font(
        muted ? 'regular' : 'bold',
        muted ? 9 : 10,
        muted ? C.tx3 : C.tx,
      );
      const vw = doc.widthOfString(value);
      doc.text(value, x + cellW - 2.6 * MM - vw, y + (cellH - 10 * 1.2) / 2, {
        lineBreak: false,
      });
      this.font('regular', 8, C.tx2);
      this.line(
        fig.label,
        x + 2.6 * MM,
        y + (cellH - 8 * 1.2) / 2,
        cellW - 5.2 * MM - vw - 2 * MM,
      );
    });
    this.y = top + cellH * rowsN;
  }

  // ── Page 2 ───────────────────────────────────────────────

  private drawActivities() {
    const doc = this.doc;
    const { items, total } = this.input.activities;
    const count = items?.length ?? total;
    this.startSection(
      this.input.kind === 'quarterly'
        ? this.t('activities.title_quarterly')
        : this.t('activities.title_annual'),
      40,
      count === 1
        ? this.t('activities.count_one')
        : this.t('activities.count', { count }),
    );

    if (items === null) {
      // Stored before the list existed: say how many, without inventing rows.
      this.font('regular', 9, C.tx2);
      const text = this.t('activities.legacy', { count: total });
      doc.text(text, LEFT, this.y, { width: WIDTH, lineGap: 0 });
      this.y += this.textHeight(text, WIDTH);
      return;
    }
    if (items.length === 0) {
      this.font('regular', 9, C.tx2);
      doc.text(this.t('activities.none'), LEFT, this.y, {
        width: WIDTH,
        lineGap: 0,
      });
      this.y += 9 * 1.3;
      return;
    }

    const padY = 1.15 * MM;
    const padX = 2 * MM;
    const dateW = 16 * MM;
    const attendW = 34 * MM;
    const nameX = LEFT + dateW;
    const nameW = WIDTH - dateW - attendW;
    const headH = 1.5 * MM * 2 + 7.5 * 1.3;
    const tag = this.t('activities.club_wide');
    this.font('regular', 6.8);
    const tagW = doc.widthOfString(tag) + 1.4 * MM * 2;
    const tagH = 6.8 * 1.2 + 0.3 * MM * 2;

    const header = () => {
      doc.rect(LEFT, this.y, WIDTH, headH).fill(C.sf);
      this.font('semibold', 7.5, C.tx2);
      doc.text(this.t('activities.date'), LEFT + padX, this.y + 1.5 * MM, {
        lineBreak: false,
      });
      doc.text(this.t('activities.name'), nameX + padX, this.y + 1.5 * MM, {
        lineBreak: false,
      });
      const at = this.t('activities.attendees');
      doc.text(
        at,
        LEFT + WIDTH - padX - doc.widthOfString(at),
        this.y + 1.5 * MM,
        { lineBreak: false },
      );
      this.y += headH;
      this.hline(LEFT, LEFT + WIDTH, this.y);
    };
    header();

    for (const item of items) {
      const innerW = nameW - padX * 2;
      this.font('regular', 9);
      const inline =
        !item.club_wide ||
        doc.widthOfString(item.name) + 1.6 * MM + tagW <= innerW;
      const nameH = this.textHeight(
        item.name,
        item.club_wide && inline ? innerW - tagW - 1.6 * MM : innerW,
      );
      const rowH =
        padY * 2 + nameH + (item.club_wide && !inline ? tagH + 0.6 * MM : 0);
      if (this.y + rowH > BOTTOM) {
        this.newPage();
        this.y += SECTION_GAP;
        header();
      }
      const y = this.y + padY;
      this.font('regular', 9, C.tx2);
      doc.text(this.activityDate(item.date), LEFT + padX, y, {
        lineBreak: false,
      });
      this.font('regular', 9, C.tx);
      doc.text(item.name, nameX + padX, y, {
        width: item.club_wide && inline ? innerW - tagW - 1.6 * MM : innerW,
        lineGap: 0,
      });
      if (item.club_wide) {
        const tx = inline
          ? nameX + padX + doc.widthOfString(item.name) + 1.6 * MM
          : nameX + padX;
        const ty = inline ? y + (9 * 1.2 - tagH) / 2 : y + nameH + 0.6 * MM;
        doc.roundedRect(tx, ty, tagW, tagH, tagH / 2).fillAndStroke(C.sf, C.bd);
        doc.lineWidth(0.2 * MM);
        this.font('regular', 6.8, C.tx2);
        doc.text(tag, tx + 1.4 * MM, ty + 0.3 * MM + 0.4, { lineBreak: false });
      }
      this.font('regular', 9, item.attendees === null ? C.tx3 : C.tx);
      const at = item.attendees === null ? '—' : this.integer(item.attendees);
      doc.text(at, LEFT + WIDTH - padX - doc.widthOfString(at), y, {
        lineBreak: false,
      });
      this.y += rowH;
      this.hline(LEFT, LEFT + WIDTH, this.y);
    }
  }

  private drawTopAchievers() {
    const doc = this.doc;
    const rows = this.input.topAchievers ?? [];
    const rowH = 1.7 * MM * 2 + 9 * 1.3;
    this.startSection(this.t('top.title'), rowH * Math.min(rows.length, 3));
    for (const row of rows) {
      this.ensure(rowH);
      const value =
        row.honors_count === 1
          ? this.t('top.honors_one')
          : this.t('top.honors', { count: row.honors_count });
      this.font('semibold', 9, C.tx);
      const vw = doc.widthOfString(value);
      doc.text(value, LEFT + WIDTH - vw, this.y + 1.7 * MM, {
        lineBreak: false,
      });
      this.font('regular', 9, C.tx);
      this.line(row.name, LEFT, this.y + 1.7 * MM, WIDTH - vw - 4 * MM);
      this.y += rowH;
      this.hline(LEFT, LEFT + WIDTH, this.y);
    }
  }

  private drawStories() {
    const doc = this.doc;
    const columns = this.input.stories;
    const gap = 4 * MM;
    const colW = (WIDTH - gap * (columns.length - 1)) / columns.length;
    const monthW = 19 * MM;
    const textW = colW - monthW - 2 * MM;
    const itemGap = 1.8 * MM;

    const itemHeight = (entry: MonthlyTextEntry, width: number) => {
      this.font('regular', 9);
      return this.textHeight(entry.text, width);
    };
    const columnHeight = (items: MonthlyTextEntry[], width: number) =>
      9.5 * 1.3 +
      1.6 * MM +
      items.reduce((sum, e) => sum + itemHeight(e, width) + itemGap * 2, 0);

    const empty = columns.every((col) => !col.items || col.items.length === 0);
    const tallest = Math.max(
      ...columns.map((col) => columnHeight(col.items ?? [], textW)),
    );
    this.startSection(
      this.t('stories.title'),
      empty ? 12 : Math.min(tallest, 80),
    );
    if (empty) {
      this.font('regular', 9, C.tx2);
      doc.text(this.t('stories.empty'), LEFT, this.y, {
        width: WIDTH,
        lineGap: 0,
      });
      this.y += 9 * 1.3;
      return;
    }

    const drawEntry = (
      entry: MonthlyTextEntry,
      x: number,
      y: number,
      width: number,
      last: boolean,
    ) => {
      this.font('semibold', 9, C.pd);
      doc.text(this.monthName(entry.year, entry.month, true), x, y, {
        width: monthW,
        lineGap: 0,
      });
      this.font('regular', 9, C.tx);
      doc.text(entry.text, x + monthW + 2 * MM, y, { width, lineGap: 0 });
      const h = itemHeight(entry, width);
      if (!last) this.hline(x, x + monthW + 2 * MM + width, y + h + itemGap);
      return h + itemGap * 2;
    };

    if (this.y + tallest <= BOTTOM) {
      // Side by side, as in the mockup.
      const top = this.y;
      let bottom = top;
      columns.forEach((col, i) => {
        const x = LEFT + i * (colW + gap);
        let y = top;
        this.font('bold', 9.5, C.tx);
        doc.text(col.label, x, y, { lineBreak: false });
        y += 9.5 * 1.3 + 1.6 * MM;
        const items = col.items ?? [];
        if (items.length === 0) {
          this.font('regular', 9, C.tx3);
          doc.text('—', x, y, { lineBreak: false });
          y += 9 * 1.3;
        }
        items.forEach((entry, k) => {
          y += drawEntry(entry, x, y, textW, k === items.length - 1);
        });
        bottom = Math.max(bottom, y);
      });
      this.y = bottom;
      return;
    }

    // Too long for the page: one column after the other, breaking between entries.
    const wide = WIDTH - monthW - 2 * MM;
    columns.forEach((col) => {
      this.ensure(9.5 * 1.3 + 1.6 * MM + 30);
      this.font('bold', 9.5, C.tx);
      doc.text(col.label, LEFT, this.y, { lineBreak: false });
      this.y += 9.5 * 1.3 + 1.6 * MM;
      const items = col.items ?? [];
      if (items.length === 0) {
        this.font('regular', 9, C.tx3);
        doc.text('—', LEFT, this.y, { lineBreak: false });
        this.y += 9 * 1.3 + 2 * MM;
      }
      items.forEach((entry, k) => {
        this.ensure(itemHeight(entry, wide) + itemGap);
        this.y += drawEntry(entry, LEFT, this.y, wide, k === items.length - 1);
      });
      this.y += 2 * MM;
    });
  }

  // ── Formatting ───────────────────────────────────────────

  private integer(value: number): string {
    return value.toLocaleString(this.input.locale, {
      maximumFractionDigits: 0,
    });
  }

  private money(value: number): string {
    const abs = Math.abs(value).toLocaleString(this.input.locale, {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
    return value < 0 ? `-$${abs}` : `$${abs}`;
  }

  private signedMoney(value: number): string {
    if (value > 0) return `+${this.money(value)}`;
    if (value < 0) return this.money(value);
    return this.money(0);
  }

  /** "julio" or, capitalized, "Julio". */
  private monthName(year: number, month: number, capitalize: boolean): string {
    const name = new Date(Date.UTC(year, month - 1, 15)).toLocaleString(
      this.input.locale,
      {
        month: 'long',
        timeZone: 'UTC',
      },
    );
    return capitalize
      ? name.charAt(0).toLocaleUpperCase(this.input.locale) + name.slice(1)
      : name;
  }

  /** "8 oct 2026"; `utcDate` for DATE columns stored as UTC midnight. */
  private date(value: Date, utcDate = false): string {
    return value
      .toLocaleDateString(this.input.locale, {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
        timeZone: utcDate ? 'UTC' : PERIODIC_REPORTS_TIMEZONE,
      })
      .replace(/\./g, '');
  }

  /** "8 oct 2026, 03:00". */
  private dateTime(value: Date): string {
    const time = value.toLocaleTimeString(this.input.locale, {
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
      timeZone: PERIODIC_REPORTS_TIMEZONE,
    });
    return `${this.date(value)}, ${time}`;
  }

  /** "5 jul" from a YYYY-MM-DD activity date. */
  private activityDate(value: string): string {
    const [y, m, d] = value.split('-').map(Number);
    if (!y || !m || !d) return value;
    return new Date(Date.UTC(y, m - 1, d))
      .toLocaleDateString(this.input.locale, {
        day: 'numeric',
        month: 'short',
        timeZone: 'UTC',
      })
      .replace(/\./g, '');
  }
}
