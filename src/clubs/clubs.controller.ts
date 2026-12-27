import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Param,
  Query,
  Body,
  Headers,
  HttpCode,
  HttpStatus,
  ParseIntPipe,
  Request,
  UseGuards,
} from '@nestjs/common';
import { ParseUuidParamPipe } from '../common/pipes/parse-uuid-param.pipe';
import { AppBadRequestException } from '../common/errors/app.exception';
import { ErrorCode } from '../common/errors/error-codes';
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiBearerAuth,
  ApiHeader,
  ApiParam,
  ApiQuery,
} from '@nestjs/swagger';
import { ActingScope } from '../auth/acting-for/acting-scope.decorator';
import { ClubsService } from './clubs.service';
import {
  coordinatorSectionFilter,
  type CoordinatorSectionRequest,
} from './coordinator-section-filter';
import { DirectorDesignationService } from './director-designation.service';
import { ClubRoleCandidatesService } from './club-role-candidates.service';
import { RoleCandidatesQueryDto } from './dto/role-candidates-query.dto';
import {
  CreateClubDto,
  UpdateClubDto,
  CreateClubSectionDto,
  UpdateClubSectionDto,
  AssignRoleDto,
  DirectorInitialAssignmentDto,
  DirectorSuccessionDto,
  DirectorDesignationDto,
  ReplaceDirectorPlanDto,
  UpdateRoleAssignmentDto,
} from './dto';
import { ClubHistoryResponseDto } from './dto/overview.dto';
import {
  AuthorizationResource,
  ClubRoles,
  CurrentUser,
  RequirePermissions,
  SkipPermissions,
} from '../common/decorators';
import {
  JwtAuthGuard,
  ClubRolesGuard,
  RequireSectionAccess,
  SectionAccessGuard,
  PermissionsGuard,
} from '../common/guards';
import { PaginationDto } from '../common/dto/pagination.dto';
import { ClubRole } from '../common/authorization/roles';
import {
  CLUB_LIST_INCLUDES,
  CLUB_LIST_SIGNAL_FILTERS,
  type ClubListSignalFilter,
} from './club-list-signals.types';

@ApiTags('clubs')
@Controller('clubs')
@UseGuards(JwtAuthGuard, PermissionsGuard)
@ApiBearerAuth()
export class ClubsController {
  constructor(
    private readonly clubsService: ClubsService,
    private readonly directorDesignationService: DirectorDesignationService,
    private readonly roleCandidates: ClubRoleCandidatesService,
  ) {}

  // ========================================
  // CLUBS - CRUD
  // ========================================

