import {
  Controller,
  Get,
  Post,
  Patch,
  Param,
  Query,
  Body,
  UseGuards,
  Req,
  Res,
  ParseIntPipe,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { ParseUuidParamPipe } from '../common/pipes/parse-uuid-param.pipe';
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiBearerAuth,
  ApiQuery,
  ApiParam,
  ApiProduces,
} from '@nestjs/swagger';
import type { Response } from 'express';
import { MonthlyReportsService } from './monthly-reports.service';
import { MonthlyReportArtifactsService } from './monthly-report-artifacts.service';
import { monthlyReportContentDisposition } from './monthly-report-download-filename';
import { ListMonthlyReportsAdminQueryDto, UpdateManualDataDto } from './dto';
import {
  AuthorizationResource,
  RequirePermissions,
} from '../common/decorators';
import { JwtAuthGuard, PermissionsGuard } from '../common/guards';

@ApiTags('monthly-reports')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@AuthorizationResource({ type: 'active_assignment' })
@Controller('monthly-reports')
export class MonthlyReportsController {
  constructor(
    private readonly monthlyReportsService: MonthlyReportsService,
    private readonly monthlyReportArtifactsService: MonthlyReportArtifactsService,
  ) {}

  // ========================================
  // PREVIEW — live auto-calculated data
  // ========================================

  @Get('preview/:enrollmentId')
  @RequirePermissions('reports:read')
  @AuthorizationResource({ type: 'monthly_report', idParam: 'enrollmentId' })
  @ApiOperation({
    summary: 'Vista previa del informe mensual',
    description:
      'Retorna datos auto-calculados en tiempo real (miembros, directiva, honores, actividades, finanzas). No congela datos.',
  })
  @ApiParam({
    name: 'enrollmentId',
    description: 'ID de la matrícula del club',
    type: 'string',
    format: 'uuid',
  })
  @ApiQuery({ name: 'month', description: 'Mes (1-12)', example: 3 })
  @ApiQuery({ name: 'year', description: 'Año', example: 2026 })
  @ApiResponse({
    status: 200,
    description: 'Vista previa con datos calculados',
  })
  @ApiResponse({ status: 404, description: 'Matrícula no encontrada' })
  async preview(
    @Param('enrollmentId', ParseUuidParamPipe) enrollmentId: string,
    @Query('month', ParseIntPipe) month: number,
    @Query('year', ParseIntPipe) year: number,
  ) {
    const data = await this.monthlyReportsService.preview(
      enrollmentId,
      month,
      year,
    );
    return { status: 'success', data };
  }

  // ========================================
  // CREATE / GET DRAFT
  // ========================================

  @Post(':enrollmentId')
  @RequirePermissions('reports:submit')
  @AuthorizationResource({ type: 'monthly_report', idParam: 'enrollmentId' })
  @ApiOperation({
    summary: 'Obtener o crear borrador de informe mensual',
    description:
      'Retorna un informe existente o crea uno nuevo en estado borrador para el mes/año indicado.',
  })
  @ApiParam({
    name: 'enrollmentId',
    description: 'ID de la matrícula del club',
    type: 'string',
    format: 'uuid',
  })
  @ApiQuery({ name: 'month', description: 'Mes (1-12)', example: 3 })
  @ApiQuery({ name: 'year', description: 'Año', example: 2026 })
  @ApiResponse({ status: 200, description: 'Informe borrador' })
  @ApiResponse({ status: 201, description: 'Informe borrador creado' })
  @ApiResponse({ status: 404, description: 'Matrícula no encontrada' })
  async getOrCreateDraft(
    @Param('enrollmentId', ParseUuidParamPipe) enrollmentId: string,
    @Query('month', ParseIntPipe) month: number,
    @Query('year', ParseIntPipe) year: number,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { report, created } =
      await this.monthlyReportsService.getOrCreateDraftWithCreated(
        enrollmentId,
        month,
        year,
      );
    res.status(created ? HttpStatus.CREATED : HttpStatus.OK);
    return { status: 'success', data: report };
  }

