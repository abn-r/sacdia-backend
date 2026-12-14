import { QuarterlyReportsPdfService } from './quarterly-reports-pdf.service';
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

function buildService(report: Record<string, unknown> | null) {
  const prisma = {
    quarterly_reports: { findUnique: jest.fn().mockResolvedValue(report) },
  };
  const i18n = {
    translate: jest.fn(
      (key: string, opts?: { args?: Record<string, unknown> }) =>
        opts?.args ? `${key} ${JSON.stringify(opts.args)}` : key,
    ),
  };
  const translationService = { getCurrentLocale: () => 'es' };
  const service = new QuarterlyReportsPdfService(
    prisma as any,
    i18n as any,
    translationService as any,
  );
  return { service, i18n };
}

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
  youth_council_attendance: null,
  church_board_attendance: null,
  soul_target: null,
  baptized_this_quarter: null,
  club_participation_description: null,
  community_service_description: null,
  certificates_delivered: null,
  camporees_attended: 0,
});

const financeMonths = () => [
  {
    year: 2025,
    month: 1,
    applicable: true,
    income: 100,
    expenses: 40,
    net: 60,
    transactions: 3,
  },
  {
    year: 2025,
    month: 2,
    applicable: true,
    income: 20,
    expenses: 80,
    net: -60,
    transactions: 2,
  },
  {
    year: 2025,
    month: 3,
    applicable: true,
    income: 0,
    expenses: 0,
    net: 0,
    transactions: 0,
  },
];

/** Q1 2025: a past period, so month states never depend on today's date. */
const baseReport = (overrides: Record<string, unknown> = {}) => ({
  quarterly_report_id: 1,
  quarter: 1,
  year: 2025,
  ecclesiastical_year: {
    start_date: new Date('2025-01-01T00:00:00Z'),
    end_date: new Date('2025-12-31T00:00:00Z'),
  },
  status: 'draft',
  finalized_at: null,
  modified_at: new Date('2025-04-02T12:00:00Z'),
  auto_generated_at: new Date('2025-04-01T12:00:00Z'),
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
  computed_data: {
    member_count: 10,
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
      months: financeMonths(),
    } as Record<string, unknown>,
    monthly_data: emptyMonthly(),
  } as Record<string, any>,
  ...overrides,
});

const withData = (patch: Record<string, unknown>) => {
  const report = baseReport();
  Object.assign(report.computed_data, patch);
  return report;
};

const render = async (report: Record<string, unknown>) => {
  const { service, i18n } = buildService(report);
  const lines = await captureText(() => service.generatePdf(1));
  return { lines, i18n };
};

describe('QuarterlyReportsPdfService guards', () => {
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

  it('prints a draft never computed from the live figures it is given', async () => {
    const stored = baseReport();
    const { service } = buildService(baseReport({ computed_data: null }));

    expect(
      countPages(await service.generatePdf(1, stored.computed_data as any)),
    ).toBeGreaterThan(0);
  });
});

describe('QuarterlyReportsPdfService pagination', () => {
  it('lays a normal report out on two pages', async () => {
    const { service } = buildService(baseReport());

    expect(countPages(await service.generatePdf(1))).toBe(2);
  });

  it('numbers the footer of each page with current and total', async () => {
    const { service, i18n } = buildService(baseReport());

    await service.generatePdf(1);

    const footerArgs = i18n.translate.mock.calls
      .filter(([key]) => key === `${NS}footer.page`)
      .map(([, opts]) => opts?.args);
    expect(footerArgs).toEqual([
      { current: 1, total: 2 },
      { current: 2, total: 2 },
    ]);
  });

  it('puts summary, finances, board and meetings before the activities', async () => {
    const { lines } = await render(baseReport());
    const at = (label: string) =>
      lines.findIndex((l) => l.startsWith(`${NS}${label}`));

    expect(at('summary.title_quarterly')).toBeGreaterThan(-1);
    expect(at('summary.title_quarterly')).toBeLessThan(at('finances.title'));
    expect(at('finances.title')).toBeLessThan(at('board.title'));
    expect(at('board.title')).toBeLessThan(at('meetings.title'));
    expect(at('meetings.title')).toBeLessThan(at('activities.title_quarterly'));
    expect(at('activities.title_quarterly')).toBeLessThan(at('stories.title'));
  });
});

