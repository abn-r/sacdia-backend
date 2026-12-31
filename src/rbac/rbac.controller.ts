import { randomUUID, timingSafeEqual } from 'crypto';
import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Body,
  Param,
  Query,
  UseGuards,
  Put,
  Headers,
} from '@nestjs/common';
import { ParseUuidParamPipe } from '../common/pipes/parse-uuid-param.pipe';
import { AppForbiddenException } from '../common/errors/app.exception';
import { ErrorCode } from '../common/errors/error-codes';
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiBearerAuth,
  ApiHeader,
  ApiQuery,
} from '@nestjs/swagger';
import { ConfigService } from '@nestjs/config';
import { Throttle } from '@nestjs/throttler';
import { namedThrottle } from '../config/throttler.helpers';
import {
  AuthorizationResource,
  RequirePermissions,
  GlobalRoles,
  CurrentUser,
  Public,
} from '../common/decorators';
import {
  JwtAuthGuard,
  PermissionsGuard,
  GlobalRolesGuard,
} from '../common/guards';
import { RbacService } from './rbac.service';
import { GlobalUserRoleWriteService } from './global-user-role-write.service';
import { AuthorizationContextService } from '../common/services/authorization-context.service';
import { getAuditCorrelationId } from '../audit-logs/audit-request-context';
import {
  RbacPageQueryDto,
  RbacSearchQueryDto,
} from './dto/rbac-list-query.dto';
import { AssignPermissionsDto } from './dto/assign-permissions.dto';
import { AssignRoleDto } from './dto/assign-role.dto';
import { BootstrapAdminDto } from './dto/bootstrap-admin.dto';
import { CreateRoleDto } from './dto/create-role.dto';
import { UpdateRoleDto } from './dto/update-role.dto';
import { GlobalRole } from '../common/authorization/roles';

@ApiTags('rbac')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@AuthorizationResource({ type: 'global' })
@Controller('admin/rbac')
export class RbacController {
  constructor(
    private readonly rbacService: RbacService,
    private readonly globalUserRoleWrite: GlobalUserRoleWriteService,
    private readonly authorizationContext: AuthorizationContextService,
  ) {}

  // ─── Catálogo de permisos (solo consulta) ──────────────────────────────────────────

  @Get('permissions')
  @RequirePermissions('permissions:read')
  @ApiOperation({ summary: 'Listar todos los permisos' })
  @ApiResponse({ status: 200, description: 'Lista de permisos' })
  async listPermissions() {
    const data = await this.rbacService.listPermissions();
    return { status: 'success', data };
  }

  @Get('permissions/:id')
  @RequirePermissions('permissions:read')
  @ApiOperation({ summary: 'Obtener un permiso por ID' })
  @ApiResponse({ status: 200, description: 'Detalle del permiso' })
  async getPermission(@Param('id', ParseUuidParamPipe) id: string) {
    const data = await this.rbacService.getPermissionById(id);
    return { status: 'success', data };
  }

  // ─── Roles ──────────────────────────────────────────────────

  @Get('roles')
  @RequirePermissions('roles:read')
  @ApiOperation({ summary: 'Listar roles con sus permisos' })
  @ApiQuery({
    name: 'active',
    required: false,
    enum: ['true', 'false', 'all'],
    description: 'Filtrar por estado: true (default), false, all',
  })
  @ApiResponse({ status: 200, description: 'Lista de roles con permisos' })
  async listRoles(@Query('active') active?: string) {
    let activeFilter: boolean | 'all' = true;
    if (active === 'false') activeFilter = false;
    else if (active === 'all') activeFilter = 'all';

    const data = await this.rbacService.listRoles(activeFilter);
    return { status: 'success', data };
  }

  @Get('roles/:id')
  @RequirePermissions('roles:read')
  @ApiOperation({ summary: 'Obtener rol con sus permisos' })
  @ApiResponse({ status: 200, description: 'Rol con permisos' })
  async getRole(@Param('id', ParseUuidParamPipe) id: string) {
    const data = await this.rbacService.getRoleWithPermissions(id);
    return { status: 'success', data };
  }

