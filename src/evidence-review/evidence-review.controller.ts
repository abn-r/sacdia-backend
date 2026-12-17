import {
  Controller,
  Get,
  Post,
  Param,
  Body,
  Query,
  ParseIntPipe,
  UseGuards,
  Request,
} from '@nestjs/common';
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiBearerAuth,
  ApiParam,
} from '@nestjs/swagger';
import { EvidenceReviewService } from './evidence-review.service';
import {
  ApproveEvidenceDto,
  RejectEvidenceDto,
  BulkApproveEvidenceDto,
  BulkRejectEvidenceDto,
  PendingEvidenceQueryDto,
  ResolvedEvidenceQueryDto,
  ReviewQueueFiltersDto,
} from './dto';
import {
  EvidenceReviewSummaryResponseDto,
  ResolvedDecisionsResponseDto,
} from './dto/evidence-review-response.dto';
import { EVIDENCE_REVIEW_OVERDUE_DAYS } from './evidence-review-sla';
import type { EvidenceType } from './dto';
import {
  JwtAuthGuard,
  GlobalRolesGuard,
  PermissionsGuard,
} from '../common/guards';
import {
  AuthorizationResource,
  GlobalRoles,
  RequirePermissions,
} from '../common/decorators';
import { GlobalRole } from '../common/authorization/roles';

function pickFilters(query: ReviewQueueFiltersDto) {
  return {
    q: query.q,
    local_field_id: query.local_field_id,
    club_id: query.club_id,
    club_type_id: query.club_type_id,
  };
}

@ApiTags('evidence-review')
@ApiBearerAuth()
@Controller('evidence-review')
@UseGuards(JwtAuthGuard, GlobalRolesGuard, PermissionsGuard)
@GlobalRoles(GlobalRole.ADMIN, GlobalRole.SUPER_ADMIN, GlobalRole.COORDINATOR)
@RequirePermissions('validation:review')
@AuthorizationResource({ type: 'global' })
export class EvidenceReviewController {
  constructor(private readonly evidenceReviewService: EvidenceReviewService) {}

  // ========================================
  // GET /evidence-review/pending
  // ========================================

  @Get('pending')
  @ApiOperation({
    summary: 'Listar evidencias pendientes de revisión',
    description:
      'Devuelve una lista paginada de evidencias (clases y honores) ' +
      'en estado pendiente de validación, la más antigua primero. Filtrable por ' +
      'tipo, texto (`q`: miembro, especialidad, clase o módulo), campo local, club ' +
      'y tipo de club. Cada ítem trae `due_at` / `is_late` (plazo de ' +
      `${EVIDENCE_REVIEW_OVERDUE_DAYS} días desde \`submitted_at\`) y, según el tipo, ` +
      'los datos de la insignia. `late_total` cuenta todo el conjunto filtrado.',
  })
  @ApiResponse({
    status: 200,
    description: 'Lista paginada de evidencias pendientes',
  })
  @ApiResponse({ status: 400, description: 'Query inválida' })
  @ApiResponse({ status: 403, description: 'Sin rol de admin o coordinador' })
  async getPending(
    @Request() req: { user: { sub: string } },
    @Query() query: PendingEvidenceQueryDto,
  ) {
    const data = await this.evidenceReviewService.getPending(
      req.user.sub,
      query.type as EvidenceType | undefined,
      query.page,
      query.limit,
      pickFilters(query),
    );
    return { status: 'success', data };
  }

  // ========================================
  // GET /evidence-review/summary
  // Must come BEFORE /:type/:id routes to avoid param collision
  // ========================================

  @Get('summary')
  @ApiOperation({
    summary: 'Resumen de la cola de revisión',
    description:
      'Conteos por pestaña (`honor`, `class`: pendientes, atrasadas y la fecha de envío más antigua), ' +
      'pendientes de propuestas de instructor (`null` si el actor no es revisor de campo local) y ' +
      'las opciones de filtro (campos locales y clubes con algo pendiente). Limitado al alcance del actor.',
  })
  @ApiResponse({
    status: 200,
    description: 'Resumen de la cola',
    type: EvidenceReviewSummaryResponseDto,
  })
  @ApiResponse({ status: 403, description: 'Sin rol de admin o coordinador' })
  async getSummary(@Request() req: { user: { sub: string } }) {
    const data = await this.evidenceReviewService.getSummary(req.user.sub);
    return { status: 'success', data };
  }

  // ========================================
  // GET /evidence-review/resolved
  // ========================================

  @Get('resolved')
  @ApiOperation({
    summary: 'Decisiones de los últimos 30 días',
    description:
      'Especialidades, requisitos de clase y (solo para revisores de campo local) propuestas de instructor ' +
      'ya decididas, la más reciente primero. Filtros como en `pending` y `type` opcional.',
  })
  @ApiResponse({
    status: 200,
    description: 'Lista paginada de decisiones',
    type: ResolvedDecisionsResponseDto,
  })
  @ApiResponse({ status: 400, description: 'Query inválida' })
  @ApiResponse({ status: 403, description: 'Sin rol de admin o coordinador' })
  async getResolved(
    @Request() req: { user: { sub: string } },
    @Query() query: ResolvedEvidenceQueryDto,
  ) {
    const data = await this.evidenceReviewService.getResolved(req.user.sub, {
      type: query.type,
      page: query.page,
      limit: query.limit,
      filters: pickFilters(query),
    });
    return { status: 'success', data };
  }

  // ========================================
  // POST /evidence-review/bulk-approve
  // Must come BEFORE /:type/:id routes to avoid param collision
  // ========================================