  // Post-registration step 3 reads this list while a guardian acts for a
  // dependent. Only this route and getSections carry a scope in this
  // controller; every other /clubs route stays denied while acting.
  @Get()
  @ActingScope('registration:write')
  @SkipPermissions()
  @ApiOperation({
    summary: 'Listar clubs',
    description:
      'Obtiene la lista de clubs con filtros opcionales y paginación. No requiere permiso clubs:read — diseñado para permitir la selección de club durante el post-registro. Un actor con rol territorial (campo, unión o división) recibe recorte por JWT; filtros fuera de alcance responden 403 GUARD_PERMISSION_DENIED. Solo devuelve campos de identificación del club y un resumen mínimo de secciones (id, tipo, estado activo); no se exponen datos operacionales de las secciones.',
  })
  @ApiQuery({ name: 'localFieldId', required: false, type: Number })
  @ApiQuery({ name: 'districtId', required: false, type: Number })
  @ApiQuery({ name: 'churchId', required: false, type: Number })
  @ApiQuery({ name: 'active', required: false, type: Boolean })
  @ApiQuery({
    name: 'search',
    required: false,
    type: String,
    description:
      'Texto a buscar (sin distinguir mayúsculas ni acentos; cada palabra debe aparecer) en el nombre del club, su iglesia, distrito o campo local. Se usan los primeros 100 caracteres.',
  })
  @ApiQuery({
    name: 'page',
    required: false,
    type: Number,
    description: 'Número de página (1-indexed)',
  })
  @ApiQuery({
    name: 'limit',
    required: false,
    type: Number,
    description: 'Elementos por página (max 100)',
  })
  @ApiQuery({
    name: 'scope',
    required: false,
    enum: ['managed'],
    description:
      'managed: listado de gestión del panel. Un actor sin rol territorial (coordinador, pastor, roles de club) recibe solo los clubes que cubre: secciones asignadas, distritos y su propio club. Sin este parámetro, el listado es el directorio del post-registro.',
  })
  @ApiQuery({
    name: 'include',
    required: false,
    enum: CLUB_LIST_INCLUDES,
    description:
      'signals: agrega a cada club y a cada sección activa las señales de la fila (paso, miembros, director, director del año siguiente, por inscribir, cargos vacantes, informe) y a meta los conteos de las pestañas. Solo con scope=managed.',
  })
  @ApiQuery({
    name: 'signal',
    required: false,
    enum: CLUB_LIST_SIGNAL_FILTERS,
    description:
      'Pestaña a listar (por omisión all). Filtra y ordena antes de paginar; los conteos de meta.signal_counts la ignoran. Solo con include=signals.',
  })
  @ApiResponse({ status: 200, description: 'Lista paginada de clubs' })
  @ApiResponse({
    status: 400,
    description:
      'scope distinto de managed, include=signals sin scope=managed, include o signal desconocidos (VALIDATION_FAILED)',
  })
  async findAll(
    @Query('localFieldId', new ParseIntPipe({ optional: true }))
    localFieldId?: number,
    @Query('districtId', new ParseIntPipe({ optional: true }))
    districtId?: number,
    @Query('churchId', new ParseIntPipe({ optional: true })) churchId?: number,
    @Query('active') active?: string,
    @Query('search') search?: string,
    @Query('page', new ParseIntPipe({ optional: true })) page?: number,
    @Query('limit', new ParseIntPipe({ optional: true })) limit?: number,
    @Query('scope') scope?: string,
    @CurrentUser() user?: { sub: string },
    @Query('include') include?: string,
    @Query('signal') signal?: string,
  ) {
    if (scope !== undefined && scope !== 'managed') {
      throw new AppBadRequestException(ErrorCode.VALIDATION_FAILED, {
        field: 'scope',
        allowed: ['managed'],
      });
    }
    if (
      include !== undefined &&
      !(CLUB_LIST_INCLUDES as readonly string[]).includes(include)
    ) {
      throw new AppBadRequestException(ErrorCode.VALIDATION_FAILED, {
        field: 'include',
        allowed: CLUB_LIST_INCLUDES,
      });
    }
    if (
      signal !== undefined &&
      !(CLUB_LIST_SIGNAL_FILTERS as readonly string[]).includes(signal)
    ) {
      throw new AppBadRequestException(ErrorCode.VALIDATION_FAILED, {
        field: 'signal',
        allowed: CLUB_LIST_SIGNAL_FILTERS,
      });
    }
    // Signals are computed for the managed list only; the directory stays as is.
    if (include === 'signals' && scope !== 'managed') {
      throw new AppBadRequestException(ErrorCode.VALIDATION_FAILED, {
        field: 'include',
        reason: 'include=signals requires scope=managed',
      });
    }

    const pagination = new PaginationDto();
    if (page) pagination.page = page;
    if (limit) pagination.limit = Math.min(limit, 100);

    const filters = {
      localFieldId,
      districtId,
      churchId,
      active: active === 'true' ? true : active === 'false' ? false : undefined,
      search: typeof search === 'string' ? search.slice(0, 100) : undefined,
    };

    if (include === 'signals') {
      return this.clubsService.findAllWithSignals(
        filters,
        pagination,
        user?.sub,
        (signal as ClubListSignalFilter | undefined) ?? 'all',
      );
    }

    return this.clubsService.findAll(
      filters,
      pagination,
      user?.sub,
      scope === 'managed' ? 'managed' : 'directory',
    );
  }

  @ActingScope('member:read')
  @Get(':clubId')
  @RequirePermissions('clubs:read')
  @AuthorizationResource({
    type: 'club',
    clubIdParam: 'clubId',
    coordinatorSections: true,
    pastorDistrict: true,
  })
  @ApiOperation({
    summary: 'Obtener club por ID',
    description:
      'Un coordinador entra solo si su alcance cubre alguna sección del club; entonces `club_sections` trae únicamente esas secciones y `sections_scope` vale `covered` (`all` en cualquier otro caso). Un pastor entra en solo lectura si el club es de un distrito que atiende.',
  })
  @ApiParam({ name: 'clubId', type: Number })
  @ApiResponse({ status: 200, description: 'Club encontrado' })
  @ApiResponse({ status: 404, description: 'Club no encontrado' })
  async findOne(
    @Param('clubId', ParseIntPipe) clubId: number,
    @Request() req: CoordinatorSectionRequest,
  ) {
    return this.clubsService.findOne(clubId, coordinatorSectionFilter(req));
  }