  // ========================================
  // UPDATE MANUAL DATA
  // ========================================

  @Patch(':reportId/manual-data')
  @RequirePermissions('reports:submit')
  @AuthorizationResource({ type: 'monthly_report', idParam: 'reportId' })
  @ApiOperation({
    summary: 'Actualizar datos manuales del informe',
    description:
      'Actualiza los campos manuales del informe (solo en estado borrador). Incluye reuniones, bautismos, estudios bíblicos, etc.',
  })
  @ApiParam({
    name: 'reportId',
    description: 'ID del informe mensual',
    type: 'string',
    format: 'uuid',
  })
  @ApiResponse({ status: 200, description: 'Datos manuales actualizados' })
  @ApiResponse({
    status: 400,
    description: 'Solo se pueden editar informes en borrador',
  })
  @ApiResponse({ status: 404, description: 'Informe no encontrado' })
  async updateManualData(
    @Param('reportId', ParseUuidParamPipe) reportId: string,
    @Body() dto: UpdateManualDataDto,
    @Req() req: any,
  ) {
    const data = await this.monthlyReportsService.updateManualData(
      reportId,
      dto,
      req.user?.sub,
    );
    return { status: 'success', data };
  }

  // ========================================
  // GENERATE (freeze snapshot)
  // ========================================

  @Post(':reportId/generate')
  @HttpCode(HttpStatus.ACCEPTED)
  @RequirePermissions('reports:submit')
  @AuthorizationResource({ type: 'monthly_report', idParam: 'reportId' })
  @ApiOperation({
    summary: 'Generar informe (congelar datos)',
    description:
      'Encola el congelamiento de snapshot_data, el PDF en R2 y el cambio a "generated". ' +
      'La respuesta vuelve al encolar. Poll GET :reportId hasta status generated. Solo informes en borrador.',
  })
  @ApiParam({
    name: 'reportId',
    description: 'ID del informe mensual',
    type: 'string',
    format: 'uuid',
  })
  @ApiResponse({
    status: 202,
    description: 'Generación encolada (o corrida inline si Redis no está)',
  })
  @ApiResponse({
    status: 400,
    description: 'Solo se pueden generar informes en borrador',
  })
  @ApiResponse({ status: 404, description: 'Informe no encontrado' })
  async generate(
    @Param('reportId', ParseUuidParamPipe) reportId: string,
    @Req() req: any,
  ) {
    const data = await this.monthlyReportsService.enqueueGenerate(
      reportId,
      req.user.sub,
    );
    return {
      status: 'queued' in data && data.queued ? 'accepted' : 'success',
      data,
    };
  }

  // ========================================
  // SUBMIT
  // ========================================

  @Post(':reportId/submit')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('reports:submit')
  @AuthorizationResource({ type: 'monthly_report', idParam: 'reportId' })
  @ApiOperation({
    summary: 'Enviar informe al campo',
    description:
      'Cambia el estado del informe a "submitted". Solo informes generados pueden enviarse.',
  })
  @ApiParam({
    name: 'reportId',
    description: 'ID del informe mensual',
    type: 'string',
    format: 'uuid',
  })
  @ApiResponse({ status: 200, description: 'Informe enviado' })
  @ApiResponse({
    status: 400,
    description: 'Solo se pueden enviar informes generados',
  })
  @ApiResponse({ status: 404, description: 'Informe no encontrado' })
  async submit(
    @Param('reportId', ParseUuidParamPipe) reportId: string,
    @Req() req: any,
  ) {
    const data = await this.monthlyReportsService.submit(
      reportId,
      req.user.sub,
    );
    return { status: 'success', data };
  }

  // ========================================
  // LIST REPORTS BY ENROLLMENT
  // ========================================

