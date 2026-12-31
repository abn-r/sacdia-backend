import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  AppBadRequestException,
  AppConflictException,
  AppForbiddenException,
  AppNotFoundException,
} from '../common/errors/app.exception';
import { ErrorCode } from '../common/errors/error-codes';
import { PrismaService } from '../prisma/prisma.service';
import { AuthorizationContextService } from '../common/services/authorization-context.service';
import { CreateRoleDto } from './dto/create-role.dto';
import { UpdateRoleDto } from './dto/update-role.dto';
import { maskEmail } from '../common/utils/mask-email.util';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { GlobalRole } from '../common/authorization/roles';
import { roleHolderAssignmentWhere } from './role-holder-assignment';
import { ecclesiasticalYearName } from '../common/services/ecclesiastical-year.service';
import {
  RBAC_LIST_DEFAULT_LIMIT,
  RbacPageQueryDto,
  RbacSearchQueryDto,
} from './dto/rbac-list-query.dto';

type AssignRolePermissionOptions = {
  invalidateAffectedUsers?: boolean;
  actorUserId?: string;
  skipAudit?: boolean;
};

/** Audit entity types that make up the change history of a role. */
const ROLE_AUDIT_ENTITY_TYPES = ['role_permissions', 'roles'];

type RoleAuditAction = 'CREATED' | 'UPDATED' | 'DELETED';

type PersonNameParts = {
  name: string | null;
  paternal_last_name: string | null;
};

function personName(person: PersonNameParts | null | undefined): string | null {
  if (!person) return null;
  const name = [person.name, person.paternal_last_name]
    .map((part) => part?.trim())
    .filter(Boolean)
    .join(' ');
  return name || null;
}

