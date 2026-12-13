import { ErrorCode } from '../../../errors/error-codes';
import type { PolicyContext } from '../resource-policy';
import { InstanceScopeValidator } from '../scope/instance-scope';
import { InventoryInstancePolicy } from './inventory-instance.policy';

const section = { club_section_id: 5, main_club_id: 10, club_type_id: 2 };
const row = section;

describe('InventoryInstancePolicy', () => {
  const build = (found: unknown, canManage: boolean) => {
    const prisma = {
      club_sections: { findUnique: jest.fn().mockResolvedValue(found) },
    } as any;
    const authorizationContext = {
      canManageClub: jest.fn().mockResolvedValue(canManage),
    } as any;
    return new InventoryInstancePolicy(
      prisma,
      new InstanceScopeValidator(prisma, authorizationContext),
    );
  };
  const ctx = (): PolicyContext => ({
    userId: 'user-1',
    request: { params: { clubId: '5' } },
    resolved: {
      authorization: { effective: { scope: { club: null } } },
    } as any,
    requirement: { permissions: ['x:y'], mode: 'all' },
    resource: { type: 'inventory_instance' },
  });

  it('handles the inventory_instance resource type', () => {
    expect(build(row, true).type).toBe('inventory_instance');
  });

  it('throws 404 when the resource does not exist', async () => {
    await expect(build(null, true).resolve(ctx())).rejects.toMatchObject({
      status: 404,
      code: ErrorCode.CLUB_SECTION_NOT_FOUND,
    });
  });

  it('allows when the actor can manage the club', async () => {
    await expect(build(row, true).resolve(ctx())).resolves.toBe(true);
  });

  it('denies with GUARD_CLUB_SCOPE_REQUIRED otherwise', async () => {
    await expect(build(row, false).resolve(ctx())).rejects.toMatchObject({
      status: 403,
      code: ErrorCode.GUARD_CLUB_SCOPE_REQUIRED,
    });
  });

  describe('territoryAlsoRequires (D2, territorial roles only read)', () => {
    const profile = (opts: {
      roles: Array<{ role_name: string; permissions: string[] }>;
      activeClub?: { clubId: number; sectionId: number };
    }) =>
      ({
        authorization: {
          grants: {
            global_roles: opts.roles,
            direct_permissions: [],
            club_assignments: [],
          },
          active_assignment: { assignment_id: null },
          effective: {
            scope: {
              global: {},
              club: opts.activeClub
                ? {
                    club: { club_id: opts.activeClub.clubId },
                    section: { club_section_id: opts.activeClub.sectionId },
                  }
                : null,
            },
          },
        },
      }) as any;

    const territorialCtx = (
      resolved: any,
      territoryAlsoRequires?: string[],
    ): PolicyContext => ({
      ...ctx(),
      resolved,
      resource: { type: 'inventory_instance', territoryAlsoRequires } as any,
    });

    // A Local Field role without the write permission whose ACTIVE club role
    // (another club) grants it: the territory branch must still refuse.
    const lfReader = profile({
      roles: [{ role_name: 'director-lf', permissions: ['inventory:read'] }],
      activeClub: { clubId: 99, sectionId: 77 },
    });
    const admin = profile({
      roles: [
        {
          role_name: 'admin',
          permissions: ['inventory:read', 'inventory:create'],
        },
      ],
    });
    const clubDirector = profile({
      roles: [{ role_name: 'user', permissions: [] }],
      activeClub: { clubId: 10, sectionId: 5 },
    });

    it('denies a territorial actor without the write permission', async () => {
      await expect(
        build(row, true).resolve(
          territorialCtx(lfReader, ['inventory:create']),
        ),
      ).rejects.toMatchObject({
        status: 403,
        code: ErrorCode.INVENTORY_TERRITORY_READ_ONLY,
      });
    });

    it('still lets the same actor read (route without the option)', async () => {
      await expect(
        build(row, true).resolve(territorialCtx(lfReader)),
      ).resolves.toBe(true);
    });

    it('lets admin write inside its territory', async () => {
      await expect(
        build(row, true).resolve(territorialCtx(admin, ['inventory:create'])),
      ).resolves.toBe(true);
    });

    it('lets the director of the section write its own section', async () => {
      await expect(
        build(row, false).resolve(
          territorialCtx(clubDirector, ['inventory:create']),
        ),
      ).resolves.toBe(true);
    });

    it('does not let a club director write another section of the club', async () => {
      const other = profile({
        roles: [{ role_name: 'user', permissions: [] }],
        activeClub: { clubId: 10, sectionId: 6 },
      });
      await expect(
        build(row, false).resolve(territorialCtx(other, ['inventory:create'])),
      ).rejects.toMatchObject({ code: ErrorCode.GUARD_CLUB_SCOPE_REQUIRED });
    });
  });
});