  @Get('enrollment/:enrollmentId')
  @RequirePermissions('reports:read')
  @AuthorizationResource({
    type: 'monthly_report',
    idParam: 'enrollmentId',
    coordinatorSections: true,
  })
  @ApiOperation({
    summary: 'Listar informes de una matrícula',
    description:
      'Retorna todos los informes mensuales de una matrícula, con filtro opcional por estado.',
  })
  @ApiParam({
    name: 'enrollmentId',
    description: 'ID de la matrícula del club',
    type: 'string',
    format: 'uuid',
  })
  @ApiQuery({
    name: 'status',
    description: 'Filtrar por estado (draft, generated, submitted)',
    required: false,
  })
  @ApiResponse({ status: 200, description: 'Lista de informes' })
  @ApiResponse({ status: 404, description: 'Matrícula no encontrada' })
  async listReports(
    @Param('enrollmentId', ParseUuidParamPipe) enrollmentId: string,
    @Query('status') status?: string,
  ) {
    const data = await this.monthlyReportsService.listReports(
      enrollmentId,
      status,
    );
    return { status: 'success', data };
  }

  // ========================================
  // DOWNLOAD PDF
  // ========================================

  @Get(':reportId/pdf')
  @RequirePermissions('reports:download')
  @AuthorizationResource({
    type: 'monthly_report',
    idParam: 'reportId',
    coordinatorSections: true,
  })
  @ApiOperation({
    summary: 'Descargar informe mensual en PDF',
    description:
      'Descarga el artefacto PDF privado almacenado en R2. Si falta o está desactualizado, el backend lo repara desde el snapshot congelado. Solo disponible para informes con estado "generated" o "submitted". El archivo se llama informe-mensual-{club}-{tipo}-{mes}-{año}.pdf.',
  })
  @ApiParam({
    name: 'reportId',
    description: 'ID del informe mensual',
    type: 'string',
    format: 'uuid',
  })
  @ApiProduces('application/pdf')
  @ApiResponse({ status: 200, description: 'Archivo PDF del informe' })
  @ApiResponse({
    status: 400,
    description: 'Solo se pueden descargar informes generados o enviados',
  })
  @ApiResponse({ status: 404, description: 'Informe no encontrado' })
  async downloadPdf(
    @Param('reportId', ParseUuidParamPipe) reportId: string,
    @Res() res: Response,
  ) {
    const pdfBuffer =
      await this.monthlyReportArtifactsService.getStoredPdfBuffer(reportId);
    const filename =
      await this.monthlyReportArtifactsService.resolveDownloadFilename(
        reportId,
      );

    res.set({
      'Content-Type': 'application/pdf',
      'Content-Disposition': monthlyReportContentDisposition(filename),
      'Content-Length': pdfBuffer.length,
    });

    res.end(pdfBuffer);
  }

  // ========================================
  // REGENERATE STORED PDF ARTIFACT
  // ========================================

  @Post(':reportId/regenerate')
  @HttpCode(HttpStatus.ACCEPTED)
  @RequirePermissions('reports:write')
  @AuthorizationResource({ type: 'monthly_report', idParam: 'reportId' })
  @ApiOperation({
    summary: 'Regenerar el PDF almacenado del informe mensual',
    description:
      'Encola el rerender del PDF desde el snapshot congelado. La respuesta vuelve al encolar. ' +
      'GET :reportId/pdf repara el artefacto si el worker aún no terminó. ' +
      'Solo disponible para informes generados o enviados.',
  })
  @ApiParam({
    name: 'reportId',
    description: 'ID del informe mensual',
    type: 'string',
    format: 'uuid',
  })
  @ApiResponse({
    status: 202,
    description: 'Regeneración encolada (o corrida inline si Redis no está)',
  })
  @ApiResponse({
    status: 400,
    description:
      'Solo se pueden regenerar informes generados o enviados con snapshot',
  })
  @ApiResponse({ status: 404, description: 'Informe no encontrado' })
  async regenerate(@Param('reportId', ParseUuidParamPipe) reportId: string) {
    const data = await this.monthlyReportsService.enqueueRegenerate(reportId);
    return {
      status: 'queued' in data && data.queued ? 'accepted' : 'success',
      data,
    };
  }

  // ========================================
  // LIST REPORTS FOR ADMIN (multi-club supervision)
  // ========================================

