import {
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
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
import { describeInsuranceConfigViewer } from '../insurance/insurance-config-scope';
import {
  InsuranceCoveragePeopleQueryDto,
  InsuranceCoverageQueryDto,
} from './dto/insurance-coverage.dto';
import { InsuranceCoverageTerritoryService } from './insurance-coverage-territory.service';
import { InsuranceCoverageService } from './insurance-coverage.service';
import { resolveOrderActor } from './order-actor';
import type { RequestWithProfile } from './order-actor';

@ApiTags('insurance coverage')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller()
export class InsuranceCoverageController {
  constructor(
    private readonly coverage: InsuranceCoverageService,
    private readonly territory: InsuranceCoverageTerritoryService,
  ) {}

  // Declared before the parametrised routes; `insurance/coverage/people` is a
  // sibling of `insurance/coverage`, never captured by a path param.
  @Get('insurance/coverage')
  @RequirePermissions('insurance:read')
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
    summary:
      'Cobertura anual de seguros del territorio del actor: totales, por Campo Local (precios y fecha límite) y por club. Unión, división, Campo Local y administración; pastor, coordinadores y roles de club reciben 403 INSURANCE_COVERAGE_SCOPE_FORBIDDEN',
  })
  @ApiResponse({
    status: 200,
    description:
      '{ viewer, year, totals, local_fields[], clubs[] } con conteos por estado y seguros libres',
  })
  @ApiResponse({
    status: 403,
    description:
      'INSURANCE_COVERAGE_SCOPE_FORBIDDEN (rol sin territorio), ADMIN_USER_SCOPE_MISSING (sin ancla territorial) o local_field_id fuera del territorio',
  })
  async coverageByTerritory(
    @Query() query: InsuranceCoverageQueryDto,
    @Req() request: RequestWithProfile,
  ) {
    const profile = request.authorizationProfile;
    return {
      status: 'success',
      data: await this.territory.getCoverage(
        resolveOrderActor(request),
        profile
          ? describeInsuranceConfigViewer(profile)
          : {
              can_configure: false,
              config_local_field_id: null,
              can_choose_config_field: false,
            },
        query.local_field_id,
      ),
    };
  }

  @Get('insurance/coverage/people')
  @RequirePermissions('insurance:read')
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
    summary:
      'Busca personas (miembros y directiva con asignación activa del año) dentro del territorio del actor por nombre, sin distinguir acentos ni mayúsculas. Mínimo 2 caracteres, máximo 20 resultados',
  })
  @ApiResponse({
    status: 200,
    description:
      'Arreglo de { user_id, name, picture, role_label, is_staff, status, club, section }',
  })
  async searchPeople(
    @Query() query: InsuranceCoveragePeopleQueryDto,
    @Req() request: RequestWithProfile,
  ) {
    return {
      status: 'success',
      data: await this.territory.searchPeople(
        resolveOrderActor(request),
        query.search,
        query.local_field_id,
      ),
    };
  }

  @Get('clubs/:clubId/insurance/overview')
  @RequirePermissions('insurance:read')
  @AuthorizationResource({ type: 'club', clubIdParam: 'clubId' })
  @ApiOperation({
    summary:
      'Resumen anual de seguros de un club (vista territorial: unión, división, Campo Local y administración; los roles de club usan el resumen por sección): secciones con su gente, seguros libres y reasignaciones ejecutadas del año vigente',
  })
  @ApiParam({ name: 'clubId', type: Number })
  @ApiResponse({
    status: 403,
    description:
      'INSURANCE_COVERAGE_SCOPE_FORBIDDEN (rol sin territorio, p. ej. roles de club, o club de un Campo Local fuera del territorio) o ADMIN_USER_SCOPE_MISSING',
  })
  async clubOverview(
    @Param('clubId', ParseIntPipe) clubId: number,
    @Req() request: RequestWithProfile,
  ) {
    return {
      status: 'success',
      data: await this.territory.getClubOverview(
        resolveOrderActor(request),
        clubId,
      ),
    };
  }

  @Get('club-sections/:sectionId/insurance/overview')
  @RequirePermissions('insurance:read')
  @AuthorizationResource({ type: 'club_section', idParam: 'sectionId' })
  @ApiOperation({
    summary:
      'Resumen anual de seguros de la sección: ciclo, conteos y estado por persona (miembros y directiva)',
  })
  @ApiParam({ name: 'sectionId', type: Number })
  async overview(@Param('sectionId', ParseIntPipe) sectionId: number) {
    return {
      status: 'success',
      data: await this.coverage.getOverview(sectionId),
    };
  }

  @Get('club-sections/:sectionId/insurance/free-coverages')
  @RequirePermissions('insurance:read')
  @AuthorizationResource({ type: 'club_section', idParam: 'sectionId' })
  @ApiOperation({
    summary:
      'Seguros libres: coberturas vigentes de la sección cuyo titular ya no es miembro/directiva del club (reasignables directamente)',
  })
  @ApiParam({ name: 'sectionId', type: Number })
  async freeCoverages(@Param('sectionId', ParseIntPipe) sectionId: number) {
    const items = await this.coverage.getFreeCoverages(sectionId);
    return {
      status: 'success',
      data: { count: items.length, items },
    };
  }
}