  @Post()
  @RequirePermissions('clubs:create')
  @AuthorizationResource({ type: 'global' })
  @ApiOperation({ summary: 'Crear nuevo club' })
  @ApiResponse({
    status: 201,
    description:
      'Club creado con una sección por cada club_type activo. enabled_club_type_ids marca Aventureros/Conquistadores active=true. Guías Mayores (name/slug/code, no id numérico) queda siempre active=true y se inyecta si se omite.',
  })
  @ApiResponse({
    status: 400,
    description:
      'CLUB_SECTION_TYPES_REQUIRED si el array queda vacío y el catálogo no tiene Guías Mayores. CLUB_TYPE_NOT_FOUND si el catálogo está vacío o un id no existe. No se inventa un id GM. CLUB_LOCATION_MISMATCH si el distrito no es del campo local o la iglesia no es del distrito.',
  })
  async create(
    @Body() dto: CreateClubDto,
    @Request() req: any,
    @CurrentUser() user?: { sub: string },
  ) {
    return this.clubsService.create(dto, req.authorization, user?.sub);
  }

  @Patch(':clubId')
  @UseGuards(ClubRolesGuard)
  @ClubRoles(
    ClubRole.DIRECTOR,
    ClubRole.DEPUTY_DIRECTOR,
    ClubRole.SECRETARY,
    ClubRole.SECRETARY_TREASURER,
  )
  @RequirePermissions('clubs:update')
  @AuthorizationResource({ type: 'club', clubIdParam: 'clubId' })
  @ApiOperation({
    summary: 'Actualizar club (dirección o secretaría de la sección activa)',
  })
  @ApiParam({ name: 'clubId', type: Number })
  @ApiResponse({ status: 200, description: 'Club actualizado' })
  @ApiResponse({ status: 403, description: 'Permisos insuficientes' })
  async update(
    @Param('clubId', ParseIntPipe) clubId: number,
    @Body() dto: UpdateClubDto,
    @CurrentUser() user?: { sub: string },
  ) {
    return this.clubsService.update(clubId, dto, user?.sub);
  }

  // clubs:delete: super-admin and the local field (director-lf, assistant-lf).
  // ClubPolicy keeps the local field inside its own territory. The club board
  // never deactivates its club.
  @Delete(':clubId')
  @RequirePermissions('clubs:delete')
  @AuthorizationResource({ type: 'club', clubIdParam: 'clubId' })
  @ApiOperation({
    summary: 'Desactivar club (super-admin o campo local del club)',
  })
  @ApiParam({ name: 'clubId', type: Number })
  @ApiResponse({ status: 200, description: 'Club desactivado' })
  @ApiResponse({ status: 403, description: 'Permisos insuficientes' })
  async remove(
    @Param('clubId', ParseIntPipe) clubId: number,
    @CurrentUser() user?: { sub: string },
  ) {
    return this.clubsService.remove(clubId, user?.sub);
  }

  // Same rule as DELETE: whoever deactivates a club reactivates it.
  @Post(':clubId/reactivate')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('clubs:delete')
  @AuthorizationResource({ type: 'club', clubIdParam: 'clubId' })
  @ApiOperation({
    summary: 'Reactivar club (super-admin o campo local del club)',
  })
  @ApiParam({ name: 'clubId', type: Number })
  @ApiResponse({ status: 200, description: 'Club reactivado' })
  @ApiResponse({ status: 403, description: 'Permisos insuficientes' })
  async reactivate(
    @Param('clubId', ParseIntPipe) clubId: number,
    @CurrentUser() user?: { sub: string },
  ) {
    return this.clubsService.reactivate(clubId, user?.sub);
  }

  // ========================================
  // SECTIONS
  // ========================================

  @Get(':clubId/sections')
  @ActingScope('registration:write')
  @SkipPermissions()
  @ApiOperation({
    summary: 'Obtener secciones del club',
    description:
      'Lista las secciones del club (Aventureros, Conquistadores, GM). Por defecto solo activas (post-registro). Pasar includeInactive=true para gestión. La respuesta es intencionalmente limitada a campos de identificación (id, tipo, estado activo); los detalles operacionales (cuota, cupo, horarios, contacto) se omiten para reducir la superficie de exposición.',
  })
  @ApiParam({ name: 'clubId', type: Number })
  @ApiQuery({ name: 'includeInactive', required: false, type: Boolean })
  @ApiResponse({
    status: 200,
    description: 'Secciones del club (campos de identificación)',
  })
  async getSections(
    @Param('clubId', ParseIntPipe) clubId: number,
    @Query('includeInactive') includeInactive?: string,
  ) {
    return this.clubsService.getSections(clubId, {
      includeInactive: includeInactive === 'true',
    });
  }