  @Get('roles/:id/usage')
  @RequirePermissions('roles:read')
  @ApiOperation({
    summary: 'Uso de un rol: usuarios con asignación activa',
    description:
      'users_count es el mismo conteo que bloquea la desactivación del rol.',
  })
  @ApiResponse({ status: 200, description: '{ role_id, users_count }' })
  @ApiResponse({ status: 404, description: 'Rol no encontrado' })
  async getRoleUsage(@Param('id', ParseUuidParamPipe) id: string) {
    const data = await this.rbacService.getRoleUsage(id);
    return { status: 'success', data };
  }

  @Get('roles/:id/holders')
  @RequirePermissions('roles:read')
  @ApiOperation({
    summary: 'Personas que tienen un rol',
    description:
      'Mismo criterio que users_count: asignaciones globales activas y de club vigentes o por venir. Ordenado por nombre; correo enmascarado.',
  })
  @ApiQuery({
    name: 'q',
    required: false,
    description: 'Busca por nombre o correo (contiene, sin mayúsculas)',
  })
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiResponse({
    status: 200,
    description:
      '{ items: [{ user_id, name, email, since, assignments }], total, page, limit }',
  })
  @ApiResponse({ status: 404, description: 'Rol no encontrado' })
  async getRoleHolders(
    @Param('id', ParseUuidParamPipe) id: string,
    @Query() query: RbacSearchQueryDto,
  ) {
    const data = await this.rbacService.listRoleHolders(id, query);
    return { status: 'success', data };
  }

  @Get('roles/:id/history')
  @RequirePermissions('roles:read')
  @ApiOperation({
    summary: 'Historial de cambios de un rol',
    description:
      'Eventos de auditoría del rol (permisos y datos del rol), el más reciente primero.',
  })
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiResponse({
    status: 200,
    description:
      '{ items: [{ audit_log_id, at, actor, action, entity_type, added, removed, description }], total, page, limit }',
  })
  @ApiResponse({ status: 404, description: 'Rol no encontrado' })
  async getRoleHistory(
    @Param('id', ParseUuidParamPipe) id: string,
    @Query() query: RbacPageQueryDto,
  ) {
    const data = await this.rbacService.listRoleHistory(id, query);
    return { status: 'success', data };
  }

  // ─── Role CRUD (super-admin only) ───────────────────────────

  @Post('roles')
  @UseGuards(JwtAuthGuard, GlobalRolesGuard)
  @GlobalRoles(GlobalRole.SUPER_ADMIN)
  @RequirePermissions('permissions:assign')
  @ApiOperation({ summary: 'Crear un nuevo rol' })
  @ApiResponse({ status: 201, description: 'Rol creado con sus permisos' })
  @ApiResponse({ status: 400, description: 'Nombre inválido o reservado' })
  @ApiResponse({ status: 404, description: 'Algún permission_id no existe' })
  @ApiResponse({ status: 409, description: 'Ya existe un rol con ese nombre' })
  async createRole(
    @CurrentUser() actor: { userId: string },
    @Body() dto: CreateRoleDto,
  ) {
    const data = await this.rbacService.createRole(dto, actor.userId);
    return { status: 'success', data };
  }

  @Patch('roles/:id')
  @UseGuards(JwtAuthGuard, GlobalRolesGuard)
  @GlobalRoles(GlobalRole.SUPER_ADMIN)
  @RequirePermissions('permissions:assign')
  @ApiOperation({ summary: 'Actualizar descripción y/o permisos de un rol' })
  @ApiResponse({ status: 200, description: 'Rol actualizado' })
  @ApiResponse({
    status: 400,
    description: 'role_name inmutable o body inválido',
  })
  @ApiResponse({ status: 403, description: 'El rol super-admin es protegido' })
  @ApiResponse({ status: 404, description: 'Rol no encontrado' })
  async updateRole(
    @CurrentUser() actor: { userId: string },
    @Param('id', ParseUuidParamPipe) id: string,
    @Body() dto: UpdateRoleDto,
  ) {
    const data = await this.rbacService.updateRole(id, dto, actor.userId);
    return { status: 'success', data };
  }

