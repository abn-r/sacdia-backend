import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { clubAssignmentEffectivityArgs } from '../../common/authorization/testing/club-assignment-effectivity.testing';
import { ErrorCode } from '../../common/errors/error-codes';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { AuthorizationContextService } from '../../common/services/authorization-context.service';
import { InstitutionalHierarchyService } from '../../common/services/institutional-hierarchy.service';
import { PrismaService } from '../../prisma/prisma.service';
import { AnnualFoldersController } from '../annual-folders.controller';
import { EvaluationController } from '../evaluation.controller';

/**
 * Carpetas de evidencias V1: annual_folders:read opens the queue for division
 * (read-only) while every write keeps requiring annual_folders:evaluate.
 */
const USER_ID = '99999999-9999-4999-8999-999999999999';
const globalScope = {
  division: { id: 1 },
  union: { id: 70 },
  local_field: { id: 50 },
};

function profileOf(roleName: string, permissions: string[]) {
  return {
    authorization: {
      grants: {
        global_roles: [
          { role_name: roleName, permissions, scope: globalScope },
        ],
        club_assignments: [],
        direct_permissions: [],
      },
      active_assignment: { assignment_id: null },
      effective: { permissions, scope: { global: globalScope, club: null } },
    },
  };
}

function guardFor(profile: unknown) {
  const prisma = {};
  const hierarchy = { resolveCurrent: jest.fn() };
  const authorizationContext = new AuthorizationContextService(
    prisma as unknown as PrismaService,
    hierarchy as unknown as InstitutionalHierarchyService,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
  );
  jest
    .spyOn(authorizationContext, 'resolveUserAuthorization')
    .mockResolvedValue(profile);
  return new PermissionsGuard(
    new Reflector(),
    authorizationContext,
    prisma as unknown as PrismaService,
    hierarchy as unknown as InstitutionalHierarchyService,
    ...clubAssignmentEffectivityArgs(),
  );
}

type Target = {
  controller: new (...args: never[]) => unknown;
  handler: string;
};

async function decide(profile: unknown, target: Target) {
  const request = {
    user: { sub: USER_ID },
    params: {},
    query: {},
    body: {},
  };
  const proto = target.controller.prototype as unknown as Record<
    string,
    unknown
  >;
  const context = {
    getHandler: () => proto[target.handler],
    getClass: () => target.controller,
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
  try {
    return { allowed: await guardFor(profile).canActivate(context) };
  } catch (error) {
    return { allowed: false, code: (error as { code?: string }).code };
  }
}

const QUEUE: Target = {
  controller: AnnualFoldersController,
  handler: 'getEvaluationQueue',
};
const WRITES: Target[] = [
  'evaluateSection',
  'closeFolder',
  'reopenSection',
  'confirmUnion',
  'setReviewerNote',
].map((handler) => ({ controller: EvaluationController, handler }));

describe('annual_folders:read (division is read-only)', () => {
  afterEach(() => jest.restoreAllMocks());

  it('division with annual_folders:read enters the queue', async () => {
    for (const role of ['director-dia', 'assistant-dia']) {
      expect(
        await decide(profileOf(role, ['annual_folders:read']), QUEUE),
      ).toEqual({ allowed: true });
    }
  });

  it('an evaluator (annual_folders:evaluate) still enters the queue', async () => {
    expect(
      await decide(
        profileOf('director-lf', ['annual_folders:evaluate']),
        QUEUE,
      ),
    ).toEqual({ allowed: true });
  });

  it('a coordinator (neither permission) is refused on the queue', async () => {
    expect(
      await decide(profileOf('coordinator', ['evidence_folders:read']), QUEUE),
    ).toEqual({ allowed: false, code: ErrorCode.GUARD_PERMISSION_DENIED });
  });

  it.each(WRITES.map((t) => [t.handler, t] as const))(
    'division cannot %s (403 GUARD_PERMISSION_DENIED)',
    async (_name, target) => {
      expect(
        await decide(
          profileOf('director-dia', [
            'annual_folders:read',
            'evidence_folders:read',
          ]),
          target,
        ),
      ).toEqual({ allowed: false, code: ErrorCode.GUARD_PERMISSION_DENIED });
    },
  );
});

describe('Seed and migration: annual_folders:read', () => {
  const stripComments = (sql: string): string =>
    sql
      .split('\n')
      .filter((line) => !line.trim().startsWith('--'))
      .join('\n');
  const read = (path: string) =>
    stripComments(
      readFileSync(join(__dirname, '../../../prisma', path), 'utf8'),
    );

  const migration = read(
    'migrations/20261215160000_annual_folders_read_permission/migration.sql',
  );
  const permissionsSeed = read('seeds/permissions.seed.sql');
  const rolePermissionsSeed = read('seeds/role-permissions.seed.sql');

  it('the migration creates the permission, grants it and revokes evaluate from division', () => {
    expect(migration).toContain("'annual_folders:read'");
    expect(migration).toMatch(/INSERT INTO permissions/);
    expect(migration).toMatch(
      /eval_perm\.permission_name = 'annual_folders:evaluate'/,
    );
    expect(migration).toMatch(
      /r\.role_name IN \('director-dia', 'assistant-dia'\)/,
    );
    expect(migration).toMatch(
      /DELETE FROM role_permissions[\s\S]*p\.permission_name = 'annual_folders:evaluate'/,
    );
    expect(migration).toContain('ON CONFLICT');
  });

  it('the seeds repeat it: permission row, assistant-lf grant (copied to union and division) and the division revoke', () => {
    expect(permissionsSeed).toContain("('annual_folders:read'");
    expect(rolePermissionsSeed).toContain("'annual_folders:read',");
    expect(rolePermissionsSeed).toMatch(
      /r\.role_name IN \('director-dia', 'assistant-dia'\)[\s\S]{0,200}p\.permission_name = 'annual_folders:evaluate'/,
    );
  });

  it('does not touch templates, awards or ranking recalculation', () => {
    for (const sql of [migration]) {
      expect(sql).not.toMatch(/annual_folder_templates:/);
      expect(sql).not.toMatch(/award_categories:/);
      expect(sql).not.toMatch(/rankings:recalculate/);
    }
  });
});

describe('Migration: annual_folder_section_reviews', () => {
  const sql = readFileSync(
    join(
      __dirname,
      '../../../prisma/migrations/20261215161000_annual_folder_section_reviews/migration.sql',
    ),
    'utf8',
  );

  it('creates the table with the contract columns and the folder/section/date index', () => {
    for (const column of [
      'review_id',
      'annual_folder_id',
      'section_id',
      'event',
      'level',
      'actor_user_id',
      'earned_points',
      'reason',
      'created_at',
    ]) {
      expect(sql).toContain(`"${column}"`);
    }
    expect(sql).toMatch(
      /ON "annual_folder_section_reviews" \("annual_folder_id", "section_id", "created_at"\)/,
    );
    expect(sql).toMatch(/ON DELETE CASCADE/);
  });

  it('backfills submitted, validated, confirmed and rejected events and the totals', () => {
    expect(sql).toContain("'submitted', 'club'");
    expect(sql).toContain("'validated', 'local_field'");
    expect(sql).toContain("THEN 'confirmed' ELSE 'rejected'");
    expect(sql).toMatch(/UPDATE annual_folders/);
    expect(sql).toMatch(/PREAPPROVED_LF/);
    expect(sql).toMatch(/CLOSED_YEAR' AND e\.lf_approved_at IS NOT NULL/);
  });
});
