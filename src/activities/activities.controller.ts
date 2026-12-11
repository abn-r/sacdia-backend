import {
  Controller,
  Get,
  Post,
  Put,
  Patch,
  Delete,
  Param,
  Query,
  Body,
  ParseIntPipe,
  UseGuards,
  UseInterceptors,
  UploadedFile,
  Request,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { DEFAULT_UPLOAD_OPTIONS } from '../common/constants/upload-limits.constants';
import 'multer';
import {
  FileValidationPipe,
  ALLOWED_MIME_TYPES,
} from '../common/pipes/file-validation.pipe';
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiBearerAuth,
  ApiParam,
  ApiQuery,
  ApiConsumes,
  ApiBody,
} from '@nestjs/swagger';
import { ActivitiesService } from './activities.service';
import {
  ACTIVITY_INCLUDE_SECTION_ATTENDANCE,
  parseActivityInclude,
  parseActivityListQuery,
} from './activity-list-query';
import {
  CreateActivityDto,
  UpdateActivityDto,
  RecordAttendanceDto,
  SetActivityRsvpDto,
  CreateActivitySeriesDto,
  ExtendActivitySeriesDto,
} from './dto';
import {
  JwtAuthGuard,
  ClubRolesGuard,
  PermissionsGuard,
} from '../common/guards';
import {
  AuthorizationResource,
  ClubRoles,
  RequirePermissions,
} from '../common/decorators';
import { PaginationDto } from '../common/dto/pagination.dto';
import { ActingScope } from '../auth/acting-for/acting-scope.decorator';
import { ClubRole } from '../common/authorization/roles';
import { AppForbiddenException } from '../common/errors/app.exception';
import { ErrorCode } from '../common/errors/error-codes';
import {
  coordinatorSectionFilter,
  type CoordinatorSectionRequest,
} from '../clubs/coordinator-section-filter';

/**
 * Whether the request reads as a club member: false when it got in only as a
 * coordinator (`coordinatorSectionGrant`) or as the district pastor
 * (`pastorDistrictGrant`). Their own active section, if any, is not what let
 * them in, so the member audience filter must not apply to them.
 */
function readsAsClubMember(
  req:
    (CoordinatorSectionRequest & { pastorDistrictGrant?: boolean }) | undefined,
): boolean {
  return (
    req?.coordinatorSectionGrant !== true && req?.pastorDistrictGrant !== true
  );
}

@ApiTags('activities')
@Controller()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@ApiBearerAuth()
export class ActivitiesController {
  constructor(private readonly activitiesService: ActivitiesService) {}

  // ========================================
  // ACTIVIDADES POR CLUB
  // ========================================