describe('QuarterlyReportsPdfService board', () => {
  const holders = (rows: [string, string, string | null][]) =>
    rows.map(([role, name, gender], i) => ({
      role,
      user_id: String(i),
      name,
      gender,
    }));

  it('uses the feminine title when every holder is a woman, masculine otherwise', async () => {
    const { lines } = await render(
      withData({
        directiva: holders([
          ['director', 'Lucía Herrera', 'F'],
          ['deputy-director', 'Mateo Herrera', 'M'],
          ['secretary', 'Ana Ríos', 'F'],
          ['secretary', 'Beto Ríos', 'M'],
          ['treasurer', 'Sara Vela', null],
        ]),
      }),
    );

    expect(lines).toEqual(
      expect.arrayContaining([
        `${NS}board.roles.director.f`,
        `${NS}board.roles.deputy-director.m`,
        `${NS}board.roles.secretary.m`,
        `${NS}board.roles.treasurer.m`,
      ]),
    );
    expect(lines).not.toContain(`${NS}board.roles.deputy-director.f`);
    expect(lines).not.toContain(`${NS}board.roles.secretary.f`);
  });

  it('joins several holders of a role with a comma', async () => {
    const { lines } = await render(
      withData({
        directiva: holders([
          ['treasurer', 'Sara Vela', 'F'],
          ['treasurer', 'Tomás Vela', 'M'],
        ]),
      }),
    );

    expect(lines).toContain('Sara Vela, Tomás Vela');
  });

  it('prints "unassigned" for each missing director, deputy, secretary and treasurer', async () => {
    const { lines } = await render(baseReport());

    // Section director in the info block + the four board rows.
    expect(lines.filter((l) => l === `${NS}board.unassigned`)).toHaveLength(5);
  });

  it('prints only the holders that exist and "unassigned" for the rest', async () => {
    const { lines } = await render(
      withData({
        directiva: holders([['director', 'Lucía Herrera', 'F']]),
      }),
    );

    expect(lines).toContain('Lucía Herrera');
    expect(lines.filter((l) => l === `${NS}board.unassigned`)).toHaveLength(3);
  });

  it('replaces the separate secretary and treasurer rows when a secretary-treasurer holds both', async () => {
    const { lines } = await render(
      withData({
        directiva: holders([['secretary-treasurer', 'Carla Mena', 'F']]),
      }),
    );

    expect(lines).toContain(`${NS}board.roles.secretary-treasurer.f`);
    expect(lines).not.toContain(`${NS}board.roles.secretary.m`);
    expect(lines).not.toContain(`${NS}board.roles.treasurer.m`);
    // Section director (info) + director and deputy rows.
    expect(lines.filter((l) => l === `${NS}board.unassigned`)).toHaveLength(3);
  });

  it('keeps the separate rows when a secretary or treasurer also exists', async () => {
    const { lines } = await render(
      withData({
        directiva: holders([
          ['secretary-treasurer', 'Carla Mena', 'F'],
          ['secretary', 'Ana Ríos', 'F'],
        ]),
      }),
    );

    expect(lines).toEqual(
      expect.arrayContaining([
        `${NS}board.roles.secretary.f`,
        `${NS}board.roles.treasurer.m`,
        `${NS}board.roles.secretary-treasurer.f`,
      ]),
    );
  });

  it('counts counselors for pathfinders', async () => {
    const { lines } = await render(
      withData({ staff: { counselors: 3, instructors: 1 } }),
    );

    expect(lines).toContain(`${NS}board.counselors`);
    expect(lines).not.toContain(`${NS}board.instructors`);
    expect(lines).toContain(`${NS}board.assigned {"count":3}`);
  });

  it('counts instructors for master guides, singular for one', async () => {
    const report = withData({ staff: { counselors: 3, instructors: 1 } });
    report.club_section.club_types.name = 'Guías Mayores';

    const { lines } = await render(report);

    expect(lines).toContain(`${NS}board.instructors`);
    expect(lines).not.toContain(`${NS}board.counselors`);
    expect(lines).toContain(`${NS}board.assigned_one`);
  });

  it('prints "unassigned" for a staff of zero', async () => {
    const { lines } = await render(
      withData({ staff: { counselors: 0, instructors: 2 } }),
    );

    // Info director + four board rows + staff row.
    expect(lines.filter((l) => l === `${NS}board.unassigned`)).toHaveLength(6);
  });
});

