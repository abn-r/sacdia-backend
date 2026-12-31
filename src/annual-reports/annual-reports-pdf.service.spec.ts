import { AnnualReportsPdfService } from './annual-reports-pdf.service';
import { loadPdfKit } from '../common/utils/pdfkit-loader';
import {
  AppBadRequestException,
  AppNotFoundException,
} from '../common/errors/app.exception';

// Jest stubs fontkit (ESM only), so Geist cannot be embedded: use the built-in
// fonts, which the renderer already falls back to.
jest.mock('../common/pdf/pdf-fonts', () => ({
  registerPdfFonts: () => ({
    regular: 'Helvetica',
    medium: 'Helvetica',
    semibold: 'Helvetica-Bold',
    bold: 'Helvetica-Bold',
  }),
}));

const NS = 'periodic_report_pdf.';

const countPages = (pdf: Buffer): number =>
  (pdf.toString('latin1').match(/\/Type \/Page(?!s)/g) ?? []).length;

/** Records every string passed to `doc.text` while `run` generates the PDF. */
async function captureText(run: () => Promise<unknown>): Promise<string[]> {
  const proto = loadPdfKit().prototype;
  const original = proto.text;
  const lines: string[] = [];
  proto.text = function (this: unknown, text: unknown, ...rest: unknown[]) {
    if (typeof text === 'string') lines.push(text);
    return original.call(this, text, ...rest);
  };
  try {
    await run();
  } finally {
    proto.text = original;
  }
  return lines;
}

const emptyMonthly = (): Record<string, unknown> => ({
  months_submitted: 0,
  months_covered: [],
  planning_meetings: null,
  parent_meetings: null,
  baptized_this_year: null,
  total_baptized: null,
  annual_achievements_description: null,
  community_service_description: null,
  all_investitures_completed: null,
  camporees_attended: 0,
});

/** 2025: a past year, so month states never depend on today's date. */
const baseReport = (overrides: Record<string, unknown> = {}) => ({
  annual_report_id: 1,
  status: 'draft',
  finalized_at: null,
  modified_at: new Date('2026-01-02T12:00:00Z'),
  auto_generated_at: new Date('2026-01-01T12:00:00Z'),
  club: {
    name: 'Club Orión',
    churches: { name: 'Iglesia Central' },
    districts: { name: 'Distrito Norte' },
    local_fields: { name: 'Campo Local Sur' },
  },
  club_section: {
    created_at: new Date('2024-01-10T00:00:00Z'),
    club_types: { name: 'Conquistadores' },
  },
  ecclesiastical_year: {
    start_date: new Date('2025-01-01T00:00:00.000Z'),
    end_date: new Date('2025-12-31T00:00:00.000Z'),
  },
  computed_data: {
    year_label: '2025',
    member_count: 10,
    months_reported: 4,
    directiva: [] as Record<string, unknown>[],
    staff: null as unknown,
    honors: { started: 4, completed: 2 },
    activities: { total: 3 } as Record<string, unknown>,
    finances: {
      opening_balance: 35,
      income: 120,
      expenses: 120,
      balance: 5,
      total_balance: 40,
      transactions: 5,
    } as Record<string, unknown>,
    top_achievers: [] as Record<string, unknown>[],
    monthly_data: emptyMonthly(),
  } as Record<string, any>,
  ...overrides,
});

const withData = (patch: Record<string, unknown>) => {
  const report = baseReport();
  Object.assign(report.computed_data, patch);
  return report;
};

function buildService(report: Record<string, unknown> | null) {
  const prisma = {
    annual_reports: { findUnique: jest.fn().mockResolvedValue(report) },
  };
  const i18n = {
    translate: jest.fn(
      (key: string, opts?: { args?: Record<string, unknown> }) =>
        opts?.args ? `${key} ${JSON.stringify(opts.args)}` : key,
    ),
  };
  const service = new AnnualReportsPdfService(
    prisma as any,
    i18n as any,
    { getCurrentLocale: () => 'es' } as any,
  );
  return { service, i18n, prisma };
}

const render = async (report: Record<string, unknown>) => {
  const { service, i18n } = buildService(report);
  const lines = await captureText(() => service.generatePdf(1));
  return { lines, i18n };
};