  @ActingScope('agenda:read')
  @Get('clubs/:clubId/activities')
  @RequirePermissions('activities:read')
  @AuthorizationResource({
    type: 'club',
    clubIdParam: 'clubId',
    coordinatorSections: true,
    pastorDistrict: true,
  })
  @ApiOperation({
    summary: 'Listar actividades del club',
    description:
      'Obtiene todas las actividades de las instancias del club. Un coordinador (solo lectura) recibe solo las actividades en las que participa alguna sección que cubre su alcance, y section_attendance solo lista esas secciones; un sectionId que no cubre responde 403. Un pastor (solo lectura) ve todo el club si es de un distrito que atiende.',
  })
  @ApiParam({ name: 'clubId', type: Number })
  @ApiQuery({ name: 'clubTypeId', required: false, type: Number })
  @ApiQuery({ name: 'active', required: false, type: Boolean })
  @ApiQuery({ name: 'activityTypeId', required: false, type: Number })
  @ApiQuery({ name: 'seriesId', required: false, type: Number })
  @ApiQuery({
    name: 'from',
    required: false,
    type: String,
    description:
      'Primera activity_date incluida (YYYY-MM-DD). Con from o to el orden es activity_date, activity_time, activity_id ascendente.',
  })
  @ApiQuery({
    name: 'to',
    required: false,
    type: String,
    description: 'Última activity_date incluida (YYYY-MM-DD)',
  })
  @ApiQuery({
    name: 'sectionId',
    required: false,
    type: Number,
    description:
      'Solo actividades en las que participa la sección (dueña o instancia activa)',
  })
  @ApiQuery({
    name: 'include',
    required: false,
    enum: [ACTIVITY_INCLUDE_SECTION_ATTENDANCE],
    description:
      'section_attendance (requiere from y to): por actividad, [{club_section_id, present, expected}] de cada sección participante. present usa los miembros de [from, to]; expected, los miembros de la sección en activity_date que alcanza la audiencia (mismo cálculo que el detalle). Además añade section_members al nivel de data/meta: [{club_section_id, members}] por sección ACTIVA visible para el actor (todas; las cubiertas para un coordinador; la propia para un actor de sección), personas distintas con asignación vigente HOY (0 si no hay). No se envía a dispositivos vinculados.',
  })
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiResponse({
    status: 200,
    description:
      'Lista paginada de actividades. Cada actividad trae series: {activity_series_id, kind, interval_days, weekdays, until_date (YYYY-MM-DD)} o null si no es de una serie.',
  })
  @ApiResponse({
    status: 400,
    description: 'Fecha mal formada, from > to o include inválido',
  })
  async findByClub(
    @Param('clubId', ParseIntPipe) clubId: number,
    @Query('clubTypeId', new ParseIntPipe({ optional: true }))
    clubTypeId?: number,
    @Query('active') active?: string,
    @Query('activityTypeId', new ParseIntPipe({ optional: true }))
    activityTypeId?: number,
    @Query('seriesId', new ParseIntPipe({ optional: true }))
    seriesId?: number,
    @Query('page', new ParseIntPipe({ optional: true })) page?: number,
    @Query('limit', new ParseIntPipe({ optional: true })) limit?: number,
    @Request() req?: any,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('sectionId', new ParseIntPipe({ optional: true }))
    sectionId?: number,
    @Query('include') include?: string,
  ) {
    const listQuery = parseActivityListQuery({ from, to, include });
    const pagination = new PaginationDto();
    if (page) pagination.page = page;
    if (limit) pagination.limit = Math.min(limit, 100);

    // Coordinator read: only the covered sections. A sectionId they do not
    // cover is refused like ClubPolicy refuses an uncovered section param.
    const coveredSectionIds = coordinatorSectionFilter(req);
    if (
      coveredSectionIds &&
      sectionId !== undefined &&
      !coveredSectionIds.includes(sectionId)
    ) {
      throw new AppForbiddenException(ErrorCode.GUARD_CLUB_SCOPE_REQUIRED);
    }

    // PermissionsGuard sets req.authorization after resolving the user profile.
    // For regular club members, effective.scope.club holds their active section.
    // For admins / club-managers (canManageClub bypass), scope.club may be null —
    // in that case we pass null so the service falls back to the broad club filter.
    // Coordinators and pastors read without the member audience filter: their
    // active section (if any) is not what let them in.
    const userSectionId = readsAsClubMember(req)
      ? ((req?.authorization?.effective?.scope?.club?.section
          ?.club_section_id as number | undefined) ?? null)
      : null;

    return this.activitiesService.findByClub(
      clubId,
      {
        clubTypeId,
        active:
          active === 'true' ? true : active === 'false' ? false : undefined,
        activityTypeId,
        seriesId,
        from: listQuery.from,
        to: listQuery.to,
        sectionId,
      },
      pagination,
      userSectionId,
      userSectionId == null ? null : req?.user?.sub,
      {
        // A child's paired phone sees the agenda without who else is going.
        withoutMemberLists: req?.user?.kind === 'linked_device',
        sectionAttendance: listQuery.sectionAttendance,
        coveredSectionIds,
      },
    );
  }

  @Post('clubs/:clubId/activities')
  @UseGuards(ClubRolesGuard)
  @ClubRoles(
    ClubRole.DIRECTOR,
    ClubRole.DEPUTY_DIRECTOR,
    ClubRole.SECRETARY,
    ClubRole.SECRETARY_TREASURER,
    ClubRole.COUNSELOR,
  )
  @RequirePermissions('activities:create')
  @AuthorizationResource({ type: 'club', clubIdParam: 'clubId' })
  @ApiOperation({
    summary: 'Crear actividad',
    description:
      'Crea una nueva actividad para el club (requiere rol de liderazgo). Soporta múltiples instancias del mismo club mediante instances[]',
  })
  @ApiParam({ name: 'clubId', type: Number })
  @ApiResponse({ status: 201, description: 'Actividad creada' })
  @ApiResponse({
    status: 400,
    description: 'Payload inválido para el tipo/instancia de club',
  })
  @ApiResponse({ status: 403, description: 'Permisos insuficientes' })
  async create(
    @Param('clubId', ParseIntPipe) clubId: number,
    @Body() dto: CreateActivityDto,
    @Request() req: any,
  ) {
    return this.activitiesService.create(clubId, dto, req.user.sub);
  }

