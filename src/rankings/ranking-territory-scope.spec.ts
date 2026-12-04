import {
  clubInRankingTerritory,
  hasNationalRankingRead,
  rankingTerritoryClubWhere,
  resolveRankingTerritory,
} from './ranking-territory-scope';

/**
 * `read_global` is national: only super-admin. Admin and assistant-admin hold
 * it through their wildcard grant but read at the level of their anchor.
 */

const GLOBAL = 'section_rankings:read_global';
const TERRITORY = {
  division: 'section_rankings:read_division',
  union: 'section_rankings:read_union',
};

function profileFor(
  roles: string[],
  global: { division?: number; union?: number; local_field?: number } = {},
  permissions: string[] = [GLOBAL],
) {
  return {
    authorization: {
      grants: {
        global_roles: roles.map((role_name) => ({ role_name, permissions })),
        club_assignments: [],
      },
      active_assignment: { assignment_id: null },
      effective: {
        permissions,
        scope: {
          global: Object.fromEntries(
            Object.entries(global).map(([key, id]) => [key, { id }]),
          ),
        },
      },
    },
  } as any;
}

const club = (localFieldId: number, unionId: number, divisionId: number) => ({
  local_field_id: localFieldId,
  local_fields: { union_id: unionId, unions: { division_id: divisionId } },
});

describe('ranking territory scope', () => {
  it('keeps read_global national for super-admin only', () => {
    expect(hasNationalRankingRead(profileFor(['super-admin']), GLOBAL)).toBe(
      true,
    );
    expect(
      hasNationalRankingRead(profileFor(['admin'], { union: 3 }), GLOBAL),
    ).toBe(false);
    expect(
      hasNationalRankingRead(
        profileFor(['assistant-admin'], { local_field: 4 }),
        GLOBAL,
      ),
    ).toBe(false);
    expect(
      resolveRankingTerritory(profileFor(['super-admin']), TERRITORY),
    ).toBe(null);
  });

  it('reads an admin at the level of its anchor, union first', () => {
    const territory = resolveRankingTerritory(
      profileFor(['admin'], { union: 3, local_field: 4, division: 1 }),
      TERRITORY,
    );

    expect(territory).toEqual({ level: 'union', id: 3 });
    expect(rankingTerritoryClubWhere(territory!)).toEqual({
      local_fields: { union_id: 3 },
    });
    expect(clubInRankingTerritory(territory!, club(4, 3, 1))).toBe(true);
    expect(clubInRankingTerritory(territory!, club(9, 8, 1))).toBe(false);
  });

  it('reads an admin anchored to a local field inside that field only', () => {
    const territory = resolveRankingTerritory(
      profileFor(['assistant-admin'], { local_field: 4 }),
      TERRITORY,
    );

    expect(territory).toEqual({ level: 'local_field', id: 4 });
    expect(rankingTerritoryClubWhere(territory!)).toEqual({
      local_field_id: 4,
    });
    expect(clubInRankingTerritory(territory!, club(4, 3, 1))).toBe(true);
    expect(clubInRankingTerritory(territory!, club(5, 3, 1))).toBe(false);
  });

  it('gives an admin without a territory no reach', () => {
    const territory = resolveRankingTerritory(profileFor(['admin']), TERRITORY);

    expect(territory).not.toBeNull();
    expect(rankingTerritoryClubWhere(territory!)).toBeNull();
    expect(clubInRankingTerritory(territory!, club(4, 3, 1))).toBe(false);
  });

  it('leaves union and division roles on their own permissions', () => {
    expect(
      resolveRankingTerritory(
        profileFor(['director-union'], { union: 3 }, [TERRITORY.union]),
        TERRITORY,
      ),
    ).toEqual({ level: 'union', id: 3 });
    expect(
      resolveRankingTerritory(
        profileFor(['director-lf'], { local_field: 4 }, []),
        TERRITORY,
      ),
    ).toBeNull();
  });
});