  @Get('admin/list')
  @RequirePermissions('reports:read')
  @AuthorizationResource({ type: 'active_assignment' })
  @ApiOperation({ summary: 'Listar reportes multi-club (admin/coordinator)' })
  @ApiResponse({
    status: 400,
    description: 'Query inválida (status, month, year, page o limit)',
  })
  async listForAdmin(
    @Req() req: any,
    @Query() query: ListMonthlyReportsAdminQueryDto,
  ) {
    const data = await this.monthlyReportsService.listForAdmin(req.user.sub, {
      clubTypeId: query.club_type_id,
      divisionId: query.division_id,
      unionId: query.union_id,
      localFieldId: query.local_field_id,
      year: query.year,
      month: query.month,
      status: query.status,
      page: query.page,
      limit: query.limit,
    });
    return { status: 'success', data };
  }

  // ========================================
  // SECTION MONTH (panel)
  // ========================================

  @Get('sections/:sectionId/:year/:month')
  @RequirePermissions('reports:read')
  @AuthorizationResource({
    type: 'club_section',
    idParam: 'sectionId',
    coordinatorSections: true,
  })
  @ApiOperation({
    summary: 'Informe mensual de una sección (exista o no)',
    description:
      'Fila de entrega, sección, lo que registra el sistema (snapshot o vista previa en vivo) y los datos del club. Solo lectura.',
  })
  @ApiResponse({ status: 200 })
  @ApiResponse({ status: 404, description: 'Sección o año no encontrado' })
  async getSectionMonth(
    @Param('sectionId', ParseIntPipe) sectionId: number,
    @Param('year', ParseIntPipe) year: number,
    @Param('month', ParseIntPipe) month: number,
  ) {
    const data = await this.monthlyReportsService.getSectionMonth(
      sectionId,
      year,
      month,
    );
    return { status: 'success', data };
  }

  @Post('sections/:sectionId/:year/:month/deliver')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('reports:update')
  @AuthorizationResource({ type: 'club_section', idParam: 'sectionId' })
  @ApiOperation({
    summary: 'Generar y entregar ahora un informe mensual atrasado',
    description:
      'Crea el borrador si falta, lo genera y lo entrega a nombre del club (delivered_via = manual). ' +
      'Solo roles territoriales dentro de su territorio, después del corte y con el año abierto.',
  })
  @ApiResponse({ status: 200, description: 'Fila del informe entregado' })
  @ApiResponse({
    status: 400,
    description: 'MONTHLY_REPORT_PERIOD_OPEN: el corte no ha pasado',
  })
  @ApiResponse({
    status: 409,
    description:
      'MONTHLY_REPORT_ALREADY_DELIVERED o MONTHLY_REPORT_YEAR_CLOSED',
  })
  async deliverLate(
    @Req() req: any,
    @Param('sectionId', ParseIntPipe) sectionId: number,
    @Param('year', ParseIntPipe) year: number,
    @Param('month', ParseIntPipe) month: number,
  ) {
    const data = await this.monthlyReportsService.deliverLate(
      req.user.sub,
      sectionId,
      year,
      month,
    );
    return { status: 'success', data };
  }

  // ========================================
  // GET SINGLE REPORT
  // ========================================

  @Get(':reportId')
  @RequirePermissions('reports:read')
  @AuthorizationResource({
    type: 'monthly_report',
    idParam: 'reportId',
    coordinatorSections: true,
  })
  @ApiOperation({
    summary: 'Obtener informe mensual',
    description:
      'Retorna un informe con sus datos manuales, snapshot y datos del club.',
  })
  @ApiParam({
    name: 'reportId',
    description: 'ID del informe mensual',
    type: 'string',
    format: 'uuid',
  })
  @ApiResponse({ status: 200, description: 'Informe completo' })
  @ApiResponse({ status: 404, description: 'Informe no encontrado' })
  async getReport(@Param('reportId', ParseUuidParamPipe) reportId: string) {
    const data = await this.monthlyReportsService.getReport(reportId);
    return { status: 'success', data };
  }
}
