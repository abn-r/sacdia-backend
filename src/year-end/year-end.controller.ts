import { Controller, Get, Query, Req, UseGuards } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import {
  AuthorizationResource,
  GlobalRoles,
  RequirePermissions,
} from '../common/decorators';
import {
  GlobalRolesGuard,
  JwtAuthGuard,
  PermissionsGuard,
} from '../common/guards';
import { GlobalRole } from '../common/authorization/roles';
import { YearEndOverviewService } from './year-end-overview.service';
import { YearEndOverviewQueryDto } from './dto/year-end-overview-query.dto';

/**
 * The ecclesiastical year closes by itself at 00:00 of the day after its end
 * (`YearEndCronService`): there is no endpoint to close it. These routes only
 * read its state and the record of past closings.
 */
@ApiTags('year-end')
@Controller('year-end')
@UseGuards(JwtAuthGuard, GlobalRolesGuard, PermissionsGuard)
@AuthorizationResource({ type: 'global' })
@ApiBearerAuth()
export class YearEndController {
  constructor(private readonly overview: YearEndOverviewService) {}

  @Get('overview')
  @GlobalRoles(GlobalRole.ADMIN, GlobalRole.SUPER_ADMIN)
  @RequirePermissions('ecclesiastical_years:read')
  @ApiOperation({
    summary: 'Estado del cierre de año',
    description:
      'Estado del año (abierto, cerrándose, cerrado), lo que hará el cierre dentro del alcance del actor, ' +
      'lo que conviene resolver antes y el registro del cierre cuando ya corrió.',
  })
  @ApiResponse({ status: 200 })
  @ApiResponse({ status: 401, description: 'JWT ausente o inválido' })
  @ApiResponse({
    status: 403,
    description: 'El caller no es super-admin, admin ni asistente de admin',
  })
  @ApiResponse({ status: 404, description: 'Año eclesiástico no encontrado' })
  async getOverview(@Req() req: any, @Query() query: YearEndOverviewQueryDto) {
    const data = await this.overview.getOverview(
      req.user.sub,
      query.ecclesiastical_year_id,
    );
    return { status: 'success', data };
  }

  @Get('closures')
  @GlobalRoles(GlobalRole.ADMIN, GlobalRole.SUPER_ADMIN)
  @RequirePermissions('ecclesiastical_years:read')
  @ApiOperation({
    summary: 'Cierres anteriores',
    description: 'Un registro por año cerrado, el más reciente primero.',
  })
  @ApiResponse({ status: 200 })
  @ApiResponse({ status: 401, description: 'JWT ausente o inválido' })
  @ApiResponse({
    status: 403,
    description: 'El caller no es super-admin, admin ni asistente de admin',
  })
  async listClosures() {
    const data = await this.overview.listClosures();
    return { status: 'success', data };
  }
}