  @Post('clubs/:clubId/activity-series/preview')
  @UseGuards(ClubRolesGuard)
  @ClubRoles(
    ClubRole.DIRECTOR,
    ClubRole.DEPUTY_DIRECTOR,
    ClubRole.SECRETARY,
    ClubRole.SECRETARY_TREASURER,
    ClubRole.COUNSELOR,
  )
  @RequirePermissions('activities:create')
  @AuthorizationResource({ type: 'club', clubIdParam: 'clubId' })
  @ApiOperation({
    summary: 'Vista previa de serie de actividades',
    description:
      'Calcula las fechas que se crearían sin persistir. Mismos permisos que crear actividad.',
  })
  @ApiParam({ name: 'clubId', type: Number })
  @ApiResponse({ status: 201, description: 'Fechas calculadas' })
  async previewSeries(
    @Param('clubId', ParseIntPipe) clubId: number,
    @Body() dto: CreateActivitySeriesDto,
  ) {
    return this.activitiesService.previewActivitySeries(clubId, dto);
  }

  @Post('clubs/:clubId/activity-series')
  @UseGuards(ClubRolesGuard)
  @ClubRoles(
    ClubRole.DIRECTOR,
    ClubRole.DEPUTY_DIRECTOR,
    ClubRole.SECRETARY,
    ClubRole.SECRETARY_TREASURER,
    ClubRole.COUNSELOR,
  )
  @RequirePermissions('activities:create')
  @AuthorizationResource({ type: 'club', clubIdParam: 'clubId' })
  @ApiOperation({
    summary: 'Crear serie de actividades',
    description: 'Crea la cabecera y materializa N actividades independientes.',
  })
  @ApiParam({ name: 'clubId', type: Number })
  @ApiResponse({ status: 201, description: 'Serie creada' })
  async createSeries(
    @Param('clubId', ParseIntPipe) clubId: number,
    @Body() dto: CreateActivitySeriesDto,
    @Request() req: any,
  ) {
    return this.activitiesService.createActivitySeries(
      clubId,
      dto,
      req.user.sub,
    );
  }

  @ActingScope('agenda:read')
  @Get('activity-series/:seriesId')
  @RequirePermissions('activities:read')
  @AuthorizationResource({
    type: 'activity_series',
    idParam: 'seriesId',
    coordinatorSections: true,
    pastorDistrict: true,
  })
  @ApiOperation({
    summary: 'Obtener serie de actividades',
    description:
      'Cabecera, secciones, conteos y sessions: [{activity_id, activity_date, activity_time, active}] de todas las sesiones (canceladas incluidas) por fecha.',
  })
  @ApiParam({ name: 'seriesId', type: Number })
  @ApiResponse({ status: 200, description: 'Serie encontrada' })
  @ApiResponse({ status: 404, description: 'Serie no encontrada' })
  async findSeries(@Param('seriesId', ParseIntPipe) seriesId: number) {
    return this.activitiesService.findActivitySeries(seriesId);
  }

  @Post('activity-series/:seriesId/cancel-future')
  @RequirePermissions('activities:delete')
  @AuthorizationResource({ type: 'activity_series', idParam: 'seriesId' })
  @ApiOperation({
    summary: 'Cancelar sesiones futuras de una serie',
    description:
      'Desactiva (soft delete) las actividades de la serie con fecha de hoy en adelante.',
  })
  @ApiParam({ name: 'seriesId', type: Number })
  async cancelFutureSeries(
    @Param('seriesId', ParseIntPipe) seriesId: number,
    @Request() req: any,
  ) {
    return this.activitiesService.cancelFutureActivitySeries(
      seriesId,
      req.user.sub,
    );
  }

  @Post('activity-series/:seriesId/extend')
  @RequirePermissions('activities:create')
  @AuthorizationResource({ type: 'activity_series', idParam: 'seriesId' })
  @ApiOperation({
    summary: 'Agregar más sesiones a una serie',
    description:
      'Alarga until y crea solo fechas que la serie aún no tiene. No resucita canceladas.',
  })
  @ApiParam({ name: 'seriesId', type: Number })
  async extendSeries(
    @Param('seriesId', ParseIntPipe) seriesId: number,
    @Body() dto: ExtendActivitySeriesDto,
    @Request() req: any,
  ) {
    return this.activitiesService.extendActivitySeries(
      seriesId,
      dto,
      req.user.sub,
    );
  }

