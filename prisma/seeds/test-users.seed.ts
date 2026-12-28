/**
 * Test users seed — creates one user per administrative role for testing RBAC flows.
 *
 * Run:
 *   pnpm exec tsx prisma/seeds/test-users.seed.ts
 *
 * Opt-in global account (super-admin-test@sacdia.com): only seeded when
 * SEED_SUPER_ADMIN=true. Use it on the development branch only:
 *   SEED_SUPER_ADMIN=true pnpm exec tsx prisma/seeds/test-users.seed.ts
 *
 * Idempotent: safe to re-run. Refreshes password hash and resets state on each run.
 *
 * Created during session 2026-04-14 as part of "Camino C" (quirurgical fix + SDD preparation).
 *
 * Known role naming chaos (see engram topic sacdia-backend/rbac/role-naming-guard-bug):
 *   - DB has LF/union roles with DASHES (director-lf, assistant-lf, director-union, assistant-union)
 *   - permissions.guard.ts:630 checks with UNDERSCORES (director_lf, assistant_lf) — BROKEN SHORTCUT
 *   - Permission-based auth (role_permissions table) works correctly for dashed names
 *   - Cleanup scheduled for SDD annual-folders-ownership-rework
 */

import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import pg from 'pg';
import * as bcrypt from '@node-rs/bcrypt';
import { randomUUID } from 'crypto';
import { seedCoordinatorTerritories } from './coordinator-territories';

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const adapter = new PrismaPg(pool);
const prisma = new PrismaClient({ adapter });

// ---------- Constants (discovered via discovery script 2026-04-14) ----------
const PASSWORD = 'Sacdia2026!';
const BCRYPT_ROUNDS = 12;
/**
 * Adult birthday for every test account. Without one, flows that check age
 * fail closed and treat the account as a minor (for example the consent gate
 * when a club assignment is activated).
 */
const TEST_USER_BIRTHDAY = new Date('1990-05-10T00:00:00.000Z');
const LOCAL_FIELD_ID = 4;   // ACV - Asociación Centro de Veracruz
const UNION_ID = 20;         // IOMU - Unión Mexicana Interoceánica
const CLUB_SECTION_ID = 1;   // Club 1, Guías Mayores (has active annual folder)
// The core seed already seats director@sacdia.com in CLUB_SECTION_ID, and the
// DB allows one active director per section and year (trigger
// enforce_club_role_slot_limits + uniq_cra_director_status_section_year,
// migration 20260908180000_director_year_slots). director-club therefore goes
// to the first active section of LOCAL_FIELD_ID with no director that year.
const YEAR_ID = 1;           // Active ecclesiastical year (2026-01-01 → 2026-12-31)

// ---------- User definitions ----------

type GlobalUserSpec = {
  email: string;
  name: string;
  lastName: string;
  roleName: string;
  /**
   * - union: union 20; admin anchors to it and division roles resolve their
   *   division from it.
   * - local_field: local field 4 (and union 20).
   * - global: no union and no local field; only super-admin is truly global.
   */
  scope: 'union' | 'local_field' | 'global';
  /** Seeded only when this env var is exactly 'true'. */
  requiresEnv?: string;
};

type ClubUserSpec = {
  email: string;
  name: string;
  lastName: string;
  roleName: string;
};

