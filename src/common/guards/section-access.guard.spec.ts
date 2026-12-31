import type { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ErrorCode } from '../errors/error-codes';
import {
  RequireSectionAccess,
  SectionAccessGuard,
} from './section-access.guard';
import type { SectionAccessKey } from '../authorization/section-access-rules';

const SECTION_ID = 20;

class AnnualRoute {
  @RequireSectionAccess('club_members.annual_continuations')
  handler() {}
}
class ManageRoute {
  @RequireSectionAccess('club_sections.manage')
  handler() {}
}
class OpenRoute {
  handler() {}
}

function profile(opts: {
  globalRoles?: string[];
  club?: { role: string; sectionId?: number; operational?: boolean };
}) {
  return {
    authorization: {
      grants: {
        global_roles: (opts.globalRoles ?? []).map((role_name) => ({
          role_name,
          permissions: [],
          scope: {},
        })),
        club_assignments: opts.club
          ? [
              {
                role_name: opts.club.role,
                operational: opts.club.operational ?? true,
                section: { club_section_id: opts.club.sectionId ?? SECTION_ID },
              },
            ]
          : [],
      },
      effective: { scope: { global: {}, club: null } },
    },
  } as any;
}

describe('SectionAccessGuard', () => {
  const resolveUserAuthorization = jest.fn();
  const guard = new SectionAccessGuard(new Reflector(), {
    resolveUserAuthorization,
  } as never);

  const run = (route: 'annual' | 'manage' | 'open', resolved: unknown) => {
    resolveUserAuthorization.mockResolvedValue(resolved);
    const Cls =
      route === 'annual'
        ? AnnualRoute
        : route === 'manage'
          ? ManageRoute
          : OpenRoute;
    const instance = new Cls();
    const context = {
      getHandler: () => instance.handler,
      getClass: () => Cls,
      switchToHttp: () => ({
        getRequest: () => ({
          user: { sub: 'actor-1' },
          params: { sectionId: String(SECTION_ID) },
        }),
      }),
    } as unknown as ExecutionContext;
    return guard.canActivate(context);
  };

  beforeEach(() => jest.clearAllMocks());

  describe('club_members.annual_continuations', () => {
    it.each(['director-union', 'director-division', 'assistant-union'])(
      'refuses an actor whose only way in is %s',
      async (role) => {
        await expect(
          run('annual', profile({ globalRoles: ['user', role] })),
        ).rejects.toMatchObject({
          code: ErrorCode.ANNUAL_CONTINUATION_FORBIDDEN,
        });
      },
    );

    it.each([
      'super-admin',
      'admin',
      'assistant-admin',
      'director-lf',
      'assistant-lf',
    ])('lets %s through', async (role) => {
      await expect(
        run('annual', profile({ globalRoles: [role] })),
      ).resolves.toBe(true);
    });

    it.each([
      'director',
      'deputy-director',
      'secretary',
      'secretary-treasurer',
    ])('lets the %s of that section through', async (role) => {
      await expect(
        run('annual', profile({ globalRoles: ['user'], club: { role } })),
      ).resolves.toBe(true);
    });

    it('lets a union actor through when they also direct that section', async () => {
      await expect(
        run(
          'annual',
          profile({
            globalRoles: ['director-union'],
            club: { role: 'director' },
          }),
        ),
      ).resolves.toBe(true);
    });

    it.each([
      ['another section', { role: 'director', sectionId: 99 }],
      ['a role outside the rule', { role: 'counselor' }],
      [
        'a non operational assignment',
        { role: 'director', operational: false },
      ],
    ])('refuses an assignment in %s', async (_label, club) => {
      await expect(
        run('annual', profile({ globalRoles: ['user'], club })),
      ).rejects.toMatchObject({
        code: ErrorCode.ANNUAL_CONTINUATION_FORBIDDEN,
      });
    });
  });

  describe('club_sections.manage', () => {
    it.each(['director-union', 'director-division'])(
      'refuses %s only',
      async (role) => {
        await expect(
          run('manage', profile({ globalRoles: [role] })),
        ).rejects.toMatchObject({
          code: ErrorCode.CLUB_SECTION_MANAGE_FORBIDDEN,
        });
      },
    );

    it.each([
      'assistant-lf',
      'director-lf',
      'admin',
      'assistant-admin',
      'super-admin',
    ])('lets %s through', async (role) => {
      await expect(
        run('manage', profile({ globalRoles: [role] })),
      ).resolves.toBe(true);
    });

    it.each(['director', 'secretary', 'secretary-treasurer'])(
      'lets the %s of that section through',
      async (role) => {
        await expect(
          run('manage', profile({ globalRoles: ['user'], club: { role } })),
        ).resolves.toBe(true);
      },
    );

    it('keeps the deputy director out (no club_sections:update either)', async () => {
      await expect(
        run(
          'manage',
          profile({ globalRoles: ['user'], club: { role: 'deputy-director' } }),
        ),
      ).rejects.toMatchObject({
        code: ErrorCode.CLUB_SECTION_MANAGE_FORBIDDEN,
      });
    });
  });

  it('is a no-op on routes without the decorator', async () => {
    await expect(run('open', profile({}))).resolves.toBe(true);
    expect(resolveUserAuthorization).not.toHaveBeenCalled();
  });

  it('rule keys stay typed', () => {
    const key: SectionAccessKey = 'club_sections.manage';
    expect(key).toBeDefined();
  });
});
