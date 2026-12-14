/**
 * In-memory `club_enrollments` and `monthly_reports` delegates for specs of
 * the code that calls `loadOperatingSections` / `loadOwedMonths`. They honor
 * the filters those loaders send (sections, years, statuses, months).
 */
export interface OperatingEnrollmentRow {
  club_section_id: number;
  ecclesiastical_year_id: number;
  status: string;
}

export interface OperatingReportRow {
  club_section_id: number;
  year: number;
  month: number;
}

interface InFilter<T> {
  in?: T[];
}

export function operatingTables(
  data: {
    enrollments?: OperatingEnrollmentRow[];
    reports?: OperatingReportRow[];
  } = {},
) {
  const tables = {
    enrollments: data.enrollments ?? [],
    reports: data.reports ?? [],
  };
  const within = <T>(filter: InFilter<T> | undefined, value: T) =>
    !filter?.in || filter.in.includes(value);

  return {
    tables,
    club_enrollments: {
      findMany: jest.fn(
        async ({
          where,
        }: {
          where: {
            club_section_id?: InFilter<number>;
            ecclesiastical_year_id?: InFilter<number>;
            status?: InFilter<string>;
          };
        }) =>
          tables.enrollments.filter(
            (row) =>
              within(where.club_section_id, row.club_section_id) &&
              within(
                where.ecclesiastical_year_id,
                row.ecclesiastical_year_id,
              ) &&
              within(where.status, row.status),
          ),
      ),
    },
    monthly_reports: {
      findMany: jest.fn(
        async ({
          where,
        }: {
          where: {
            club_enrollment?: { club_section_id?: InFilter<number> };
            OR?: { year: number; month: number }[];
          };
        }) =>
          tables.reports
            .filter(
              (row) =>
                within(
                  where.club_enrollment?.club_section_id,
                  row.club_section_id,
                ) &&
                (!where.OR ||
                  where.OR.some(
                    (m) => m.year === row.year && m.month === row.month,
                  )),
            )
            .map((row) => ({
              year: row.year,
              month: row.month,
              club_enrollment: { club_section_id: row.club_section_id },
            })),
      ),
    },
  };
}
