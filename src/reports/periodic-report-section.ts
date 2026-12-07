/**
 * Section data every quarterly / annual report response carries:
 * `club_section: { club_section_id, club_type: { name } }`. Prisma names the
 * relation `club_types`; the API exposes it as `club_type`.
 */
export const REPORT_SECTION_SELECT = {
  club_section_id: true,
  club_types: { select: { name: true } },
} as const;

export interface ReportSectionShape {
  club_section_id: number;
  club_type: { name: string };
}

type RawReportSection = {
  club_section_id: number;
  club_types: { name: string } | null;
};

/** Replaces `club_section.club_types` with `club_section.club_type` in a report row. */
export function withSectionShape<T extends { club_section: RawReportSection }>(
  row: T,
): Omit<T, 'club_section'> & { club_section: ReportSectionShape } {
  const { club_section: section, ...rest } = row;
  return {
    ...rest,
    club_section: {
      club_section_id: section.club_section_id,
      club_type: { name: section.club_types?.name ?? '' },
    },
  };
}