  @Delete('roles/:id')
  @UseGuards(JwtAuthGuard, GlobalRolesGuard)
  @GlobalRoles(GlobalRole.SUPER_ADMIN)
  @RequirePermissions('permissions:assign')
  @ApiOperation({ summary: 'Desactivar (soft delete) un rol' })
  @ApiResponse({
    status: 200,
    description: 'Rol desactivado: { success: true, role_id }',
  })
  @ApiResponse({ status: 403, description: 'El rol super-admin es protegido' })
  @ApiResponse({ status: 404, description: 'Rol no encontrado' })
  @ApiResponse({
    status: 409,
    description: 'El rol tiene usuarios asignados activos',
  })
  async deactivateRole(
    @CurrentUser() actor: { userId: string },
    @Param('id', ParseUuidParamPipe) id: string,
  ) {
    const data = await this.rbacService.deactivateRole(id, actor.userId);
    return { status: 'success', data };
  }

  // ─── Asignación de permisos a roles ─────────────────────────

  @Post('roles/:id/permissions')
  @UseGuards(GlobalRolesGuard)
  @GlobalRoles(GlobalRole.SUPER_ADMIN)
  @RequirePermissions('permissions:assign')
  @ApiOperation({ summary: 'Asignar permisos a un rol' })
  @ApiResponse({ status: 200, description: 'Permisos asignados' })
  @ApiResponse({
    status: 403,
    description: 'RBAC_ROLE_PROTECTED: el rol super-admin no se edita',
  })
  async assignPermissions(
    @CurrentUser() actor: { userId: string },
    @Param('id', ParseUuidParamPipe) id: string,
    @Body() dto: AssignPermissionsDto,
  ) {
    return this.rbacService.assignPermissionsToRole(id, dto.permission_ids, {
      actorUserId: actor.userId,
    });
  }

  @Put('roles/:id/permissions')
  @UseGuards(GlobalRolesGuard)
  @GlobalRoles(GlobalRole.SUPER_ADMIN)
  @RequirePermissions('permissions:assign')
  @ApiOperation({ summary: 'Sincronizar permisos de un rol (reemplaza todos)' })
  @ApiResponse({ status: 200, description: 'Permisos sincronizados' })
  @ApiResponse({
    status: 403,
    description: 'RBAC_ROLE_PROTECTED: el rol super-admin no se edita',
  })
  @ApiResponse({
    status: 404,
    description: 'Algún permission_id no existe o está inactivo (sin cambios)',
  })
  async syncPermissions(
    @CurrentUser() actor: { userId: string },
    @Param('id', ParseUuidParamPipe) id: string,
    @Body() dto: AssignPermissionsDto,
  ) {
    return this.rbacService.syncRolePermissions(
      id,
      dto.permission_ids,
      actor.userId,
    );
  }

  @Delete('roles/:id/permissions/:permissionId')
  @UseGuards(GlobalRolesGuard)
  @GlobalRoles(GlobalRole.SUPER_ADMIN)
  @RequirePermissions('permissions:assign')
  @ApiOperation({ summary: 'Remover un permiso de un rol' })
  @ApiResponse({ status: 200, description: 'Permiso removido del rol' })
  @ApiResponse({
    status: 403,
    description: 'RBAC_ROLE_PROTECTED: el rol super-admin no se edita',
  })
  async removePermission(
    @CurrentUser() actor: { userId: string },
    @Param('id', ParseUuidParamPipe) id: string,
    @Param('permissionId', ParseUuidParamPipe) permissionId: string,
  ) {
    return this.rbacService.removePermissionFromRole(
      id,
      permissionId,
      actor.userId,
    );
  }

  // ─── Permisos directos de usuario ───────────────────────────