  @ActingScope('member:read')
  @Get(':clubId/sections/:sectionId')
  @RequirePermissions('club_sections:read')
  @AuthorizationResource({
    type: 'club_section',
    clubIdParam: 'clubId',
    idParam: 'sectionId',
  })
  @ApiOperation({ summary: 'Obtener sección por ID' })
  @ApiParam({ name: 'clubId', type: Number })
  @ApiParam({ name: 'sectionId', type: Number })
  @ApiResponse({ status: 200, description: 'Sección encontrada' })
  async getSection(@Param('sectionId', ParseIntPipe) sectionId: number) {
    return this.clubsService.getSection(sectionId);
  }

  @Post(':clubId/sections')
  @UseGuards(ClubRolesGuard)
  @ClubRoles(ClubRole.DIRECTOR, ClubRole.DEPUTY_DIRECTOR)
  @RequirePermissions('club_sections:create')
  @AuthorizationResource({ type: 'club', clubIdParam: 'clubId' })
  @ApiOperation({
    summary: 'Crear sección de club (requiere director o deputy director)',
    description:
      'Crea la fila del tipo indicado si el club aún no la tiene (backfill). Si el tipo ya existe, responde 409. El alta normal ocurre en POST /clubs.',
  })
  @ApiParam({ name: 'clubId', type: Number })
  @ApiResponse({ status: 201, description: 'Sección creada' })
  @ApiResponse({ status: 403, description: 'Permisos insuficientes' })
  async createSection(
    @Param('clubId', ParseIntPipe) clubId: number,
    @Body() dto: CreateClubSectionDto,
    @CurrentUser() user?: { sub: string },
  ) {
    return this.clubsService.createSection(clubId, dto, user?.sub);
  }

  @Patch(':clubId/sections/:sectionId')
  @UseGuards(ClubRolesGuard, SectionAccessGuard)
  @RequireSectionAccess('club_sections.manage')
  @ClubRoles(
    ClubRole.DIRECTOR,
    ClubRole.DEPUTY_DIRECTOR,
    ClubRole.SECRETARY,
    ClubRole.SECRETARY_TREASURER,
  )
  @RequirePermissions('club_sections:update')
  @AuthorizationResource({
    type: 'club_section',
    clubIdParam: 'clubId',
    idParam: 'sectionId',
  })
  @ApiOperation({
    summary: 'Actualizar sección (dirección o secretaría de la sección activa)',
    description:
      'Aventureros y Conquistadores pueden apagarse con active=false. Guías Mayores no: 400 CLUB_SECTION_MASTER_GUIDES_REQUIRED. active=true en una GM inactiva (legado) está permitido. fee, souls_target y meeting no se bloquean. ' +
      'Unión y división no pueden editar, activar ni desactivar secciones: 403 CLUB_SECTION_MANAGE_FORBIDDEN.',
  })
  @ApiParam({ name: 'clubId', type: Number })
  @ApiParam({ name: 'sectionId', type: Number })
  @ApiResponse({ status: 200, description: 'Sección actualizada' })
  @ApiResponse({ status: 403, description: 'Permisos insuficientes' })
  @ApiResponse({
    status: 400,
    description:
      'CLUB_SECTION_MASTER_GUIDES_REQUIRED si se intenta desactivar Guías Mayores',
  })
  async updateSection(
    @Param('sectionId', ParseIntPipe) sectionId: number,
    @Body() dto: UpdateClubSectionDto,
    @CurrentUser() user?: { sub: string },
  ) {
    return this.clubsService.updateSection(sectionId, dto, user?.sub);
  }

  // ========================================
  // AGGREGATIONS
  // ========================================

  @ActingScope('member:read')
  @Get(':clubId/leadership')
  @RequirePermissions('clubs:read')
  @AuthorizationResource({
    type: 'club',
    clubIdParam: 'clubId',
    coordinatorSections: true,
    pastorDistrict: true,
  })
  @ApiOperation({
    summary: 'Liderazgo del club',
    description:
      'Devuelve los roles de liderazgo activos (director, deputy-directors, secretaries y otros) ' +
      'agregados a través de todas las secciones del club. ' +
      'Filtra club_role_assignments donde club_sections.main_club_id = clubId y active = true. ' +
      'Para un coordinador, solo las secciones que cubre su alcance. Un pastor lo lee si el club es de un distrito que atiende.',
  })
  @ApiParam({ name: 'clubId', type: Number })
  @ApiResponse({
    status: 200,
    description: 'Liderazgo agrupado por categoría de rol',
  })
  async getLeadership(
    @Param('clubId', ParseIntPipe) clubId: number,
    @Request() req: CoordinatorSectionRequest,
  ) {
    return this.clubsService.getClubLeadership(
      clubId,
      coordinatorSectionFilter(req),
    );
  }