const GLOBAL_USERS: GlobalUserSpec[] = [
  {
    email: 'director-lf@sacdia.com',
    name: 'Director',
    lastName: 'LF Test',
    roleName: 'director-lf',
    scope: 'local_field',
  },
  {
    email: 'assistant-lf@sacdia.com',
    name: 'Assistant',
    lastName: 'LF Test',
    roleName: 'assistant-lf',
    scope: 'local_field',
  },
  {
    email: 'director-union@sacdia.com',
    name: 'Director',
    lastName: 'Union Test',
    roleName: 'director-union',
    scope: 'union',
  },
  {
    email: 'assistant-union@sacdia.com',
    name: 'Assistant',
    lastName: 'Union Test',
    roleName: 'assistant-union',
    scope: 'union',
  },
  {
    // admin anchors to its union (then local field, then division): only
    // super-admin is global. Without an anchor the account is "unconfigured".
    email: 'admin-test@sacdia.com',
    name: 'Admin',
    lastName: 'Test',
    roleName: 'admin',
    scope: 'union',
  },
  {
    // Opt-in: the password is shared and lives in this repo, so a global
    // account must only ever exist in the development branch. Without
    // SEED_SUPER_ADMIN=true it is skipped entirely (an existing account is
    // left untouched).
    email: 'super-admin-test@sacdia.com',
    name: 'Super',
    lastName: 'Admin Test',
    roleName: 'super-admin',
    scope: 'global',
    requiresEnv: 'SEED_SUPER_ADMIN',
  },
  {
    // assistant-admin anchors like admin (union first). It is an alias of
    // admin in the role guards (global-role-aliases.ts) but not in every
    // capability (users.manage_in_scope, users.update_admin_fields): this
    // account is how to check those differences by hand.
    email: 'assistant-admin-test@sacdia.com',
    name: 'Assistant',
    lastName: 'Admin Test',
    roleName: 'assistant-admin',
    scope: 'union',
  },
  {
    email: 'director-dia@sacdia.com',
    name: 'Director',
    lastName: 'DIA Test',
    roleName: 'director-dia',
    scope: 'union',
  },
  {
    email: 'assistant-dia@sacdia.com',
    name: 'Assistant',
    lastName: 'DIA Test',
    roleName: 'assistant-dia',
    scope: 'union',
  },
  // zone-coordinator and general-coordinator get their territory from this seed
  // (seedCoordinatorTerritories below). coordinator and pastor get their
  // sections or district from the admin panel (Coordinación, Pastores por
  // distrito).
  {
    email: 'general-coordinator@sacdia.com',
    name: 'General',
    lastName: 'Coordinator Test',
    roleName: 'general-coordinator',
    scope: 'local_field',
  },
  {
    email: 'zone-coordinator@sacdia.com',
    name: 'Zone',
    lastName: 'Coordinator Test',
    roleName: 'zone-coordinator',
    scope: 'local_field',
  },
  {
    email: 'coordinator@sacdia.com',
    name: 'Coordinator',
    lastName: 'Test',
    roleName: 'coordinator',
    scope: 'local_field',
  },
  {
    // Never give this account sections in Coordinación: with zero sections the
    // backend answers ADMIN_USER_SCOPE_MISSING (operations-dashboard-scope
    // service, resolveCoordinatorScope), which is how to see the panel's
    // "no scope" states.
    email: 'coordinator-unassigned@sacdia.com',
    name: 'Coordinator',
    lastName: 'Unassigned Test',
    roleName: 'coordinator',
    scope: 'local_field',
  },
  {
    email: 'pastor@sacdia.com',
    name: 'Pastor',
    lastName: 'Test',
    roleName: 'pastor',
    scope: 'local_field',
  },
];

const CLUB_USERS: ClubUserSpec[] = [
  {
    email: 'director-club@sacdia.com',
    name: 'Director',
    lastName: 'Club Test',
    roleName: 'director',
  },
  {
    email: 'secretary-club@sacdia.com',
    name: 'Secretary',
    lastName: 'Club Test',
    roleName: 'secretary',
  },
  {
    email: 'treasurer-club@sacdia.com',
    name: 'Treasurer',
    lastName: 'Club Test',
    roleName: 'treasurer',
  },
  {
    email: 'counselor@sacdia.com',
    name: 'Counselor',
    lastName: 'Test',
    roleName: 'counselor',
  },
];

// ---------- Helpers ----------

/**
 * True when the DB rejected an assignment because the role slot is taken:
 * trigger enforce_club_role_slot_limits (23514) or the director partial
 * unique index (23505). Prisma wraps the driver error, so check the code,
 * the nested driver code and the message.
 */