function maskedEmailOrNull(email: string | null | undefined): string | null {
  return email ? maskEmail(email) : null;
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : [];
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function pageParams(query: RbacPageQueryDto) {
  const page = query.page ?? 1;
  const limit = query.limit ?? RBAC_LIST_DEFAULT_LIMIT;
  return { page, limit, skip: (page - 1) * limit };
}

/** One token per word: every token must match some field (AND of ORs). */
function searchTokens(q: string | undefined): string[] {
  return (q ?? '')
    .trim()
    .split(/\s+/)
    .filter((token) => token.length > 0);
}

/**
 * Reads the permission and description changes out of the `changes` payload of
 * a role audit event. The payload shapes come from the writers in this service:
 * sync (added/removed), single assign (permission_ids + created/reactivated,
 * `added` on newer rows), single remove (permission_id), role create/update
 * (description before/after, permission_ids on create).
 */
function normalizeRoleAuditChanges(
  entityType: string,
  action: string,
  rawChanges: unknown,
): {
  addedIds: string[];
  removedIds: string[];
  description: { before: string | null; after: string | null } | null;
} {
  const changes = asRecord(rawChanges);
  let addedIds: string[] = [];
  let removedIds: string[] = [];
  let description: { before: string | null; after: string | null } | null =
    null;

  if (entityType === 'role_permissions') {
    if (action === 'DELETED') {
      removedIds =
        typeof changes.permission_id === 'string'
          ? [changes.permission_id]
          : stringArray(changes.removed);
    } else if (Array.isArray(changes.added) || Array.isArray(changes.removed)) {
      addedIds = stringArray(changes.added);
      removedIds = stringArray(changes.removed);
    } else {
      const touched =
        Number(changes.created ?? 0) + Number(changes.reactivated ?? 0);
      addedIds = touched > 0 ? stringArray(changes.permission_ids) : [];
    }
  } else if (entityType === 'roles') {
    if (action === 'CREATED') {
      addedIds = stringArray(changes.permission_ids);
    }
    const raw = asRecord(changes.description);
    if ('before' in raw || 'after' in raw) {
      description = {
        before: typeof raw.before === 'string' ? raw.before : null,
        after: typeof raw.after === 'string' ? raw.after : null,
      };
    }
  }

  return { addedIds, removedIds, description };
}

/** Global roles only a super-admin may assign to or remove from a user. */
export const SUPER_ADMIN_ONLY_GLOBAL_ROLES: ReadonlySet<string> = new Set([
  GlobalRole.SUPER_ADMIN,
  GlobalRole.ADMIN,
  GlobalRole.ASSISTANT_ADMIN,
]);

@Injectable()
export class RbacService {
  private readonly logger = new Logger(RbacService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly authorizationContext: AuthorizationContextService,
    private readonly auditLogs: AuditLogsService,
  ) {}

  // ─── Permisos ───────────────────────────────────────────────

  async listPermissions() {
    // Small system table: permissions are defined at deploy time and are expected
    // to remain well under 500 rows. Safety cap prevents runaway reads.
    return this.prisma.permissions.findMany({
      orderBy: { permission_name: 'asc' },
      take: 500,
    });
  }

  async getPermissionById(id: string) {
    const permission = await this.prisma.permissions.findUnique({
      where: { permission_id: id },
    });

    if (!permission) {
      throw new AppNotFoundException(ErrorCode.RBAC_PERMISSION_NOT_FOUND, {
        id,
      });
    }

    return permission;
  }

  // ─── Roles ──────────────────────────────────────────────────

  async listRoles(activeFilter: boolean | 'all' = true) {
    // Small system table: roles are defined at deploy time and are expected
    // to remain well under 200 rows. Safety cap prevents runaway reads.
    // activeFilter=true  → only active roles (default, existing behaviour)
    // activeFilter=false → only inactive roles
    // activeFilter='all'  → all roles
    const whereClause = activeFilter === 'all' ? {} : { active: activeFilter };

    const roles = await this.prisma.roles.findMany({
      where: whereClause,
      orderBy: { role_name: 'asc' },
      include: {
        role_permissions: {
          where: { active: true },
          include: {
            permissions: {
              select: {
                permission_id: true,
                permission_name: true,
                description: true,
              },
            },
          },
        },
      },
      take: 200,
    });

    if (roles.length === 0) return [];

    const roleIds = roles.map((role) => role.role_id);
    const [usersCounts, lastChanges] = await Promise.all([
      this.countActiveRoleAssignmentsByRole(roleIds),
      this.findLastChangeByRole(roleIds),
    ]);

    return roles.map((role) => ({
      ...role,
      users_count: usersCounts.get(role.role_id) ?? 0,
      permissions_count: role.role_permissions.length,
      last_change: lastChanges.get(role.role_id) ?? null,
    }));
  }

  /**
   * Same holder rule as countActiveRoleAssignments, for many roles at once:
   * two queries in total, distinct people per role across global and club.
   */
  private async countActiveRoleAssignmentsByRole(
    roleIds: string[],
  ): Promise<Map<string, number>> {
    const [globalHolders, clubHolders] = await Promise.all([
      this.prisma.users_roles.findMany({
        where: { role_id: { in: roleIds }, active: true },
        select: { role_id: true, user_id: true },
        distinct: ['role_id', 'user_id'],
      }),
      this.prisma.club_role_assignments.findMany({
        where: { role_id: { in: roleIds }, ...roleHolderAssignmentWhere() },
        select: { role_id: true, user_id: true },
        distinct: ['role_id', 'user_id'],
      }),
    ]);

    const peopleByRole = new Map<string, Set<string>>();
    for (const { role_id, user_id } of [...globalHolders, ...clubHolders]) {
      const people = peopleByRole.get(role_id) ?? new Set<string>();
      people.add(user_id);
      peopleByRole.set(role_id, people);
    }
    return new Map(
      [...peopleByRole].map(([roleId, people]) => [roleId, people.size]),
    );
  }

  /** Most recent audit event per role (permissions or role itself), batched. */
  private async findLastChangeByRole(
    roleIds: string[],
  ): Promise<Map<string, { at: string; actor_name: string | null }>> {
    const rows = await this.prisma.$queryRaw<
      Array<{
        entity_id: string;
        created_at: Date;
        actor_user_id: string | null;
      }>
    >(Prisma.sql`
      SELECT DISTINCT ON (entity_id) entity_id, created_at, actor_user_id
      FROM audit_logs
      WHERE entity_type IN (${Prisma.join(ROLE_AUDIT_ENTITY_TYPES)})
        AND entity_id IN (${Prisma.join(roleIds)})
      ORDER BY entity_id, created_at DESC, audit_log_id DESC
    `);

    const actorNames = await this.resolveActorNames(
      rows.map((row) => row.actor_user_id),
    );

    return new Map(
      rows.map((row) => [
        row.entity_id,
        {
          at: new Date(row.created_at).toISOString(),
          actor_name: row.actor_user_id
            ? (actorNames.get(row.actor_user_id) ?? null)
            : null,
        },
      ]),
    );
  }

  private async resolveActorNames(
    actorIds: Array<string | null | undefined>,
  ): Promise<Map<string, string | null>> {
    const ids = [...new Set(actorIds.filter((id): id is string => !!id))];
    if (ids.length === 0) return new Map();
    const actors = await this.prisma.users.findMany({
      where: { user_id: { in: ids } },
      select: { user_id: true, name: true, paternal_last_name: true },
    });
    return new Map(actors.map((actor) => [actor.user_id, personName(actor)]));
  }

  // ─── Role CRUD (super-admin only) ───────────────────────────

  async createRole(dto: CreateRoleDto, actorUserId?: string) {
    if (dto.role_name === GlobalRole.SUPER_ADMIN) {
      throw new AppBadRequestException(ErrorCode.RBAC_ROLE_NAME_RESERVED, {
        name: dto.role_name,
      });
    }

    const existing = await this.prisma.roles.findUnique({
      where: { role_name: dto.role_name },
    });

    if (existing) {
      throw new AppConflictException(ErrorCode.RBAC_ROLE_NAME_CONFLICT, {
        name: dto.role_name,
      });
    }

    const permissionIds = [...new Set(dto.permission_ids ?? [])];

    // Validate all provided permission IDs exist before opening transaction
    if (permissionIds.length > 0) {
      const permissions = await this.prisma.permissions.findMany({
        where: { permission_id: { in: permissionIds } },
        select: { permission_id: true },
      });

      if (permissions.length !== permissionIds.length) {
        const foundIds = new Set(permissions.map((p) => p.permission_id));
        const missing = permissionIds.filter((id) => !foundIds.has(id));
        throw new AppNotFoundException(ErrorCode.RBAC_PERMISSIONS_NOT_FOUND, {
          ids: missing.join(', '),
        });
      }
    }

    const role = await this.prisma.$transaction(async (tx) => {
      const created = await tx.roles.create({
        data: {
          role_name: dto.role_name,
          description: dto.description,
          role_category: dto.role_category,
        },
      });

      if (permissionIds.length > 0) {
        await tx.role_permissions.createMany({
          data: permissionIds.map((permissionId) => ({
            role_id: created.role_id,
            permission_id: permissionId,
          })),
        });
      }

      return tx.roles.findUnique({
        where: { role_id: created.role_id },
        include: {
          role_permissions: {
            where: { active: true },
            include: {
              permissions: {
                select: {
                  permission_id: true,
                  permission_name: true,
                  description: true,
                },
              },
            },
          },
        },
      });
    });

    this.logger.log(
      `Rol creado: ${role!.role_name} (${role!.role_id}) con ${permissionIds.length} permisos`,
    );

    this.auditMatrixChange({
      actorUserId,
      entityType: 'roles',
      entityId: role!.role_id,
      action: 'CREATED',
      summary: `Se creó el rol ${role!.role_name}`,
      changes: {
        role_name: role!.role_name,
        role_category: role!.role_category,
        description: { before: null, after: role!.description },
        permission_ids: permissionIds,
      },
    });

    return role;
  }

  async updateRole(roleId: string, dto: UpdateRoleDto, actorUserId?: string) {
    const role = await this.prisma.roles.findUnique({
      where: { role_id: roleId },
    });

    if (!role) {
      throw new AppNotFoundException(ErrorCode.RBAC_ROLE_NOT_FOUND, {
        id: roleId,
      });
    }

    if (role.role_name === GlobalRole.SUPER_ADMIN) {
      throw new AppForbiddenException(ErrorCode.RBAC_ROLE_PROTECTED);
    }

    // role_name is immutable — reject if caller sent it
    if ('role_name' in dto) {
      throw new AppBadRequestException(ErrorCode.RBAC_ROLE_NAME_IMMUTABLE);
    }

    const updateData: { description?: string; modified_at: Date } = {
      modified_at: new Date(),
    };

    if (dto.description !== undefined) {
      updateData.description = dto.description;
    }

    // Update description and optionally sync permissions
    if (dto.permission_ids !== undefined) {
      // Run description update + permission sync in sequence
      if (Object.keys(updateData).length > 1) {
        await this.prisma.roles.update({
          where: { role_id: roleId },
          data: updateData,
        });
      }

      await this.syncRolePermissions(roleId, dto.permission_ids, actorUserId);
    } else {
      await this.prisma.roles.update({
        where: { role_id: roleId },
        data: updateData,
      });
    }

    const updated = await this.prisma.roles.findUnique({
      where: { role_id: roleId },
      include: {
        role_permissions: {
          where: { active: true },
          include: {
            permissions: {
              select: {
                permission_id: true,
                permission_name: true,
                description: true,
              },
            },
          },
        },
      },
    });

    this.logger.log(`Rol actualizado: ${updated!.role_name} (${roleId})`);

    if (dto.description !== undefined && dto.description !== role.description) {
      this.auditMatrixChange({
        actorUserId,
        entityType: 'roles',
        entityId: roleId,
        action: 'UPDATED',
        summary: `Se actualizó el rol ${role.role_name}`,
        changes: {
          description: { before: role.description, after: dto.description },
        },
      });
    }

    return updated;
  }

  /**
   * Fuente única del conteo que bloquea la desactivación de un rol y que
   * muestra el admin en el diálogo (getRoleUsage).
   *
   * Cuenta personas distintas: asignaciones globales activas (users_roles) y
   * asignaciones de club vigentes o por venir (club_role_assignments activas,
   * con estado active o pending, sin terminar ni expirar). Una persona con el
   * rol en dos secciones cuenta una vez. Las asignaciones con fecha de inicio
   * futura y las solicitudes pendientes cuentan: desactivar el rol las dejaría
   * sin efecto.
   */
  private async countActiveRoleAssignments(roleId: string): Promise<number> {
    const [globalHolders, clubHolders] = await Promise.all([
      this.prisma.users_roles.findMany({
        where: { role_id: roleId, active: true },
        select: { user_id: true },
        distinct: ['user_id'],
      }),
      this.prisma.club_role_assignments.findMany({
        where: { role_id: roleId, ...roleHolderAssignmentWhere() },
        select: { user_id: true },
        distinct: ['user_id'],
      }),
    ]);
    return new Set(
      [...globalHolders, ...clubHolders].map(({ user_id }) => user_id),
    ).size;
  }

  async getRoleUsage(roleId: string) {
    const role = await this.prisma.roles.findUnique({
      where: { role_id: roleId },
      select: { role_id: true },
    });

    if (!role) {
      throw new AppNotFoundException(ErrorCode.RBAC_ROLE_NOT_FOUND, {
        id: roleId,
      });
    }

    const usersCount = await this.countActiveRoleAssignments(roleId);
    return { role_id: roleId, users_count: usersCount };
  }

  async deactivateRole(roleId: string, actorUserId?: string) {
    const role = await this.prisma.roles.findUnique({
      where: { role_id: roleId },
    });

    if (!role) {
      throw new AppNotFoundException(ErrorCode.RBAC_ROLE_NOT_FOUND, {
        id: roleId,
      });
    }

    if (role.role_name === GlobalRole.SUPER_ADMIN) {
      throw new AppForbiddenException(ErrorCode.RBAC_ROLE_PROTECTED);
    }

    // Count active user assignments for this role
    const assignedCount = await this.countActiveRoleAssignments(roleId);

    if (assignedCount > 0) {
      throw new AppConflictException(ErrorCode.RBAC_ROLE_HAS_ASSIGNMENTS, {
        id: roleId,
        count: assignedCount,
      });
    }

    await this.prisma.roles.update({
      where: { role_id: roleId },
      data: { active: false, modified_at: new Date() },
    });

    this.logger.log(`Rol desactivado: ${role.role_name} (${roleId})`);

    this.auditMatrixChange({
      actorUserId,
      entityType: 'roles',
      entityId: roleId,
      action: 'DELETED',
      summary: `Se desactivó el rol ${role.role_name}`,
      changes: { active: { before: true, after: false } },
    });

    return { success: true, role_id: roleId };
  }

  async getRoleWithPermissions(roleId: string) {
    const role = await this.prisma.roles.findUnique({
      where: { role_id: roleId },
      include: {
        role_permissions: {
          where: { active: true },
          include: {
            permissions: {
              select: {
                permission_id: true,
                permission_name: true,
                description: true,
              },
            },
          },
        },
      },
    });

    if (!role) {
      throw new AppNotFoundException(ErrorCode.RBAC_ROLE_NOT_FOUND, {
        id: roleId,
      });
    }

    return role;
  }

  // ─── Asignación de permisos a roles ─────────────────────────

  /**
   * super-admin holds every active permission through the database trigger
   * (migration 20261218100000), so its grants are never edited here.
   */
  private assertRoleWritable(role: { role_name: string }): void {
    if (role.role_name === GlobalRole.SUPER_ADMIN) {
      throw new AppForbiddenException(ErrorCode.RBAC_ROLE_PROTECTED);
    }
  }

  async assignPermissionsToRole(
    roleId: string,
    rawPermissionIds: string[],
    options: AssignRolePermissionOptions = {},
  ) {
    const permissionIds = [...new Set(rawPermissionIds)];

    const role = await this.prisma.roles.findUnique({
      where: { role_id: roleId },
    });

    if (!role) {
      throw new AppNotFoundException(ErrorCode.RBAC_ROLE_NOT_FOUND, {
        id: roleId,
      });
    }

    this.assertRoleWritable(role);

    // Verificar que todos los permisos existen
    const permissions = await this.prisma.permissions.findMany({
      where: { permission_id: { in: permissionIds } },
    });

    if (permissions.length !== permissionIds.length) {
      const foundIds = new Set(permissions.map((p) => p.permission_id));
      const missing = permissionIds.filter((id) => !foundIds.has(id));
      throw new AppNotFoundException(ErrorCode.RBAC_PERMISSIONS_NOT_FOUND, {
        ids: missing.join(', '),
      });
    }

    // Insertar solo los que no existan (upsert conceptual)
    const results = await Promise.all(
      permissionIds.map(async (permissionId) => {
        const existing = await this.prisma.role_permissions.findFirst({
          where: { role_id: roleId, permission_id: permissionId },
        });

        if (existing) {
          // Reactivar si estaba inactivo
          if (!existing.active) {
            await this.prisma.role_permissions.update({
              where: { role_permission_id: existing.role_permission_id },
              data: { active: true, modified_at: new Date() },
            });
            return { outcome: 'reactivated' as const, permissionId };
          }
          return { outcome: 'existing' as const, permissionId };
        }

        await this.prisma.role_permissions.create({
          data: { role_id: roleId, permission_id: permissionId },
        });
        return { outcome: 'created' as const, permissionId };
      }),
    );

    const created = results.filter((r) => r.outcome === 'created').length;
    const reactivated = results.filter(
      (r) => r.outcome === 'reactivated',
    ).length;
    const added = results
      .filter((r) => r.outcome !== 'existing')
      .map((r) => r.permissionId);

    if (
      (options.invalidateAffectedUsers ?? true) &&
      (created > 0 || reactivated > 0)
    ) {
      await this.invalidateAuthorizationCacheForRoleHolders(roleId);
    }

    this.logger.log(
      `Permisos asignados a rol ${role.role_name}: ${created} nuevos, ${reactivated} reactivados`,
    );

    if (!options.skipAudit) {
      this.auditMatrixChange({
        actorUserId: options.actorUserId,
        entityType: 'role_permissions',
        entityId: roleId,
        action: 'UPDATED',
        summary: `Se asignaron permisos al rol ${role.role_name}`,
        changes: {
          permission_ids: permissionIds,
          created,
          reactivated,
          added: added.map(
            (id) =>
              permissions.find((p) => p.permission_id === id)
                ?.permission_name ?? id,
          ),
        },
      });
    }

    return {
      success: true,
      message: `${created} permisos asignados, ${reactivated} reactivados`,
      created,
      reactivated,
    };
  }

  /** Names for the audit trail, same order; the id when the name is unknown. */
  private async permissionNames(ids: string[]): Promise<string[]> {
    if (ids.length === 0) return [];
    const rows =
      (await this.prisma.permissions.findMany({
        where: { permission_id: { in: ids } },
        select: { permission_id: true, permission_name: true },
      })) ?? [];
    return ids.map(
      (id) =>
        rows.find((row) => row.permission_id === id)?.permission_name ?? id,
    );
  }

  async removePermissionFromRole(
    roleId: string,
    permissionId: string,
    actorUserId?: string,
  ) {
    const role = await this.prisma.roles.findUnique({
      where: { role_id: roleId },
    });

    if (!role) {
      throw new AppNotFoundException(ErrorCode.RBAC_ROLE_NOT_FOUND, {
        id: roleId,
      });
    }

    this.assertRoleWritable(role);

    const assignment = await this.prisma.role_permissions.findFirst({
      where: { role_id: roleId, permission_id: permissionId, active: true },
    });

    if (!assignment) {
      throw new AppNotFoundException(ErrorCode.RBAC_ROLE_PERMISSION_NOT_FOUND, {
        roleId,
        permissionId,
      });
    }

    await this.prisma.role_permissions.update({
      where: { role_permission_id: assignment.role_permission_id },
      data: { active: false, modified_at: new Date() },
    });

    await this.invalidateAuthorizationCacheForRoleHolders(roleId);

    this.logger.log(`Permiso ${permissionId} removido del rol ${roleId}`);
    const [permissionName] = await this.permissionNames([permissionId]);

    this.auditMatrixChange({
      actorUserId,
      entityType: 'role_permissions',
      entityId: roleId,
      action: 'DELETED',
      summary: `Se quitó el permiso ${permissionName} del rol ${role.role_name}`,
      changes: { permission_id: permissionId, removed: [permissionName] },
    });

    return { success: true, message: 'Permiso removido del rol' };
  }

  // ─── Permisos directos de usuario ───────────────────────────

  async getUserPermissions(userId: string) {
    // Per-user direct permissions: bounded by the total number of permissions
    // in the system. Safety cap matches listPermissions.
    return this.prisma.users_permissions.findMany({
      where: { user_id: userId, active: true },
      include: {
        permissions: {
          select: {
            permission_id: true,
            permission_name: true,
            description: true,
            active: true,
          },
        },
      },
      orderBy: { permissions: { permission_name: 'asc' } },
      take: 500,
    });
  }

  async assignPermissionToUser(
    userId: string,
    permissionId: string,
    actorUserId?: string,
  ) {
    const existing = await this.prisma.users_permissions.findFirst({
      where: { user_id: userId, permission_id: permissionId },
    });

    if (existing) {
      if (!existing.active) {
        await this.prisma.users_permissions.update({
          where: { user_permission_id: existing.user_permission_id },
          data: { active: true, modified_at: new Date() },
        });
        this.logger.log(
          `Permiso ${permissionId} reactivado para usuario ${userId}`,
        );
        await this.authorizationContext.invalidateUserAuthorizationCache(
          userId,
        );
        this.auditMatrixChange({
          actorUserId,
          entityType: 'users_permissions',
          entityId: userId,
          action: 'UPDATED',
          summary: `Se reactivó el permiso directo ${(await this.permissionNames([permissionId]))[0]}`,
          changes: { permission_id: permissionId, reactivated: true },
        });
        return { success: true, message: 'Permiso reactivado' };
      }
      throw new AppConflictException(
        ErrorCode.RBAC_USER_PERMISSION_ALREADY_ASSIGNED,
        { userId, permissionId },
      );
    }

    await this.prisma.users_permissions.create({
      data: { user_id: userId, permission_id: permissionId },
    });

    this.logger.log(`Permiso ${permissionId} asignado a usuario ${userId}`);
    await this.authorizationContext.invalidateUserAuthorizationCache(userId);
    this.auditMatrixChange({
      actorUserId,
      entityType: 'users_permissions',
      entityId: userId,
      action: 'CREATED',
      summary: `Se asignó el permiso directo ${(await this.permissionNames([permissionId]))[0]}`,
      changes: { permission_id: permissionId },
    });
    return { success: true, message: 'Permiso asignado' };
  }

  async removePermissionFromUser(
    userId: string,
    permissionId: string,
    actorUserId?: string,
  ) {
    const assignment = await this.prisma.users_permissions.findFirst({
      where: { user_id: userId, permission_id: permissionId, active: true },
    });

    if (!assignment) {
      throw new AppNotFoundException(ErrorCode.RBAC_USER_PERMISSION_NOT_FOUND, {
        userId,
        permissionId,
      });
    }

    await this.prisma.users_permissions.update({
      where: { user_permission_id: assignment.user_permission_id },
      data: { active: false, modified_at: new Date() },
    });

    this.logger.log(`Permiso ${permissionId} removido del usuario ${userId}`);
    await this.authorizationContext.invalidateUserAuthorizationCache(userId);
    this.auditMatrixChange({
      actorUserId,
      entityType: 'users_permissions',
      entityId: userId,
      action: 'DELETED',
      summary: `Se quitó el permiso directo ${(await this.permissionNames([permissionId]))[0]}`,
      changes: { permission_id: permissionId },
    });
    return { success: true, message: 'Permiso removido del usuario' };
  }

  // ─── Roles de usuario ──────────────────────────────────────

  async getUserRoles(userId: string) {
    const user = await this.prisma.users.findUnique({
      where: { user_id: userId },
      select: { user_id: true },
    });

    if (!user) {
      throw new AppNotFoundException(ErrorCode.RBAC_USER_NOT_FOUND, {
        id: userId,
      });
    }

    // Per-user role assignments: bounded by the total number of roles.
    // Safety cap matches listRoles.
    return this.prisma.users_roles.findMany({
      where: { user_id: userId, active: true },
      include: {
        roles: {
          select: {
            role_id: true,
            role_name: true,
            role_category: true,
            active: true,
          },
        },
      },
      orderBy: { roles: { role_name: 'asc' } },
      take: 200,
    });
  }

  async bootstrapAdmin(userId: string) {
    // Check if any super-admin already exists
    const existingSuperAdmin = await this.prisma.users_roles.findFirst({
      where: {
        active: true,
        roles: {
          role_name: GlobalRole.SUPER_ADMIN,
          active: true,
        },
      },
    });

    if (existingSuperAdmin) {
      throw new AppConflictException(ErrorCode.RBAC_SUPER_ADMIN_ALREADY_EXISTS);
    }

    const user = await this.prisma.users.findUnique({
      where: { user_id: userId },
      select: { user_id: true, email: true },
    });

    if (!user) {
      throw new AppNotFoundException(ErrorCode.RBAC_USER_NOT_FOUND, {
        id: userId,
      });
    }

    const superAdminRole = await this.prisma.roles.findFirst({
      where: { role_name: GlobalRole.SUPER_ADMIN, active: true },
    });

    if (!superAdminRole) {
      throw new AppNotFoundException(ErrorCode.RBAC_SUPER_ADMIN_ROLE_NOT_FOUND);
    }

    await this.prisma.users_roles.create({
      data: {
        user_id: userId,
        role_id: superAdminRole.role_id,
      },
    });

    this.logger.warn(
      `BOOTSTRAP: Usuario ${maskEmail(user.email)} (${userId}) asignado como primer super-admin`,
    );

    await this.authorizationContext.invalidateUserAuthorizationCache(userId);

    return {
      success: true,
      message: `Usuario ${user.email ?? userId} es ahora super-admin`,
      user_id: userId,
      role: GlobalRole.SUPER_ADMIN,
    };
  }

  /**
   * Atomic replace of a role's permissions. Everything (validation, removals,
   * additions) runs in one transaction: an unknown or inactive permission id
   * aborts before any write. Cache invalidation and the audit event happen
   * after the commit. Repeated ids are ignored.
   */
  async syncRolePermissions(
    roleId: string,
    permissionIds: string[],
    actorUserId?: string,
  ) {
    const role = await this.prisma.roles.findUnique({
      where: { role_id: roleId },
    });

    if (!role) {
      throw new AppNotFoundException(ErrorCode.RBAC_ROLE_NOT_FOUND, {
        id: roleId,
      });
    }

    this.assertRoleWritable(role);

    const desiredIds = [...new Set(permissionIds)];
    const desired = new Set(desiredIds);

    const { currentIds, toAdd, toRemove } = await this.prisma.$transaction(
      async (tx) => {
        if (desiredIds.length > 0) {
          const valid = await tx.permissions.findMany({
            where: { permission_id: { in: desiredIds }, active: true },
            select: { permission_id: true },
          });
          if (valid.length !== desiredIds.length) {
            const validIds = new Set(valid.map((p) => p.permission_id));
            throw new AppNotFoundException(
              ErrorCode.RBAC_PERMISSIONS_NOT_FOUND,
              {
                ids: desiredIds.filter((id) => !validIds.has(id)).join(', '),
              },
            );
          }
        }

        const current = await tx.role_permissions.findMany({
          where: { role_id: roleId, active: true },
        });
        const currentSet = new Set(current.map((rp) => rp.permission_id));
        const removing = current.filter((rp) => !desired.has(rp.permission_id));
        const adding = desiredIds.filter((id) => !currentSet.has(id));

        if (removing.length > 0) {
          await tx.role_permissions.updateMany({
            where: {
              role_permission_id: {
                in: removing.map((rp) => rp.role_permission_id),
              },
            },
            data: { active: false, modified_at: new Date() },
          });
        }

        if (adding.length > 0) {
          const inactive = await tx.role_permissions.findMany({
            where: {
              role_id: roleId,
              permission_id: { in: adding },
              active: false,
            },
            select: { role_permission_id: true, permission_id: true },
          });
          const inactiveIds = new Set(inactive.map((rp) => rp.permission_id));

          if (inactive.length > 0) {
            await tx.role_permissions.updateMany({
              where: {
                role_permission_id: {
                  in: inactive.map((rp) => rp.role_permission_id),
                },
              },
              data: { active: true, modified_at: new Date() },
            });
          }

          const fresh = adding.filter((id) => !inactiveIds.has(id));
          if (fresh.length > 0) {
            await tx.role_permissions.createMany({
              data: fresh.map((permissionId) => ({
                role_id: roleId,
                permission_id: permissionId,
              })),
            });
          }
        }

        return {
          currentIds: [...currentSet],
          toAdd: adding,
          toRemove: removing.map((rp) => rp.permission_id),
        };
      },
    );

    if (toRemove.length > 0 || toAdd.length > 0) {
      await this.invalidateAuthorizationCacheForRoleHolders(roleId);

      this.auditMatrixChange({
        actorUserId,
        entityType: 'role_permissions',
        entityId: roleId,
        action: 'UPDATED',
        summary: `Se actualizaron los permisos del rol ${role.role_name}`,
        changes: {
          before: currentIds,
          after: desiredIds,
          added: await this.permissionNames(toAdd),
          removed: await this.permissionNames(toRemove),
        },
      });
    }

    this.logger.log(
      `Permisos sincronizados para rol ${role.role_name}: +${toAdd.length} -${toRemove.length}`,
    );

    return {
      success: true,
      added: toAdd.length,
      removed: toRemove.length,
    };
  }

  // ─── Lecturas del panel ─────────────────────────────────────

  private async assertRoleExists(roleId: string): Promise<void> {
    const role = await this.prisma.roles.findUnique({
      where: { role_id: roleId },
      select: { role_id: true },
    });

    if (!role) {
      throw new AppNotFoundException(ErrorCode.RBAC_ROLE_NOT_FOUND, {
        id: roleId,
      });
    }
  }

  /**
   * People who hold a role, with the same rule as the usage count (global
   * active + club active/pending not ended or expired). Ordered by name;
   * `q` matches name or email (contains, case-insensitive), word by word.
   */
  async listRoleHolders(roleId: string, query: RbacSearchQueryDto) {
    await this.assertRoleExists(roleId);

    const { page, limit, skip } = pageParams(query);
    const holderRule: Prisma.usersWhereInput = {
      OR: [
        { users_roles: { some: { role_id: roleId, active: true } } },
        {
          club_role_assignments: {
            some: { role_id: roleId, ...roleHolderAssignmentWhere() },
          },
        },
      ],
    };
    const where: Prisma.usersWhereInput = {
      AND: [
        holderRule,
        ...searchTokens(query.q).map((token): Prisma.usersWhereInput => ({
          OR: [
            { name: { contains: token, mode: 'insensitive' } },
            { paternal_last_name: { contains: token, mode: 'insensitive' } },
            { maternal_last_name: { contains: token, mode: 'insensitive' } },
            { email: { contains: token, mode: 'insensitive' } },
          ],
        })),
      ],
    };

    const [total, users] = await Promise.all([
      this.prisma.users.count({ where }),
      this.prisma.users.findMany({
        where,
        orderBy: [
          { name: 'asc' },
          { paternal_last_name: 'asc' },
          { user_id: 'asc' },
        ],
        skip,
        take: limit,
        select: {
          user_id: true,
          name: true,
          paternal_last_name: true,
          email: true,
          users_roles: {
            where: { role_id: roleId, active: true },
            select: { created_at: true },
          },
          club_role_assignments: {
            where: { role_id: roleId, ...roleHolderAssignmentWhere() },
            orderBy: { start_date: 'asc' },
            select: {
              club_section_id: true,
              status: true,
              start_date: true,
              ecclesiastical_year: {
                select: { start_date: true, end_date: true },
              },
              club_sections: {
                select: {
                  main_club_id: true,
                  clubs: { select: { name: true } },
                  club_types: { select: { name: true } },
                },
              },
            },
          },
        },
      }),
    ]);

    const items = users.map((user) => {
      const dates: Date[] = [
        ...user.users_roles.flatMap((ur) =>
          ur.created_at ? [ur.created_at] : [],
        ),
        ...user.club_role_assignments.map((cra) => cra.start_date),
      ];
      const since = dates.length
        ? new Date(Math.min(...dates.map((d) => d.getTime()))).toISOString()
        : null;

      const assignments = [
        ...(user.users_roles.length > 0 ? [{ kind: 'global' as const }] : []),
        ...user.club_role_assignments.map((cra) => ({
          kind: 'club' as const,
          club_id: cra.club_sections?.main_club_id ?? null,
          club_name: cra.club_sections?.clubs?.name ?? null,
          club_type_name: cra.club_sections?.club_types?.name ?? null,
          section_id: cra.club_section_id,
          year_name: cra.ecclesiastical_year
            ? ecclesiasticalYearName(cra.ecclesiastical_year)
            : null,
          status:
            cra.status === 'pending'
              ? ('pending' as const)
              : ('active' as const),
        })),
      ];

      return {
        user_id: user.user_id,
        name: personName(user),
        email: maskedEmailOrNull(user.email),
        since,
        assignments,
      };
    });

    return { items, total, page, limit };
  }

  /**
   * Change history of a role from audit_logs (read only; the table is
   * append-only): permission syncs/assigns/removals and role create, update
   * and deactivate events, newest first.
   */
  async listRoleHistory(roleId: string, query: RbacPageQueryDto) {
    await this.assertRoleExists(roleId);

    const { page, limit, skip } = pageParams(query);
    const where: Prisma.audit_logsWhereInput = {
      entity_type: { in: ROLE_AUDIT_ENTITY_TYPES },
      entity_id: roleId,
    };

    const [total, rows] = await Promise.all([
      this.prisma.audit_logs.count({ where }),
      this.prisma.audit_logs.findMany({
        where,
        orderBy: [{ created_at: 'desc' }, { audit_log_id: 'desc' }],
        skip,
        take: limit,
        select: {
          audit_log_id: true,
          entity_type: true,
          action: true,
          actor_user_id: true,
          changes: true,
          created_at: true,
        },
      }),
    ]);

    const normalized = rows.map((row) => ({
      row,
      ...normalizeRoleAuditChanges(row.entity_type, row.action, row.changes),
    }));

    const permissionIds = [
      ...new Set(normalized.flatMap((n) => [...n.addedIds, ...n.removedIds])),
    ];
    const [permissions, actorNames] = await Promise.all([
      permissionIds.length > 0
        ? this.prisma.permissions.findMany({
            where: { permission_id: { in: permissionIds } },
            select: { permission_id: true, permission_name: true },
          })
        : Promise.resolve([]),
      this.resolveActorNames(rows.map((row) => row.actor_user_id)),
    ]);
    const permissionNames = new Map<string, string>(
      permissions.map((p): [string, string] => [
        p.permission_id,
        p.permission_name,
      ]),
    );
    const withName = (permissionId: string) => ({
      permission_id: permissionId,
      permission_name: permissionNames.get(permissionId) ?? permissionId,
    });

    const items = normalized.map(
      ({ row, addedIds, removedIds, description }) => ({
        audit_log_id: row.audit_log_id.toString(),
        at: row.created_at.toISOString(),
        actor: row.actor_user_id
          ? {
              user_id: row.actor_user_id,
              name: actorNames.get(row.actor_user_id) ?? null,
            }
          : null,
        action: row.action as RoleAuditAction,
        entity_type: row.entity_type,
        added: addedIds.map(withName),
        removed: removedIds.map(withName),
        description,
      }),
    );

    return { items, total, page, limit };
  }

  /** Every active direct permission grant, for the super-admin panel tab. */
  async listAllUserPermissions(query: RbacSearchQueryDto) {
    const { page, limit, skip } = pageParams(query);
    const where: Prisma.users_permissionsWhereInput = {
      active: true,
      AND: searchTokens(query.q).map(
        (token): Prisma.users_permissionsWhereInput => ({
          OR: [
            { users: { name: { contains: token, mode: 'insensitive' } } },
            {
              users: {
                paternal_last_name: { contains: token, mode: 'insensitive' },
              },
            },
            {
              users: {
                maternal_last_name: { contains: token, mode: 'insensitive' },
              },
            },
            { users: { email: { contains: token, mode: 'insensitive' } } },
            {
              permissions: {
                permission_name: { contains: token, mode: 'insensitive' },
              },
            },
          ],
        }),
      ),
    };

    const [total, grants] = await Promise.all([
      this.prisma.users_permissions.count({ where }),
      this.prisma.users_permissions.findMany({
        where,
        orderBy: [
          { users: { name: 'asc' } },
          { users: { paternal_last_name: 'asc' } },
          { permissions: { permission_name: 'asc' } },
          { user_permission_id: 'asc' },
        ],
        skip,
        take: limit,
        select: {
          user_permission_id: true,
          user_id: true,
          permission_id: true,
          created_at: true,
          users: {
            select: { name: true, paternal_last_name: true, email: true },
          },
          permissions: { select: { permission_name: true } },
        },
      }),
    ]);

    const items = grants.map((grant) => ({
      user_permission_id: grant.user_permission_id,
      user_id: grant.user_id,
      user_name: personName(grant.users),
      email: maskedEmailOrNull(grant.users.email),
      permission_id: grant.permission_id,
      permission_name: grant.permissions.permission_name,
      since: grant.created_at ? grant.created_at.toISOString() : null,
    }));

    return { items, total, page, limit };
  }

  private async invalidateAuthorizationCacheForRoleHolders(
    roleId: string,
  ): Promise<void> {
    const [globalAssignments, clubAssignments] = await Promise.all([
      this.prisma.users_roles.findMany({
        where: { role_id: roleId, active: true },
        select: { user_id: true },
      }),
      this.prisma.club_role_assignments.findMany({
        where: { role_id: roleId, active: true },
        select: { user_id: true },
      }),
    ]);

    const userIds = new Set<string>();
    for (const assignment of globalAssignments) {
      userIds.add(assignment.user_id);
    }
    for (const assignment of clubAssignments) {
      userIds.add(assignment.user_id);
    }

    await Promise.all(
      Array.from(userIds).map((userId) =>
        this.authorizationContext.invalidateUserAuthorizationCache(userId),
      ),
    );

    if (userIds.size > 0) {
      this.logger.debug(
        `Auth context cache invalidado para ${userIds.size} usuario(s) por cambio de permisos del rol ${roleId}`,
      );
    }
  }

  private auditMatrixChange(params: {
    actorUserId?: string;
    entityType: string;
    entityId: string;
    action: 'CREATED' | 'UPDATED' | 'DELETED';
    summary: string;
    changes?: Record<string, unknown>;
  }): void {
    void this.auditLogs.recordEvent({
      entity_type: params.entityType,
      entity_id: params.entityId,
      action: params.action,
      actor_user_id: params.actorUserId,
      actor_kind: 'user',
      summary: params.summary,
      changes: params.changes,
    });
  }
}