  @Get(':clubId/overview')
  @RequirePermissions('clubs:read')
  @AuthorizationResource({
    type: 'club',
    clubIdParam: 'clubId',
    pastorDistrict: true,
  })
  @ApiOperation({
    summary: 'Resumen agregado del club',
    description:
      'Devuelve métricas de resumen para el panel de detalle del club: ' +
      'serie de asistencia semanal (últimas 52 semanas), promedio de asistencia, ' +
      'score compuesto con fórmula documentada, próximas 5 actividades, ' +
      'y funnel de membresía (solicitudes pendientes, miembros activos, investidos en el año).',
  })
  @ApiParam({ name: 'clubId', type: Number })
  @ApiResponse({
    status: 200,
    description: 'Resumen del club con métricas agregadas',
  })
  async getOverview(@Param('clubId', ParseIntPipe) clubId: number) {
    return this.clubsService.getClubOverview(clubId);
  }

  @Get(':clubId/history')
  @RequirePermissions('clubs:read')
  @AuthorizationResource({
    type: 'club',
    clubIdParam: 'clubId',
    pastorDistrict: true,
  })
  @ApiOperation({
    summary: 'Historial de auditoría del club',
    description:
      'Devuelve los eventos de auditoría del club (creación, actualización, eliminación de clubs, ' +
      'secciones y asignaciones de roles de liderazgo). Paginación por cursor descendente (más reciente primero). ' +
      'Pasa next_cursor como query param cursor= para obtener la siguiente página. ' +
      'Un pastor lo lee en modo solo lectura para los clubes de los distritos que atiende.',
  })
  @ApiParam({ name: 'clubId', type: Number })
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
    description: 'Cursor from previous page (next_cursor value)',
  })
  @ApiResponse({
    status: 200,
    description: 'Historial de auditoría paginado',
    type: ClubHistoryResponseDto,
  })
  @ApiResponse({ status: 404, description: 'Club no encontrado' })
  async getHistory(
    @Param('clubId', ParseIntPipe) clubId: number,
    @Query('limit', new ParseIntPipe({ optional: true })) limit?: number,
    @Query('cursor') cursor?: string,
  ) {
    return this.clubsService.getClubHistory(clubId, { limit, cursor });
  }

  // ========================================
  // MEMBERS & ROLES
  // ========================================

  @Get(':clubId/sections/:sectionId/members')
  @RequirePermissions('club_roles:read')
  @AuthorizationResource({
    type: 'club',
    clubIdParam: 'clubId',
    idParam: 'sectionId',
    coordinatorSections: true,
    pastorDistrict: true,
  })
  @ApiOperation({
    summary: 'Listar miembros de la sección',
    description:
      'Retorna todos los miembros asignados a la sección con sus roles. ' +
      'Un pastor la lee en modo solo lectura para los clubes de los distritos que atiende.',
  })
  @ApiParam({ name: 'clubId', type: Number })
  @ApiParam({ name: 'sectionId', type: Number })
  @ApiResponse({ status: 200, description: 'Lista de miembros' })
  async getMembers(
    @Param('clubId', ParseIntPipe) clubId: number,
    @Param('sectionId', ParseIntPipe) sectionId: number,
  ) {
    const section = await this.clubsService.assertSectionBelongsToClub(
      clubId,
      sectionId,
    );
    return this.clubsService.getMembers(sectionId, section);
  }

  @Get(':clubId/sections/:sectionId/members/:userId/assignable-roles')
  @RequirePermissions('club_roles:read')
  @AuthorizationResource({
    type: 'club',
    clubIdParam: 'clubId',
    idParam: 'sectionId',
  })
  @ApiOperation({
    summary: 'Roles asignables a un usuario en la sección',
    description:
      'Evalúa la elegibilidad de Guía Mayor y retorna cada rol de club con allowed y, si no es asignable, el código de violación',
  })
  @ApiParam({ name: 'clubId', type: Number })
  @ApiParam({ name: 'sectionId', type: Number })
  @ApiParam({ name: 'userId', type: String })
  @ApiResponse({ status: 200, description: 'Roles con elegibilidad' })
  @ApiResponse({ status: 404, description: 'Sección no encontrada' })
  async getAssignableRoles(
    @Param('clubId', ParseIntPipe) clubId: number,
    @Param('sectionId', ParseIntPipe) sectionId: number,
    @Param('userId') userId: string,
    @CurrentUser() user: { sub: string },
  ) {
    return this.clubsService.getAssignableRoles(
      clubId,
      sectionId,
      userId,
      user.sub,
    );
  }

  @Get(':clubId/sections/:sectionId/role-candidates')
  @RequirePermissions('club_roles:assign')
  @AuthorizationResource({ type: 'club_section', idParam: 'sectionId' })
  @ApiOperation({
    summary: 'Candidatos Guía Mayor para roles de servicio de la sección',
    description:
      'Solo secciones Aventureros o Conquistadores. Lista Guías Mayores del club con su estado, roles actuales y los roles que se les pueden asignar. Nunca expone correo ni teléfono. Filtros: available | with_role | not_enrolled | all.',
  })
  @ApiParam({ name: 'clubId', type: Number })
  @ApiParam({ name: 'sectionId', type: Number })
  @ApiResponse({
    status: 200,
    description: 'Sección, cupos, candidatos y meta',
  })
  @ApiResponse({ status: 404, description: 'Sección no encontrada en el club' })
  @ApiResponse({
    status: 409,
    description:
      'CLUB_ROLE_CANDIDATES_SECTION_NOT_SERVICE: la sección no es Aventureros ni Conquistadores',
  })
  async listRoleCandidates(
    @Param('clubId', ParseIntPipe) clubId: number,
    @Param('sectionId', ParseIntPipe) sectionId: number,
    @CurrentUser() user: { sub: string },
    @Query() query: RoleCandidatesQueryDto,
  ) {
    const data = await this.roleCandidates.list(
      clubId,
      sectionId,
      user.sub,
      query,
    );
    const { meta, ...rest } = data;
    return { status: 'success', data: rest, meta };
  }

  @Get(':clubId/sections/:sectionId/role-candidates/:userId')
  @RequirePermissions('club_roles:assign')
  @AuthorizationResource({ type: 'club_section', idParam: 'sectionId' })
  @ApiOperation({
    summary: 'Detalle de un candidato Guía Mayor',
    description:
      'Mismo item que la lista más historial de roles, certificaciones, seguro y conteo de especialidades. 404 si la persona no es candidata de la sección.',
  })
  @ApiParam({ name: 'clubId', type: Number })
  @ApiParam({ name: 'sectionId', type: Number })
  @ApiParam({ name: 'userId', type: String })
  @ApiResponse({ status: 200, description: 'Detalle del candidato' })
  @ApiResponse({
    status: 404,
    description: 'Sección o candidato no encontrado',
  })
  async getRoleCandidate(
    @Param('clubId', ParseIntPipe) clubId: number,
    @Param('sectionId', ParseIntPipe) sectionId: number,
    @Param('userId', ParseUuidParamPipe) userId: string,
    @CurrentUser() user: { sub: string },
  ) {
    const data = await this.roleCandidates.detail(
      clubId,
      sectionId,
      userId,
      user.sub,
    );
    return { status: 'success', data };
  }

  @Post(':clubId/sections/:sectionId/roles')
  @RequirePermissions('club_roles:assign')
  @AuthorizationResource({ type: 'club', clubIdParam: 'clubId' })
  @ApiOperation({
    summary:
      'Asignar rol a un miembro (requiere director, deputy director o secretary)',
    description: 'Asigna un rol específico a un usuario en la sección',
  })
  @ApiParam({ name: 'clubId', type: Number })
  @ApiParam({ name: 'sectionId', type: Number })
  @ApiResponse({ status: 201, description: 'Rol asignado' })
  @ApiResponse({ status: 400, description: 'Rango de fechas de rol inválido' })
  @ApiResponse({ status: 403, description: 'Permisos insuficientes' })
  @ApiResponse({
    status: 409,
    description:
      'MR_CONSENT_NOT_VERIFIED: el usuario es un menor sin consentimiento del tutor verificado. CLUB_ROLE_GM_MEMBERSHIP_REQUIRED: rol de servicio en Aventureros/Conquistadores sin ser miembro activo o pendiente de la sección GM este año. CLUB_ROLE_ALREADY_HELD: ya tiene un rol de servicio activo en la sección este año',
  })
  async assignRole(
    @Param('clubId', ParseIntPipe) clubId: number,
    @Param('sectionId', ParseIntPipe) sectionId: number,
    @CurrentUser() user: { sub: string },
    @Body() dto: AssignRoleDto,
  ) {
    await this.clubsService.assertSectionBelongsToClub(clubId, sectionId);
    if (dto.club_section_id && dto.club_section_id !== sectionId) {
      throw new AppBadRequestException(
        ErrorCode.GUARD_ASSIGNMENT_SCOPE_INVALID,
      );
    }

    return this.clubsService.assignRole(
      {
        ...dto,
        club_section_id: sectionId,
      },
      user.sub,
    );
  }

  @Post(':clubId/sections/:sectionId/director-assignment')
  @RequirePermissions('club_roles:assign')
  @AuthorizationResource({ type: 'club', clubIdParam: 'clubId' })
  @ApiOperation({
    summary: 'Asignación inicial de director de sección',
    description:
      'Crea el primer director activo de la sección cuando todavía no existe uno. Solo super-admin, admin, director-lf y assistant-lf pueden ejecutar este flujo.',
  })
  @ApiParam({ name: 'clubId', type: Number })
  @ApiParam({ name: 'sectionId', type: Number })
  @ApiResponse({ status: 201, description: 'Director asignado' })
  @ApiResponse({ status: 403, description: 'Permisos insuficientes' })
  @ApiResponse({
    status: 409,
    description: 'La sección ya tiene director activo',
  })
  async assignInitialDirector(
    @Param('clubId', ParseIntPipe) clubId: number,
    @Param('sectionId', ParseIntPipe) sectionId: number,
    @CurrentUser() user: { sub: string },
    @Body() dto: DirectorInitialAssignmentDto,
  ) {
    await this.clubsService.assertSectionBelongsToClub(clubId, sectionId);
    return this.clubsService.assignInitialSectionDirector(
      sectionId,
      user.sub,
      dto,
    );
  }

  @Post(':clubId/sections/:sectionId/director-succession')
  @RequirePermissions('club_roles:assign', 'club_roles:revoke')
  @AuthorizationResource({ type: 'club', clubIdParam: 'clubId' })
  @ApiOperation({
    summary: 'Sucesión anual de director de sección',
    description:
      'Cierra la asignación activa del director actual y crea la nueva asignación director para el año eclesiástico vigente. El year del body y el de la asignación deben coincidir con el año vigente. Para preelegir director del año siguiente use director-designation.',
  })
  @ApiParam({ name: 'clubId', type: Number })
  @ApiParam({ name: 'sectionId', type: Number })
  @ApiResponse({ status: 201, description: 'Sucesión aplicada' })
  @ApiResponse({ status: 403, description: 'Permisos insuficientes' })
  async succeedDirector(
    @Param('clubId', ParseIntPipe) clubId: number,
    @Param('sectionId', ParseIntPipe) sectionId: number,
    @CurrentUser() user: { sub: string },
    @Body() dto: DirectorSuccessionDto,
  ) {
    await this.clubsService.assertSectionBelongsToClub(clubId, sectionId);
    return this.clubsService.succeedSectionDirector(sectionId, user.sub, dto);
  }

  // ─── Director designation (future year, private plan) ─────────────────────

  @Post(':clubId/sections/:sectionId/director-designation')
  @RequirePermissions('club_roles:assign')
  @AuthorizationResource({ type: 'club', clubIdParam: 'clubId' })
  @ApiOperation({
    summary: 'Preelegir director para un año eclesiástico futuro',
    description:
      'Crea una programación en director_succession_plans. No crea CRA designated ni invalida la caché del sucesor. Actores: super-admin, admin, director-lf, assistant-lf con canManageClub. Requiere Idempotency-Key.',
  })
  @ApiParam({ name: 'clubId', type: Number })
  @ApiParam({ name: 'sectionId', type: Number })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: true,
    description:
      'Clave de idempotencia del actor. Misma clave y payload reutilizan el plan; distinta payload → 409 IDEMPOTENCY_KEY_REUSED.',
  })
  @ApiResponse({
    status: 201,
    description: 'Programación creada o reutilizada',
  })
  @ApiResponse({
    status: 400,
    description: 'Año inválido o falta Idempotency-Key',
  })
  @ApiResponse({
    status: 409,
    description: 'Ya existe un plan abierto para esa sección/año',
  })
  async designateDirector(
    @Param('clubId', ParseIntPipe) clubId: number,
    @Param('sectionId', ParseIntPipe) sectionId: number,
    @CurrentUser() user: { sub: string },
    @Body() dto: DirectorDesignationDto,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return this.directorDesignationService.designate(
      clubId,
      sectionId,
      dto,
      user.sub,
      idempotencyKey,
    );
  }

  @Get(':clubId/sections/:sectionId/director-designation')
  @RequirePermissions('club_roles:assign')
  @AuthorizationResource({ type: 'club', clubIdParam: 'clubId' })
  @ApiOperation({
    summary: 'Obtener programación de director para un año futuro',
    description:
      'Retorna el plan abierto (scheduled/activated/blocked) o null. Nunca datos de otro Campo Local. Mismos actores que POST.',
  })
  @ApiParam({ name: 'clubId', type: Number })
  @ApiParam({ name: 'sectionId', type: Number })
  @ApiQuery({ name: 'yearId', type: Number, required: true })
  @ApiResponse({ status: 200, description: 'Programación encontrada o null' })
  async getDirectorDesignation(
    @Param('clubId', ParseIntPipe) clubId: number,
    @Param('sectionId', ParseIntPipe) sectionId: number,
    @Query('yearId', ParseIntPipe) yearId: number,
    @CurrentUser() user: { sub: string },
  ) {
    return this.directorDesignationService.getDesignation(
      clubId,
      sectionId,
      yearId,
      user.sub,
    );
  }

  @Patch(':clubId/sections/:sectionId/director-designation')
  @RequirePermissions('club_roles:assign')
  @AuthorizationResource({ type: 'club', clubIdParam: 'clubId' })
  @ApiOperation({
    summary: 'Reemplazar sucesor en una programación de director no activada',
    description:
      'Requiere succession_id y version. No muta al director operativo ni invalida caché del sucesor.',
  })
  @ApiParam({ name: 'clubId', type: Number })
  @ApiParam({ name: 'sectionId', type: Number })
  @ApiResponse({ status: 200, description: 'Programación actualizada' })
  @ApiResponse({ status: 404, description: 'No hay programación scheduled' })
  @ApiResponse({ status: 409, description: 'Versión obsoleta' })
  async replaceDirectorDesignation(
    @Param('clubId', ParseIntPipe) clubId: number,
    @Param('sectionId', ParseIntPipe) sectionId: number,
    @CurrentUser() user: { sub: string },
    @Body() dto: ReplaceDirectorPlanDto,
  ) {
    return this.directorDesignationService.replacePlan(
      clubId,
      sectionId,
      dto,
      user.sub,
    );
  }

  @Delete(':clubId/sections/:sectionId/director-designation')
  @RequirePermissions('club_roles:assign')
  @AuthorizationResource({ type: 'club', clubIdParam: 'clubId' })
  @ApiOperation({
    summary: 'Cancelar una programación de director no activada',
    description:
      'Query successionId y version. No muta al director operativo. Tras cancelar se puede volver a programar.',
  })
  @ApiParam({ name: 'clubId', type: Number })
  @ApiParam({ name: 'sectionId', type: Number })
  @ApiQuery({ name: 'successionId', required: true, type: String })
  @ApiQuery({ name: 'version', required: true, type: Number })
  @ApiResponse({ status: 200, description: 'Programación cancelada' })
  @ApiResponse({ status: 404, description: 'No hay programación scheduled' })
  @ApiResponse({ status: 409, description: 'Versión obsoleta' })
  async cancelDirectorDesignation(
    @Param('clubId', ParseIntPipe) clubId: number,
    @Param('sectionId', ParseIntPipe) sectionId: number,
    @Query('successionId', ParseUuidParamPipe) successionId: string,
    @Query('version', ParseIntPipe) version: number,
    @CurrentUser() user: { sub: string },
  ) {
    return this.directorDesignationService.cancelPlan(
      clubId,
      sectionId,
      successionId,
      version,
      user.sub,
    );
  }
}

