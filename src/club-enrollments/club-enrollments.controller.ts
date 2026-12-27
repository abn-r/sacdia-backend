import {
  Controller,
  Get,
  Post,
  Patch,
  Param,
  Query,
  Body,
  ParseIntPipe,
  UseGuards,
} from '@nestjs/common';
import { ParseUuidParamPipe } from '../common/pipes/parse-uuid-param.pipe';
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiBearerAuth,
  ApiParam,
  ApiQuery,
} from '@nestjs/swagger';
import { ClubEnrollmentsService } from './club-enrollments.service';
import { CreateClubEnrollmentDto, UpdateClubEnrollmentDto } from './dto';
import {
  RequirePermissions,
  AuthorizationResource,
  CurrentUser,
} from '../common/decorators';
import { JwtAuthGuard, PermissionsGuard } from '../common/guards';
import { ActingScope } from '../auth/acting-for/acting-scope.decorator';

@ApiTags('club-enrollments')
@Controller('clubs/:clubId/sections/:sectionId/enrollments')
@UseGuards(JwtAuthGuard, PermissionsGuard)
@ApiBearerAuth()
export class ClubEnrollmentsController {
  constructor(
    private readonly clubEnrollmentsService: ClubEnrollmentsService,
  ) {}

  @Post()
  @RequirePermissions('club_instances:create')
  @AuthorizationResource({
    type: 'club_section',
    clubIdParam: 'clubId',
    idParam: 'sectionId',
  })
  @ApiOperation({
    summary: 'Crear inscripción anual',
    description:
      'Crea la inscripción del club para el año eclesiástico vigente. Solo puede existir una inscripción activa por sección y año.',
  })
  @ApiParam({ name: 'clubId', type: Number })
  @ApiParam({ name: 'sectionId', type: Number })
  @ApiResponse({ status: 201, description: 'Inscripción creada' })
  @ApiResponse({ status: 401, description: 'Missing or invalid JWT' })
  @ApiResponse({
    status: 403,
    description:
      'Forbidden — requires club_instances:create permission for this club',
  })
  @ApiResponse({
    status: 409,
    description: 'Ya existe una inscripción para esta sección y año',
  })
  async create(
    @Param('clubId', ParseIntPipe) clubId: number,
    @Param('sectionId', ParseIntPipe) sectionId: number,
    @Body() dto: CreateClubEnrollmentDto,
    @CurrentUser() user: { user_id?: string; sub?: string },
  ) {
    const actorId = user.user_id ?? user.sub ?? '';
    return this.clubEnrollmentsService.create(clubId, sectionId, dto, actorId);
  }

  @Get()
  @RequirePermissions('club_instances:read')
  @AuthorizationResource({
    type: 'club_section',
    clubIdParam: 'clubId',
    idParam: 'sectionId',
  })
  @ApiOperation({
    summary: 'Listar inscripciones de la sección',
    description:
      'Lista todas las inscripciones de una sección con filtro opcional por año eclesiástico',
  })
  @ApiParam({ name: 'clubId', type: Number })
  @ApiParam({ name: 'sectionId', type: Number })
  @ApiQuery({
    name: 'year',
    required: false,
    type: Number,
    description: 'Filtrar por ID de año eclesiástico',
  })
  @ApiResponse({ status: 200, description: 'Lista de inscripciones' })
  @ApiResponse({ status: 401, description: 'Missing or invalid JWT' })
  @ApiResponse({
    status: 403,
    description:
      'Forbidden — requires club_instances:read permission for this club',
  })
  async findAll(
    @Param('sectionId', ParseIntPipe) sectionId: number,
    @Query('year', new ParseIntPipe({ optional: true })) year?: number,
  ) {
    return this.clubEnrollmentsService.findBySectionId(sectionId, { year });
  }

  @Get('current')
  // The member app home reads the own section's current enrollment. A teen holds
  // the same club_instances:read an adult member does; the list above stays
  // unscoped (nothing in the app uses it).
  @ActingScope('member:read')
  // reports:read too: the treasurer opens monthly reports, which need the
  // current enrollment. Same section reach, read only.
  @RequirePermissions({
    permissions: ['club_instances:read', 'reports:read'],
    mode: 'any',
  })
  @AuthorizationResource({
    type: 'club_section',
    clubIdParam: 'clubId',
    idParam: 'sectionId',
  })
  @ApiOperation({
    summary: 'Obtener inscripción vigente',
    description:
      'Retorna la inscripción activa de la sección para el año eclesiástico actual, o null si no existe',
  })
  @ApiParam({ name: 'clubId', type: Number })
  @ApiParam({ name: 'sectionId', type: Number })
  @ApiResponse({
    status: 200,
    description:
      'Inscripción vigente, o null si la sección no tiene inscripción en el año actual',
  })
  @ApiResponse({ status: 401, description: 'Missing or invalid JWT' })
  @ApiResponse({
    status: 403,
    description:
      'Forbidden — requires club_instances:read permission for this club',
  })
  async findCurrent(@Param('sectionId', ParseIntPipe) sectionId: number) {
    const data =
      await this.clubEnrollmentsService.findCurrentBySectionId(sectionId);
    return { status: 'success', data };
  }

  @Patch(':enrollmentId')
  @RequirePermissions('club_instances:update')
  @AuthorizationResource({
    type: 'club_section',
    clubIdParam: 'clubId',
    idParam: 'sectionId',
  })
  @ApiOperation({
    summary: 'Actualizar inscripción',
    description: 'Actualiza dirección y/o días de reunión de la inscripción',
  })
  @ApiParam({ name: 'clubId', type: Number })
  @ApiParam({ name: 'sectionId', type: Number })
  @ApiParam({ name: 'enrollmentId', type: String })
  @ApiResponse({ status: 200, description: 'Inscripción actualizada' })
  @ApiResponse({ status: 401, description: 'Missing or invalid JWT' })
  @ApiResponse({
    status: 403,
    description:
      'Forbidden — requires club_instances:update permission for this club',
  })
  @ApiResponse({
    status: 404,
    description:
      'Inscripción no encontrada, o la sección no pertenece al club / la inscripción no pertenece a la sección',
  })
  async update(
    @Param('sectionId', ParseIntPipe) sectionId: number,
    @Param('enrollmentId', ParseUuidParamPipe) enrollmentId: string,
    @Body() dto: UpdateClubEnrollmentDto,
  ) {
    return this.clubEnrollmentsService.update(enrollmentId, dto, sectionId);
  }
}