describe('QuarterlyReportsPdfService info', () => {
  it('labels the section director by gender', async () => {
    const female = await render(
      withData({
        directiva: [
          {
            role: 'director',
            user_id: '1',
            name: 'Lucía Herrera',
            gender: 'F',
          },
        ],
      }),
    );
    const male = await render(
      withData({
        directiva: [
          {
            role: 'director',
            user_id: '1',
            name: 'Mateo Herrera',
            gender: 'M',
          },
        ],
      }),
    );

    expect(female.lines).toContain(`${NS}info.section_director_f`);
    expect(male.lines).toContain(`${NS}info.section_director_m`);
  });

  it('falls back to the neutral label without a director, and has no club director block', async () => {
    const { lines } = await render(baseReport());

    expect(lines).toContain(`${NS}info.section_director`);
    expect(lines.join('\n')).not.toMatch(/club_director/);
  });

  it('prints the club, church, district and local field', async () => {
    const { lines } = await render(baseReport());

    expect(lines).toEqual(
      expect.arrayContaining([
        'Club Orión',
        'Iglesia Central',
        'Distrito Norte',
        'Campo Local Sur',
      ]),
    );
  });
});

describe('QuarterlyReportsPdfService month states', () => {
  it('marks the months with a monthly report as delivered and the rest as missing', async () => {
    const report = withData({});
    report.computed_data.monthly_data.months_covered = [
      { year: 2025, month: 1 },
    ];

    const { lines } = await render(report);

    expect(lines.filter((l) => l === `${NS}summary.delivered`)).toHaveLength(1);
    expect(lines.filter((l) => l === `${NS}summary.missing`)).toHaveLength(2);
    expect(lines).toContain(`${NS}summary.month_report {"month":"enero"}`);
  });

  it('marks months outside months_applicable as not applicable and explains the partial period', async () => {
    const report = withData({
      months_applicable: [{ year: 2025, month: 3 }],
    });

    const { lines } = await render(report);

    expect(
      lines.filter((l) => l === `${NS}summary.not_applicable`),
    ).toHaveLength(2);
    const note = lines.find((l) => l.startsWith(`${NS}summary.partial_note`));
    expect(note).toBeDefined();
    expect(note).toContain('"section":"Conquistadores"');
    expect(note).toContain('"months":"marzo"');
  });

  it('prints no partial note when every month applies', async () => {
    const { lines } = await render(baseReport());

    expect(lines.some((l) => l.startsWith(`${NS}summary.partial_note`))).toBe(
      false,
    );
    expect(lines).not.toContain(`${NS}summary.not_applicable`);
  });

  it('prints the quarter and its months in the subtitle', async () => {
    const { lines } = await render(baseReport());

    expect(lines).toContain(
      `${NS}subtitle.quarterly {"ordinal":"${NS}quarter_ordinal.1","year":"2025","from":"enero","to":"marzo"}`,
    );
  });

  it('counts the quarter from the start of an Oct-Sep year and names both years', async () => {
    const { lines } = await render(
      baseReport({
        year: 2024,
        ecclesiastical_year: {
          start_date: new Date('2024-10-01T00:00:00Z'),
          end_date: new Date('2025-09-30T00:00:00Z'),
        },
      }),
    );

    expect(lines).toContain(
      `${NS}subtitle.quarterly {"ordinal":"${NS}quarter_ordinal.1","year":"2024-2025","from":"octubre","to":"diciembre"}`,
    );
  });
});