  // ========================================
  // ACTIVIDAD INDIVIDUAL
  // ========================================

  @ActingScope('agenda:read')
  @Get('activities/:activityId')
  @RequirePermissions('activities:read')
  @AuthorizationResource({
    type: 'activity',
    idParam: 'activityId',
    coordinatorSections: true,
    pastorDistrict: true,
  })
  @ApiOperation({
    summary: 'Obtener actividad por ID',
    description:
      'Un coordinador la lee (solo lectura) si su alcance cubre alguna sección participante (dueña o instancia activa); section_attendance solo lista las secciones que cubre. Un pastor la lee si el club es de un distrito que atiende.',
  })
  @ApiParam({ name: 'activityId', type: Number })
  @ApiQuery({
    name: 'include',
    required: false,
    enum: [ACTIVITY_INCLUDE_SECTION_ATTENDANCE],
    description:
      'section_attendance: [{club_section_id, present, expected}] por sección participante. present usa los miembros del trimestre calendario de activity_date; expected, los miembros de la sección en activity_date que alcanza la audiencia. No se envía a dispositivos vinculados.',
  })
  @ApiResponse({
    status: 200,
    description:
      'Actividad encontrada. Trae series: {activity_series_id, kind, interval_days, weekdays, until_date (YYYY-MM-DD)} o null si no es de una serie.',
  })
  @ApiResponse({ status: 400, description: 'include inválido' })
  @ApiResponse({ status: 404, description: 'Actividad no encontrada' })
  async findOne(
    @Param('activityId', ParseIntPipe) activityId: number,
    @Request() req: any,
    @Query('include') include?: string,
  ) {
    const { sectionAttendance } = parseActivityInclude(include);
    const userSectionId = readsAsClubMember(req)
      ? ((req?.authorization?.effective?.scope?.club?.section
          ?.club_section_id as number | undefined) ?? null)
      : null;
    return this.activitiesService.findOne(
      activityId,
      userSectionId == null || !req?.user?.sub
        ? null
        : { userId: req.user.sub, sectionId: userSectionId },
      {
        withoutMemberLists: req?.user?.kind === 'linked_device',
        sectionAttendance,
        coveredSectionIds: coordinatorSectionFilter(req),
      },
    );
  }

  @Patch('activities/:activityId')
  @RequirePermissions('activities:update')
  @AuthorizationResource({ type: 'activity', idParam: 'activityId' })
  @ApiOperation({ summary: 'Actualizar actividad' })
  @ApiParam({ name: 'activityId', type: Number })
  @ApiResponse({ status: 200, description: 'Actividad actualizada' })
  async update(
    @Param('activityId', ParseIntPipe) activityId: number,
    @Body() dto: UpdateActivityDto,
    @Request() req: any,
  ) {
    return this.activitiesService.update(activityId, dto, req.user.sub);
  }

  @Delete('activities/:activityId')
  @RequirePermissions('activities:delete')
  @AuthorizationResource({ type: 'activity', idParam: 'activityId' })
  @ApiOperation({ summary: 'Desactivar actividad' })
  @ApiParam({ name: 'activityId', type: Number })
  @ApiResponse({ status: 200, description: 'Actividad desactivada' })
  async remove(
    @Param('activityId', ParseIntPipe) activityId: number,
    @Request() req: any,
  ) {
    return this.activitiesService.remove(activityId, req.user.sub);
  }