// ========================================
// ROLE ASSIGNMENTS CONTROLLER (Separate)
// ========================================

@ApiTags('club-roles')
@Controller('club-roles')
@UseGuards(JwtAuthGuard, PermissionsGuard)
@ApiBearerAuth()
export class ClubRolesController {
  constructor(private readonly clubsService: ClubsService) {}

  @Patch(':assignmentId')
  @RequirePermissions('club_roles:assign')
  @AuthorizationResource({ type: 'club_assignment', idParam: 'assignmentId' })
  @ApiOperation({ summary: 'Actualizar asignación de rol' })
  @ApiParam({ name: 'assignmentId', type: String })
  @ApiResponse({ status: 200, description: 'Asignación actualizada' })
  @ApiResponse({
    status: 400,
    description: 'Rango de fechas de rol inválido o `status` fuera del enum',
  })
  @ApiResponse({
    status: 409,
    description:
      'MR_CONSENT_NOT_VERIFIED: activar la asignación de un menor sin consentimiento del tutor verificado',
  })
  async updateAssignment(
    @Param('assignmentId', ParseUuidParamPipe) assignmentId: string,
    @CurrentUser() user: { sub: string },
    @Body() dto: UpdateRoleAssignmentDto,
  ) {
    return this.clubsService.updateRoleAssignment(assignmentId, dto, user.sub);
  }

  @Delete(':assignmentId')
  @RequirePermissions('club_roles:revoke')
  @AuthorizationResource({ type: 'club_assignment', idParam: 'assignmentId' })
  @ApiOperation({ summary: 'Remover rol de miembro' })
  @ApiParam({ name: 'assignmentId', type: String })
  @ApiResponse({ status: 200, description: 'Rol removido' })
  async removeAssignment(
    @Param('assignmentId', ParseUuidParamPipe) assignmentId: string,
    @CurrentUser() user: { sub: string },
  ) {
    return this.clubsService.removeRoleAssignment(assignmentId, user.sub);
  }
}