const shortTitleLabel = async (report: Record<string, unknown>) => {
  const { i18n } = await render(report);
  const call = i18n.translate.mock.calls.find(
    ([key]) => key === `${NS}short.annual`,
  );
  return call?.[1]?.args?.label;
};

describe('AnnualReportsPdfService guards', () => {
  it('throws not found when the report does not exist', async () => {
    const { service } = buildService(null);

    await expect(service.generatePdf(1)).rejects.toBeInstanceOf(
      AppNotFoundException,
    );
  });

  it('throws not ready when the report has no computed data', async () => {
    const { service } = buildService(baseReport({ computed_data: null }));

    await expect(service.generatePdf(1)).rejects.toBeInstanceOf(
      AppBadRequestException,
    );
  });
});

describe('AnnualReportsPdfService year label', () => {
  it('labels the PDF by the UTC start year when computed data has no label, whatever the server timezone', async () => {
    const originalTz = process.env.TZ;
    process.env.TZ = 'America/Mexico_City';
    try {
      const report = baseReport();
      delete report.computed_data.year_label;

      expect(await shortTitleLabel(report)).toBe('2025');
    } finally {
      process.env.TZ = originalTz;
    }
  });

  it('shows a single year for reports stored with an equal range', async () => {
    expect(await shortTitleLabel(withData({ year_label: '2026–2026' }))).toBe(
      '2026',
    );
  });

  it('keeps a real range', async () => {
    expect(await shortTitleLabel(withData({ year_label: '2025–2026' }))).toBe(
      '2025–2026',
    );
  });

  it('shows a range from the ecclesiastical year when it spans two years', async () => {
    const report = baseReport({
      ecclesiastical_year: {
        start_date: new Date('2025-07-01T00:00:00.000Z'),
        end_date: new Date('2026-06-30T00:00:00.000Z'),
      },
    });
    delete report.computed_data.year_label;

    expect(await shortTitleLabel(report)).toBe('2025-2026');
  });

  it('prints the year and its first and last month in the subtitle', async () => {
    const { lines } = await render(baseReport());

    expect(lines).toContain(
      `${NS}subtitle.annual {"label":"2025","from":"${NS}subtitle.month_year {\\"month\\":\\"enero\\",\\"year\\":2025}","to":"${NS}subtitle.month_year {\\"month\\":\\"diciembre\\",\\"year\\":2025}"}`,
    );
  });
});

describe('AnnualReportsPdfService pagination', () => {
  it('fits two pages and numbers the footer of every page', async () => {
    const { service, i18n } = buildService(baseReport());

    const pages = countPages(await service.generatePdf(1));

    expect(pages).toBe(2);
    const footerArgs = i18n.translate.mock.calls
      .filter(([key]) => key === `${NS}footer.page`)
      .map(([, opts]) => opts?.args);
    expect(footerArgs).toEqual(
      Array.from({ length: pages }, (_, i) => ({
        current: i + 1,
        total: pages,
      })),
    );
  });

  it('puts the annual summary and totals on the first page and activities after', async () => {
    const { lines } = await render(baseReport());
    const at = (label: string) =>
      lines.findIndex((l) => l.startsWith(`${NS}${label}`));

    expect(at('summary.title_annual')).toBeGreaterThan(-1);
    expect(at('summary.title_annual')).toBeLessThan(at('finances.title'));
    expect(at('meetings.title')).toBeLessThan(at('activities.title_annual'));
    expect(lines).toContain(`${NS}finances.total_annual`);
  });
});

