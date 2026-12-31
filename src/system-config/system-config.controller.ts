import {
  Controller,
  Get,
  Patch,
  Param,
  Body,
  Req,
  UseGuards,
} from '@nestjs/common';
import { AppBadRequestException } from '../common/errors/app.exception';
import { ErrorCode } from '../common/errors/error-codes';
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiBearerAuth,
  ApiParam,
} from '@nestjs/swagger';
import { SystemConfigService } from './system-config.service';
import { GlobalRoles } from '../common/decorators';
import { SkipPermissions } from '../common/decorators/skip-permissions.decorator';
import { JwtAuthGuard, GlobalRolesGuard } from '../common/guards';
import { UpdateSystemConfigDto } from './dto/update-system-config.dto';
import { GlobalRole } from '../common/authorization/roles';

@ApiTags('system-config')
@Controller('system-config')
@UseGuards(JwtAuthGuard, GlobalRolesGuard)
@SkipPermissions()
@ApiBearerAuth()
export class SystemConfigController {
  constructor(private readonly systemConfigService: SystemConfigService) {}

  // ========================================
  // LIST ALL CONFIG VALUES
  // ========================================

  @Get()
  @GlobalRoles(GlobalRole.ADMIN, GlobalRole.SUPER_ADMIN)
  @ApiOperation({
    summary: 'Listar todas las configuraciones del sistema',
    description:
      'Obtiene todas las claves de configuracion del sistema. Solo admin/super-admin.',
  })
  @ApiResponse({
    status: 200,
    description:
      'Filas de system_config; cada una con `meta` (entrada del catalogo tipado, null si la clave es desconocida) y `last_change` ({ at, actor_user_id, actor_name } | null) y `change_count` (numero de cambios auditados, 0 si ninguno).',
  })
  @ApiResponse({ status: 401, description: 'Missing or invalid JWT' })
  @ApiResponse({
    status: 403,
    description: 'Forbidden — requires admin or super-admin global role',
  })
  async findAll() {
    return this.systemConfigService.findAll();
  }

  // ========================================
  // HISTORY OF ONE CONFIG KEY
  // ========================================

  @Get(':key/history')
  @GlobalRoles(GlobalRole.ADMIN, GlobalRole.SUPER_ADMIN)
  @ApiOperation({
    summary: 'Historial de cambios de una configuracion',
    description:
      'Ultimos 20 cambios auditados (mas reciente primero): [{ at, actor_user_id, actor_name, before, after }].',
  })
  @ApiParam({
    name: 'key',
    type: String,
    description: 'Clave de configuracion',
  })
  @ApiResponse({ status: 200, description: 'Historial de la configuracion' })
  @ApiResponse({ status: 401, description: 'Missing or invalid JWT' })
  @ApiResponse({
    status: 403,
    description: 'Forbidden — requires admin or super-admin global role',
  })
  @ApiResponse({ status: 404, description: 'Configuracion no encontrada' })
  async history(@Param('key') key: string) {
    return this.systemConfigService.getHistory(key);
  }

  // ========================================
  // GET SINGLE CONFIG VALUE
  // ========================================

  @Get(':key')
  @GlobalRoles(GlobalRole.ADMIN, GlobalRole.SUPER_ADMIN)
  @ApiOperation({
    summary: 'Obtener una configuracion por clave',
    description:
      'Obtiene el valor de una configuracion especifica del sistema.',
  })
  @ApiParam({
    name: 'key',
    type: String,
    description:
      'Clave de configuracion (e.g. investiture.min_approval_percentage)',
  })
  @ApiResponse({ status: 200, description: 'Configuracion encontrada' })
  @ApiResponse({ status: 401, description: 'Missing or invalid JWT' })
  @ApiResponse({
    status: 403,
    description: 'Forbidden — requires admin or super-admin global role',
  })
  @ApiResponse({ status: 404, description: 'Configuracion no encontrada' })
  async findByKey(@Param('key') key: string) {
    return this.systemConfigService.findByKey(key);
  }

  // ========================================
  // UPDATE CONFIG VALUE
  // ========================================

  @Patch(':key')
  @GlobalRoles(GlobalRole.ADMIN, GlobalRole.SUPER_ADMIN)
  @ApiOperation({
    summary: 'Actualizar una configuracion del sistema',
    description:
      'Actualiza el valor de una configuracion existente. El valor se valida contra el catalogo tipado y el cambio se audita con before/after. Solo admin/super-admin.',
  })
  @ApiParam({
    name: 'key',
    type: String,
    description: 'Clave de configuracion (max 100 caracteres)',
  })
  @ApiResponse({ status: 200, description: 'Configuracion actualizada' })
  @ApiResponse({
    status: 400,
    description:
      'SYSTEM_CONFIG_INVALID_VALUE (valor fuera de tipo/rango) o SYSTEM_CONFIG_UNKNOWN_KEY (clave fuera del catalogo)',
  })
  @ApiResponse({ status: 401, description: 'Missing or invalid JWT' })
  @ApiResponse({
    status: 403,
    description: 'Forbidden — requires admin or super-admin global role',
  })
  @ApiResponse({ status: 404, description: 'Configuracion no encontrada' })
  @ApiResponse({
    status: 409,
    description:
      'SYSTEM_CONFIG_MANAGED_ELSEWHERE: la clave se edita en otra pantalla (p. ej. notifications.category_settings)',
  })
  async updateByKey(
    @Param('key') key: string,
    @Body() dto: UpdateSystemConfigDto,
    @Req() req: { user: { sub: string } },
  ) {
    if (!key || key.length > 100) {
      throw new AppBadRequestException(ErrorCode.SYSTEM_CONFIG_VALUE_REQUIRED);
    }
    return this.systemConfigService.updateByKey(
      key,
      dto.config_value,
      req.user.sub,
    );
  }
}