function isRoleSlotConflict(err: unknown): boolean {
  const e = err as {
    code?: string;
    meta?: { code?: string; driverAdapterError?: { cause?: { originalCode?: string } } };
    message?: string;
  };
  const codes = [
    e?.code,
    e?.meta?.code,
    e?.meta?.driverAdapterError?.cause?.originalCode,
  ];
  if (codes.some((code) => code === '23514' || code === '23505' || code === 'P2002')) {
    return true;
  }
  return /23514|23505|Maximum overlapping role assignments|overlaps an existing secretary\/treasurer|uniq_cra_director_status_section_year/.test(
    e?.message ?? '',
  );
}

/**
 * Section for a new director-club assignment: the first active section of
 * LOCAL_FIELD_ID with no active/designated director in YEAR_ID. Resolved at
 * runtime because section ids differ between Neon branches.
 */
async function resolveVacantDirectorSectionId(directorRoleId: string): Promise<number> {
  const section = await prisma.club_sections.findFirst({
    where: {
      active: true,
      clubs: { local_field_id: LOCAL_FIELD_ID },
      club_role_assignments: {
        none: {
          role_id: directorRoleId,
          ecclesiastical_year_id: YEAR_ID,
          active: true,
          status: { in: ['active', 'designated'] },
        },
      },
    },
    orderBy: { club_section_id: 'asc' },
    select: { club_section_id: true },
  });
  if (!section) {
    throw new Error(
      `No active section in local field ${LOCAL_FIELD_ID} without a director for year ${YEAR_ID}.`,
    );
  }
  return section.club_section_id;
}

async function resolveRoleId(roleName: string, category: 'GLOBAL' | 'CLUB'): Promise<string> {
  const role = await prisma.roles.findFirst({
    where: { role_name: roleName, role_category: category, active: true },
  });
  if (!role) {
    throw new Error(
      `Role "${roleName}" (category ${category}) not found in DB. ` +
      `Ensure role-permissions.seed.sql has been applied.`,
    );
  }
  return role.role_id;
}

async function upsertUserWithCredentials(opts: {
  email: string;
  name: string;
  lastName: string;
  passwordHash: string;
  localFieldId: number | null;
  unionId: number | null;
  accessPanel: boolean;
}): Promise<{ user_id: string }> {
  const user = await prisma.users.upsert({
    where: { email: opts.email },
    create: {
      email: opts.email,
      name: opts.name,
      paternal_last_name: opts.lastName,
      active: true,
      email_verified: true,
      approval_status: 'approved',
      access_app: true,
      access_panel: opts.accessPanel,
      local_field_id: opts.localFieldId,
      union_id: opts.unionId,
      birthday: TEST_USER_BIRTHDAY,
    },
    update: {
      name: opts.name,
      paternal_last_name: opts.lastName,
      active: true,
      email_verified: true,
      approval_status: 'approved',
      access_app: true,
      access_panel: opts.accessPanel,
      local_field_id: opts.localFieldId,
      union_id: opts.unionId,
    },
  });

  // Accounts seeded before birthdays existed: fill the gap, never overwrite a
  // birthday someone set by hand.
  await prisma.users.updateMany({
    where: { user_id: user.user_id, birthday: null },
    data: { birthday: TEST_USER_BIRTHDAY },
  });

  // Upsert credential in accounts table (Better Auth)
  const existingAccount = await prisma.account.findFirst({
    where: {
      providerId: 'credential',
      accountId: user.user_id,
    },
  });

  if (existingAccount) {
    await prisma.account.update({
      where: { id: existingAccount.id },
      data: { password: opts.passwordHash },
    });
  } else {
    await prisma.account.create({
      data: {
        id: randomUUID(),
        accountId: user.user_id,
        providerId: 'credential',
        userId: user.user_id,
        password: opts.passwordHash,
      },
    });
  }

  // Mark post-registration as complete (test users skip the onboarding flow)
  await prisma.users_pr.upsert({
    where: { user_id: user.user_id },
    create: {
      user_id: user.user_id,
      complete: true,
      profile_picture_complete: true,
      personal_info_complete: true,
      club_selection_complete: true,
      date_completed: new Date(),
    },
    update: {
      complete: true,
      profile_picture_complete: true,
      personal_info_complete: true,
      club_selection_complete: true,
      date_completed: new Date(),
    },
  });

  return { user_id: user.user_id };
}

