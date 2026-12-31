import type { Prisma } from '@prisma/client';
import type { PrismaService } from '../../prisma/prisma.service';
import { rememberReference } from './reference-memory';

/** The application client (remembered) or a transaction client (read live). */
type Client<K extends keyof PrismaService> =
  | Pick<PrismaService, K>
  | Pick<Prisma.TransactionClient, K & keyof Prisma.TransactionClient>;

const SECTION_SELECT = {
  club_section_id: true,
  main_club_id: true,
  club_type_id: true,
  active: true,
  club_types: { select: { name: true } },
  clubs: {
    select: {
      club_id: true,
      active: true,
      local_field_id: true,
      districlub_type_id: true,
    },
  },
} satisfies Prisma.club_sectionsSelect;

export type SectionReference = Prisma.club_sectionsGetPayload<{
  select: typeof SECTION_SELECT;
}>;

/**
 * Which club, club type and local field a section belongs to. Inactive
 * sections are returned too: check `active` when the caller needs it.
 */
export function findSectionReference(
  prisma: Client<'club_sections'>,
  clubSectionId: number,
): Promise<SectionReference | null> {
  return rememberReference(prisma, 'clubs', `section:${clubSectionId}`, () =>
    prisma.club_sections.findUnique({
      where: { club_section_id: clubSectionId },
      select: SECTION_SELECT,
    }),
  );
}

export interface YearReference {
  year_id: number;
  start_date: Date;
  end_date: Date;
}

/**
 * The ecclesiastical year that covers `day` (UTC midnight of a business date),
 * the one that starts last when several do. `null` when there is none.
 */
export function findYearCovering(
  prisma: Client<'ecclesiastical_years'>,
  day: Date,
): Promise<YearReference | null> {
  return rememberReference(
    prisma,
    'years',
    `covering:${day.toISOString()}`,
    () =>
      prisma.ecclesiastical_years.findFirst({
        where: { start_date: { lte: day }, end_date: { gte: day } },
        orderBy: { start_date: 'desc' },
        select: { year_id: true, start_date: true, end_date: true },
      }),
  );
}

/** Raw `system_config` value, or `null` when the key does not exist. */
export async function findSystemConfigValue(
  prisma: Client<'system_config'>,
  key: string,
): Promise<string | null> {
  const row = await rememberReference(prisma, 'settings', `config:${key}`, () =>
    prisma.system_config.findUnique({
      where: { config_key: key },
      select: { config_value: true },
    }),
  );
  return row?.config_value ?? null;
}
