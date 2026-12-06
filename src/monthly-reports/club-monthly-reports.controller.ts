import {
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiParam,
  ApiProduces,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { Response } from 'express';
import { ParseUuidParamPipe } from '../common/pipes/parse-uuid-param.pipe';
import { MonthlyReportsService } from './monthly-reports.service';
import { MonthlyReportArtifactsService } from './monthly-report-artifacts.service';
import { monthlyReportContentDisposition } from './monthly-report-download-filename';
import {
  AuthorizationResource,
  RequirePermissions,
} from '../common/decorators';
import { JwtAuthGuard, PermissionsGuard } from '../common/guards';

/**
 * Club-scoped monthly report routes for the club detail of the admin panel.
 * Same shape as the club quarterly routes: the district pastor passes
 * (`pastorDistrict`), coordinator-only actors are refused.
 */
@ApiTags('monthly-reports')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller()
export class ClubMonthlyReportsController {
  constructor(
    private readonly monthlyReportsService: MonthlyReportsService,
    private readonly monthlyReportArtifactsService: MonthlyReportArtifactsService,
  ) {}

  @Get('clubs/:clubId/monthly-reports')
  @RequirePermissions('reports:read')
  @AuthorizationResource({
    type: 'club',
    clubIdParam: 'clubId',
    pastorDistrict: true,
  })
  @ApiOperation({
    summary: 'Listar secciones e informes mensuales de un club',
    description:
      'Retorna las secciones del club y los informes mensuales de todas ellas (sin snapshot), del más reciente al más antiguo.',
  })
  @ApiParam({ name: 'clubId', type: 'integer' })
  @ApiResponse({ status: 200, description: '{ sections, reports }' })
  @ApiResponse({ status: 404, description: 'Club no encontrado' })
  async listForClub(
    @Param('clubId', ParseIntPipe) clubId: number,
    @Req() req: any,
  ) {
    await this.monthlyReportsService.assertPeriodicReportsAccess(req.user.sub);
    const data = await this.monthlyReportsService.listForClub(clubId);
    return { status: 'success', data };
  }

  @Get('clubs/:clubId/monthly-reports/:reportId/pdf')
  @RequirePermissions('reports:download')
  @AuthorizationResource({
    type: 'club',
    clubIdParam: 'clubId',
    pastorDistrict: true,
  })
  @ApiOperation({
    summary: 'Descargar PDF de un informe mensual del club',
    description:
      'Igual que GET /monthly-reports/:reportId/pdf, pero el informe debe pertenecer a una sección del club. Solo informes generados o enviados.',
  })
  @ApiParam({ name: 'clubId', type: 'integer' })
  @ApiParam({ name: 'reportId', type: 'string', format: 'uuid' })
  @ApiProduces('application/pdf')
  @ApiResponse({ status: 200, description: 'Archivo PDF del informe' })
  @ApiResponse({
    status: 400,
    description: 'Solo se pueden descargar informes generados o enviados',
  })
  @ApiResponse({ status: 404, description: 'Informe no encontrado en el club' })
  async downloadPdf(
    @Param('clubId', ParseIntPipe) clubId: number,
    @Param('reportId', ParseUuidParamPipe) reportId: string,
    @Req() req: any,
    @Res() res: Response,
  ) {
    await this.monthlyReportsService.assertPeriodicReportsAccess(req.user.sub);
    await this.monthlyReportsService.assertReportBelongsToClub(
      clubId,
      reportId,
    );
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
}
