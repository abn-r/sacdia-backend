import {
  Controller,
  Get,
  Post,
  Delete,
  Body,
  Param,
  Query,
  Req,
  ParseIntPipe,
  UseGuards,
} from '@nestjs/common';
import { ParseUuidParamPipe } from '../common/pipes/parse-uuid-param.pipe';
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiBearerAuth,
  ApiQuery,
  ApiParam,
} from '@nestjs/swagger';
import { CertificationsService } from './certifications.service';
import { EnrollCertificationDto } from './dto/enroll-certification.dto';
import {
  ListCertificationEnrollmentsDto,
  RequirementStatsQueryDto,
} from './dto/list-certification-enrollments.dto';
import { WithdrawCertificationDto } from './dto/withdraw-certification.dto';
import { CertificationEnrollmentsService } from './enrollments/certification-enrollments.service';
import type { ResolvedAuthorizationProfile } from '../common/services/authorization-context.service';
import { AppForbiddenException } from '../common/errors/app.exception';
import { ErrorCode } from '../common/errors/error-codes';
import { PaginationDto } from '../common/dto/pagination.dto';
import {
  AuthorizationResource,
  Public,
  RequirePermissions,
} from '../common/decorators';
import {
  JwtAuthGuard,
  OptionalJwtAuthGuard,
  PermissionsGuard,
} from '../common/guards';

type UserPayload = { sub?: string; user_id?: string; userId?: string };
type RequestWithProfile = {
  user?: UserPayload;
  authorizationProfile?: ResolvedAuthorizationProfile;
};

// ========================================
// CATÁLOGO DE CERTIFICACIONES (Público)
// ========================================

@ApiTags('certifications')
@Controller('certifications')
// @Public exime del guard JWT global; OptionalJwtAuthGuard puebla req.user
// cuando llega token. Las rutas con @UseGuards(JwtAuthGuard) locales siguen
// exigiendo auth (el guard local ignora @Public).
@Public()
@UseGuards(OptionalJwtAuthGuard)
export class CertificationsController {
  constructor(private readonly certificationsService: CertificationsService) {}

  @Get('certifications')
  @ApiOperation({
    summary: 'Listar todas las certificaciones disponibles',
    description:
      'Obtiene lista paginada de certificaciones activas con count de módulos',
  })
  @ApiQuery({
    name: 'page',
    required: false,
    description: 'Número de página (default: 1)',
    example: 1,
  })
  @ApiQuery({
    name: 'limit',
    required: false,
    description: 'Resultados por página (default: 50, max: 100)',
    example: 50,
  })
  @ApiResponse({ status: 200, description: 'Lista de certificaciones' })
  async findAll(@Query() paginationDto: PaginationDto) {
    const result = await this.certificationsService.findAll(paginationDto);
    return {
      status: 'success',
      data: result.data,
      meta: result.meta,
    };
  }

  @Get('certifications/:id')
  @ApiOperation({
    summary: 'Obtener detalles de una certificación',
    description:
      'Obtiene información completa de una certificación incluyendo módulos y secciones',
  })
  @ApiParam({
    name: 'id',
    description: 'ID de la certificación',
    example: 1,
  })
  @ApiResponse({
    status: 200,
    description: 'Detalles de la certificación con módulos y secciones',
  })
  @ApiResponse({ status: 404, description: 'Certificación no encontrada' })
  async findOne(@Param('id', ParseIntPipe) id: number) {
    const data = await this.certificationsService.findOne(id);
    return {
      status: 'success',
      data,
    };
  }
}

// ========================================
// CERTIFICACIONES DE USUARIO (Autenticado)
// ========================================

@ApiTags('certifications')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('certifications')
export class UserCertificationsController {
  constructor(
    private readonly certificationsService: CertificationsService,
    private readonly enrollmentsService: CertificationEnrollmentsService,
  ) {}

  @Get('certifications/:id/enrollments')
  @RequirePermissions('user_certifications:read')
  @AuthorizationResource({
    type: 'global',
    bind: [
      {
        kind: 'local_field',
        source: 'query',
        field: 'local_field_id',
        optional: true,
      },
    ],
  })
  @ApiOperation({
    summary: 'Seguimiento de inscritos de una certificación (panel)',
    description:
      'Una fila por persona (inscripción activa, o la última terminada) dentro del territorio del actor, con resumen de requisitos, situación, fechas y conteos. Orden: situación, luego lo que más espera.',
  })
  @ApiParam({ name: 'id', description: 'ID de la certificación', example: 1 })
  @ApiResponse({
    status: 200,
    description: '{ items, total, page, limit, counts, scope }',
  })
  @ApiResponse({
    status: 403,
    description: 'local_field_id fuera del alcance del actor',
  })
  @ApiResponse({ status: 404, description: 'Certificación no encontrada' })
  async listEnrollments(
    @Req() request: RequestWithProfile,
    @Param('id', ParseIntPipe) id: number,
    @Query() query: ListCertificationEnrollmentsDto,
  ) {
    const data = await this.enrollmentsService.list(
      id,
      query,
      this.requireProfile(request),
    );
    return { status: 'success', data };
  }

