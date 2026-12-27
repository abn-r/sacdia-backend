import { Test, TestingModule } from '@nestjs/testing';
import { RbacService } from './rbac.service';
import { PrismaService } from '../prisma/prisma.service';
import { AuthorizationContextService } from '../common/services/authorization-context.service';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { CreateRoleDto, RoleCategoryEnum } from './dto/create-role.dto';
import { UpdateRoleDto } from './dto/update-role.dto';
import { ErrorCode } from '../common/errors/error-codes';

// ─── Fixtures ─────────────────────────────────────────────────────────────────

const PERMISSION_ID = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const PERMISSION_ID_2 = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
const ROLE_ID = 'cccccccc-cccc-cccc-cccc-cccccccccccc';
const ROLE_PERMISSION_ID = 'dddddddd-dddd-dddd-dddd-dddddddddddd';

const basePermission = {
  permission_id: PERMISSION_ID,
  permission_name: 'users:read',
  description: 'Ver usuarios',
  active: true,
  created_at: new Date('2025-01-01'),
  modified_at: new Date('2025-01-01'),
};

const basePermission2 = {
  permission_id: PERMISSION_ID_2,
  permission_name: 'users:write',
  description: 'Escribir usuarios',
  active: true,
  created_at: new Date('2025-01-01'),
  modified_at: new Date('2025-01-01'),
};

const baseRole = {
  role_id: ROLE_ID,
  role_name: 'admin',
  description: 'Administrador del sistema con acceso completo',
  role_category: 'GLOBAL',
  active: true,
  created_at: new Date('2025-01-01'),
  modified_at: new Date('2025-01-01'),
};

const superAdminRole = {
  role_id: 'ffffffff-ffff-ffff-ffff-ffffffffffff',
  role_name: 'super-admin',
  description: 'Super administrador con control total del sistema',
  role_category: 'GLOBAL',
  active: true,
  created_at: new Date('2025-01-01'),
  modified_at: new Date('2025-01-01'),
};

const USER_ID = '11111111-1111-1111-1111-111111111111';

const baseRoleWithPermissions = {
  ...baseRole,
  role_permissions: [
    {
      role_permission_id: ROLE_PERMISSION_ID,
      role_id: ROLE_ID,
      permission_id: PERMISSION_ID,
      active: true,
      permissions: {
        permission_id: PERMISSION_ID,
        permission_name: 'users:read',
        description: 'Ver usuarios',
      },
    },
  ],
};

const baseRolePermissionRecord = {
  role_permission_id: ROLE_PERMISSION_ID,
  role_id: ROLE_ID,
  permission_id: PERMISSION_ID,
  active: true,
};

// ─── Mock PrismaService ────────────────────────────────────────────────────────

const mockPrismaService = {
  permissions: {
    findMany: jest.fn(),
    findUnique: jest.fn(),
    findFirst: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
  },
  roles: {
    findMany: jest.fn(),
    findUnique: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
  },
  users: {
    findUnique: jest.fn(),
    findMany: jest.fn(),
    count: jest.fn(),
  },
  audit_logs: {
    findMany: jest.fn(),
    count: jest.fn(),
  },
  users_permissions: {
    findMany: jest.fn(),
    count: jest.fn(),
  },
  $queryRaw: jest.fn(),
  role_permissions: {
    findFirst: jest.fn(),
    findMany: jest.fn(),
    create: jest.fn(),
    createMany: jest.fn(),
    update: jest.fn(),
    updateMany: jest.fn(),
  },
  users_roles: {
    count: jest.fn(),
    findMany: jest.fn(),
    findFirst: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
  },
  club_role_assignments: {
    findMany: jest.fn(),
  },
  // Prisma interactive transaction mock: executes callback with a tx proxy
  $transaction: jest
    .fn()
    .mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) => {
      // Pass a tx object that delegates to the same mocks
      const txProxy = {
        roles: mockPrismaService.roles,
        permissions: mockPrismaService.permissions,
        role_permissions: mockPrismaService.role_permissions,
      };
      return fn(txProxy);
    }),
};

// ─── Suite ────────────────────────────────────────────────────────────────────