describe('AnnualReportsPdfService board and info', () => {
  const holders = (rows: [string, string, string | null][]) =>
    rows.map(([role, name, gender], i) => ({
      role,
      user_id: String(i),
      name,
      gender,
    }));

  it('uses gendered labels, "unassigned" and a section director label without a club director block', async () => {
    const { lines } = await render(
      withData({
        directiva: holders([
          ['director', 'Lucía Herrera', 'F'],
          ['deputy-director', 'Mateo Herrera', 'M'],
        ]),
      }),
    );

    expect(lines).toEqual(
      expect.arrayContaining([
        `${NS}info.section_director_f`,
        `${NS}board.roles.director.f`,
        `${NS}board.roles.deputy-director.m`,
        `${NS}board.roles.secretary.m`,
        `${NS}board.roles.treasurer.m`,
      ]),
    );
    // Secretary and treasurer.
    expect(lines.filter((l) => l === `${NS}board.unassigned`)).toHaveLength(2);
    expect(lines.join('\n')).not.toMatch(/club_director/);
  });

  it('merges secretary and treasurer when only a secretary-treasurer exists', async () => {
    const { lines } = await render(
      withData({
        directiva: holders([['secretary-treasurer', 'Carla Mena', 'F']]),
      }),
    );

    expect(lines).toContain(`${NS}board.roles.secretary-treasurer.f`);
    expect(lines).not.toContain(`${NS}board.roles.secretary.m`);
  });

  it('counts instructors for master guides and counselors otherwise', async () => {
    const guides = withData({ staff: { counselors: 3, instructors: 2 } });
    guides.club_section.club_types.name = 'Guías Mayores';
    const pathfinders = withData({ staff: { counselors: 3, instructors: 2 } });

    const g = await render(guides);
    const p = await render(pathfinders);

    expect(g.lines).toContain(`${NS}board.instructors`);
    expect(g.lines).toContain(`${NS}board.assigned {"count":2}`);
    expect(p.lines).toContain(`${NS}board.counselors`);
    expect(p.lines).toContain(`${NS}board.assigned {"count":3}`);
  });
});

describe('AnnualReportsPdfService month states', () => {
  it('marks delivered, missing and not applicable months, with a partial note', async () => {
    const report = withData({
      months_applicable: [
        { year: 2025, month: 10 },
        { year: 2025, month: 11 },
        { year: 2025, month: 12 },
      ],
    });
    report.computed_data.monthly_data.months_covered = [
      { year: 2025, month: 10 },
    ];

    const { lines } = await render(report);

    expect(lines.filter((l) => l === `${NS}summary.delivered`)).toHaveLength(1);
    expect(lines.filter((l) => l === `${NS}summary.missing`)).toHaveLength(2);
    expect(
      lines.filter((l) => l === `${NS}summary.not_applicable`),
    ).toHaveLength(9);
    const note = lines.find((l) => l.startsWith(`${NS}summary.partial_note`));
    expect(note).toContain('"months":"');
    expect(note).toContain('"section":"Conquistadores"');
  });

  it('prints no partial note when every month applies', async () => {
    const { lines } = await render(baseReport());

    expect(lines.some((l) => l.startsWith(`${NS}summary.partial_note`))).toBe(
      false,
    );
  });
});

describe('AnnualReportsPdfService summary and finances', () => {
  it('always labels the baptized KPI as the year figure, with no target', async () => {
    const { lines } = await render(
      withData({
        monthly_data: { ...emptyMonthly(), baptized_this_year: 5 },
      }),
    );

    expect(lines).toContain(`${NS}summary.baptized_year`);
    expect(lines).not.toContain(`${NS}summary.baptized_target`);
    expect(lines).not.toContain(`${NS}summary.baptized_quarter`);
  });

  it('prints the totals and the balance box with the closing date of the year', async () => {
    const { lines } = await render(baseReport());

    expect(lines).toEqual(
      expect.arrayContaining([
        `${NS}finances.total_annual`,
        '$120.00',
        '+$5.00',
        `${NS}finances.opening`,
        '$35.00',
        `${NS}finances.closing {"date":"31 dic 2025"}`,
        '$40.00',
      ]),
    );
  });

  it('prints per-month rows, "not enabled" and negative nets with a minus', async () => {
    const report = withData({});
    report.computed_data.finances.months = [
      {
        year: 2025,
        month: 1,
        applicable: false,
        income: null,
        expenses: null,
        net: null,
        transactions: null,
      },
      {
        year: 2025,
        month: 2,
        applicable: true,
        income: 10,
        expenses: 860,
        net: -850,
        transactions: 2,
      },
    ];

    const { lines } = await render(report);

    expect(lines).toContain(`${NS}finances.not_enabled`);
    expect(lines).toContain('-$850.00');
    expect(lines).toContain('Febrero');
  });
});