  @Get('user-permissions')
  @UseGuards(GlobalRolesGuard)
  @GlobalRoles(GlobalRole.SUPER_ADMIN)
  @RequirePermissions('permissions:read')
  @ApiOperation({
    summary: 'Listar todos los permisos directos activos',
    description: 'Permisos sueltos de todas las personas. Correo enmascarado.',
  })
  @ApiQuery({
    name: 'q',
    required: false,
    description: 'Busca por persona, correo o permiso (contiene)',
  })
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiResponse({
    status: 200,
    description:
      '{ items: [{ user_permission_id, user_id, user_name, email, permission_id, permission_name, since }], total, page, limit }',
  })
  async listUserPermissions(@Query() query: RbacSearchQueryDto) {
    const data = await this.rbacService.listAllUserPermissions(query);
    return { status: 'success', data };
  }

  @Get('users/:userId/permissions')
  @RequirePermissions('permissions:read')
  @ApiOperation({ summary: 'Listar permisos directos de un usuario' })
  @ApiResponse({ status: 200, description: 'Permisos directos del usuario' })
  async getUserPermissions(
    @Param('userId', ParseUuidParamPipe) userId: string,
  ) {
    const data = await this.rbacService.getUserPermissions(userId);
    return { status: 'success', data };
  }

  @Post('users/:userId/permissions')
  @UseGuards(GlobalRolesGuard)
  @GlobalRoles(GlobalRole.SUPER_ADMIN)
  @RequirePermissions('permissions:assign')
  @ApiOperation({ summary: 'Asignar un permiso directo a un usuario' })
  @ApiResponse({ status: 200, description: 'Permiso asignado al usuario' })
  async assignPermissionToUser(
    @CurrentUser() actor: { userId: string },
    @Param('userId', ParseUuidParamPipe) userId: string,
    @Body() dto: AssignPermissionsDto,
  ) {
    const permissionId = dto.permission_ids[0];
    return this.rbacService.assignPermissionToUser(
      userId,
      permissionId,
      actor.userId,
    );
  }

  @Delete('users/:userId/permissions/:permissionId')
  @UseGuards(GlobalRolesGuard)
  @GlobalRoles(GlobalRole.SUPER_ADMIN)
  @RequirePermissions('permissions:assign')
  @ApiOperation({ summary: 'Remover un permiso directo de un usuario' })
  @ApiResponse({ status: 200, description: 'Permiso removido del usuario' })
  async removePermissionFromUser(
    @CurrentUser() actor: { userId: string },
    @Param('userId', ParseUuidParamPipe) userId: string,
    @Param('permissionId', ParseUuidParamPipe) permissionId: string,
  ) {
    return this.rbacService.removePermissionFromUser(
      userId,
      permissionId,
      actor.userId,
    );
  }

  // ─── Roles de usuario ─────────────────────────────────────

  @Get('users/:userId/roles')
  @UseGuards(JwtAuthGuard, GlobalRolesGuard)
  @GlobalRoles(GlobalRole.ADMIN, GlobalRole.SUPER_ADMIN)
  @RequirePermissions('roles:read')
  @ApiOperation({ summary: 'Listar roles asignados a un usuario' })
  @ApiResponse({ status: 200, description: 'Lista de roles del usuario' })
  async getUserRoles(@Param('userId', ParseUuidParamPipe) userId: string) {
    const data = await this.rbacService.getUserRoles(userId);
    return { status: 'success', data };
  }

  @Post('users/:userId/roles')
  @UseGuards(JwtAuthGuard, GlobalRolesGuard)
  @GlobalRoles(GlobalRole.SUPER_ADMIN)
  @RequirePermissions('permissions:assign')
  @ApiOperation({ summary: 'Asignar un rol global a un usuario' })
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @ApiResponse({ status: 201, description: 'Rol asignado al usuario' })
  async assignRoleToUser(
    @CurrentUser() actor: { userId: string },
    @Param('userId', ParseUuidParamPipe) userId: string,
    @Body() dto: AssignRoleDto,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    const data = await this.globalUserRoleWrite.assign({
      actorUserId: actor.userId,
      targetUserId: userId,
      roleId: dto.role_id,
      correlationId: getAuditCorrelationId() ?? randomUUID(),
      idempotencyKey: idempotencyKey?.trim() || randomUUID(),
    });
    await this.authorizationContext.invalidateUserAuthorizationCache(userId);
    return { status: 'success', data };
  }