  @Get('certifications/:id/enrollments/requirement-stats')
  @RequirePermissions('user_certifications:read')
  @AuthorizationResource({
    type: 'global',
    bind: [
      {
        kind: 'local_field',
        source: 'query',
        field: 'local_field_id',
        optional: true,
      },
    ],
  })
  @ApiOperation({
    summary: 'Estadísticas por requisito de la versión publicada',
    description:
      'Por requisito de la versión publicada: cuántas inscripciones activas no cerradas del alcance están aprobadas, enviadas, con cambios, en borrador o sin empezar.',
  })
  @ApiParam({ name: 'id', description: 'ID de la certificación', example: 1 })
  @ApiResponse({
    status: 200,
    description: '{ version_id, enrollments, sections }',
  })
  @ApiResponse({
    status: 403,
    description: 'local_field_id fuera del alcance del actor',
  })
  @ApiResponse({ status: 404, description: 'Certificación no encontrada' })
  async getRequirementStats(
    @Req() request: RequestWithProfile,
    @Param('id', ParseIntPipe) id: number,
    @Query() query: RequirementStatsQueryDto,
  ) {
    const data = await this.enrollmentsService.requirementStats(
      id,
      query,
      this.requireProfile(request),
    );
    return { status: 'success', data };
  }

  @Post('users/:userId/certifications/enroll')
  @RequirePermissions('user_certifications:manage')
  @AuthorizationResource({ type: 'user', ownerParam: 'userId' })
  @ApiOperation({
    summary: 'Inscribirse en una certificación',
    description:
      'Inscribe al usuario en la versión publicada vigente. Valida automáticamente la elegibilidad configurable (reglas de la versión).',
  })
  @ApiParam({
    name: 'userId',
    description: 'UUID del usuario',
    example: 'uuid-123',
  })
  @ApiResponse({ status: 201, description: 'Inscripción creada exitosamente' })
  @ApiResponse({
    status: 403,
    description: 'Usuario no cumple las reglas de elegibilidad configuradas',
  })
  @ApiResponse({ status: 404, description: 'Certificación no encontrada' })
  @ApiResponse({
    status: 409,
    description: 'Usuario ya inscrito en esta certificación',
  })
  async enrollUser(
    @Param('userId', ParseUuidParamPipe) userId: string,
    @Body() dto: EnrollCertificationDto,
  ) {
    const data = await this.certificationsService.enrollUser(userId, dto);
    return {
      status: 'success',
      data,
    };
  }

  @Get('users/:userId/certifications')
  @RequirePermissions('user_certifications:read')
  @AuthorizationResource({ type: 'user', ownerParam: 'userId' })
  @ApiOperation({
    summary: 'Listar certificaciones del usuario',
    description:
      'Obtiene todas las certificaciones en las que está inscrito el usuario con progreso',
  })
  @ApiParam({
    name: 'userId',
    description: 'UUID del usuario',
    example: 'uuid-123',
  })
  @ApiResponse({
    status: 200,
    description: 'Lista de certificaciones del usuario con progreso',
  })
  async getUserCertifications(
    @Param('userId', ParseUuidParamPipe) userId: string,
  ) {
    const data = await this.certificationsService.getUserCertifications(userId);
    return {
      status: 'success',
      data,
    };
  }

  @Get('users/:userId/certifications/:certificationId/eligibility')
  @RequirePermissions('user_certifications:read')
  @AuthorizationResource({ type: 'user', ownerParam: 'userId' })
  @ApiOperation({
    summary: 'Consultar elegibilidad configurable de un usuario',
    description:
      'Evalúa las reglas de elegibilidad de la versión publicada vigente contra el usuario indicado (JSON explicable por regla).',
  })
  @ApiParam({
    name: 'userId',
    description: 'UUID del usuario',
    example: 'uuid-123',
  })
  @ApiParam({
    name: 'certificationId',
    description: 'ID de la certificación',
    example: 1,
  })
  @ApiResponse({
    status: 200,
    description: 'Resultado de elegibilidad explicable por regla',
  })
  @ApiResponse({ status: 404, description: 'Certificación no encontrada' })
  async getEligibility(
    @Param('userId', ParseUuidParamPipe) userId: string,
    @Param('certificationId', ParseIntPipe) certificationId: number,
  ) {
    const data = await this.certificationsService.getEligibility(
      userId,
      certificationId,
    );
    return {
      status: 'success',
      data,
    };
  }

