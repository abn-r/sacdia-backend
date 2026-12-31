import {
  Controller,
  Get,
  Post,
  Param,
  Body,
  Query,
  Req,
  ParseIntPipe,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiBearerAuth,
  ApiParam,
  ApiQuery,
} from '@nestjs/swagger';
import { MemberOfMonthService } from './member-of-month.service';
import { EvaluateMemberOfMonthDto } from './dto/member-of-month.dto';
import {
  MomCoverageQueryDto,
  MomHistoryQueryDto,
  MomSectionsQueryDto,
} from './dto/member-of-month-coverage.dto';
import { MemberOfMonthCoverageService } from './member-of-month-coverage.service';
import { JwtAuthGuard, PermissionsGuard } from '../common/guards';
import {
  AuthorizationResource,
  RequirePermissions,
} from '../common/decorators';
import { namedThrottle } from '../config/throttler.helpers';
import { ActingScope } from '../auth/acting-for/acting-scope.decorator';

@ApiTags('member-of-month')
@Controller()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@ApiBearerAuth()
export class MemberOfMonthController {
  constructor(
    private readonly memberOfMonthService: MemberOfMonthService,
    private readonly coverageService: MemberOfMonthCoverageService,
  ) {}

  @Get('member-of-month/admin/coverage')
  @RequirePermissions('mom:supervise')
  @AuthorizationResource({ type: 'active_assignment' })
  @ApiOperation({
    summary:
      'Cobertura del miembro del mes de un mes: totales del territorio y bajada al nivel siguiente',
  })
  @ApiResponse({ status: 200, description: 'Coverage of the month' })
  @ApiResponse({
    status: 403,
    description: 'mom:supervise required, or scope outside the actor scope',
  })
  async getCoverage(@Req() req: any, @Query() query: MomCoverageQueryDto) {
    const data = await this.coverageService.getCoverage(req.user.sub, query);
    return { status: 'success', data };
  }

  @Get('member-of-month/admin/sections')
  @RequirePermissions('mom:supervise')
  @AuthorizationResource({ type: 'active_assignment' })
  @ApiOperation({
    summary:
      'Secciones esperadas del mes con su estado (ganador, empate, sin puntos, pendiente, sin evaluar)',
  })
  @ApiResponse({ status: 200, description: 'Paginated sections of the month' })
  @ApiResponse({
    status: 403,
    description: 'mom:supervise required, or scope outside the actor scope',
  })
  async listSections(@Req() req: any, @Query() query: MomSectionsQueryDto) {
    const data = await this.coverageService.listSections(req.user.sub, query);
    return { status: 'success', data };
  }

  @Get('member-of-month/admin/sections/:sectionId/history')
  @RequirePermissions('mom:supervise')
  @AuthorizationResource({
    type: 'club_section',
    idParam: 'sectionId',
    coordinatorSections: true,
  })
  @ApiOperation({
    summary: 'Historial del miembro del mes de una sección, mes por mes',
  })
  @ApiParam({ name: 'sectionId', type: Number })
  @ApiResponse({ status: 200, description: 'Month-by-month history' })
  @ApiResponse({
    status: 403,
    description: 'mom:supervise required, or section outside the actor scope',
  })
  @ApiResponse({ status: 404, description: 'Sección no encontrada' })
  async getSectionHistory(
    @Req() req: any,
    @Param('sectionId', ParseIntPipe) sectionId: number,
    @Query() query: MomHistoryQueryDto,
  ) {
    const data = await this.coverageService.getSectionHistory(
      req.user.sub,
      sectionId,
      query.limit ?? 12,
    );
    return { status: 'success', data };
  }

  @Get('member-of-month/admin/list')
  @RequirePermissions('mom:supervise')
  @AuthorizationResource({ type: 'active_assignment' })
  @ApiOperation({
    summary:
      'Listar miembro del mes multi-sección (admin/coordinator por asignaciones)',
  })
  @ApiQuery({ name: 'club_type_id', required: false, type: Number })
  @ApiQuery({ name: 'local_field_id', required: false, type: Number })
  @ApiQuery({ name: 'club_id', required: false, type: Number })
  @ApiQuery({ name: 'section_id', required: false, type: Number })
  @ApiQuery({ name: 'year', required: false, type: Number })
  @ApiQuery({ name: 'month', required: false, type: Number })
  @ApiQuery({ name: 'notified', required: false, type: Boolean })
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiResponse({
    status: 200,
    description: 'Paginated list of member-of-month records',
  })
  @ApiResponse({ status: 401, description: 'Missing or invalid JWT' })
  @ApiResponse({
    status: 403,
    description: 'Insufficient permissions (mom:supervise required)',
  })
  async listForAdmin(
    @Req() req: any,
    @Query('club_type_id', new ParseIntPipe({ optional: true }))
    clubTypeId?: number,
    @Query('local_field_id', new ParseIntPipe({ optional: true }))
    localFieldId?: number,
    @Query('club_id', new ParseIntPipe({ optional: true })) clubId?: number,
    @Query('section_id', new ParseIntPipe({ optional: true }))
    sectionId?: number,
    @Query('year', new ParseIntPipe({ optional: true })) year?: number,
    @Query('month', new ParseIntPipe({ optional: true })) month?: number,
    @Query('notified') notified?: string,
    @Query('page', new ParseIntPipe({ optional: true })) page?: number,
    @Query('limit', new ParseIntPipe({ optional: true })) limit?: number,
  ) {
    const data = await this.memberOfMonthService.listForAdmin(req.user.sub, {
      clubTypeId,
      localFieldId,
      clubId,
      sectionId,
      year,
      month,
      notified: notified !== undefined ? notified === 'true' : undefined,
      page,
      limit,
    });
    return { status: 'success', data };
  }

