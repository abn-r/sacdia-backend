import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
  Request,
  Res,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { ParseUuidParamPipe } from '../common/pipes/parse-uuid-param.pipe';
import { FileInterceptor } from '@nestjs/platform-express';
import { DEFAULT_UPLOAD_OPTIONS } from '../common/constants/upload-limits.constants';
import type { Request as ExpressRequest, Response } from 'express';
import {
  ApiBearerAuth,
  ApiExtraModels,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import {
  AuthorizationResource,
  RequirePermissions,
  SensitiveUserSubresource,
  GlobalRoles,
  type GlobalRoleType,
} from '../common/decorators';
import {
  JwtAuthGuard,
  PermissionsGuard,
  GlobalRolesGuard,
} from '../common/guards';
import {
  AdminCurrentOperationalEnrollmentDto,
  AdminFamilyAccessReasonDto,
  AdminListUsersQueryDto,
  AdminTrajectoryClassDto,
  CreateAdminUserDto,
  CreateAdminUserResponseDto,
  UpdateAdminUserDto,
  UpdateUserApprovalDto,
} from './dto';
import { GuardianEvidenceService } from '../guardianships/guardian-evidence.service';
import { AdminFamilyAccessService } from './admin-family-access.service';
import { AdminUsersService, type BulkUsersResult } from './admin-users.service';
import { GlobalRole } from '../common/authorization/roles';
import { Throttle } from '@nestjs/throttler';
import { namedThrottle } from '../config/throttler.helpers';

const BULK_ALLOWED_MIME_TYPES = new Set([
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-excel',
  'text/csv',
  'application/octet-stream',
  'text/plain',
]);

const BULK_MAX_BYTES = 5 * 1024 * 1024; // 5 MB

/**
 * Roles allowed to operate the user-management surface (list, detail,
 * create, bulk create). Field-level roles are safe here because
 * AdminUsersService.resolveScope() trims every query to the actor's
 * territory (DIVISION / UNION / LOCAL_FIELD). Overrides the class-level
 * `@GlobalRoles('admin', 'super-admin')` on the methods where applied.
 */
export const USER_MANAGEMENT_ROLES: readonly GlobalRoleType[] = [
  GlobalRole.ADMIN,
  GlobalRole.SUPER_ADMIN,
  GlobalRole.DIRECTOR_LF,
  GlobalRole.ASSISTANT_LF,
  GlobalRole.DIRECTOR_UNION,
  GlobalRole.ASSISTANT_UNION,
  GlobalRole.DIRECTOR_DIA,
  GlobalRole.ASSISTANT_DIA,
] as const;

@ApiTags('admin-users')
@ApiBearerAuth()
@ApiExtraModels(AdminCurrentOperationalEnrollmentDto, AdminTrajectoryClassDto)
@UseGuards(JwtAuthGuard, GlobalRolesGuard, PermissionsGuard)
@GlobalRoles(GlobalRole.ADMIN, GlobalRole.SUPER_ADMIN)
@AuthorizationResource({ type: 'global' })
@Controller('admin')
export class AdminUsersController {
  constructor(
    private readonly adminUsersService: AdminUsersService,
    private readonly guardianEvidence: GuardianEvidenceService,
    private readonly familyAccess: AdminFamilyAccessService,
  ) {}

  private getActorId(
    request: ExpressRequest & { user: { sub: string } },
  ): string {
    return request.user.sub;
  }

  @Get('users')
  @GlobalRoles(...USER_MANAGEMENT_ROLES)
  @RequirePermissions('users:read')
  @ApiOperation({
    summary:
      'Listar usuarios administrativos con alcance por rol (ALL/UNION/LOCAL_FIELD)',
  })
  @ApiResponse({ status: 200, description: 'Lista de usuarios' })
  @ApiResponse({ status: 401, description: 'Missing or invalid JWT' })
  @ApiResponse({
    status: 403,
    description: 'Forbidden — requires admin or super-admin role',
  })
  @ApiQuery({ name: 'search', required: false, type: String })
  @ApiQuery({ name: 'role', required: false, type: String })
  @ApiQuery({ name: 'active', required: false, type: Boolean })
  @ApiQuery({ name: 'unionId', required: false, type: Number })
  @ApiQuery({ name: 'localFieldId', required: false, type: Number })
  @ApiQuery({
    name: 'sortBy',
    required: false,
    enum: ['name', 'created_at'],
    description: 'Campo de ordenamiento del conjunto filtrado (default: name)',
  })
  @ApiQuery({
    name: 'sortOrder',
    required: false,
    enum: ['asc', 'desc'],
    description: 'Dirección del ordenamiento (default: asc)',
  })
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  async listUsers(
    @Request() req: ExpressRequest & { user: { sub: string } },
    @Query() query: AdminListUsersQueryDto,
  ): Promise<{
    status: string;
    data: Awaited<ReturnType<AdminUsersService['listUsers']>>;
  }> {
    const data = await this.adminUsersService.listUsers(
      this.getActorId(req),
      query,
    );
    return { status: 'success', data };
  }

  @Get('users/bulk-template')
  @GlobalRoles(...USER_MANAGEMENT_ROLES)
  @RequirePermissions('users:bulk_create')
  @Header(
    'Content-Type',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  )
  @Header(
    'Content-Disposition',
    'attachment; filename="plantilla-usuarios.xlsx"',
  )
  @ApiOperation({
    summary: 'Descarga plantilla .xlsx para carga masiva de usuarios',
  })
  @ApiResponse({ status: 200, description: 'Plantilla xlsx descargada' })
  @ApiResponse({ status: 401, description: 'Missing or invalid JWT' })
  @ApiResponse({ status: 403, description: 'Forbidden — rol no autorizado' })
  async downloadBulkTemplate(
    @Request() req: ExpressRequest & { user: { sub: string } },
    @Res() res: Response,
  ): Promise<void> {
    const buffer = await this.adminUsersService.getBulkTemplateBuffer(
      this.getActorId(req),
    );
    res.send(buffer);
  }

  @Get('users/:userId')
  @GlobalRoles(...USER_MANAGEMENT_ROLES)
  @RequirePermissions('users:read_detail')
  @ApiOperation({
    summary: 'Obtener detalle de usuario validando alcance por rol del actor',
  })
  @ApiResponse({ status: 401, description: 'Missing or invalid JWT' })
  @ApiResponse({
    status: 403,
    description: 'Forbidden — requires admin or super-admin role',
  })
  @ApiResponse({
    status: 404,
    description: 'Usuario no encontrado o fuera del alcance del actor',
  })
  @ApiOkResponse({
    schema: {
      type: 'object',
      properties: {
        status: { type: 'string', example: 'success' },
        data: {
          type: 'object',
          properties: {
            current_operational_enrollment: {
              oneOf: [
                {
                  $ref: '#/components/schemas/AdminCurrentOperationalEnrollmentDto',
                },
                { type: 'null' },
              ],
            },
            current_cross_type_enrollment: {
              oneOf: [
                {
                  $ref: '#/components/schemas/AdminCurrentOperationalEnrollmentDto',
                },
                { type: 'null' },
              ],
            },
            trajectory_classes: {
              type: 'array',
              items: { $ref: '#/components/schemas/AdminTrajectoryClassDto' },
            },
            classes: {
              type: 'array',
              description:
                'Deprecated compatibility alias of trajectory_classes (legacy only).',
              deprecated: true,
              items: { $ref: '#/components/schemas/AdminTrajectoryClassDto' },
            },
          },
        },
      },
    },
  })
  @ApiParam({ name: 'userId', type: String })
  async getUserById(
    @Request() req: ExpressRequest & { user: { sub: string } },
    @Param('userId', ParseUuidParamPipe) userId: string,
  ): Promise<{
    status: string;
    data: Awaited<ReturnType<AdminUsersService['getUserById']>>;
  }> {
    const data = await this.adminUsersService.getUserById(
      this.getActorId(req),
      userId,
    );
    return { status: 'success', data };
  }

  @Get('users/:userId/history')
  // No @GlobalRoles override: the class-level admin / super-admin fence (admin
  // alias includes assistant-admin) applies; territory roles get 403.
  @RequirePermissions('users:read_detail')
  @ApiOperation({
    summary: 'Historial de eventos sobre un usuario',
    description:
      'Eventos de auditoría de dominio cuyo sujeto es el usuario (roles globales, ' +
      'activación/aprobación, sesiones, MFA, contraseña, familia). Solo super-admin, admin ' +
      'y assistant-admin; el usuario debe estar en el alcance del actor. Paginación por ' +
      'cursor descendente: pasa next_cursor como cursor=. Forma: { items: [{ audit_log_id, ' +
      'kind, actor: { user_id, name, paternal_last_name } | null, created_at, details }], next_cursor }.',
  })
  @ApiParam({ name: 'userId', type: String })
  @ApiQuery({
    name: 'limit',
    required: false,
    type: Number,
    description: 'Max items per page (default 50, max 100)',
  })
  @ApiQuery({
    name: 'cursor',
    required: false,
    type: String,
    description: 'next_cursor of the previous page',
  })
  @ApiResponse({ status: 400, description: 'VALIDATION_FAILED (cursor)' })
  @ApiResponse({ status: 403, description: 'Rol sin acceso al historial' })
  @ApiResponse({
    status: 404,
    description: 'ADMIN_USER_NOT_FOUND: inexistente o fuera del alcance',
  })
  async getUserHistory(
    @Request() req: ExpressRequest & { user: { sub: string } },
    @Param('userId', ParseUuidParamPipe) userId: string,
    @Query('limit', new ParseIntPipe({ optional: true })) limit?: number,
    @Query('cursor') cursor?: string,
  ) {
    const data = await this.adminUsersService.getUserHistory(
      this.getActorId(req),
      userId,
      { limit, cursor },
    );
    return { status: 'success', data };
  }

  @Get('users/:userId/guardianships/:guardianshipId/consent-evidence')
  @GlobalRoles(...USER_MANAGEMENT_ROLES)
  @SensitiveUserSubresource('guardianship', 'read')
  @ApiOperation({
    summary:
      'URL firmada (15 min) de la ficha de consentimiento firmada de un menor',
    description:
      'Requiere users:read_detail o guardianship:read. El usuario debe estar dentro del alcance territorial del actor y la tutoría debe pertenecer a ese usuario como menor. Cada lectura queda auditada.',
  })
  @ApiParam({ name: 'userId', type: String })
  @ApiParam({ name: 'guardianshipId', type: String })
  @ApiResponse({
    status: 200,
    description: '{ url, expires_in, content_type, uploaded_at }',
  })
  @ApiResponse({ status: 403, description: 'Sin permiso sensible' })
  @ApiResponse({
    status: 404,
    description:
      'ADMIN_USER_NOT_FOUND, GUARDIANSHIP_NOT_FOUND o GUARDIANSHIP_EVIDENCE_NOT_FOUND',
  })
  @ApiResponse({
    status: 503,
    description: 'GUARDIANSHIP_EVIDENCE_UNAVAILABLE',
  })
  async getGuardianshipConsentEvidence(
    @Request() req: ExpressRequest & { user: { sub: string } },
    @Param('userId', ParseUuidParamPipe) userId: string,
    @Param('guardianshipId', ParseUuidParamPipe) guardianshipId: string,
  ): Promise<{
    status: string;
    data: Awaited<ReturnType<GuardianEvidenceService['getForAdmin']>>;
  }> {
    const actorId = this.getActorId(req);
    // Same territorial cut as the user detail: field staff only reach users of
    // their own scope.
    await this.adminUsersService.assertUserInActorScope(actorId, userId);
    const data = await this.guardianEvidence.getForAdmin(
      actorId,
      userId,
      guardianshipId,
    );
    return { status: 'success', data };
  }

  @Post('users/:userId/supervised-login/disable')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('users:update_admin')
  @SensitiveUserSubresource('guardianship', 'update')
  @ApiOperation({
    summary: 'Desactivar el acceso propio (supervised login) de un menor',
    description:
      'Requiere users:update_admin y el permiso sensible guardianship:update. ' +
      'El motivo (min. 5 caracteres) es obligatorio y solo se guarda en la auditoría ' +
      '(`admin.supervised_login.disabled`). Efectos iguales a los del tutor: sesiones ' +
      'eliminadas, la siguiente petición del menor es 401, todos los tutores verificados ' +
      'son notificados. NO existe ruta de admin para activar, reactivar ni cambiar la contraseña.',
  })
  @ApiParam({ name: 'userId', type: String })
  @ApiResponse({
    status: 200,
    description:
      '{ supervised_login: { status:"disabled", method, origin, enabled_at, disabled_at, disabled_reason:"admin", password_set_by } }',
  })
  @ApiResponse({
    status: 400,
    description: 'Motivo ausente o menor a 5 caracteres',
  })
  @ApiResponse({ status: 403, description: 'Sin permiso sensible' })
  @ApiResponse({
    status: 404,
    description: 'ADMIN_USER_NOT_FOUND o SUPERVISED_LOGIN_NOT_FOUND',
  })
  async disableSupervisedLogin(
    @Request() req: ExpressRequest & { user: { sub: string } },
    @Param('userId', ParseUuidParamPipe) userId: string,
    @Body() dto: AdminFamilyAccessReasonDto,
  ): Promise<{
    status: string;
    data: Awaited<
      ReturnType<AdminFamilyAccessService['disableSupervisedLogin']>
    >;
  }> {
    const data = await this.familyAccess.disableSupervisedLogin(
      this.getActorId(req),
      userId,
      dto.reason,
    );
    return { status: 'success', data };
  }

  @Post('users/:userId/linked-devices/:deviceId/revoke')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('users:update_admin')
  @SensitiveUserSubresource('guardianship', 'update')
  @ApiOperation({
    summary: 'Revocar un dispositivo vinculado de un menor',
    description:
      'Requiere users:update_admin y el permiso sensible guardianship:update. ' +
      'El motivo (min. 5 caracteres) es obligatorio y solo se guarda en la auditoría ' +
      '(`admin.linked_device.revoked`). Idempotente. Efectos iguales a los del tutor: ' +
      'sesión eliminada, limpieza de FCM, la siguiente petición del dispositivo es 401, ' +
      'todos los tutores verificados son notificados.',
  })
  @ApiParam({ name: 'userId', type: String })
  @ApiParam({ name: 'deviceId', type: String })
  @ApiResponse({
    status: 200,
    description: '{ linked_device_id, revoked_at, revoked_reason:"admin" }',
  })
  @ApiResponse({
    status: 400,
    description: 'Motivo ausente o menor a 5 caracteres',
  })
  @ApiResponse({ status: 403, description: 'Sin permiso sensible' })
  @ApiResponse({
    status: 404,
    description: 'ADMIN_USER_NOT_FOUND o DEVICE_NOT_FOUND',
  })
  async revokeLinkedDevice(
    @Request() req: ExpressRequest & { user: { sub: string } },
    @Param('userId', ParseUuidParamPipe) userId: string,
    @Param('deviceId', ParseUuidParamPipe) deviceId: string,
    @Body() dto: AdminFamilyAccessReasonDto,
  ): Promise<{
    status: string;
    data: Awaited<ReturnType<AdminFamilyAccessService['revokeLinkedDevice']>>;
  }> {
    const data = await this.familyAccess.revokeLinkedDevice(
      this.getActorId(req),
      userId,
      deviceId,
      dto.reason,
    );
    return { status: 'success', data };
  }

  @Patch('users/:userId/approval')
  @RequirePermissions('users:update_admin')
  @ApiOperation({ summary: 'Approve or reject a user' })
  @ApiResponse({ status: 200, description: 'Approval status updated' })
  @ApiResponse({ status: 401, description: 'Missing or invalid JWT' })
  @ApiResponse({
    status: 403,
    description:
      'Forbidden — actor does not outrank the target (GUARD_PERMISSION_DENIED) or deactivates self (ADMIN_USER_CANNOT_DEACTIVATE_SELF)',
  })
  @ApiResponse({
    status: 404,
    description: 'Usuario no encontrado o fuera del alcance del actor',
  })
  async updateUserApproval(
    @Request() req: ExpressRequest & { user: { sub: string } },
    @Param('userId', ParseUuidParamPipe) userId: string,
    @Body() dto: UpdateUserApprovalDto,
  ) {
    const data = await this.adminUsersService.updateUserApproval(
      this.getActorId(req),
      userId,
      dto,
    );
    return { status: 'success', data };
  }

  @Patch('users/:userId')
  @RequirePermissions('users:update_admin')
  @ApiOperation({ summary: 'Update user administrative fields' })
  @ApiResponse({ status: 200, description: 'User updated' })
  @ApiResponse({ status: 401, description: 'Missing or invalid JWT' })
  @ApiResponse({
    status: 403,
    description:
      'Forbidden — actor does not outrank the target (GUARD_PERMISSION_DENIED) or deactivates self (ADMIN_USER_CANNOT_DEACTIVATE_SELF)',
  })
  @ApiResponse({
    status: 404,
    description: 'Usuario no encontrado o fuera del alcance del actor',
  })
  async updateUser(
    @Request() req: ExpressRequest & { user: { sub: string } },
    @Param('userId', ParseUuidParamPipe) userId: string,
    @Body() dto: UpdateAdminUserDto,
  ) {
    const data = await this.adminUsersService.updateUser(
      this.getActorId(req),
      userId,
      dto,
    );
    return { status: 'success', data };
  }

  @Post('users')
  @GlobalRoles(...USER_MANAGEMENT_ROLES)
  @RequirePermissions('users:create')
  @ApiOperation({
    summary: 'Crear usuario manualmente (admin-iniciado, con invite por email)',
  })
  @ApiResponse({
    status: 201,
    description: 'Usuario creado y email de invite encolado',
  })
  @ApiResponse({ status: 400, description: 'Validación falló' })
  @ApiResponse({ status: 401, description: 'Missing or invalid JWT' })
  @ApiResponse({
    status: 403,
    description:
      'Forbidden — actor sin permiso o intentando crear rol superior',
  })
  @ApiResponse({ status: 409, description: 'Email ya registrado' })
  async createUser(
    @Request() req: ExpressRequest & { user: { sub: string } },
    @Body() dto: CreateAdminUserDto,
  ): Promise<{ status: 'success'; data: CreateAdminUserResponseDto }> {
    const data = await this.adminUsersService.createAdminUser(
      this.getActorId(req),
      dto,
    );
    return { status: 'success', data };
  }

  @Post('users/:userId/invitation')
  @HttpCode(HttpStatus.OK)
  @GlobalRoles(...USER_MANAGEMENT_ROLES)
  @RequirePermissions('users:create')
  // 10 resends per hour per actor (the throttler tracks the authenticated user).
  @Throttle(namedThrottle({ ttl: 3_600_000, limit: 10 }))
  @ApiOperation({
    summary: 'Reenviar la invitación de administrador (token de 7 días)',
  })
  @ApiParam({ name: 'userId', type: String })
  @ApiResponse({ status: 200, description: 'Invitación reenviada' })
  @ApiResponse({ status: 401, description: 'Missing or invalid JWT' })
  @ApiResponse({
    status: 403,
    description: 'Sin permiso o rol del usuario no creable por el actor',
  })
  @ApiResponse({ status: 404, description: 'Usuario no encontrado' })
  @ApiResponse({
    status: 409,
    description: 'ADMIN_USER_INVITATION_ALREADY_ACCEPTED',
  })
  @ApiResponse({
    status: 429,
    description: 'Cooldown de 60 s o límite de 10 por hora',
  })
  @ApiResponse({
    status: 503,
    description: 'ADMIN_USER_INVITATION_UNAVAILABLE (correo deshabilitado)',
  })
  async resendInvitation(
    @Request() req: ExpressRequest & { user: { sub: string } },
    @Param('userId', ParseUuidParamPipe) userId: string,
  ): Promise<{
    status: 'success';
    data: { user_id: string; expires_at: Date };
  }> {
    const data = await this.adminUsersService.resendInvitation(
      this.getActorId(req),
      userId,
    );
    return { status: 'success', data };
  }

  @Post('users/bulk')
  @GlobalRoles(...USER_MANAGEMENT_ROLES)
  @RequirePermissions('users:bulk_create')
  @UseInterceptors(FileInterceptor('file', DEFAULT_UPLOAD_OPTIONS))
  @ApiOperation({
    summary: 'Carga masiva de usuarios desde archivo .xlsx o .csv',
  })
  @ApiResponse({
    status: 200,
    description: 'Resultado por fila (batch partial-success)',
  })
  @ApiResponse({
    status: 400,
    description: 'Archivo ausente, tipo inválido, vacío o demasiadas filas',
  })
  @ApiResponse({ status: 401, description: 'Missing or invalid JWT' })
  @ApiResponse({ status: 403, description: 'Forbidden — rol no autorizado' })
  async bulkCreateUsers(
    @Request() req: ExpressRequest & { user: { sub: string } },
    @UploadedFile() file: Express.Multer.File,
  ): Promise<{ status: 'success'; data: BulkUsersResult }> {
    if (!file) {
      throw new BadRequestException(
        'Se requiere un archivo (campo multipart: file)',
      );
    }

    if (!BULK_ALLOWED_MIME_TYPES.has(file.mimetype)) {
      throw new BadRequestException(
        `Tipo de archivo no permitido: ${file.mimetype}. Permitidos: xlsx, csv`,
      );
    }

    if (file.size > BULK_MAX_BYTES) {
      throw new BadRequestException('El archivo supera el límite de 5 MB');
    }

    if (!file.buffer || file.buffer.length === 0) {
      throw new BadRequestException('El archivo está vacío');
    }

    const data = await this.adminUsersService.bulkCreateAdminUsers(
      this.getActorId(req),
      file.buffer,
      file.mimetype,
    );

    return { status: 'success', data };
  }
}
