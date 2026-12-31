import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseIntPipe,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import {
  AuthorizationResource,
  RequirePermissions,
} from '../common/decorators';
import { ReportsDeliveryService } from './reports-delivery.service';
import {
  ClubDeliveryQueryDto,
  GenerateMissingPeriodicDto,
  PeriodicSectionQueryDto,
  ReportsDeliveryQueryDto,
  ReportsDeliverySectionsQueryDto,
} from './dto/reports-delivery.dto';

@ApiTags('reports')
@ApiBearerAuth()
@Controller('reports')
export class ReportsDeliveryController {
  constructor(private readonly delivery: ReportsDeliveryService) {}

  @Get('delivery/summary')
  @RequirePermissions('reports:read')
  @AuthorizationResource({ type: 'active_assignment' })
  @ApiOperation({
    summary: 'Entrega de informes por periodo y territorio',
    description:
      'Totales del periodo (mes, trimestre del año eclesiástico o año) y bajada por territorio hijo. ' +
      'Alcance del actor, acotado por `scope`; coordinadores: sus secciones y solo el mes.',
  })
  @ApiResponse({ status: 200 })
  @ApiResponse({
    status: 403,
    description:
      'REPORTS_SCOPE_FORBIDDEN (territorio fuera de alcance) o PERIODIC_REPORTS_FORBIDDEN (coordinador con trimestral/anual)',
  })
  async getSummary(@Req() req: any, @Query() query: ReportsDeliveryQueryDto) {
    const data = await this.delivery.getSummary(req.user.sub, query);
    return { status: 'success', data };
  }

  @Get('delivery/sections')
  @RequirePermissions('reports:read')
  @AuthorizationResource({ type: 'active_assignment' })
  @ApiOperation({
    summary: 'Secciones que deben el periodo',
    description:
      'Una fila por sección. `view=attention`: mensual atrasado (más días primero), sin datos del club, sin abrir y borrador vacío; ' +
      'periódico: meses sin entregar y sin generar.',
  })
  @ApiResponse({ status: 200 })
  async listSections(
    @Req() req: any,
    @Query() query: ReportsDeliverySectionsQueryDto,
  ) {
    const data = await this.delivery.listSections(req.user.sub, query);
    return { status: 'success', data };
  }

  @Get('periodic/sections/:sectionId')
  @RequirePermissions('reports:read')
  @AuthorizationResource({
    type: 'club_section',
    idParam: 'sectionId',
    coordinatorSections: true,
  })
  @ApiOperation({
    summary: 'Informe trimestral o anual de una sección (solo lectura)',
    description:
      'Fila, meses del periodo y el informe guardado (sin recalcular). Existe aunque el informe no se haya generado.',
  })
  @ApiResponse({ status: 200 })
  @ApiResponse({ status: 403, description: 'Sección fuera de alcance' })
  @ApiResponse({ status: 404, description: 'Sección o año no encontrado' })
  async getPeriodicSection(
    @Req() req: any,
    @Param('sectionId', ParseIntPipe) sectionId: number,
    @Query() query: PeriodicSectionQueryDto,
  ) {
    const data = await this.delivery.getPeriodicSection(
      req.user.sub,
      sectionId,
      query,
    );
    return { status: 'success', data };
  }

  @Get('delivery/club/:clubId')
  @RequirePermissions('reports:read')
  @AuthorizationResource({
    type: 'club',
    clubIdParam: 'clubId',
    pastorDistrict: true,
  })
  @ApiOperation({
    summary:
      'Entrega mensual de las secciones de un club, por año eclesiástico',
    description:
      'Por año y sección, solo los meses que la sección debe, con el estado del tablero de Reportes. ' +
      'Mismo acceso que las rutas de informes del club: el coordinador sin sección propia recibe 403, ' +
      'un rol de club ve las secciones donde tiene asignación vigente y el pastor del distrito todas.',
  })
  @ApiResponse({ status: 200, description: '{ club_id, as_of, years }' })
  @ApiResponse({ status: 403, description: 'PERIODIC_REPORTS_FORBIDDEN' })
  @ApiResponse({ status: 404, description: 'Club o año no encontrado' })
  async getClubDelivery(
    @Req() req: any,
    @Param('clubId', ParseIntPipe) clubId: number,
    @Query() query: ClubDeliveryQueryDto,
  ) {
    const data = await this.delivery.getClubDelivery(
      req.user.sub,
      clubId,
      query,
      { pastorDistrictGrant: req.pastorDistrictGrant === true },
    );
    return { status: 'success', data };
  }

  @Post('periodic/generate-missing')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('reports:update')
  @AuthorizationResource({ type: 'active_assignment' })
  @ApiOperation({
    summary: 'Generar los informes trimestrales o anuales que faltan',
    description:
      'Crea el informe de cada sección del alcance que lo debe y no lo tiene, en lotes de 10. Más de 500 secciones: 400 REPORTS_GENERATE_TOO_MANY.',
  })
  @ApiResponse({ status: 200, description: '{ created, skipped, failed }' })
  async generateMissing(
    @Req() req: any,
    @Body() body: GenerateMissingPeriodicDto,
  ) {
    const data = await this.delivery.generateMissing(req.user.sub, body);
    return { status: 'success', data };
  }
}