  @Delete('users/:userId/roles/:roleId')
  @UseGuards(JwtAuthGuard, GlobalRolesGuard)
  @GlobalRoles(GlobalRole.SUPER_ADMIN)
  @RequirePermissions('permissions:assign')
  @ApiOperation({ summary: 'Revocar un rol global de un usuario' })
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @ApiResponse({ status: 200, description: 'Rol removido del usuario' })
  async removeRoleFromUser(
    @CurrentUser() actor: { userId: string },
    @Param('userId', ParseUuidParamPipe) userId: string,
    @Param('roleId', ParseUuidParamPipe) roleId: string,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    const data = await this.globalUserRoleWrite.revoke({
      actorUserId: actor.userId,
      targetUserId: userId,
      roleId,
      correlationId: getAuditCorrelationId() ?? randomUUID(),
      idempotencyKey: idempotencyKey?.trim() || randomUUID(),
    });
    await this.authorizationContext.invalidateUserAuthorizationCache(userId);
    return { status: 'success', data };
  }
}

// ─── Bootstrap Controller ───────────────────────────────────
// Requiere x-bootstrap-secret header que coincida con BOOTSTRAP_SECRET env var.
// Si BOOTSTRAP_SECRET no está configurado, el endpoint retorna 403 (deshabilitado).

@ApiTags('rbac-bootstrap')
@Controller('admin/rbac')
export class RbacBootstrapController {
  constructor(
    private readonly rbacService: RbacService,
    private readonly configService: ConfigService,
  ) {}

  // Público a propósito: protegido por x-bootstrap-secret y solo funciona
  // mientras no exista ningún super-admin.
  @Public()
  @Post('bootstrap-admin')
  // Rate limit estricto: 1 request por minuto (protección contra race condition en deploy)
  @Throttle(namedThrottle({ ttl: 60000, limit: 1 }))
  @ApiOperation({
    summary: 'Crear el primer super-admin (solo funciona si no existe ninguno)',
    description:
      'Requiere el header x-bootstrap-secret con el valor de BOOTSTRAP_SECRET. ' +
      'Si BOOTSTRAP_SECRET no está configurado, el endpoint está deshabilitado.',
  })
  @ApiHeader({
    name: 'x-bootstrap-secret',
    description: 'Secret de bootstrap definido en BOOTSTRAP_SECRET (env var)',
    required: true,
  })
  @ApiResponse({ status: 201, description: 'Primer super-admin creado' })
  @ApiResponse({
    status: 403,
    description:
      'Endpoint deshabilitado (BOOTSTRAP_SECRET no configurado) o secret inválido',
  })
  @ApiResponse({
    status: 409,
    description: 'Ya existe un super-admin',
  })
  async bootstrapAdmin(
    @Headers('x-bootstrap-secret') bootstrapSecret: string | undefined,
    @Body() dto: BootstrapAdminDto,
  ) {
    const configuredSecret = this.configService.get<string>('BOOTSTRAP_SECRET');

    if (!configuredSecret) {
      throw new AppForbiddenException(ErrorCode.RBAC_BOOTSTRAP_FORBIDDEN);
    }

    if (!bootstrapSecret) {
      throw new AppForbiddenException(ErrorCode.RBAC_BOOTSTRAP_SECRET_INVALID);
    }

    const secretBuffer = Buffer.from(configuredSecret, 'utf8');
    const providedBuffer = Buffer.from(bootstrapSecret, 'utf8');

    if (
      secretBuffer.length !== providedBuffer.length ||
      !timingSafeEqual(secretBuffer, providedBuffer)
    ) {
      throw new AppForbiddenException(ErrorCode.RBAC_BOOTSTRAP_SECRET_INVALID);
    }

    return this.rbacService.bootstrapAdmin(dto.user_id);
  }
}
