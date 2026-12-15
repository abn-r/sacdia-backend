import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  Request,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { ParseUuidParamPipe } from '../common/pipes/parse-uuid-param.pipe';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import {
  AuthorizationResource,
  RequirePermissions,
} from '../common/decorators';
import { JwtAuthGuard, PermissionsGuard } from '../common/guards';
import { CreateResourceDto } from './dto/create-resource.dto';
import { UpdateResourceDto } from './dto/update-resource.dto';
import { ResourceQueryDto } from './dto/resource-query.dto';
import { GenerateUploadUrlDto } from './dto/generate-upload-url.dto';
import { CreateResourceFromUploadedDto } from './dto/create-resource-from-uploaded.dto';
import { ResourcesService } from './resources.service';
import { ActingScope } from '../auth/acting-for/acting-scope.decorator';

@ApiTags('Resources')
@Controller('resources')
@UseGuards(JwtAuthGuard, PermissionsGuard)
@AuthorizationResource({ type: 'global' })
@ApiBearerAuth()
export class ResourcesController {
  constructor(private readonly resourcesService: ResourcesService) {}

  // ---------------------------------------------------------------------------
  // POST /resources — Crear recurso (con archivo adjunto opcional)
  // ---------------------------------------------------------------------------

  @Post()
  @RequirePermissions('resources:create')
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: 50 * 1024 * 1024 } }),
  )
  @ApiConsumes('multipart/form-data')
  @ApiOperation({
    summary: 'Crear recurso',
    description:
      'Crea un nuevo recurso. El campo `file` es el archivo a subir (max 50 MB). ' +
      'Para recursos de tipo `video_link` o `text` el archivo es opcional.',
  })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['title', 'resource_type', 'scope_level'],
      properties: {
        title: { type: 'string', maxLength: 255 },
        description: { type: 'string' },
        resource_type: {
          type: 'string',
          enum: ['document', 'audio', 'image', 'video_link', 'text'],
        },
        resource_category_id: { type: 'integer' },
        club_type_id: { type: 'integer' },
        scope_level: {
          type: 'string',
          enum: ['system', 'division', 'union', 'local_field'],
        },
        scope_id: { type: 'integer' },
        external_url: { type: 'string', maxLength: 1000 },
        content: { type: 'string' },
        file: { type: 'string', format: 'binary' },
      },
    },
  })
  @ApiResponse({ status: 201, description: 'Recurso creado correctamente' })
  @ApiResponse({
    status: 400,
    description: 'Datos inválidos o archivo no permitido',
  })
  @ApiResponse({
    status: 403,
    description: 'Sin permiso para el scope indicado',
  })
  async create(
    @Body() dto: CreateResourceDto,
    @UploadedFile() file: Express.Multer.File | undefined,
    @Request() req: any,
  ) {
    const data = await this.resourcesService.create(
      dto,
      file,
      req.user.sub,
      req.authorization,
    );
    return { status: 'success', data };
  }

  // ---------------------------------------------------------------------------
  // POST /resources/upload-url — Generar URL firmada para subir directo a R2
  // ---------------------------------------------------------------------------

  @Post('upload-url')
  @RequirePermissions('resources:create')
  @ApiOperation({
    summary: 'Generar URL firmada para subir un recurso directo a R2',
    description:
      'Devuelve una URL firmada (PUT) para que el cliente suba el archivo ' +
      'directamente a R2, evitando el límite de Server Actions de Next.js y ' +
      'el body limit de Multer. Después llamar a POST /resources/from-uploaded.',
  })
  @ApiResponse({ status: 201, description: 'URL firmada generada' })
  @ApiResponse({ status: 400, description: 'Datos inválidos' })
  @ApiResponse({
    status: 403,
    description: 'Sin permiso para el scope indicado',
  })
  async generateUploadUrl(
    @Body() dto: GenerateUploadUrlDto,
    @Request() req: any,
  ) {
    const data = await this.resourcesService.generateUploadUrl(
      dto,
      req.authorization,
    );
    return { status: 'success', data };
  }

  // ---------------------------------------------------------------------------
  // POST /resources/from-uploaded — Registrar recurso ya subido vía presigned
  // ---------------------------------------------------------------------------

  @Post('from-uploaded')
  @RequirePermissions('resources:create')
  @ApiOperation({
    summary: 'Crear recurso desde archivo ya subido a R2 (presigned flow)',
    description:
      'Companion a POST /resources/upload-url. El cliente debe haber hecho PUT ' +
      'al `upload_url` antes de llamar este endpoint con el `file_key` devuelto. ' +
      'El backend hace HEAD + lee un prefijo y exige magic bytes alineados al MIME.',
  })
  @ApiResponse({ status: 201, description: 'Recurso creado' })
  @ApiResponse({
    status: 400,
    description:
      'file_key no existe en R2, tamaño no coincide, o magic bytes no coinciden con el MIME',
  })
  @ApiResponse({
    status: 403,
    description: 'Sin permiso para el scope indicado',
  })
  async createFromUploaded(
    @Body() dto: CreateResourceFromUploadedDto,
    @Request() req: any,
  ) {
    const data = await this.resourcesService.createFromUploaded(
      dto,
      req.user.sub,
      req.authorization,
    );
    return { status: 'success', data };
  }

  // ---------------------------------------------------------------------------
  // GET /resources — Listar todos los recursos (admin, paginado + filtrado)
  // ---------------------------------------------------------------------------

  @ActingScope('member:read')
  @Get()
  @RequirePermissions('resources:read')
  @ApiOperation({
    summary: 'Listar recursos',
    description:
      'Devuelve todos los recursos activos con paginación. ' +
      'Acepta filtros por tipo, categoría, tipo de club, scope y texto libre.',
  })
  @ApiResponse({ status: 200, description: 'Lista paginada de recursos' })
  async findAll(@Query() query: ResourceQueryDto, @Request() req: any) {
    return this.resourcesService.findAll(query, req.authorization);
  }

  // ---------------------------------------------------------------------------
  // Literal GET routes go BEFORE `:id` (Nest matches in declaration order).
  // ---------------------------------------------------------------------------

  @Get('summary')
  @RequirePermissions('resources:read')
  @ApiOperation({
    summary: 'Resumen de recursos (panel)',
    description:
      'Publicados, publicados por mi territorio, nuevos en 30 días, conteo por tipo y ' +
      'eliminados (null sin resources:delete). Mismos filtros que la lista salvo resource_type.',
  })
  @ApiResponse({ status: 200, description: 'Resumen' })
  async summary(@Query() query: ResourceQueryDto, @Request() req: any) {
    const data = await this.resourcesService.summary(query, req.authorization);
    return { status: 'success', data };
  }

  @Get('trash')
  @RequirePermissions('resources:delete')
  @ApiOperation({
    summary: 'Recursos eliminados (panel)',
    description:
      'Recursos eliminados en el territorio del actor o debajo de él. Solo se restauran ' +
      'los del territorio exacto (`can_restore`). Orden por defecto: fecha de borrado.',
  })
  @ApiResponse({ status: 200, description: 'Lista paginada de eliminados' })
  async findTrash(@Query() query: ResourceQueryDto, @Request() req: any) {
    return this.resourcesService.findTrash(query, req.authorization);
  }

  @Get('publish-targets')
  @RequirePermissions('resources:create')
  @ApiOperation({
    summary: 'Dónde puede publicar el actor',
    description:
      'super-admin: sistema y cada división, unión y campo local activos; los demás: su territorio.',
  })
  @ApiResponse({ status: 200, description: 'Niveles y territorios' })
  async publishTargets(@Request() req: any) {
    const data = await this.resourcesService.publishTargets(req.authorization);
    return { status: 'success', data };
  }

  // ---------------------------------------------------------------------------
  // GET /resources/:id — Obtener recurso con URL firmada
  // ---------------------------------------------------------------------------

  @ActingScope('member:read')
  @Get(':id')
  @RequirePermissions('resources:read')
  @ApiOperation({
    summary: 'Obtener recurso',
    description: 'Devuelve el recurso con su URL firmada (si tiene archivo).',
  })
  @ApiParam({ name: 'id', type: String, description: 'UUID del recurso' })
  @ApiResponse({ status: 200, description: 'Recurso encontrado' })
  @ApiResponse({ status: 404, description: 'Recurso no encontrado' })
  async findOne(
    @Param('id', ParseUuidParamPipe) id: string,
    @Request() req: any,
  ) {
    const data = await this.resourcesService.findOne(id, req.authorization);
    return { status: 'success', data };
  }

  // ---------------------------------------------------------------------------
  // GET /resources/:id/signed-url — Obtener URL firmada fresca
  // ---------------------------------------------------------------------------

  @ActingScope('member:read')
  @Get(':id/signed-url')
  @RequirePermissions('resources:read')
  @ApiOperation({
    summary: 'Obtener URL firmada',
    description:
      'Genera una URL firmada nueva para descargar el archivo del recurso (TTL 1 hora).',
  })
  @ApiParam({ name: 'id', type: String, description: 'UUID del recurso' })
  @ApiResponse({ status: 200, description: 'URL firmada generada' })
  @ApiResponse({
    status: 400,
    description: 'El recurso no tiene archivo asociado',
  })
  @ApiResponse({ status: 404, description: 'Recurso no encontrado' })
  async getSignedUrl(
    @Param('id', ParseUuidParamPipe) id: string,
    @Request() req: any,
  ) {
    const data = await this.resourcesService.getSignedUrl(
      id,
      req.authorization,
    );
    return { status: 'success', data };
  }

  // ---------------------------------------------------------------------------
  // GET /resources/:id/overview — Hoja del panel (alcance y vista de miembro)
  // ---------------------------------------------------------------------------

  @Get(':id/overview')
  @RequirePermissions('resources:read')
  @ApiOperation({
    summary: 'Detalle del recurso para el panel',
    description:
      'Recurso + URL firmada + alcance (clubes y personas) + «Cómo lo ve un miembro» + ' +
      'permisos del actor. Los eliminados solo para quien tiene resources:delete en su territorio o debajo.',
  })
  @ApiParam({ name: 'id', type: String, description: 'UUID del recurso' })
  @ApiResponse({ status: 200, description: 'Detalle' })
  @ApiResponse({ status: 404, description: 'Recurso no encontrado' })
  async overview(
    @Param('id', ParseUuidParamPipe) id: string,
    @Request() req: any,
  ) {
    const data = await this.resourcesService.overview(id, req.authorization);
    return { status: 'success', data };
  }

  // ---------------------------------------------------------------------------
  // PATCH /resources/:id — Actualizar metadatos del recurso
  // ---------------------------------------------------------------------------

  @Patch(':id')
  @RequirePermissions('resources:update')
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: 50 * 1024 * 1024 } }),
  )
  @ApiConsumes('multipart/form-data', 'application/json')
  @ApiOperation({
    summary: 'Actualizar recurso',
    description:
      'Actualiza los metadatos del recurso. Si se envía `file` en multipart/form-data, reemplaza el archivo asociado.',
  })
  @ApiParam({ name: 'id', type: String, description: 'UUID del recurso' })
  @ApiResponse({ status: 200, description: 'Recurso actualizado' })
  @ApiResponse({ status: 404, description: 'Recurso no encontrado' })
  async update(
    @Param('id', ParseUuidParamPipe) id: string,
    @Body() dto: UpdateResourceDto,
    @UploadedFile() file: Express.Multer.File | undefined,
    @Request() req: any,
  ) {
    const data = await this.resourcesService.update(
      id,
      dto,
      file,
      req.authorization,
    );
    return { status: 'success', data };
  }

  // ---------------------------------------------------------------------------
  // DELETE /resources/:id — Soft delete del recurso
  // ---------------------------------------------------------------------------

  @Delete(':id')
  @RequirePermissions('resources:delete')
  @ApiOperation({
    summary: 'Eliminar recurso',
    description:
      'Lo mueve a «Eliminados» (soft delete con fecha y autor). El archivo en R2 no se elimina. ' +
      'Solo en el territorio exacto del actor (super-admin: cualquiera).',
  })
  @ApiParam({ name: 'id', type: String, description: 'UUID del recurso' })
  @ApiResponse({ status: 200, description: 'Recurso eliminado correctamente' })
  @ApiResponse({ status: 404, description: 'Recurso no encontrado' })
  async remove(
    @Param('id', ParseUuidParamPipe) id: string,
    @Request() req: any,
  ) {
    const data = await this.resourcesService.remove(
      id,
      req.authorization,
      req.user.sub,
    );
    return { status: 'success', data };
  }

  // ---------------------------------------------------------------------------
  // POST /resources/:id/restore — Restaurar desde «Eliminados»
  // ---------------------------------------------------------------------------

  @Post(':id/restore')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('resources:delete')
  @ApiOperation({
    summary: 'Restaurar recurso eliminado',
    description:
      'Solo en el territorio exacto del actor (super-admin: cualquiera). 409 si no está eliminado.',
  })
  @ApiParam({ name: 'id', type: String, description: 'UUID del recurso' })
  @ApiResponse({ status: 200, description: 'Recurso restaurado' })
  @ApiResponse({ status: 404, description: 'Recurso no encontrado' })
  @ApiResponse({ status: 409, description: 'El recurso no está eliminado' })
  async restore(
    @Param('id', ParseUuidParamPipe) id: string,
    @Request() req: any,
  ) {
    const data = await this.resourcesService.restore(id, req.authorization);
    return { status: 'success', data };
  }
}