  @Post('bulk-approve')
  @ApiOperation({
    summary: 'Aprobar múltiples evidencias en bloque',
    description:
      'Aprueba múltiples registros de evidencia del mismo tipo en una sola operación. ' +
      'Los que fallen se incluyen en `failed` con el motivo. Máximo 200 IDs.',
  })
  @ApiResponse({
    status: 200,
    description: 'Resultado parcial o total de la aprobación en bloque',
    schema: {
      example: {
        status: 'success',
        data: {
          succeeded: [1, 2, 3],
          failed: [
            {
              id: 4,
              reason: 'Solo se pueden aprobar registros en estado pendiente.',
            },
          ],
        },
      },
    },
  })
  @ApiResponse({ status: 400, description: 'DTO inválido' })
  @ApiResponse({ status: 403, description: 'Sin rol de admin o coordinador' })
  async bulkApprove(
    @Body() dto: BulkApproveEvidenceDto,
    @Request() req: { user: { sub: string } },
  ) {
    const actorId: string = req.user.sub;
    const data = await this.evidenceReviewService.bulkApprove(actorId, dto);
    return { status: 'success', data };
  }

  // ========================================
  // POST /evidence-review/bulk-reject
  // ========================================

  @Post('bulk-reject')
  @ApiOperation({
    summary: 'Rechazar múltiples evidencias en bloque',
    description:
      'Rechaza múltiples registros del mismo tipo. El motivo es obligatorio y ' +
      'se aplica a todos. Máximo 200 IDs.',
  })
  @ApiResponse({
    status: 200,
    description: 'Resultado parcial o total del rechazo en bloque',
  })
  @ApiResponse({
    status: 400,
    description: 'DTO inválido (motivo vacío, etc.)',
  })
  @ApiResponse({ status: 403, description: 'Sin rol de admin o coordinador' })
  async bulkReject(
    @Body() dto: BulkRejectEvidenceDto,
    @Request() req: { user: { sub: string } },
  ) {
    const actorId: string = req.user.sub;
    const data = await this.evidenceReviewService.bulkReject(actorId, dto);
    return { status: 'success', data };
  }

  // ========================================
  // GET /evidence-review/:type/:id
  // ========================================

  @Get(':type/:id')
  @ApiOperation({
    summary: 'Obtener detalle de una evidencia con archivos adjuntos',
  })
  @ApiParam({
    name: 'type',
    enum: ['class', 'honor'],
    description: 'Tipo de evidencia',
  })
  @ApiParam({ name: 'id', type: Number, description: 'ID del registro' })
  @ApiResponse({
    status: 200,
    description: 'Detalle de la evidencia con archivos',
  })
  @ApiResponse({ status: 404, description: 'Registro no encontrado' })
  async getDetail(
    @Param('type') type: EvidenceType,
    @Param('id', ParseIntPipe) id: number,
    @Request() req: { user: { sub: string } },
  ) {
    const data = await this.evidenceReviewService.getDetail(
      req.user.sub,
      type,
      id,
    );
    return { status: 'success', data };
  }

  // ========================================
  // POST /evidence-review/:type/:id/approve
  // ========================================

  @Post(':type/:id/approve')
  @ApiOperation({ summary: 'Aprobar una evidencia' })
  @ApiParam({
    name: 'type',
    enum: ['class', 'honor'],
    description: 'Tipo de evidencia',
  })
  @ApiParam({ name: 'id', type: Number, description: 'ID del registro' })
  @ApiResponse({ status: 200, description: 'Evidencia aprobada' })
  @ApiResponse({ status: 400, description: 'Estado inválido para aprobar' })
  @ApiResponse({ status: 404, description: 'Registro no encontrado' })
  async approve(
    @Param('type') type: EvidenceType,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: ApproveEvidenceDto,
    @Request() req: { user: { sub: string } },
  ) {
    const actorId: string = req.user.sub;
    const data = await this.evidenceReviewService.approve(
      type,
      id,
      actorId,
      dto,
    );
    return { status: 'success', data };
  }

  // ========================================
  // POST /evidence-review/:type/:id/reject
  // ========================================

  @Post(':type/:id/reject')
  @ApiOperation({ summary: 'Rechazar una evidencia con motivo' })
  @ApiParam({
    name: 'type',
    enum: ['class', 'honor'],
    description: 'Tipo de evidencia',
  })
  @ApiParam({ name: 'id', type: Number, description: 'ID del registro' })
  @ApiResponse({ status: 200, description: 'Evidencia rechazada' })
  @ApiResponse({ status: 400, description: 'Ya está rechazada o motivo vacío' })
  @ApiResponse({ status: 404, description: 'Registro no encontrado' })
  async reject(
    @Param('type') type: EvidenceType,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: RejectEvidenceDto,
    @Request() req: { user: { sub: string } },
  ) {
    const actorId: string = req.user.sub;
    const data = await this.evidenceReviewService.reject(
      type,
      id,
      actorId,
      dto,
    );
    return { status: 'success', data };
  }

  // ========================================
  // GET /evidence-review/:type/:id/history
  // ========================================

  @Get(':type/:id/history')
  @ApiOperation({ summary: 'Historial de validación de una evidencia' })
  @ApiParam({
    name: 'type',
    enum: ['class', 'honor'],
    description: 'Tipo de evidencia',
  })
  @ApiParam({ name: 'id', type: Number, description: 'ID del registro' })
  @ApiResponse({ status: 200, description: 'Historial de validación' })
  async getHistory(
    @Param('type') type: EvidenceType,
    @Param('id', ParseIntPipe) id: number,
    @Request() req: { user: { sub: string } },
  ) {
    const data = await this.evidenceReviewService.getHistory(
      req.user.sub,
      type,
      id,
    );
    return { status: 'success', data };
  }
}
