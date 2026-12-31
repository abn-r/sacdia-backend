import type { Prisma } from '@prisma/client';
import type { ClubRole } from '../common/authorization/roles';
import type { MonthlyDeliveryState } from '../reports/monthly-delivery-state';

/** Pending signals a section can carry, in step urgency order. */
export const CLUB_LIST_SIGNAL_KEYS = [
  'no_director',
  'no_director_next_year',
  'to_enroll',
  'vacancies',
  'late_report',
] as const;

export type ClubListSignalKey = (typeof CLUB_LIST_SIGNAL_KEYS)[number];

/** Values of the `signal` query parameter (the tabs of the list). */
export const CLUB_LIST_SIGNAL_FILTERS = [
  'all',
  'needs_action',
  ...CLUB_LIST_SIGNAL_KEYS,
] as const;

export type ClubListSignalFilter = (typeof CLUB_LIST_SIGNAL_FILTERS)[number];

/** Values of the `include` query parameter. */
export const CLUB_LIST_INCLUDES = ['signals'] as const;
export type ClubListInclude = (typeof CLUB_LIST_INCLUDES)[number];

/** Step of a section or club: the most urgent pending signal, else `ready`. */
export type ClubListStep = ClubListSignalKey | 'ready';

/** Cargos a section can lack (R3). Counselors never count. */
export type SectionVacancy =
  'deputy_director' | typeof ClubRole.SECRETARY | typeof ClubRole.TREASURER;

export type NextYearDirectorStatus =
  'none' | 'scheduled' | 'activated' | 'blocked' | 'unavailable';

export interface SectionSignals {
  members: number;
  director: { user_id: string; name: string } | null;
  next_year_director: {
    status: NextYearDirectorStatus;
    user_id?: string;
    name?: string;
  };
  to_enroll: number;
  vacancies: SectionVacancy[];
  report: {
    year: number;
    month: number;
    state: MonthlyDeliveryState;
    days_late: number | null;
  } | null;
}

export interface ClubSignals {
  step: ClubListStep;
  step_section: {
    club_section_id: number;
    club_type_name: string | null;
  } | null;
  more: number;
  members: number;
}

export type ClubListSignalCounts = Record<ClubListSignalFilter, number>;

export interface ClubListSignalsMeta {
  /** Actor level: 'covered' when the list is section-scoped (coordinator). */
  sections_scope: 'covered' | 'all';
  signal_counts: ClubListSignalCounts;
  scope_totals: { clubs: number; sections: number; members: number };
  local_fields: { local_field_id: number; name: string }[];
  districts: { district_id: number; name: string }[];
  current_year: { id: number; label: string } | null;
  next_year: { id: number; label: string } | null;
  /** The actor may see club reports (capability, not data). */
  reports_visible: boolean;
  report_month: { year: number; month: number } | null;
  finding: {
    sections_no_director_next_year: number;
    to_enroll_people: number;
  };
}

/** What `GET /clubs` returns per club, in the directory and the managed list. */
export const CLUB_LIST_INCLUDE = {
  churches: { select: { name: true } },
  districts: { select: { name: true } },
  local_fields: { select: { name: true } },
  club_sections: {
    select: {
      club_section_id: true,
      active: true,
      club_type_id: true,
      club_types: { select: { club_type_id: true, name: true } },
    },
  },
} as const satisfies Prisma.clubsInclude;