describe('AnnualReportsPdfService meetings', () => {
  it('prints the months reported against the months that apply to the section', async () => {
    const { lines } = await render(
      withData({
        months_reported: 2,
        months_applicable: [
          { year: 2025, month: 9 },
          { year: 2025, month: 10 },
          { year: 2025, month: 11 },
        ],
      }),
    );

    expect(lines).toContain(`${NS}meetings.months_reported`);
    expect(lines).toContain(`${NS}meetings.of {"count":"2","total":"3"}`);
  });

  it('prints the annual figures and the investitures flag', async () => {
    const { lines } = await render(
      withData({
        monthly_data: {
          ...emptyMonthly(),
          planning_meetings: 21,
          parent_meetings: 22,
          total_baptized: 23,
          all_investitures_completed: true,
        },
      }),
    );

    expect(lines).toEqual(
      expect.arrayContaining([
        `${NS}meetings.total_baptized`,
        `${NS}meetings.investitures`,
        '21',
        '22',
        '23',
        `${NS}meetings.yes`,
      ]),
    );
  });

  it('prints "no" for investitures not completed and a dash for none', async () => {
    const no = await render(
      withData({
        monthly_data: {
          ...emptyMonthly(),
          all_investitures_completed: false,
        },
      }),
    );
    const none = await render(baseReport());

    expect(no.lines).toContain(`${NS}meetings.no`);
    expect(none.lines).not.toContain(`${NS}meetings.no`);
    expect(none.lines).not.toContain(`${NS}meetings.yes`);
    expect(none.lines).toContain('—');
  });

  it('prints "not applicable" for the parents of master guides', async () => {
    const report = withData({
      monthly_data: { ...emptyMonthly(), parent_meetings: 22 },
    });
    report.club_section.club_types.name = 'Guías Mayores';

    const { lines } = await render(report);

    expect(lines).toContain(`${NS}meetings.not_applicable`);
    expect(lines).not.toContain('22');
  });
});

describe('AnnualReportsPdfService activities', () => {
  it('lists the activities, tagging club-wide ones and dashing missing attendees', async () => {
    const { lines } = await render(
      withData({
        activities: {
          total: 2,
          items: [
            {
              activity_id: 1,
              date: '2025-07-05',
              name: 'Campamento de zona',
              club_wide: false,
              attendees: 12,
            },
            {
              activity_id: 2,
              date: '2025-10-20',
              name: 'Feria de especialidades',
              club_wide: true,
              attendees: null,
            },
          ],
        },
      }),
    );

    expect(lines).toEqual(
      expect.arrayContaining([
        '5 jul',
        'Campamento de zona',
        '12',
        '20 oct',
        'Feria de especialidades',
        '—',
      ]),
    );
    expect(lines.filter((l) => l === `${NS}activities.club_wide`)).toHaveLength(
      1,
    );
  });

  it('prints the legacy note without an item list and "none" for an empty one', async () => {
    const legacy = await render(baseReport());
    const empty = await render(
      withData({ activities: { total: 0, items: [] } }),
    );

    expect(legacy.lines).toContain(`${NS}activities.legacy {"count":3}`);
    expect(empty.lines).toContain(`${NS}activities.none`);
  });
});