describe('RbacService', () => {
  let service: RbacService;
  let auditLogs: { recordEvent: jest.Mock };

  beforeEach(async () => {
    jest.clearAllMocks();
    mockPrismaService.users_roles.findMany.mockResolvedValue([]);
    mockPrismaService.club_role_assignments.findMany.mockResolvedValue([]);
    mockPrismaService.$queryRaw.mockResolvedValue([]);
    mockPrismaService.users.findMany.mockResolvedValue([]);
    auditLogs = { recordEvent: jest.fn().mockResolvedValue(undefined) };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        RbacService,
        { provide: PrismaService, useValue: mockPrismaService },
        {
          provide: AuthorizationContextService,
          useValue: {
            invalidateUserAuthorizationCache: jest.fn(),
            isSuperAdmin: jest.fn().mockResolvedValue(false),
          },
        },
        { provide: AuditLogsService, useValue: auditLogs },
      ],
    }).compile();

    service = module.get<RbacService>(RbacService);
  });

  // ============================================================
  // listPermissions
  // ============================================================

  describe('listPermissions', () => {
    it('TC01 - returns all permissions ordered by name', async () => {
      mockPrismaService.permissions.findMany.mockResolvedValue([
        basePermission,
        basePermission2,
      ]);

      const result = await service.listPermissions();

      expect(result).toHaveLength(2);
      expect(mockPrismaService.permissions.findMany).toHaveBeenCalledWith({
        orderBy: { permission_name: 'asc' },
        take: 500,
      });
    });

    it('TC02 - returns empty array when no permissions exist', async () => {
      mockPrismaService.permissions.findMany.mockResolvedValue([]);

      const result = await service.listPermissions();

      expect(result).toEqual([]);
    });
  });

  // ============================================================
  // getPermissionById
  // ============================================================

  describe('getPermissionById', () => {
    it('TC03 - happy path: returns permission when found', async () => {
      mockPrismaService.permissions.findUnique.mockResolvedValue(
        basePermission,
      );

      const result = await service.getPermissionById(PERMISSION_ID);

      expect(result.permission_id).toBe(PERMISSION_ID);
      expect(result.permission_name).toBe('users:read');
    });

    it('TC04 - error: throws NotFoundException when permission not found', async () => {
      mockPrismaService.permissions.findUnique.mockResolvedValue(null);

      await expect(
        service.getPermissionById(PERMISSION_ID),
      ).rejects.toMatchObject({ code: ErrorCode.RBAC_PERMISSION_NOT_FOUND });
    });
  });

  // ============================================================
  // listRoles
  // ============================================================

  describe('listRoles', () => {
    it('TC14 - returns only active roles with their active permissions', async () => {
      mockPrismaService.roles.findMany.mockResolvedValue([
        baseRoleWithPermissions,
      ]);

      const result = await service.listRoles();

      expect(result).toHaveLength(1);
      expect(result[0].role_name).toBe('admin');
      expect(mockPrismaService.roles.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { active: true },
          orderBy: { role_name: 'asc' },
        }),
      );
    });

    it('TC15 - returns empty array when no active roles exist', async () => {
      mockPrismaService.roles.findMany.mockResolvedValue([]);

      const result = await service.listRoles();

      expect(result).toEqual([]);
    });
  });

  // ============================================================
  // getRoleWithPermissions
  // ============================================================

  describe('getRoleWithPermissions', () => {
    it('TC16 - happy path: returns role with its active permissions', async () => {
      mockPrismaService.roles.findUnique.mockResolvedValue(
        baseRoleWithPermissions,
      );

      const result = await service.getRoleWithPermissions(ROLE_ID);

      expect(result.role_id).toBe(ROLE_ID);
      expect(result.role_permissions).toHaveLength(1);
    });

    it('TC17 - error: throws NotFoundException when role not found', async () => {
      mockPrismaService.roles.findUnique.mockResolvedValue(null);

      await expect(
        service.getRoleWithPermissions(ROLE_ID),
      ).rejects.toMatchObject({ code: ErrorCode.RBAC_ROLE_NOT_FOUND });
    });
  });

  // ============================================================
  // assignPermissionsToRole
  // ============================================================

  describe('assignPermissionsToRole', () => {
    it('TC18 - happy path: creates new role-permission assignments', async () => {
      mockPrismaService.roles.findUnique.mockResolvedValue(baseRole);
      mockPrismaService.permissions.findMany.mockResolvedValue([
        basePermission,
        basePermission2,
      ]);
      // Both permissions have no existing assignment
      mockPrismaService.role_permissions.findFirst.mockResolvedValue(null);
      mockPrismaService.role_permissions.create.mockResolvedValue({});

      const result = await service.assignPermissionsToRole(ROLE_ID, [
        PERMISSION_ID,
        PERMISSION_ID_2,
      ]);

      expect(result.success).toBe(true);
      expect(result.created).toBe(2);
      expect(result.reactivated).toBe(0);
      expect(mockPrismaService.role_permissions.create).toHaveBeenCalledTimes(
        2,
      );
    });

    it('TC19 - reactivates previously deactivated assignment instead of creating duplicate', async () => {
      mockPrismaService.roles.findUnique.mockResolvedValue(baseRole);
      mockPrismaService.permissions.findMany.mockResolvedValue([
        basePermission,
      ]);
      // Existing inactive assignment
      mockPrismaService.role_permissions.findFirst.mockResolvedValue({
        ...baseRolePermissionRecord,
        active: false,
      });
      mockPrismaService.role_permissions.update.mockResolvedValue({
        ...baseRolePermissionRecord,
        active: true,
      });

      const result = await service.assignPermissionsToRole(ROLE_ID, [
        PERMISSION_ID,
      ]);

      expect(result.created).toBe(0);
      expect(result.reactivated).toBe(1);
      expect(mockPrismaService.role_permissions.create).not.toHaveBeenCalled();
    });

    it('TC20 - skips already active assignments (returns "existing")', async () => {
      mockPrismaService.roles.findUnique.mockResolvedValue(baseRole);
      mockPrismaService.permissions.findMany.mockResolvedValue([
        basePermission,
      ]);
      // Existing active assignment → skip
      mockPrismaService.role_permissions.findFirst.mockResolvedValue(
        baseRolePermissionRecord,
      );

      const result = await service.assignPermissionsToRole(ROLE_ID, [
        PERMISSION_ID,
      ]);

      expect(result.created).toBe(0);
      expect(result.reactivated).toBe(0);
      expect(mockPrismaService.role_permissions.create).not.toHaveBeenCalled();
      expect(mockPrismaService.role_permissions.update).not.toHaveBeenCalled();
    });

    it('TC21 - error: throws NotFoundException when role not found', async () => {
      mockPrismaService.roles.findUnique.mockResolvedValue(null);

      await expect(
        service.assignPermissionsToRole(ROLE_ID, [PERMISSION_ID]),
      ).rejects.toMatchObject({ code: ErrorCode.RBAC_ROLE_NOT_FOUND });
    });

    it('TC22 - error: throws NotFoundException when one of the permissions does not exist', async () => {
      const MISSING_ID = 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee';
      mockPrismaService.roles.findUnique.mockResolvedValue(baseRole);
      // Only one permission found, but two were requested
      mockPrismaService.permissions.findMany.mockResolvedValue([
        basePermission,
      ]);

      await expect(
        service.assignPermissionsToRole(ROLE_ID, [PERMISSION_ID, MISSING_ID]),
      ).rejects.toMatchObject({ code: ErrorCode.RBAC_PERMISSIONS_NOT_FOUND });
    });
  });

  // ============================================================
  // removePermissionFromRole
  // ============================================================

  describe('removePermissionFromRole', () => {
    it('TC23 - happy path: soft-removes an active permission from role', async () => {
      mockPrismaService.role_permissions.findFirst.mockResolvedValue(
        baseRolePermissionRecord,
      );
      mockPrismaService.role_permissions.update.mockResolvedValue({
        ...baseRolePermissionRecord,
        active: false,
      });

      const result = await service.removePermissionFromRole(
        ROLE_ID,
        PERMISSION_ID,
      );

      expect(result).toEqual({
        success: true,
        message: 'Permiso removido del rol',
      });
      expect(mockPrismaService.role_permissions.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { role_permission_id: ROLE_PERMISSION_ID },
          data: expect.objectContaining({ active: false }),
        }),
      );
    });

    it('TC24 - error: throws NotFoundException when active assignment not found', async () => {
      mockPrismaService.role_permissions.findFirst.mockResolvedValue(null);

      await expect(
        service.removePermissionFromRole(ROLE_ID, PERMISSION_ID),
      ).rejects.toMatchObject({
        code: ErrorCode.RBAC_ROLE_PERMISSION_NOT_FOUND,
      });
    });
  });

  // ============================================================
  // listRoles (active filter)
  // ============================================================

  describe('listRoles — active filter', () => {
    it('TC-LR1 - default (no arg): queries only active roles', async () => {
      mockPrismaService.roles.findMany.mockResolvedValue([
        baseRoleWithPermissions,
      ]);

      await service.listRoles();

      expect(mockPrismaService.roles.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { active: true } }),
      );
    });

    it('TC-LR2 - active=false: queries only inactive roles', async () => {
      mockPrismaService.roles.findMany.mockResolvedValue([]);

      await service.listRoles(false);

      expect(mockPrismaService.roles.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { active: false } }),
      );
    });

    it("TC-LR3 - active='all': no active filter", async () => {
      mockPrismaService.roles.findMany.mockResolvedValue([
        baseRoleWithPermissions,
      ]);

      await service.listRoles('all');

      expect(mockPrismaService.roles.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: {} }),
      );
    });
  });

  // ============================================================
  // createRole
  // ============================================================

  describe('createRole', () => {
    const dto: CreateRoleDto = {
      role_name: 'club_treasurer',
      description:
        'Rol encargado de la tesorería del club con acceso financiero',
      role_category: RoleCategoryEnum.CLUB,
    };

    it('TC-CR1 - happy path: creates role without permissions', async () => {
      mockPrismaService.roles.findUnique.mockResolvedValue(null);
      mockPrismaService.roles.create.mockResolvedValue({
        ...baseRole,
        role_name: 'club_treasurer',
        role_id: ROLE_ID,
      });
      // Second findUnique in transaction (returns created role with permissions)
      mockPrismaService.roles.findUnique
        .mockResolvedValueOnce(null) // uniqueness check
        .mockResolvedValueOnce({
          // tx findUnique after create
          ...baseRole,
          role_name: 'club_treasurer',
          role_permissions: [],
        });

      const result = await service.createRole(dto);

      expect(result!.role_name).toBe('club_treasurer');
      expect(mockPrismaService.roles.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            role_name: 'club_treasurer',
            description: dto.description,
            role_category: RoleCategoryEnum.CLUB,
          }),
        }),
      );
    });

    it('TC-CR2 - happy path: creates role with permission_ids', async () => {
      const dtoWithPerms: CreateRoleDto = {
        ...dto,
        permission_ids: [PERMISSION_ID],
      };

      mockPrismaService.roles.findUnique.mockResolvedValue(null);
      mockPrismaService.permissions.findMany.mockResolvedValue([
        basePermission,
      ]);
      mockPrismaService.roles.create.mockResolvedValue({
        ...baseRole,
        role_name: 'club_treasurer',
      });
      mockPrismaService.role_permissions.createMany.mockResolvedValue({
        count: 1,
      });
      mockPrismaService.roles.findUnique
        .mockResolvedValueOnce(null) // uniqueness check
        .mockResolvedValueOnce({
          ...baseRole,
          role_name: 'club_treasurer',
          role_permissions: [],
        });

      await service.createRole(dtoWithPerms);

      expect(
        mockPrismaService.role_permissions.createMany,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          data: [{ role_id: ROLE_ID, permission_id: PERMISSION_ID }],
        }),
      );
    });

    it('TC-CR3 - error: throws BadRequestException when role_name is "super-admin"', async () => {
      const reserved: CreateRoleDto = {
        ...dto,
        role_name: 'super-admin',
      };

      await expect(service.createRole(reserved)).rejects.toMatchObject({
        code: ErrorCode.RBAC_ROLE_NAME_RESERVED,
      });
      expect(mockPrismaService.roles.findUnique).not.toHaveBeenCalled();
    });

    it('TC-CR4 - error: throws ConflictException when role_name already exists', async () => {
      mockPrismaService.roles.findUnique.mockResolvedValue(baseRole);

      await expect(service.createRole(dto)).rejects.toMatchObject({
        code: ErrorCode.RBAC_ROLE_NAME_CONFLICT,
      });
      expect(mockPrismaService.roles.create).not.toHaveBeenCalled();
    });

    it('TC-CR5 - error: throws NotFoundException when permission_id does not exist', async () => {
      const dtoWithBadPerm: CreateRoleDto = {
        ...dto,
        permission_ids: ['ffffffff-ffff-ffff-ffff-ffffffffffff'],
      };

      mockPrismaService.roles.findUnique.mockResolvedValue(null);
      mockPrismaService.permissions.findMany.mockResolvedValue([]); // no permissions found

      await expect(service.createRole(dtoWithBadPerm)).rejects.toMatchObject({
        code: ErrorCode.RBAC_PERMISSIONS_NOT_FOUND,
      });
      expect(mockPrismaService.$transaction).not.toHaveBeenCalled();
    });

    it('TC-CR6 - error: role_name pattern "super-admin" blocked even with different casing is still blocked at exact match', async () => {
      // Pattern validation happens at DTO layer (via @Matches), but service also blocks exact 'super-admin'
      await expect(
        service.createRole({ ...dto, role_name: 'super-admin' }),
      ).rejects.toMatchObject({ code: ErrorCode.RBAC_ROLE_NAME_RESERVED });
    });
  });

  // ============================================================
  // updateRole
  // ============================================================

  describe('updateRole', () => {
    it('TC-UR1 - happy path: updates description only', async () => {
      const updateDto: UpdateRoleDto = {
        description: 'Nueva descripción detallada del rol de administrador',
      };
      const updated = {
        ...baseRoleWithPermissions,
        description: updateDto.description,
      };

      mockPrismaService.roles.findUnique
        .mockResolvedValueOnce(baseRole) // load check
        .mockResolvedValueOnce(updated); // final fetch
      mockPrismaService.roles.update.mockResolvedValue(updated);

      const result = await service.updateRole(ROLE_ID, updateDto);

      expect(mockPrismaService.roles.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { role_id: ROLE_ID },
          data: expect.objectContaining({ description: updateDto.description }),
        }),
      );
      expect(result!.description).toBe(updateDto.description);
    });

    it('TC-UR2 - error: throws ForbiddenException when updating super-admin role', async () => {
      mockPrismaService.roles.findUnique.mockResolvedValue(superAdminRole);

      await expect(
        service.updateRole(superAdminRole.role_id, { description: 'Cambio' }),
      ).rejects.toMatchObject({ code: ErrorCode.RBAC_ROLE_PROTECTED });
    });

    it('TC-UR3 - error: throws BadRequestException when body contains role_name', async () => {
      mockPrismaService.roles.findUnique.mockResolvedValue(baseRole);

      // Simulate caller sneaking role_name into the body (bypass DTO — raw object)
      const bodyWithName = {
        description: 'desc válida aquí hay más de diez chars',
        role_name: 'new_name',
      };

      await expect(
        service.updateRole(ROLE_ID, bodyWithName),
      ).rejects.toMatchObject({ code: ErrorCode.RBAC_ROLE_NAME_IMMUTABLE });
    });

    it('TC-UR4 - error: throws NotFoundException when role does not exist', async () => {
      mockPrismaService.roles.findUnique.mockResolvedValue(null);

      await expect(
        service.updateRole(ROLE_ID, {
          description: 'Descripción válida completa aquí',
        }),
      ).rejects.toMatchObject({ code: ErrorCode.RBAC_ROLE_NOT_FOUND });
    });
  });

  // ============================================================
  // deactivateRole
  // ============================================================

  // Role holders: global (users_roles) and club (club_role_assignments) rows.
  function mockRoleHolders(globalIds: string[], clubIds: string[] = []) {
    mockPrismaService.users_roles.findMany.mockResolvedValue(
      globalIds.map((user_id) => ({ user_id })),
    );
    mockPrismaService.club_role_assignments.findMany.mockResolvedValue(
      clubIds.map((user_id) => ({ user_id })),
    );
  }

  describe('deactivateRole', () => {
    it('TC-DR1 - happy path: soft-deletes role when no users assigned', async () => {
      mockPrismaService.roles.findUnique.mockResolvedValue(baseRole);
      mockRoleHolders([]);
      mockPrismaService.roles.update.mockResolvedValue({
        ...baseRole,
        active: false,
      });

      const result = await service.deactivateRole(ROLE_ID);

      expect(result).toEqual({ success: true, role_id: ROLE_ID });
      expect(mockPrismaService.roles.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { role_id: ROLE_ID },
          data: expect.objectContaining({ active: false }),
        }),
      );
    });

    it('TC-DR2 - error: throws ForbiddenException when role is super-admin', async () => {
      mockPrismaService.roles.findUnique.mockResolvedValue(superAdminRole);

      await expect(
        service.deactivateRole(superAdminRole.role_id),
      ).rejects.toMatchObject({ code: ErrorCode.RBAC_ROLE_PROTECTED });
      expect(mockPrismaService.users_roles.findMany).not.toHaveBeenCalled();
    });

    it('TC-DR3 - error: throws AppConflictException when users are still assigned', async () => {
      mockPrismaService.roles.findUnique.mockResolvedValue(baseRole);
      mockRoleHolders(['u1', 'u2', 'u3']);

      await expect(service.deactivateRole(ROLE_ID)).rejects.toMatchObject({
        code: ErrorCode.RBAC_ROLE_HAS_ASSIGNMENTS,
      });
      expect(mockPrismaService.roles.update).not.toHaveBeenCalled();
    });

    it('TC-DR4 - error: throws NotFoundException when role does not exist', async () => {
      mockPrismaService.roles.findUnique.mockResolvedValue(null);

      await expect(service.deactivateRole(ROLE_ID)).rejects.toMatchObject({
        code: ErrorCode.RBAC_ROLE_NOT_FOUND,
      });
    });

    it('TC-DR5 - throws AppConflictException when exactly 1 user assigned', async () => {
      mockPrismaService.roles.findUnique.mockResolvedValue(baseRole);
      mockRoleHolders(['u1']);

      await expect(service.deactivateRole(ROLE_ID)).rejects.toMatchObject({
        code: ErrorCode.RBAC_ROLE_HAS_ASSIGNMENTS,
      });
    });

    it('TC-DR6 - blocks when the role is only held through a club assignment', async () => {
      mockPrismaService.roles.findUnique.mockResolvedValue(baseRole);
      mockRoleHolders([], ['u9']);

      await expect(service.deactivateRole(ROLE_ID)).rejects.toMatchObject({
        code: ErrorCode.RBAC_ROLE_HAS_ASSIGNMENTS,
      });
      expect(mockPrismaService.roles.update).not.toHaveBeenCalled();
    });
  });

  describe('getRoleUsage', () => {
    it('counts distinct people across global and club assignments, same as deactivateRole', async () => {
      mockPrismaService.roles.findUnique.mockResolvedValue(baseRole);
      // u2 holds the role globally and in a club section: counted once.
      mockRoleHolders(['u1', 'u2'], ['u2', 'u3', 'u4']);

      const usage = await service.getRoleUsage(ROLE_ID);

      expect(usage).toEqual({ role_id: ROLE_ID, users_count: 4 });
      expect(mockPrismaService.users_roles.findMany).toHaveBeenCalledWith({
        where: { role_id: ROLE_ID, active: true },
        select: { user_id: true },
        distinct: ['user_id'],
      });
      expect(
        mockPrismaService.club_role_assignments.findMany,
      ).toHaveBeenCalledWith({
        where: {
          role_id: ROLE_ID,
          active: true,
          status: { in: ['active', 'pending'] },
          AND: [
            {
              OR: [{ end_date: null }, { end_date: { gte: expect.any(Date) } }],
            },
            {
              OR: [
                { expires_at: null },
                { expires_at: { gt: expect.any(Date) } },
              ],
            },
          ],
        },
        select: { user_id: true },
        distinct: ['user_id'],
      });

      // deactivateRole blocks with exactly the number reported by getRoleUsage
      const error = await service.deactivateRole(ROLE_ID).catch((e) => e);
      expect(error).toMatchObject({
        code: ErrorCode.RBAC_ROLE_HAS_ASSIGNMENTS,
      });
      expect(error.getResponse()).toMatchObject({
        namedArgs: { id: ROLE_ID, count: 4 },
      });
    });

    it('throws RBAC_ROLE_NOT_FOUND when the role does not exist', async () => {
      mockPrismaService.roles.findUnique.mockResolvedValue(null);

      await expect(service.getRoleUsage(ROLE_ID)).rejects.toMatchObject({
        code: ErrorCode.RBAC_ROLE_NOT_FOUND,
      });
      expect(mockPrismaService.users_roles.findMany).not.toHaveBeenCalled();
      expect(
        mockPrismaService.club_role_assignments.findMany,
      ).not.toHaveBeenCalled();
    });
  });

  describe('syncRolePermissions', () => {
    it('TC25 - happy path: adds new permissions and removes unlisted ones', async () => {
      // Current active: PERMISSION_ID. Desired: PERMISSION_ID_2
      const currentAssignments = [
        {
          ...baseRolePermissionRecord,
          role_permission_id: 'old-rp-id',
          permission_id: PERMISSION_ID,
        },
      ];

      mockPrismaService.roles.findUnique.mockResolvedValue(baseRole);
      mockPrismaService.permissions.findMany.mockResolvedValue([
        { permission_id: PERMISSION_ID_2 },
      ]);
      // 1st: current active rows; 2nd: previously deactivated rows for the adds
      mockPrismaService.role_permissions.findMany
        .mockResolvedValueOnce(currentAssignments)
        .mockResolvedValueOnce([]);
      mockPrismaService.role_permissions.updateMany.mockResolvedValue({
        count: 1,
      });
      mockPrismaService.role_permissions.createMany.mockResolvedValue({
        count: 1,
      });

      const result = await service.syncRolePermissions(
        ROLE_ID,
        [PERMISSION_ID_2],
        USER_ID,
      );

      expect(result).toEqual({ success: true, added: 1, removed: 1 });
      expect(mockPrismaService.$transaction).toHaveBeenCalledTimes(1);
      expect(
        mockPrismaService.role_permissions.updateMany,
      ).toHaveBeenCalledWith({
        where: { role_permission_id: { in: ['old-rp-id'] } },
        data: { active: false, modified_at: expect.any(Date) },
      });
      expect(
        mockPrismaService.role_permissions.createMany,
      ).toHaveBeenCalledWith({
        data: [{ role_id: ROLE_ID, permission_id: PERMISSION_ID_2 }],
      });
      expect(auditLogs.recordEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          entity_type: 'role_permissions',
          entity_id: ROLE_ID,
          action: 'UPDATED',
          actor_user_id: USER_ID,
          changes: expect.objectContaining({
            added: [PERMISSION_ID_2],
            removed: [PERMISSION_ID],
          }),
        }),
      );
    });

    it('TC26 - no-op: returns zero added/removed when permissions already match', async () => {
      const currentAssignments = [
        { ...baseRolePermissionRecord, permission_id: PERMISSION_ID },
      ];

      mockPrismaService.roles.findUnique.mockResolvedValue(baseRole);
      mockPrismaService.role_permissions.findMany.mockResolvedValue(
        currentAssignments,
      );

      const result = await service.syncRolePermissions(ROLE_ID, [
        PERMISSION_ID,
      ]);

      expect(result.added).toBe(0);
      expect(result.removed).toBe(0);
      expect(
        mockPrismaService.role_permissions.updateMany,
      ).not.toHaveBeenCalled();
    });

    it('TC27 - error: throws NotFoundException when role not found', async () => {
      mockPrismaService.roles.findUnique.mockResolvedValue(null);

      await expect(
        service.syncRolePermissions(ROLE_ID, [PERMISSION_ID]),
      ).rejects.toMatchObject({ code: ErrorCode.RBAC_ROLE_NOT_FOUND });
    });

    it('TC28 - removes all current permissions when desired list is empty', async () => {
      const currentAssignments = [
        { ...baseRolePermissionRecord, permission_id: PERMISSION_ID },
      ];

      mockPrismaService.roles.findUnique.mockResolvedValue(baseRole);
      mockPrismaService.role_permissions.findMany.mockResolvedValue(
        currentAssignments,
      );
      mockPrismaService.role_permissions.updateMany.mockResolvedValue({
        count: 1,
      });

      const result = await service.syncRolePermissions(ROLE_ID, []);

      expect(result.removed).toBe(1);
      expect(result.added).toBe(0);
    });

    it('invalidates auth-context cache for global and club users that hold the changed role', async () => {
      const clubUserId = '44444444-4444-4444-4444-444444444444';
      const currentAssignments = [
        { ...baseRolePermissionRecord, permission_id: PERMISSION_ID },
      ];

      mockPrismaService.roles.findUnique.mockResolvedValue(baseRole);
      mockPrismaService.role_permissions.findMany.mockResolvedValue(
        currentAssignments,
      );
      mockPrismaService.role_permissions.updateMany.mockResolvedValue({
        count: 1,
      });
      mockPrismaService.users_roles.findMany.mockResolvedValue([
        { user_id: USER_ID },
      ]);
      mockPrismaService.club_role_assignments.findMany.mockResolvedValue([
        { user_id: clubUserId },
      ]);

      await service.syncRolePermissions(ROLE_ID, []);

      const authorizationContext = (service as any).authorizationContext;
      expect(
        authorizationContext.invalidateUserAuthorizationCache,
      ).toHaveBeenCalledWith(USER_ID);
      expect(
        authorizationContext.invalidateUserAuthorizationCache,
      ).toHaveBeenCalledWith(clubUserId);
    });
  });
  // ============================================================
  // Roles y permisos V2
  // ============================================================

  describe('super-admin protection (D1)', () => {
    beforeEach(() => {
      mockPrismaService.roles.findUnique.mockResolvedValue(superAdminRole);
    });

    it('assignPermissionsToRole: 403 RBAC_ROLE_PROTECTED, nothing written', async () => {
      await expect(
        service.assignPermissionsToRole(superAdminRole.role_id, [
          PERMISSION_ID,
        ]),
      ).rejects.toMatchObject({ code: ErrorCode.RBAC_ROLE_PROTECTED });

      expect(mockPrismaService.role_permissions.create).not.toHaveBeenCalled();
      expect(mockPrismaService.role_permissions.update).not.toHaveBeenCalled();
      expect(auditLogs.recordEvent).not.toHaveBeenCalled();
    });

    it('syncRolePermissions: 403 RBAC_ROLE_PROTECTED, no transaction opened', async () => {
      await expect(
        service.syncRolePermissions(superAdminRole.role_id, [PERMISSION_ID]),
      ).rejects.toMatchObject({ code: ErrorCode.RBAC_ROLE_PROTECTED });

      expect(mockPrismaService.$transaction).not.toHaveBeenCalled();
      expect(
        mockPrismaService.role_permissions.updateMany,
      ).not.toHaveBeenCalled();
      expect(auditLogs.recordEvent).not.toHaveBeenCalled();
    });

    it('removePermissionFromRole: 403 RBAC_ROLE_PROTECTED, nothing written', async () => {
      await expect(
        service.removePermissionFromRole(superAdminRole.role_id, PERMISSION_ID),
      ).rejects.toMatchObject({ code: ErrorCode.RBAC_ROLE_PROTECTED });

      expect(mockPrismaService.role_permissions.update).not.toHaveBeenCalled();
      expect(auditLogs.recordEvent).not.toHaveBeenCalled();
    });

    it('removePermissionFromRole: 404 when the role does not exist', async () => {
      mockPrismaService.roles.findUnique.mockResolvedValue(null);

      await expect(
        service.removePermissionFromRole(ROLE_ID, PERMISSION_ID),
      ).rejects.toMatchObject({ code: ErrorCode.RBAC_ROLE_NOT_FOUND });
    });
  });

  describe('syncRolePermissions — atomic validated replace (R3)', () => {
    beforeEach(() => {
      mockPrismaService.roles.findUnique.mockResolvedValue(baseRole);
    });

    it('fails without any write when an id does not exist or is inactive', async () => {
      // only 1 of the 2 ids is an active permission
      mockPrismaService.permissions.findMany.mockResolvedValue([
        { permission_id: PERMISSION_ID },
      ]);

      await expect(
        service.syncRolePermissions(ROLE_ID, [PERMISSION_ID, PERMISSION_ID_2]),
      ).rejects.toMatchObject({
        code: ErrorCode.RBAC_PERMISSIONS_NOT_FOUND,
      });

      expect(mockPrismaService.permissions.findMany).toHaveBeenCalledWith({
        where: {
          permission_id: { in: [PERMISSION_ID, PERMISSION_ID_2] },
          active: true,
        },
        select: { permission_id: true },
      });
      expect(mockPrismaService.$transaction).toHaveBeenCalledTimes(1);
      expect(
        mockPrismaService.role_permissions.updateMany,
      ).not.toHaveBeenCalled();
      expect(
        mockPrismaService.role_permissions.createMany,
      ).not.toHaveBeenCalled();
      expect(auditLogs.recordEvent).not.toHaveBeenCalled();
      expect(
        (service as any).authorizationContext.invalidateUserAuthorizationCache,
      ).not.toHaveBeenCalled();
    });

    it('ignores repeated ids and reactivates deactivated rows instead of duplicating', async () => {
      mockPrismaService.permissions.findMany.mockResolvedValue([
        { permission_id: PERMISSION_ID_2 },
      ]);
      mockPrismaService.role_permissions.findMany
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([
          { role_permission_id: 'inactive-rp', permission_id: PERMISSION_ID_2 },
        ]);
      mockPrismaService.role_permissions.updateMany.mockResolvedValue({
        count: 1,
      });

      const result = await service.syncRolePermissions(ROLE_ID, [
        PERMISSION_ID_2,
        PERMISSION_ID_2,
      ]);

      expect(result).toEqual({ success: true, added: 1, removed: 0 });
      expect(mockPrismaService.permissions.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { permission_id: { in: [PERMISSION_ID_2] }, active: true },
        }),
      );
      expect(
        mockPrismaService.role_permissions.updateMany,
      ).toHaveBeenCalledWith({
        where: { role_permission_id: { in: ['inactive-rp'] } },
        data: { active: true, modified_at: expect.any(Date) },
      });
      expect(
        mockPrismaService.role_permissions.createMany,
      ).not.toHaveBeenCalled();
    });

    it('invalidates caches and audits only after the transaction commits', async () => {
      const order: string[] = [];
      mockPrismaService.permissions.findMany.mockResolvedValue([]);
      mockPrismaService.role_permissions.findMany.mockResolvedValue([
        { ...baseRolePermissionRecord, permission_id: PERMISSION_ID },
      ]);
      mockPrismaService.role_permissions.updateMany.mockImplementation(
        async () => {
          order.push('write');
          return { count: 1 };
        },
      );
      mockPrismaService.users_roles.findMany.mockImplementation(async () => {
        order.push('invalidate');
        return [];
      });
      auditLogs.recordEvent.mockImplementation(async () => {
        order.push('audit');
      });

      await service.syncRolePermissions(ROLE_ID, []);

      expect(order.indexOf('write')).toBeLessThan(order.indexOf('invalidate'));
      expect(order.indexOf('invalidate')).toBeLessThan(order.indexOf('audit'));
    });

    it('does not audit a sync that changes nothing', async () => {
      mockPrismaService.permissions.findMany.mockResolvedValue([
        { permission_id: PERMISSION_ID },
      ]);
      mockPrismaService.role_permissions.findMany.mockResolvedValue([
        { ...baseRolePermissionRecord, permission_id: PERMISSION_ID },
      ]);

      await service.syncRolePermissions(ROLE_ID, [PERMISSION_ID]);

      expect(auditLogs.recordEvent).not.toHaveBeenCalled();
    });
  });

  describe('role audit (R6)', () => {
    it('createRole audits CREATED with actor, description and initial permission_ids', async () => {
      mockPrismaService.roles.findUnique
        .mockResolvedValueOnce(null)
        .mockResolvedValue({
          ...baseRole,
          role_name: 'club-treasurer',
          role_permissions: [],
        });
      mockPrismaService.permissions.findMany.mockResolvedValue([
        { permission_id: PERMISSION_ID },
      ]);
      mockPrismaService.roles.create.mockResolvedValue({ role_id: ROLE_ID });
      mockPrismaService.role_permissions.createMany.mockResolvedValue({
        count: 1,
      });

      await service.createRole(
        {
          role_name: 'club-treasurer',
          description: baseRole.description,
          role_category: RoleCategoryEnum.CLUB,
          permission_ids: [PERMISSION_ID],
        },
        USER_ID,
      );

      expect(auditLogs.recordEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          entity_type: 'roles',
          entity_id: ROLE_ID,
          action: 'CREATED',
          actor_user_id: USER_ID,
          changes: expect.objectContaining({
            description: { before: null, after: baseRole.description },
            permission_ids: [PERMISSION_ID],
          }),
        }),
      );
    });

    it('updateRole audits UPDATED with description before/after when it changes', async () => {
      mockPrismaService.roles.findUnique.mockResolvedValue(baseRole);
      mockPrismaService.roles.update.mockResolvedValue(baseRole);

      await service.updateRole(
        ROLE_ID,
        { description: 'Descripción nueva del rol' },
        USER_ID,
      );

      expect(auditLogs.recordEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          entity_type: 'roles',
          entity_id: ROLE_ID,
          action: 'UPDATED',
          actor_user_id: USER_ID,
          changes: {
            description: {
              before: baseRole.description,
              after: 'Descripción nueva del rol',
            },
          },
        }),
      );
    });

    it('updateRole with permission_ids passes the actor to the sync event and emits no roles event when the description is untouched', async () => {
      mockPrismaService.roles.findUnique.mockResolvedValue(baseRole);
      mockPrismaService.permissions.findMany.mockResolvedValue([
        basePermission,
      ]);
      mockPrismaService.role_permissions.findMany
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([]);
      mockPrismaService.role_permissions.createMany.mockResolvedValue({
        count: 1,
      });

      await service.updateRole(
        ROLE_ID,
        { permission_ids: [PERMISSION_ID] },
        USER_ID,
      );

      const calls = auditLogs.recordEvent.mock.calls.map(([e]) => e);
      expect(calls).toHaveLength(1);
      expect(calls[0]).toMatchObject({
        entity_type: 'role_permissions',
        actor_user_id: USER_ID,
        changes: expect.objectContaining({
          added: [basePermission.permission_name],
        }),
      });
    });

    it('deactivateRole audits DELETED with the actor', async () => {
      mockPrismaService.roles.findUnique.mockResolvedValue(baseRole);
      mockPrismaService.users_roles.findMany.mockResolvedValue([]);
      mockPrismaService.club_role_assignments.findMany.mockResolvedValue([]);
      mockPrismaService.roles.update.mockResolvedValue({});

      await service.deactivateRole(ROLE_ID, USER_ID);

      expect(auditLogs.recordEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          entity_type: 'roles',
          entity_id: ROLE_ID,
          action: 'DELETED',
          actor_user_id: USER_ID,
        }),
      );
    });

    it('deactivateRole blocked by assignments writes no audit event', async () => {
      mockPrismaService.roles.findUnique.mockResolvedValue(baseRole);
      mockPrismaService.users_roles.findMany.mockResolvedValue([
        { user_id: 'u1' },
      ]);

      await expect(
        service.deactivateRole(ROLE_ID, USER_ID),
      ).rejects.toMatchObject({ code: ErrorCode.RBAC_ROLE_HAS_ASSIGNMENTS });
      expect(auditLogs.recordEvent).not.toHaveBeenCalled();
    });

    it('single assign records the ids actually added', async () => {
      mockPrismaService.roles.findUnique.mockResolvedValue(baseRole);
      mockPrismaService.permissions.findMany.mockResolvedValue([
        basePermission,
        basePermission2,
      ]);
      mockPrismaService.role_permissions.findFirst
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ ...baseRolePermissionRecord, active: true });
      mockPrismaService.role_permissions.create.mockResolvedValue({});

      await service.assignPermissionsToRole(
        ROLE_ID,
        [PERMISSION_ID, PERMISSION_ID_2],
        { actorUserId: USER_ID },
      );

      expect(auditLogs.recordEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          changes: expect.objectContaining({
            added: [basePermission.permission_name],
          }),
        }),
      );
    });
  });

  describe('listRoles — counts and last change', () => {
    const OTHER_ROLE_ID = '99999999-9999-9999-9999-999999999999';

    it('adds users_count, permissions_count and last_change in batched queries', async () => {
      mockPrismaService.roles.findMany.mockResolvedValue([
        baseRoleWithPermissions,
        { ...baseRole, role_id: OTHER_ROLE_ID, role_permissions: [] },
      ]);
      // u2 holds the role globally and in a club: counted once for the role.
      mockPrismaService.users_roles.findMany.mockResolvedValue([
        { role_id: ROLE_ID, user_id: 'u1' },
        { role_id: ROLE_ID, user_id: 'u2' },
      ]);
      mockPrismaService.club_role_assignments.findMany.mockResolvedValue([
        { role_id: ROLE_ID, user_id: 'u2' },
        { role_id: ROLE_ID, user_id: 'u3' },
      ]);
      mockPrismaService.$queryRaw.mockResolvedValue([
        {
          entity_id: ROLE_ID,
          created_at: new Date('2026-12-10T10:00:00.000Z'),
          actor_user_id: USER_ID,
        },
      ]);
      mockPrismaService.users.findMany.mockResolvedValue([
        { user_id: USER_ID, name: 'Mateo', paternal_last_name: 'Herrera' },
      ]);

      const result = await service.listRoles();

      expect(result[0]).toMatchObject({
        role_id: ROLE_ID,
        users_count: 3,
        permissions_count: 1,
        last_change: {
          at: '2026-12-10T10:00:00.000Z',
          actor_name: 'Mateo Herrera',
        },
      });
      expect(result[0].role_permissions).toHaveLength(1);
      expect(result[1]).toMatchObject({
        users_count: 0,
        permissions_count: 0,
        last_change: null,
      });
      // one query per concern, never one per role
      expect(mockPrismaService.users_roles.findMany).toHaveBeenCalledTimes(1);
      expect(
        mockPrismaService.club_role_assignments.findMany,
      ).toHaveBeenCalledTimes(1);
      expect(mockPrismaService.$queryRaw).toHaveBeenCalledTimes(1);
      expect(mockPrismaService.users_roles.findMany).toHaveBeenCalledWith({
        where: { role_id: { in: [ROLE_ID, OTHER_ROLE_ID] }, active: true },
        select: { role_id: true, user_id: true },
        distinct: ['role_id', 'user_id'],
      });
    });

    it('last_change.actor_name is null when the event has no actor', async () => {
      mockPrismaService.roles.findMany.mockResolvedValue([
        baseRoleWithPermissions,
      ]);
      mockPrismaService.$queryRaw.mockResolvedValue([
        {
          entity_id: ROLE_ID,
          created_at: new Date('2026-12-10T10:00:00.000Z'),
          actor_user_id: null,
        },
      ]);

      const result = await service.listRoles();

      expect(result[0].last_change).toEqual({
        at: '2026-12-10T10:00:00.000Z',
        actor_name: null,
      });
    });
  });

  describe('listRoleHolders', () => {
    const holder = {
      user_id: USER_ID,
      name: 'Mateo',
      paternal_last_name: 'Herrera',
      email: 'mateo@orion.org',
      users_roles: [],
      club_role_assignments: [
        {
          club_section_id: 7,
          status: 'pending',
          start_date: new Date('2026-03-01T00:00:00.000Z'),
          ecclesiastical_year: {
            start_date: new Date('2026-01-01T00:00:00.000Z'),
            end_date: new Date('2027-12-31T00:00:00.000Z'),
          },
          club_sections: {
            main_club_id: 3,
            clubs: { name: 'Club Orión' },
            club_types: { name: 'Conquistadores' },
          },
        },
      ],
    };

    it('404 when the role does not exist', async () => {
      mockPrismaService.roles.findUnique.mockResolvedValue(null);

      await expect(service.listRoleHolders(ROLE_ID, {})).rejects.toMatchObject({
        code: ErrorCode.RBAC_ROLE_NOT_FOUND,
      });
      expect(mockPrismaService.users.findMany).not.toHaveBeenCalled();
    });

    it('returns global and club assignments with masked email, name order and paging', async () => {
      mockPrismaService.roles.findUnique.mockResolvedValue({
        role_id: ROLE_ID,
      });
      mockPrismaService.users.count.mockResolvedValue(13);
      mockPrismaService.users.findMany.mockResolvedValue([
        {
          ...holder,
          users_roles: [{ created_at: new Date('2026-01-05T00:00:00.000Z') }],
        },
      ]);

      const result = await service.listRoleHolders(ROLE_ID, {
        page: 2,
        limit: 5,
      });

      expect(result).toEqual({
        items: [
          {
            user_id: USER_ID,
            name: 'Mateo Herrera',
            email: 'ma***@orion.org',
            since: '2026-01-05T00:00:00.000Z',
            assignments: [
              { kind: 'global' },
              {
                kind: 'club',
                club_id: 3,
                club_name: 'Club Orión',
                club_type_name: 'Conquistadores',
                section_id: 7,
                year_name: '2026-2027',
                status: 'pending',
              },
            ],
          },
        ],
        total: 13,
        page: 2,
        limit: 5,
      });
      expect(mockPrismaService.users.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          skip: 5,
          take: 5,
          orderBy: [
            { name: 'asc' },
            { paternal_last_name: 'asc' },
            { user_id: 'asc' },
          ],
        }),
      );
    });

    it('null email stays null and a club-only holder has no global assignment', async () => {
      mockPrismaService.roles.findUnique.mockResolvedValue({
        role_id: ROLE_ID,
      });
      mockPrismaService.users.count.mockResolvedValue(1);
      mockPrismaService.users.findMany.mockResolvedValue([
        { ...holder, email: null },
      ]);

      const result = await service.listRoleHolders(ROLE_ID, {});

      expect(result.items[0].email).toBeNull();
      expect(result.items[0].since).toBe('2026-03-01T00:00:00.000Z');
      expect(result.items[0].assignments).toHaveLength(1);
      expect(result.page).toBe(1);
      expect(result.limit).toBe(20);
    });

    it('q becomes one AND clause per word over name and email, case-insensitive', async () => {
      mockPrismaService.roles.findUnique.mockResolvedValue({
        role_id: ROLE_ID,
      });
      mockPrismaService.users.count.mockResolvedValue(0);
      mockPrismaService.users.findMany.mockResolvedValue([]);

      await service.listRoleHolders(ROLE_ID, { q: ' mateo  herrera ' });

      const { where } = mockPrismaService.users.findMany.mock.calls[0][0];
      expect(where.AND).toHaveLength(3); // holder rule + 2 tokens
      expect(where.AND[1].OR).toEqual(
        expect.arrayContaining([
          { name: { contains: 'mateo', mode: 'insensitive' } },
          { email: { contains: 'mateo', mode: 'insensitive' } },
        ]),
      );
      expect(where.AND[2].OR).toEqual(
        expect.arrayContaining([
          { paternal_last_name: { contains: 'herrera', mode: 'insensitive' } },
        ]),
      );
    });
  });

  describe('listRoleHistory', () => {
    const at = new Date('2026-12-10T10:00:00.000Z');

    function row(overrides: Record<string, unknown>) {
      return {
        audit_log_id: 1n,
        entity_type: 'role_permissions',
        action: 'UPDATED',
        actor_user_id: USER_ID,
        changes: {},
        created_at: at,
        ...overrides,
      };
    }

    beforeEach(() => {
      mockPrismaService.roles.findUnique.mockResolvedValue({
        role_id: ROLE_ID,
      });
      mockPrismaService.audit_logs.count.mockResolvedValue(5);
      mockPrismaService.users.findMany.mockResolvedValue([
        { user_id: USER_ID, name: 'Mateo', paternal_last_name: 'Herrera' },
      ]);
      // an inactive permission is still resolved by name
      mockPrismaService.permissions.findMany.mockResolvedValue([
        { permission_id: PERMISSION_ID, permission_name: 'users:read' },
        { permission_id: PERMISSION_ID_2, permission_name: 'old:inactive' },
      ]);
    });

    it('404 when the role does not exist', async () => {
      mockPrismaService.roles.findUnique.mockResolvedValue(null);

      await expect(service.listRoleHistory(ROLE_ID, {})).rejects.toMatchObject({
        code: ErrorCode.RBAC_ROLE_NOT_FOUND,
      });
    });

    it('queries only role audit events of that role, newest first, paged, and never writes', async () => {
      mockPrismaService.audit_logs.findMany.mockResolvedValue([]);

      await service.listRoleHistory(ROLE_ID, { page: 3, limit: 10 });

      expect(mockPrismaService.audit_logs.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            entity_type: { in: ['role_permissions', 'roles'] },
            entity_id: ROLE_ID,
          },
          orderBy: [{ created_at: 'desc' }, { audit_log_id: 'desc' }],
          skip: 20,
          take: 10,
        }),
      );
      expect(auditLogs.recordEvent).not.toHaveBeenCalled();
    });

    it('normalizes sync (added/removed), single assign, single remove, description and create events', async () => {
      mockPrismaService.audit_logs.findMany.mockResolvedValue([
        row({
          audit_log_id: 6n,
          changes: { added: [PERMISSION_ID], removed: [PERMISSION_ID_2] },
        }),
        row({
          audit_log_id: 5n,
          changes: {
            permission_ids: [PERMISSION_ID],
            created: 1,
            reactivated: 0,
          },
        }),
        row({
          audit_log_id: 4n,
          changes: {
            permission_ids: [PERMISSION_ID],
            created: 0,
            reactivated: 0,
          },
        }),
        row({
          audit_log_id: 3n,
          action: 'DELETED',
          changes: { permission_id: PERMISSION_ID_2 },
        }),
        row({
          audit_log_id: 2n,
          entity_type: 'roles',
          changes: { description: { before: 'Antes', after: 'Después' } },
        }),
        row({
          audit_log_id: 1n,
          entity_type: 'roles',
          action: 'CREATED',
          actor_user_id: null,
          changes: {
            description: { before: null, after: 'Inicial' },
            permission_ids: [PERMISSION_ID],
          },
        }),
      ]);

      const { items, total, page, limit } = await service.listRoleHistory(
        ROLE_ID,
        {},
      );

      expect({ total, page, limit }).toEqual({ total: 5, page: 1, limit: 20 });
      const read = {
        permission_id: PERMISSION_ID,
        permission_name: 'users:read',
      };
      const inactive = {
        permission_id: PERMISSION_ID_2,
        permission_name: 'old:inactive',
      };
      expect(items[0]).toEqual({
        audit_log_id: '6',
        at: '2026-12-10T10:00:00.000Z',
        actor: { user_id: USER_ID, name: 'Mateo Herrera' },
        action: 'UPDATED',
        entity_type: 'role_permissions',
        added: [read],
        removed: [inactive],
        description: null,
      });
      expect(items[1]).toMatchObject({ added: [read], removed: [] });
      expect(items[2]).toMatchObject({ added: [], removed: [] });
      expect(items[3]).toMatchObject({
        action: 'DELETED',
        added: [],
        removed: [inactive],
      });
      expect(items[4]).toMatchObject({
        entity_type: 'roles',
        description: { before: 'Antes', after: 'Después' },
      });
      expect(items[5]).toMatchObject({
        action: 'CREATED',
        actor: null,
        added: [read],
        description: { before: null, after: 'Inicial' },
      });
      // names resolved with one batched query, not one per id
      expect(mockPrismaService.permissions.findMany).toHaveBeenCalledTimes(1);
    });

    it('survives malformed or null changes payloads', async () => {
      mockPrismaService.audit_logs.findMany.mockResolvedValue([
        row({ changes: null }),
        row({ changes: { added: 'nope', removed: [1, null] } }),
      ]);

      const { items } = await service.listRoleHistory(ROLE_ID, {});

      expect(items.map((i) => [i.added, i.removed])).toEqual([
        [[], []],
        [[], []],
      ]);
    });
  });

  describe('listAllUserPermissions', () => {
    it('lists active direct grants with masked email and paging', async () => {
      mockPrismaService.users_permissions.count.mockResolvedValue(1);
      mockPrismaService.users_permissions.findMany.mockResolvedValue([
        {
          user_permission_id: 'up-1',
          user_id: USER_ID,
          permission_id: PERMISSION_ID,
          created_at: new Date('2026-12-01T00:00:00.000Z'),
          users: {
            name: 'Mateo',
            paternal_last_name: 'Herrera',
            email: 'mateo@orion.org',
          },
          permissions: { permission_name: 'users:read' },
        },
      ]);

      const result = await service.listAllUserPermissions({
        q: 'mateo',
        page: 2,
        limit: 10,
      });

      expect(result).toEqual({
        items: [
          {
            user_permission_id: 'up-1',
            user_id: USER_ID,
            user_name: 'Mateo Herrera',
            email: 'ma***@orion.org',
            permission_id: PERMISSION_ID,
            permission_name: 'users:read',
            since: '2026-12-01T00:00:00.000Z',
          },
        ],
        total: 1,
        page: 2,
        limit: 10,
      });
      const args =
        mockPrismaService.users_permissions.findMany.mock.calls[0][0];
      expect(args.where.active).toBe(true);
      expect(args.where.AND).toHaveLength(1);
      expect(args.skip).toBe(10);
      expect(args.take).toBe(10);
    });

    it('with no q only filters active grants', async () => {
      mockPrismaService.users_permissions.count.mockResolvedValue(0);
      mockPrismaService.users_permissions.findMany.mockResolvedValue([]);

      const result = await service.listAllUserPermissions({});

      expect(result).toEqual({ items: [], total: 0, page: 1, limit: 20 });
      expect(
        mockPrismaService.users_permissions.findMany.mock.calls[0][0].where,
      ).toEqual({ active: true, AND: [] });
    });
  });
});