describe('QuarterlyReportsPdfService finances', () => {
  it('prints one row per month and the totals of the quarter', async () => {
    const { lines } = await render(baseReport());

    expect(lines).toEqual(
      expect.arrayContaining([
        'Enero',
        'Febrero',
        'Marzo',
        '$100.00',
        '$40.00',
        '+$60.00',
        `${NS}finances.total_quarterly`,
        '$120.00',
        '+$5.00',
      ]),
    );
  });

  it('prints a negative net with a leading minus', async () => {
    const { lines } = await render(baseReport());

    expect(lines).toContain('-$60.00');
  });

  it('prints "not enabled" for a month that does not apply', async () => {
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
      ...financeMonths().slice(1),
    ];

    const { lines } = await render(report);

    expect(lines.filter((l) => l === `${NS}finances.not_enabled`)).toHaveLength(
      1,
    );
  });

  it('prints the balance box with opening, result and the closing date', async () => {
    const { lines } = await render(baseReport());

    expect(lines).toEqual(
      expect.arrayContaining([
        `${NS}finances.opening`,
        '$35.00',
        `${NS}finances.result`,
        `${NS}finances.closing {"date":"31 mar 2025"}`,
        '$40.00',
      ]),
    );
  });

  it('prints a negative result in the balance box with a leading minus', async () => {
    const report = withData({});
    Object.assign(report.computed_data.finances, {
      income: 10,
      expenses: 22.5,
      balance: -12.5,
      total_balance: 22.5,
    });

    const { lines } = await render(report);

    expect(lines.filter((l) => l === '-$12.50').length).toBeGreaterThanOrEqual(
      2,
    );
  });

  it('still renders the totals of a legacy report without finances.months', async () => {
    const report = withData({});
    delete report.computed_data.finances.months;

    const { lines } = await render(report);

    expect(lines).toEqual(
      expect.arrayContaining([
        `${NS}finances.total_quarterly`,
        '$120.00',
        '+$5.00',
      ]),
    );
    expect(lines).not.toContain(`${NS}finances.not_enabled`);
  });
});

describe('QuarterlyReportsPdfService meetings', () => {
  const filled = (over: Record<string, unknown> = {}) => ({
    months_submitted: 2,
    months_covered: [
      { year: 2025, month: 1 },
      { year: 2025, month: 3 },
    ],
    planning_meetings: 11,
    parent_meetings: 12,
    youth_council_attendance: 13,
    church_board_attendance: 14,
    soul_target: 15,
    baptized_this_quarter: 16,
    club_participation_description: [
      { year: 2025, month: 1, text: 'Participó en el campamento' },
    ],
    community_service_description: [
      { year: 2025, month: 3, text: 'Limpieza de parques' },
    ],
    certificates_delivered: true,
    camporees_attended: 17,
    ...over,
  });

  it('prints every figure of the monthly reports', async () => {
    const { lines } = await render(withData({ monthly_data: filled() }));

    expect(lines).toEqual(
      expect.arrayContaining([
        `${NS}meetings.planning`,
        '11',
        '12',
        '13',
        '14',
        '16',
        '17',
        `${NS}meetings.yes`,
      ]),
    );
    expect(lines).toContain(`${NS}summary.baptized_target`);
  });

  it('treats a soul target of 0 or null as no target: no "of" suffix, plain label', async () => {
    for (const soul_target of [0, null]) {
      const { lines } = await render(
        withData({
          monthly_data: {
            ...emptyMonthly(),
            baptized_this_quarter: 3,
            soul_target,
          },
        }),
      );

      expect(lines).toContain(`${NS}summary.baptized_quarter`);
      expect(lines).not.toContain(`${NS}summary.baptized_target`);
      // Only the honors KPI keeps its "of".
      expect(lines.filter((l) => l.startsWith(`${NS}summary.of`))).toEqual([
        `${NS}summary.of {"total":"4"}`,
      ]);
    }
  });

  it('shows "of N" and the target label when the soul target is above 0', async () => {
    const { lines } = await render(
      withData({ monthly_data: filled({ soul_target: 15 }) }),
    );

    expect(lines).toContain(`${NS}summary.baptized_target`);
    expect(lines).not.toContain(`${NS}summary.baptized_quarter`);
    expect(lines).toContain(`${NS}summary.of {"total":"15"}`);
  });

  it('prints "no" when certificates were not delivered', async () => {
    const { lines } = await render(
      withData({ monthly_data: filled({ certificates_delivered: false }) }),
    );

    expect(lines).toContain(`${NS}meetings.no`);
    expect(lines).not.toContain(`${NS}meetings.yes`);
  });

  it('prints a dash for every figure that has no monthly report', async () => {
    const { lines } = await render(baseReport());

    // Five meeting figures (camporees print 0), certificates flag null and
    // the baptized KPI.
    expect(lines).not.toContain(`${NS}meetings.yes`);
    expect(lines).not.toContain(`${NS}meetings.no`);
    expect(lines.filter((l) => l === '—').length).toBeGreaterThanOrEqual(6);
  });

  it('prints "not applicable" for the parents of master guides', async () => {
    const report = withData({ monthly_data: filled() });
    report.club_section.club_types.name = 'Guías Mayores';

    const { lines } = await render(report);

    expect(lines).toContain(`${NS}meetings.not_applicable`);
    expect(lines).not.toContain('12');
  });

  it('prints the parents figure for the other sections', async () => {
    const { lines } = await render(withData({ monthly_data: filled() }));

    expect(lines).not.toContain(`${NS}meetings.not_applicable`);
    expect(lines).toContain('12');
  });
});