  @Get('users/:userId/certifications/:certificationId/progress')
  @RequirePermissions('user_certifications:read')
  @AuthorizationResource({ type: 'user', ownerParam: 'userId' })
  @ApiOperation({
    summary: 'Ver progreso detallado de una certificación',
    description:
      'Obtiene el progreso detallado por módulos y secciones de una certificación específica',
  })
  @ApiParam({
    name: 'userId',
    description: 'UUID del usuario',
    example: 'uuid-123',
  })
  @ApiParam({
    name: 'certificationId',
    description: 'ID de la certificación',
    example: 1,
  })
  @ApiResponse({
    status: 200,
    description: 'Progreso detallado de la certificación',
  })
  @ApiResponse({
    status: 404,
    description: 'Inscripción en certificación no encontrada',
  })
  async getCertificationProgress(
    @Param('userId', ParseUuidParamPipe) userId: string,
    @Param('certificationId', ParseIntPipe) certificationId: number,
  ) {
    const data = await this.certificationsService.getCertificationProgress(
      userId,
      certificationId,
    );
    return {
      status: 'success',
      data,
    };
  }

  @Delete('users/:userId/certifications/:certificationId')
  @RequirePermissions('user_certifications:manage')
  @AuthorizationResource({ type: 'user', ownerParam: 'userId' })
  @ApiOperation({
    summary: 'Abandonar una certificación',
    description:
      'Desactiva la inscripción del usuario en una certificación (soft delete)',
  })
  @ApiParam({
    name: 'userId',
    description: 'UUID del usuario',
    example: 'uuid-123',
  })
  @ApiParam({
    name: 'certificationId',
    description: 'ID de la certificación',
    example: 1,
  })
  @ApiResponse({
    status: 200,
    description: 'Inscripción eliminada exitosamente',
  })
  @ApiResponse({
    status: 404,
    description: 'Inscripción en certificación no encontrada',
  })
  async deleteCertification(
    @Param('userId', ParseUuidParamPipe) userId: string,
    @Param('certificationId', ParseIntPipe) certificationId: number,
  ) {
    const data = await this.certificationsService.deleteCertification(
      userId,
      certificationId,
    );
    return {
      status: 'success',
      ...data,
    };
  }

  @Post('users/:userId/certifications/:certificationId/withdraw')
  @RequirePermissions('user_certifications:manage')
  @AuthorizationResource({ type: 'user', ownerParam: 'userId' })
  @ApiOperation({
    summary: 'Retirar a una persona de una certificación (panel)',
    description:
      'Retira la inscripción activa con un motivo. Solo desde ENROLLED, IN_PROGRESS, READY_FOR_CLOSEOUT o CHANGES_REQUESTED. El evento WITHDRAWN guarda al actor y el motivo.',
  })
  @ApiParam({ name: 'userId', description: 'UUID del usuario' })
  @ApiParam({ name: 'certificationId', description: 'ID de la certificación' })
  @ApiResponse({ status: 201, description: 'Inscripción retirada' })
  @ApiResponse({
    status: 404,
    description: 'Inscripción en certificación no encontrada',
  })
  @ApiResponse({
    status: 409,
    description:
      'CERT_ENROLLMENT_NOT_ABANDONABLE: el estado no permite retirar',
  })
  async withdrawCertification(
    @Req() request: RequestWithProfile,
    @Param('userId', ParseUuidParamPipe) userId: string,
    @Param('certificationId', ParseIntPipe) certificationId: number,
    @Body() dto: WithdrawCertificationDto,
  ) {
    const actorId =
      request.user?.sub ?? request.user?.user_id ?? request.user?.userId;
    if (!actorId) {
      throw new AppForbiddenException(ErrorCode.GUARD_USER_NOT_AUTHENTICATED);
    }
    const data = await this.certificationsService.withdrawEnrollment(
      userId,
      certificationId,
      actorId,
      dto.reason,
    );
    return { status: 'success', ...data };
  }

  private requireProfile(
    request: RequestWithProfile,
  ): ResolvedAuthorizationProfile {
    if (!request.authorizationProfile) {
      throw new AppForbiddenException(ErrorCode.GUARD_USER_NOT_AUTHENTICATED);
    }
    return request.authorizationProfile;
  }
}
