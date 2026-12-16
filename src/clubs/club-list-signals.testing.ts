/**
 * Fixtures shared by the club list signals specs: assignment rows, the
 * row-by-row reference accumulator and a stand-in for the aggregated SQL.
 */

export type Asg = {
  club_section_id: number;
  user_id: string;
  status: string;
  roles: { role_name: string; active: boolean };
  /** Frozen or purged dependent: the SQL leaves the row out. */
  hidden?: boolean;
  /** `club_role_assignments.active`; the query keeps only true. */
  cra_active?: boolean;
};
export const asg = (
  section: number,
  user: string,
  role: string,
  status = 'active',
  roleActive = true,
): Asg => ({
  club_section_id: section,
  user_id: user,
  status,
  roles: { role_name: role, active: roleActive },
});

/** director + deputy + secretary-treasurer: nothing lacking in the section. */
export const staffed = (
  section: number,
  director: string,
  extra: Asg[] = [],
) => [
  asg(section, director, 'director'),
  asg(section, `${director}-dep`, 'deputy-director'),
  asg(section, `${director}-st`, 'secretary-treasurer'),
  ...extra,
];

/**
 * The old row-by-row accumulator (a Prisma `findMany` of every assignment,
 * folded in memory). Kept as the reference the aggregated SQL must equal.
 */
export function referenceFacts(rows: Asg[], sectionId: number) {
  const users = new Set<string>();
  const roles = new Set<string>();
  let directorUserId: string | null = null;
  const directorUsers = new Set<string>();
  const enrolled = new Set<string>();
  const inactive = new Set<string>();
  for (const row of rows) {
    if (row.club_section_id !== sectionId) continue;
    if (row.hidden || row.cra_active === false) continue;
    if (!['active', 'inactive'].includes(row.status)) continue;
    const roleName = row.roles.role_name.toLowerCase();
    if (row.status === 'active') {
      users.add(row.user_id);
      roles.add(roleName);
      if (roleName === 'director') {
        // Smallest user_id: the SQL pick, independent of row order.
        directorUserId =
          directorUserId === null || row.user_id < directorUserId
            ? row.user_id
            : directorUserId;
        directorUsers.add(row.user_id);
      }
      if (roleName === 'member') enrolled.add(row.user_id);
    } else if (roleName === 'member' && row.roles.active) {
      inactive.add(row.user_id);
    }
  }
  let toEnroll = 0;
  for (const userId of inactive) {
    if (!enrolled.has(userId) && !directorUsers.has(userId)) toEnroll += 1;
  }
  return { members: users.size, roles, directorUserId, toEnroll };
}

/**
 * Stand-in for the aggregated SQL of `loadAssignmentFacts`: the same
 * semantics written as GROUP BY / COUNT DISTINCT / NOT EXISTS over the
 * filtered rows, not as the accumulator above. No database runs in jest.
 */
export function emulateAggregatedSql(rows: Asg[], sectionIds: number[]) {
  const base = rows.filter(
    (r) =>
      sectionIds.includes(r.club_section_id) &&
      r.cra_active !== false &&
      ['active', 'inactive'].includes(r.status) &&
      !r.hidden,
  );
  const lower = (r: Asg) => r.roles.role_name.toLowerCase();
  const bySection = new Map<number, Asg[]>();
  for (const r of base) {
    bySection.set(r.club_section_id, [
      ...(bySection.get(r.club_section_id) ?? []),
      r,
    ]);
  }
  return [...bySection.entries()].map(([club_section_id, group]) => {
    const active = group.filter((r) => r.status === 'active');
    const directors = active
      .filter((r) => lower(r) === 'director')
      .map((r) => r.user_id)
      .sort();
    const toEnroll = new Set(
      group
        .filter(
          (b) =>
            b.status === 'inactive' &&
            lower(b) === 'member' &&
            b.roles.active &&
            // Same as `enrolledHere` in the continuations list: it does not
            // require `cra.active`, so it looks at every visible row.
            !rows.some(
              (a) =>
                a.club_section_id === b.club_section_id &&
                !a.hidden &&
                a.status === 'active' &&
                a.user_id === b.user_id &&
                ['member', 'director'].includes(lower(a)),
            ),
        )
        .map((b) => b.user_id),
    );
    return {
      club_section_id,
      members: new Set(active.map((r) => r.user_id)).size,
      roles: active.length ? [...new Set(active.map(lower))] : null,
      director_user_id: directors[0] ?? null,
      director_name: directors[0] ? `Nombre ${directors[0]} Apellido` : null,
      to_enroll: toEnroll.size,
    };
  });
}