describe('QuarterlyReportsPdfService activities', () => {
  const items = [
    {
      activity_id: 1,
      date: '2025-02-05',
      name: 'Campamento de zona',
      club_wide: false,
      attendees: 12,
    },
    {
      activity_id: 2,
      date: '2025-03-14',
      name: 'Feria de especialidades',
      club_wide: true,
      attendees: null,
    },
  ];

  it('lists each activity with date, name and attendees, and tags the club-wide ones', async () => {
    const { lines } = await render(
      withData({ activities: { total: 2, items } }),
    );

    expect(lines).toEqual(
      expect.arrayContaining([
        '5 feb',
        'Campamento de zona',
        '12',
        '14 mar',
        'Feria de especialidades',
        '—',
      ]),
    );
    expect(lines.filter((l) => l === `${NS}activities.club_wide`)).toHaveLength(
      1,
    );
    expect(lines).toContain(`${NS}activities.count {"count":2}`);
  });

  it('says how many were stored when the report has no item list', async () => {
    const { lines } = await render(baseReport());

    expect(lines).toContain(`${NS}activities.legacy {"count":3}`);
  });

  it('says there were none when the list is empty', async () => {
    const { lines } = await render(
      withData({ activities: { total: 0, items: [] } }),
    );

    expect(lines).toContain(`${NS}activities.none`);
    expect(lines).not.toContain(`${NS}activities.legacy {"count":0}`);
  });

  it('breaks long lists onto more pages and numbers every one', async () => {
    const many = Array.from({ length: 80 }, (_, i) => ({
      activity_id: i,
      date: '2025-02-05',
      name: `Actividad ${i}`,
      club_wide: false,
      attendees: i,
    }));
    const { service, i18n } = buildService(
      withData({ activities: { total: 80, items: many } }),
    );

    const pdf = await service.generatePdf(1);

    const pages = countPages(pdf);
    expect(pages).toBeGreaterThan(2);
    const footerArgs = i18n.translate.mock.calls
      .filter(([key]) => key === `${NS}footer.page`)
      .map(([, opts]) => opts?.args);
    expect(footerArgs).toHaveLength(pages);
    expect(footerArgs[pages - 1]).toEqual({ current: pages, total: pages });
  });
});

describe('QuarterlyReportsPdfService stories', () => {
  it('prints participation and community service as columns with their months', async () => {
    const report = withData({
      monthly_data: {
        ...emptyMonthly(),
        club_participation_description: [
          { year: 2025, month: 1, text: 'Participó en el campamento' },
        ],
        community_service_description: [
          { year: 2025, month: 3, text: 'Limpieza de parques' },
        ],
      },
    });

    const { lines } = await render(report);

    expect(lines).toEqual(
      expect.arrayContaining([
        `${NS}stories.participation`,
        `${NS}stories.community_service`,
        'Enero',
        'Participó en el campamento',
        'Marzo',
        'Limpieza de parques',
      ]),
    );
    expect(lines).not.toContain(`${NS}stories.achievements`);
    expect(lines).not.toContain(`${NS}stories.empty`);
  });

  it('says the monthly reports carry no text when both columns are empty', async () => {
    const { lines } = await render(baseReport());

    expect(lines).toContain(`${NS}stories.empty`);
  });

  it('prints no top achievers section', async () => {
    const { lines } = await render(baseReport());

    expect(lines).not.toContain(`${NS}top.title`);
  });
});