/**
 * Every real account gets the GLOBAL `user` base role when it signs up
 * (auth.service, social sign-in, guardianships). Its grants — e.g.
 * `resource_categories:read` on `type: 'global'` routes — only count as
 * global permissions, so seeded users need it too or they 403 where a real
 * user would not.
 */
async function ensureBaseUserRole(userId: string, baseRoleId: string): Promise<void> {
  await prisma.users_roles.upsert({
    where: { user_id_role_id: { user_id: userId, role_id: baseRoleId } },
    create: { user_id: userId, role_id: baseRoleId },
    update: {},
  });
}

// ---------- Main ----------

async function main() {
  console.log('=== SACDIA Test Users Seed ===\n');

  // Hash once, reuse for all users
  const passwordHash = await bcrypt.hash(PASSWORD, { cost: BCRYPT_ROUNDS });
  console.log(`Password: ${PASSWORD} (hashed with bcrypt cost ${BCRYPT_ROUNDS})\n`);

  // Resolve ecclesiastical year start_date for club assignments (stable for idempotency)
  const year = await prisma.ecclesiastical_years.findUnique({
    where: { year_id: YEAR_ID },
  });
  if (!year) {
    throw new Error(`Ecclesiastical year ${YEAR_ID} not found in DB`);
  }
  const assignmentStartDate = new Date(year.start_date);
  const baseUserRoleId = await resolveRoleId('user', 'GLOBAL');
  console.log(
    `Active ecclesiastical year: ${YEAR_ID} (start: ${assignmentStartDate.toISOString().slice(0, 10)})\n`,
  );

  // ========== GLOBAL users (LF + Union roles) ==========
  console.log('--- GLOBAL users (users_roles) ---\n');

  const globalUserIds = new Map<string, string>();
  const seededEmails: string[] = [];

  for (const spec of GLOBAL_USERS) {
    if (spec.requiresEnv && process.env[spec.requiresEnv] !== 'true') {
      console.log(
        `  - ${spec.email} skipped (opt-in). Enable with ${spec.requiresEnv}=true, development branch only.`,
      );
      continue;
    }

    const roleId = await resolveRoleId(spec.roleName, 'GLOBAL');

    const localFieldId = spec.scope === 'local_field' ? LOCAL_FIELD_ID : null;
    // Every global user belongs to UMI except the truly global scope.
    const unionId = spec.scope === 'global' ? null : UNION_ID;

    const { user_id } = await upsertUserWithCredentials({
      email: spec.email,
      name: spec.name,
      lastName: spec.lastName,
      passwordHash,
      localFieldId,
      unionId,
      accessPanel: true, // global admins get panel access
    });

    globalUserIds.set(spec.email, user_id);
    seededEmails.push(spec.email);
    await ensureBaseUserRole(user_id, baseUserRoleId);

    // Upsert users_roles (global role assignment)
    await prisma.users_roles.upsert({
      where: {
        user_id_role_id: {
          user_id,
          role_id: roleId,
        },
      },
      create: {
        user_id,
        role_id: roleId,
        active: true,
      },
      update: {
        active: true,
      },
    });

    console.log(
      `  ✓ ${spec.email.padEnd(32)} → ${spec.roleName.padEnd(18)} (scope: ${spec.scope}, LF: ${localFieldId ?? '-'}, Union: ${unionId ?? '-'})`,
    );
  }

  // ========== Coordinator territories (coordinator_assignments) ==========
  console.log('\n--- Coordinator territories ---\n');

  const territory = await seedCoordinatorTerritories(prisma, {
    localFieldId: LOCAL_FIELD_ID,
    zoneCoordinatorId: globalUserIds.get('zone-coordinator@sacdia.com')!,
    generalCoordinatorId: globalUserIds.get('general-coordinator@sacdia.com')!,
  });
  console.log(
    `  ✓ zone-coordinator@sacdia.com     → ZONE ${territory.zoneId} (districts: ${territory.districtIds.join(', ') || '-'}) [${territory.zone}]`,
  );
  console.log(
    `  ✓ general-coordinator@sacdia.com  → GENERAL local field ${LOCAL_FIELD_ID} [${territory.general}]`,
  );

  // ========== CLUB users (club_role_assignments) ==========
  console.log('\n--- CLUB users (club_role_assignments) ---\n');

  for (const spec of CLUB_USERS) {
    const roleId = await resolveRoleId(spec.roleName, 'CLUB');

    const { user_id } = await upsertUserWithCredentials({
      email: spec.email,
      name: spec.name,
      lastName: spec.lastName,
      passwordHash,
      localFieldId: LOCAL_FIELD_ID, // club users also scoped to ACV
      unionId: UNION_ID,
      accessPanel: false, // club users only use the mobile app
    });
    await ensureBaseUserRole(user_id, baseUserRoleId);

    // A director keeps the section it currently holds this year (idempotent
    // re-runs); otherwise it takes a section with a vacant director slot. An
    // ended director assignment is not reused: its section may already have
    // another director, so reactivating it would hit the slot trigger.
    const isDirector = spec.roleName === 'director';
    const existingAssignment = await prisma.club_role_assignments.findFirst({
      where: {
        user_id,
        role_id: roleId,
        ecclesiastical_year_id: YEAR_ID,
        ...(isDirector
          ? { active: true, status: { in: ['active', 'designated'] } }
          : { club_section_id: CLUB_SECTION_ID }),
      },
      orderBy: { start_date: 'desc' },
    });
    const sectionId =
      existingAssignment?.club_section_id ??
      (isDirector ? await resolveVacantDirectorSectionId(roleId) : CLUB_SECTION_ID);

    // Upsert club_role_assignment — use findFirst + create/update to avoid ugly compound key
    try {
      if (existingAssignment) {
        await prisma.club_role_assignments.update({
          where: { assignment_id: existingAssignment.assignment_id },
          data: {
            active: true,
            status: 'active',
            end_date: null,
          },
        });
      } else {
        await prisma.club_role_assignments.create({
          data: {
            user_id,
            role_id: roleId,
            club_section_id: sectionId,
            ecclesiastical_year_id: YEAR_ID,
            start_date: assignmentStartDate,
            active: true,
            status: 'active',
          },
        });
      }
    } catch (err) {
      if (!isRoleSlotConflict(err)) throw err;
      // Another seed already holds this slot (e.g. the core seed's
      // secretary/treasurer in section 1). The user and credentials exist;
      // only the role assignment is skipped.
      console.warn(
        `  ⚠ ${spec.email.padEnd(32)} → ${spec.roleName.padEnd(18)} skipped: slot taken in section ${sectionId}, year ${YEAR_ID}`,
      );
      continue;
    }

    console.log(
      `  ✓ ${spec.email.padEnd(32)} → ${spec.roleName.padEnd(18)} (section: ${sectionId}, year: ${YEAR_ID})`,
    );
  }

  // ========== Summary ==========
  console.log('\n=== Done ===\n');
  console.log('Credentials for all test users:');
  console.log(`  Password: ${PASSWORD}\n`);
  console.log('Emails:');
  [...seededEmails, ...CLUB_USERS.map((u) => u.email)].forEach((email) =>
    console.log(`  - ${email}`),
  );
  console.log('\nTo verify in DB:');
  console.log(`  SELECT email, active, local_field_id, union_id FROM users WHERE email LIKE '%@sacdia.com' ORDER BY email;\n`);
}

main()
  .catch((err) => {
    console.error('\n❌ Seed failed:');
    console.error(err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