describe('AnnualReportsPdfService top achievers and stories', () => {
  it('prints the top achievers under their own title, with no ranking anywhere', async () => {
    const { lines, i18n } = await render(
      withData({
        ranking_percentile: 80,
        top_achievers: [
          { user_id: 'u1', name: 'Ana Pérez', honors_count: 3 },
          { user_id: 'u2', name: 'Beto Ríos', honors_count: 1 },
        ],
      }),
    );

    expect(lines).toEqual(
      expect.arrayContaining([
        `${NS}top.title`,
        'Ana Pérez',
        `${NS}top.honors {"count":3}`,
        'Beto Ríos',
        `${NS}top.honors_one`,
      ]),
    );
    expect(lines.join('\n')).not.toMatch(/ranking|80%/i);
    expect(
      i18n.translate.mock.calls.some(([key]) => /ranking/i.test(key)),
    ).toBe(false);
  });

  it('omits the top achievers section when there are none', async () => {
    const { lines } = await render(baseReport());

    expect(lines).not.toContain(`${NS}top.title`);
  });

  it('prints achievements and community service as story columns', async () => {
    const { lines } = await render(
      withData({
        monthly_data: {
          ...emptyMonthly(),
          annual_achievements_description: [
            { year: 2025, month: 6, text: 'Investidura de nuevos miembros' },
          ],
          community_service_description: [
            { year: 2025, month: 8, text: 'Limpieza de parques' },
          ],
        },
      }),
    );

    expect(lines).toEqual(
      expect.arrayContaining([
        `${NS}stories.achievements`,
        `${NS}stories.community_service`,
        'Junio',
        'Investidura de nuevos miembros',
        'Agosto',
        'Limpieza de parques',
      ]),
    );
    expect(lines).not.toContain(`${NS}stories.participation`);
  });
});

describe('AnnualReportsPdfService legacy reports', () => {
  it('still renders a report without monthly_data, staff or finance months', async () => {
    const report = baseReport();
    delete report.computed_data.monthly_data;
    const { service } = buildService(report);

    await expect(service.generatePdf(1)).resolves.toBeInstanceOf(Buffer);
  });

  it('still renders a report with empty computed data', async () => {
    const { service } = buildService(baseReport({ computed_data: {} }));

    await expect(service.generatePdf(1)).resolves.toBeInstanceOf(Buffer);
  });
});

describe('AnnualReportsPdfService labels', () => {
  it('has no hard-coded Spanish: every label is a key, fixture data, a number, money, a date or a dash', async () => {
    const { lines } = await render(
      withData({
        directiva: [
          {
            role: 'director',
            user_id: '1',
            name: 'Lucía Herrera',
            gender: 'F',
          },
        ],
        staff: { counselors: 2, instructors: 0 },
        top_achievers: [{ user_id: 'u1', name: 'Ana Pérez', honors_count: 3 }],
        monthly_data: {
          ...emptyMonthly(),
          planning_meetings: 2,
          all_investitures_completed: true,
          annual_achievements_description: [
            { year: 2025, month: 6, text: 'Investidura de nuevos miembros' },
          ],
        },
      }),
    );

    const data = new Set([
      'Club Orión',
      'Iglesia Central',
      'Distrito Norte',
      'Campo Local Sur',
      'Conquistadores',
      'Lucía Herrera',
      'Ana Pérez',
      'Investidura de nuevos miembros',
      'SACDIA',
      '—',
    ]);
    const months =
      /^(Enero|Febrero|Marzo|Abril|Mayo|Junio|Julio|Agosto|Septiembre|Octubre|Noviembre|Diciembre)$/;
    const formatted = /^[+-]?\$?[\d.,]+$|^\d{1,2} [a-zñ]{3,4}( \d{4})?$/;
    const stray = lines.filter(
      (l) =>
        l.trim() !== '' &&
        !l.startsWith(NS) &&
        !data.has(l) &&
        !months.test(l) &&
        !formatted.test(l) &&
        !/^Club Orión · /.test(l),
    );
    expect(stray).toEqual([]);
  });
});

describe('AnnualReportsPdfService download filename', () => {
  it('names the file after the type of THIS section, not every type of the club', async () => {
    const { service, prisma } = buildService({
      computed_data: { year_label: '2025-2026' },
      ecclesiastical_year: null,
      club: { name: 'Club Orión' },
      club_section: { club_types: { name: 'Guías Mayores' } },
    });

    await expect(service.resolveDownloadFilename(1)).resolves.toBe(
      'informe-anual-Club-Orion-Guias-Mayores-2025-2026.pdf',
    );
    expect(prisma.annual_reports.findUnique.mock.calls[0][0].select).toEqual(
      expect.objectContaining({ club_section: expect.anything() }),
    );
  });

  it('falls back to a numbered name when the report does not exist', async () => {
    const { service } = buildService(null);

    await expect(service.resolveDownloadFilename(7)).resolves.toBe(
      'informe-anual-7.pdf',
    );
  });
});
