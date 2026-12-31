import type { Prisma } from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service';
import { AppForbiddenException } from '../common/errors/app.exception';
import { ErrorCode } from '../common/errors/error-codes';
import type { ReportVisibilityScope } from './report-visibility-scope';

export type TerritoryLevel = 'division' | 'union' | 'local_field' | 'club';
export type TerritoryScopeLevel = 'all' | 'coordinator' | TerritoryLevel;
export type TerritoryChildLevel = TerritoryLevel | 'section';

export type ScopeRef = { level: TerritoryLevel; id: number };

export type TerritoryPathItem = {
  level: TerritoryLevel;
  id: number;
  name: string;
};

export interface ResolvedTerritoryScope {
  level: TerritoryScopeLevel;
  id: number | null;
  name: string | null;
  /** Crumbs from the actor's root down to this territory, this one included. */
  path: TerritoryPathItem[];
  childLevel: TerritoryChildLevel;
  sectionWhere: Prisma.club_sectionsWhereInput;
}

const LEVEL_DEPTH: Record<TerritoryLevel, number> = {
  division: 0,
  union: 1,
  local_field: 2,
  club: 3,
};

const NEXT_LEVEL: Record<TerritoryScopeLevel, TerritoryChildLevel> = {
  all: 'division',
  division: 'union',
  union: 'local_field',
  local_field: 'club',
  club: 'section',
  coordinator: 'club',
};

/** Section with its club and territory chain, for grouping by territory. */
export const TERRITORY_SECTION_SELECT = {
  club_section_id: true,
  club_type_id: true,
  created_at: true,
  club_types: { select: { club_type_id: true, name: true } },
  clubs: {
    select: {
      club_id: true,
      name: true,
      local_field_id: true,
      local_fields: {
        select: {
          local_field_id: true,
          name: true,
          union_id: true,
          unions: {
            select: {
              union_id: true,
              name: true,
              division_id: true,
              divisions: { select: { division_id: true, name: true } },
            },
          },
        },
      },
    },
  },
} satisfies Prisma.club_sectionsSelect;

export type TerritorySectionRow = Prisma.club_sectionsGetPayload<{
  select: typeof TERRITORY_SECTION_SELECT;
}>;

/** The child territory a section belongs to at `level`. */
export function territoryChildRef(
  section: TerritorySectionRow,
  level: TerritoryChildLevel,
): { id: number; name: string } | null {
  const club = section.clubs;
  const field = club?.local_fields;
  const union = field?.unions;
  switch (level) {
    case 'division':
      return union?.divisions
        ? { id: union.divisions.division_id, name: union.divisions.name }
        : null;
    case 'union':
      return union ? { id: union.union_id, name: union.name } : null;
    case 'local_field':
      return field ? { id: field.local_field_id, name: field.name } : null;
    case 'club':
      return club ? { id: club.club_id, name: club.name } : null;
    case 'section':
      return {
        id: section.club_section_id,
        name: section.club_types?.name ?? '',
      };
  }
}

/** Club, club type, local field and union of a section, as list rows show them. */
export function territorySectionRefs(section: TerritorySectionRow) {
  const club = section.clubs;
  const field = club?.local_fields;
  const union = field?.unions;
  return {
    club_section_id: section.club_section_id,
    club: club ? { club_id: club.club_id, name: club.name } : null,
    club_type: section.club_types
      ? {
          club_type_id: section.club_types.club_type_id,
          slug: clubTypeSlug(section.club_types.name),
          name: section.club_types.name,
        }
      : null,
    local_field: field ? { id: field.local_field_id, name: field.name } : null,
    union: union ? { id: union.union_id, name: union.name } : null,
  };
}

/** `scope` query param: a territory inside the actor's scope. */
export const REPORT_SCOPE_PATTERN = /^(division|union|local_field|club):\d+$/;

export function parseScopeParam(raw?: string): ScopeRef | undefined {
  if (!raw) return undefined;
  const match = /^(division|union|local_field|club):(\d+)$/.exec(raw);
  if (!match) {
    throw new AppForbiddenException(ErrorCode.REPORTS_SCOPE_FORBIDDEN);
  }
  return { level: match[1] as TerritoryLevel, id: Number(match[2]) };
}