  @Post('activities/:activityId/image')
  @RequirePermissions('activities:update')
  @AuthorizationResource({ type: 'activity', idParam: 'activityId' })
  @UseInterceptors(FileInterceptor('file', DEFAULT_UPLOAD_OPTIONS))
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'Subir imagen de actividad' })
  @ApiParam({ name: 'activityId', type: Number })
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        file: { type: 'string', format: 'binary' },
      },
    },
  })
  @ApiResponse({ status: 201, description: 'Imagen subida exitosamente' })
  @ApiResponse({ status: 400, description: 'Formato o tamaño inválido' })
  @ApiResponse({ status: 404, description: 'Actividad no encontrada' })
  async uploadImage(
    @Param('activityId', ParseIntPipe) activityId: number,
    @UploadedFile(
      new FileValidationPipe({
        allowedMimeTypes: ALLOWED_MIME_TYPES.IMAGES,
      }),
    )
    file: Express.Multer.File,
  ) {
    return this.activitiesService.uploadImage(activityId, file);
  }

  // ========================================
  // ASISTENCIA
  // ========================================

  @Post('activities/:activityId/attendance')
  @RequirePermissions('attendance:manage')
  @AuthorizationResource({
    type: 'activity',
    idParam: 'activityId',
    territoryAlsoRequires: ['activities:update'],
  })
  @ApiOperation({
    summary: 'Registrar asistencia',
    description:
      'Registra la lista de usuarios que asistieron a la actividad. Quien llega por territorio (no por una asignación activa de club en una sección participante) necesita además activities:update; si no, 403 ACTIVITY_TERRITORY_READ_ONLY.',
  })
  @ApiParam({ name: 'activityId', type: Number })
  @ApiResponse({ status: 201, description: 'Asistencia registrada' })
  async recordAttendance(
    @Param('activityId', ParseIntPipe) activityId: number,
    @Body() dto: RecordAttendanceDto,
  ) {
    return this.activitiesService.recordAttendance(activityId, dto);
  }

  @ActingScope('member:read')
  @Get('activities/:activityId/attendance')
  @RequirePermissions('attendance:read')
  @AuthorizationResource({
    type: 'activity',
    idParam: 'activityId',
    coordinatorSections: true,
    pastorDistrict: true,
  })
  @ApiOperation({
    summary: 'Obtener asistencia',
    description: 'Obtiene la lista de usuarios que asistieron a la actividad',
  })
  @ApiParam({ name: 'activityId', type: Number })
  @ApiResponse({ status: 200, description: 'Lista de asistentes' })
  async getAttendance(
    @Param('activityId', ParseIntPipe) activityId: number,
    @Request() req?: any,
  ) {
    // A coordinator only sees the attendees of the sections they cover.
    return this.activitiesService.getAttendance(
      activityId,
      coordinatorSectionFilter(req),
    );
  }

  @ActingScope('member:read')
  @Get('activities/:activityId/rsvp')
  @RequirePermissions('activities:read')
  @AuthorizationResource({
    type: 'activity',
    idParam: 'activityId',
    coordinatorSections: true,
    pastorDistrict: true,
  })
  @ApiOperation({
    summary: 'Intención de asistencia del usuario actual',
    description:
      'Solo actividades virtuales. status null si aún no respondió. eligible false si no es miembro de la sección.',
  })
  @ApiParam({ name: 'activityId', type: Number })
  async getMyRsvp(
    @Param('activityId', ParseIntPipe) activityId: number,
    @Request() req: { user: { sub: string } },
  ) {
    return this.activitiesService.getMyRsvp(activityId, req.user.sub);
  }

  @ActingScope('member:write')
  @Put('activities/:activityId/rsvp')
  @RequirePermissions('activities:read')
  @AuthorizationResource({ type: 'activity', idParam: 'activityId' })
  @ApiOperation({
    summary: 'Marcar si el usuario hará lo posible por asistir',
    description:
      'No confirma asistencia ni emite activity.attended. going o not_going, reversible.',
  })
  @ApiParam({ name: 'activityId', type: Number })
  async setRsvp(
    @Param('activityId', ParseIntPipe) activityId: number,
    @Body() dto: SetActivityRsvpDto,
    @Request() req: { user: { sub: string } },
  ) {
    return this.activitiesService.setRsvp(activityId, req.user.sub, dto.status);
  }

  @Get('activities/:activityId/attendance-roster')
  @RequirePermissions('attendance:manage')
  @AuthorizationResource({
    type: 'activity',
    idParam: 'activityId',
    territoryAlsoRequires: ['activities:update'],
  })
  @ApiOperation({
    summary: 'Miembros de la sección para confirmar asistencia',
    description:
      'Incluye a todos los miembros activos de las secciones de la actividad (presencial, virtual o híbrida), hayan marcado o no su intención. La intención (rsvp) solo existe en actividades virtuales. Por miembro: club_section_id (sección de la asignación que gana el desempate), club_section_ids (todas sus secciones participantes) y sections [{club_section_id, role_name, class_name}] (clase actual; null si no tiene).',
  })
  @ApiParam({ name: 'activityId', type: Number })
  async getAttendanceRoster(
    @Param('activityId', ParseIntPipe) activityId: number,
  ) {
    return this.activitiesService.getAttendanceRoster(activityId);
  }
}