  @ActingScope('member:read')
  @Get('clubs/:clubId/sections/:sectionId/member-of-month')
  @RequirePermissions('mom:read')
  @AuthorizationResource({ type: 'club', clubIdParam: 'clubId' })
  @ApiOperation({ summary: 'Obtener miembro del mes actual de la sección' })
  @ApiParam({ name: 'clubId', type: Number })
  @ApiParam({ name: 'sectionId', type: Number })
  @ApiResponse({ status: 200, description: 'Miembro(s) del mes actual' })
  @ApiResponse({ status: 401, description: 'Missing or invalid JWT' })
  @ApiResponse({
    status: 403,
    description: 'Insufficient permissions (mom:read required)',
  })
  @ApiResponse({ status: 404, description: 'Sección no encontrada' })
  async getCurrentMemberOfMonth(
    @Param('clubId', ParseIntPipe) clubId: number,
    @Param('sectionId', ParseIntPipe) sectionId: number,
  ) {
    return this.memberOfMonthService.getCurrentMemberOfMonth(clubId, sectionId);
  }

  @ActingScope('member:read')
  @Get('clubs/:clubId/sections/:sectionId/member-of-month/history')
  @RequirePermissions('mom:read')
  @AuthorizationResource({ type: 'club', clubIdParam: 'clubId' })
  @ApiOperation({ summary: 'Obtener historial paginado de miembro del mes' })
  @ApiParam({ name: 'clubId', type: Number })
  @ApiParam({ name: 'sectionId', type: Number })
  @ApiQuery({
    name: 'page',
    required: false,
    type: Number,
    description: 'Página (default 1)',
  })
  @ApiQuery({
    name: 'limit',
    required: false,
    type: Number,
    description: 'Resultados por página (default 12)',
  })
  @ApiResponse({ status: 200, description: 'Historial de miembro del mes' })
  @ApiResponse({ status: 401, description: 'Missing or invalid JWT' })
  @ApiResponse({
    status: 403,
    description: 'Insufficient permissions (mom:read required)',
  })
  @ApiResponse({ status: 404, description: 'Sección no encontrada' })
  async getMemberOfMonthHistory(
    @Param('clubId', ParseIntPipe) clubId: number,
    @Param('sectionId', ParseIntPipe) sectionId: number,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    return this.memberOfMonthService.getMemberOfMonthHistory(
      clubId,
      sectionId,
      page ? parseInt(page, 10) : 1,
      limit ? parseInt(limit, 10) : 12,
    );
  }

  @Post('clubs/:clubId/sections/:sectionId/member-of-month/evaluate')
  @RequirePermissions('mom:evaluate')
  @AuthorizationResource({ type: 'club', clubIdParam: 'clubId' })
  @Throttle(namedThrottle({ limit: 5, ttl: 60000 }))
  @ApiOperation({
    summary: 'Disparar evaluación manual de miembro del mes',
    description:
      'Solo el director o el subdirector de la sección, y solo si la sección opera ese mes',
  })
  @ApiParam({ name: 'clubId', type: Number })
  @ApiParam({ name: 'sectionId', type: Number })
  @ApiResponse({
    status: 201,
    description: 'Evaluación ejecutada exitosamente',
  })
  @ApiResponse({ status: 401, description: 'Missing or invalid JWT' })
  @ApiResponse({
    status: 403,
    description: 'Solo el director o el subdirector de la sección',
  })
  @ApiResponse({ status: 404, description: 'Sección no encontrada' })
  async evaluateMemberOfMonth(
    @Param('clubId', ParseIntPipe) clubId: number,
    @Param('sectionId', ParseIntPipe) sectionId: number,
    @Body() dto: EvaluateMemberOfMonthDto,
    @Req() req: any,
  ) {
    return this.memberOfMonthService.evaluateMemberOfMonth(
      clubId,
      sectionId,
      dto.month,
      dto.year,
      req.user.sub,
    );
  }
}