export function clubTypeSlug(name: string | null | undefined): string {
  return (name ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

function clubWhereFor(ref: ScopeRef): Prisma.clubsWhereInput {
  switch (ref.level) {
    case 'division':
      return { local_fields: { unions: { division_id: ref.id } } };
    case 'union':
      return { local_fields: { union_id: ref.id } };
    case 'local_field':
      return { local_field_id: ref.id };
    case 'club':
      return { club_id: ref.id };
  }
}

/** Ancestors of a territory, root first, the territory itself last. */
async function loadPath(
  prisma: PrismaService,
  ref: ScopeRef,
): Promise<TerritoryPathItem[] | null> {
  const divisionItem = (d: { division_id: number; name: string }) => ({
    level: 'division' as const,
    id: d.division_id,
    name: d.name,
  });
  const unionItem = (u: { union_id: number; name: string }) => ({
    level: 'union' as const,
    id: u.union_id,
    name: u.name,
  });
  const fieldItem = (f: { local_field_id: number; name: string }) => ({
    level: 'local_field' as const,
    id: f.local_field_id,
    name: f.name,
  });

  switch (ref.level) {
    case 'division': {
      const d = await prisma.divisions.findUnique({
        where: { division_id: ref.id },
        select: { division_id: true, name: true },
      });
      return d ? [divisionItem(d)] : null;
    }
    case 'union': {
      const u = await prisma.unions.findUnique({
        where: { union_id: ref.id },
        select: {
          union_id: true,
          name: true,
          divisions: { select: { division_id: true, name: true } },
        },
      });
      return u ? [divisionItem(u.divisions), unionItem(u)] : null;
    }
    case 'local_field': {
      const f = await prisma.local_fields.findUnique({
        where: { local_field_id: ref.id },
        select: {
          local_field_id: true,
          name: true,
          unions: {
            select: {
              union_id: true,
              name: true,
              divisions: { select: { division_id: true, name: true } },
            },
          },
        },
      });
      return f
        ? [divisionItem(f.unions.divisions), unionItem(f.unions), fieldItem(f)]
        : null;
    }
    case 'club': {
      const c = await prisma.clubs.findUnique({
        where: { club_id: ref.id },
        select: {
          club_id: true,
          name: true,
          local_fields: {
            select: {
              local_field_id: true,
              name: true,
              unions: {
                select: {
                  union_id: true,
                  name: true,
                  divisions: { select: { division_id: true, name: true } },
                },
              },
            },
          },
        },
      });
      return c
        ? [
            divisionItem(c.local_fields.unions.divisions),
            unionItem(c.local_fields.unions),
            fieldItem(c.local_fields),
            { level: 'club', id: c.club_id, name: c.name },
          ]
        : null;
    }
  }
}

/** The actor's root territory from their report visibility scope. */
function baseRef(base: ReportVisibilityScope): ScopeRef | null {
  switch (base.access) {
    case 'division':
      return { level: 'division', id: base.divisionId };
    case 'union':
      return { level: 'union', id: base.unionId };
    case 'local_field':
      return { level: 'local_field', id: base.localFieldId };
    default:
      return null;
  }
}

function allowedSectionIds(base: ReportVisibilityScope): number[] | null {
  if (base.access === 'club_sections') return base.clubSectionIds;
  if (base.access === 'club_section') return [base.clubSectionId];
  return null;
}

/**
 * Resolves the territory a supervision query (Reports delivery, Member of the
 * month coverage) looks at: the actor's own scope
 * (`resolveReportVisibilityScopeForActor`) narrowed by the optional `scope`
 * param. A territory outside the actor's scope, or one that does not exist,
 * answers 403 REPORTS_SCOPE_FORBIDDEN. Coordinators look at their assigned
 * sections and may only narrow them to one club.
 */
export async function resolveReportTerritoryScope(
  prisma: PrismaService,
  base: ReportVisibilityScope,
  requested?: ScopeRef,
): Promise<ResolvedTerritoryScope> {
  const forbidden = () =>
    new AppForbiddenException(ErrorCode.REPORTS_SCOPE_FORBIDDEN);

  const sectionIds = allowedSectionIds(base);
  if (sectionIds) {
    const own = { club_section_id: { in: sectionIds } };
    if (!requested) {
      return {
        level: 'coordinator',
        id: null,
        name: null,
        path: [],
        childLevel: NEXT_LEVEL.coordinator,
        sectionWhere: own,
      };
    }
    if (requested.level !== 'club') throw forbidden();
    const path = await loadPath(prisma, requested);
    const owned = await prisma.club_sections.count({
      where: { ...own, main_club_id: requested.id },
    });
    if (!path || owned === 0) throw forbidden();
    return {
      level: 'club',
      id: requested.id,
      name: path[path.length - 1].name,
      path: path.slice(-1),
      childLevel: 'section',
      sectionWhere: { ...own, main_club_id: requested.id },
    };
  }

  const root = baseRef(base);
  const target = requested ?? root;

  if (!target) {
    return {
      level: 'all',
      id: null,
      name: null,
      path: [],
      childLevel: NEXT_LEVEL.all,
      sectionWhere: {},
    };
  }

  const path = await loadPath(prisma, target);
  if (!path) throw forbidden();

  if (root) {
    if (LEVEL_DEPTH[target.level] < LEVEL_DEPTH[root.level]) throw forbidden();
    const rootIndex = LEVEL_DEPTH[root.level];
    if (path[rootIndex]?.id !== root.id) throw forbidden();
  }

  const current = path[path.length - 1];
  return {
    level: target.level,
    id: target.id,
    name: current.name,
    path: root ? path.slice(LEVEL_DEPTH[root.level]) : path,
    childLevel: NEXT_LEVEL[target.level],
    sectionWhere: { clubs: clubWhereFor(target) },
  };
}