describe('QuarterlyReportsPdfService legacy reports', () => {
  it('still renders a report that has no monthly_data', async () => {
    const report = baseReport();
    delete report.computed_data.monthly_data;
    const { service } = buildService(report);

    await expect(service.generatePdf(1)).resolves.toBeInstanceOf(Buffer);
  });

  it('still renders a report without directiva, staff, months or section data', async () => {
    const report = baseReport({ club_section: null });
    for (const key of ['directiva', 'staff', 'monthly_data']) {
      delete report.computed_data[key];
    }
    delete report.computed_data.finances.months;
    const { service } = buildService(report);

    await expect(service.generatePdf(1)).resolves.toBeInstanceOf(Buffer);
  });
});

describe('QuarterlyReportsPdfService labels', () => {
  it('has no hard-coded Spanish: every label is a key, fixture data, a number, money, a date or a dash', async () => {
    const report = withData({
      directiva: [
        { role: 'director', user_id: '1', name: 'Lucía Herrera', gender: 'F' },
        { role: 'treasurer', user_id: '2', name: 'Mateo Herrera', gender: 'M' },
      ],
      staff: { counselors: 2, instructors: 0 },
      months_applicable: [
        { year: 2025, month: 2 },
        { year: 2025, month: 3 },
      ],
      activities: {
        total: 1,
        items: [
          {
            activity_id: 1,
            date: '2025-02-05',
            name: 'Campamento de zona',
            club_wide: true,
            attendees: null,
          },
        ],
      },
      monthly_data: {
        ...emptyMonthly(),
        planning_meetings: 2,
        certificates_delivered: true,
        club_participation_description: [
          { year: 2025, month: 2, text: 'Participó en el campamento' },
        ],
      },
    });

    const { lines } = await render(report);

    const data = new Set([
      'Club Orión',
      'Iglesia Central',
      'Distrito Norte',
      'Campo Local Sur',
      'Conquistadores',
      'Lucía Herrera',
      'Mateo Herrera',
      'Campamento de zona',
      'Participó en el campamento',
      'SACDIA',
      '—',
      'Enero',
      'Febrero',
      'Marzo',
    ]);
    const formatted = /^[+-]?\$?[\d.,]+$|^\d{1,2} [a-zñ]{3}( \d{4})?$/;
    const stray = lines.filter(
      (l) =>
        l.trim() !== '' &&
        !l.startsWith(NS) &&
        !data.has(l) &&
        !formatted.test(l) &&
        !/^Club Orión · /.test(l),
    );
    expect(stray).toEqual([]);

    const text = lines.join('\n');
    for (const hardCoded of [
      'Resumen',
      'Finanzas',
      'Directiva',
      'Actividades',
      'Servicio comunitario',
      'Sin asignar',
      'Página',
    ]) {
      expect(text).not.toContain(hardCoded);
    }
  });
});

describe('QuarterlyReportsPdfService download filename', () => {
  it('names the file after the type of THIS section, not every type of the club', async () => {
    const { service } = buildService({
      year: 2026,
      quarter: 3,
      club: { name: 'Club Orión' },
      club_section: { club_types: { name: 'Guías Mayores' } },
    });

    await expect(service.resolveDownloadFilename(1)).resolves.toBe(
      'informe-trimestral-Club-Orion-Guias-Mayores-3er-trimestre-2026.pdf',
    );
  });

  it('falls back to a numbered name when the report does not exist', async () => {
    const { service } = buildService(null);

    await expect(service.resolveDownloadFilename(7)).resolves.toBe(
      'informe-trimestral-7.pdf',
    );
  });
});
