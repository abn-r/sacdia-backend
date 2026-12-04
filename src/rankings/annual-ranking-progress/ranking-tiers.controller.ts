import { Body, Controller, Get, Param, Patch, UseGuards } from '@nestjs/common';
import { ParseUuidParamPipe } from '../../common/pipes/parse-uuid-param.pipe';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import {
  AuthorizationResource,
  ExactGlobalRoles,
  RequirePermissions,
} from '../../common/decorators';
import {
  GlobalRolesGuard,
  JwtAuthGuard,
  PermissionsGuard,
} from '../../common/guards';
import { GlobalRole } from '../../common/authorization/roles';
import { RankingTiersService } from './ranking-tiers.service';
import { UpdateRankingTierDto } from './dto/update-ranking-tier.dto';

@ApiTags('Ranking Tiers')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard, GlobalRolesGuard)
@AuthorizationResource({ type: 'global' })
@Controller('ranking-tiers')
export class RankingTiersController {
  constructor(private readonly service: RankingTiersService) {}

  @Get()
  @RequirePermissions('ranking_weights:read')
  @ApiOperation({ summary: 'List active ranking recognition tiers' })
  @ApiResponse({ status: 200, description: 'Ranking tiers' })
  async list() {
    const data = await this.service.listActive();
    return { status: 'success' as const, data };
  }

  @Patch(':id')
  @RequirePermissions('ranking_weights:write')
  @ExactGlobalRoles(GlobalRole.ADMIN, GlobalRole.ASSISTANT_ADMIN)
  @ApiOperation({ summary: 'Update a ranking recognition tier' })
  @ApiResponse({ status: 200, description: 'Ranking tier updated' })
  async update(
    @Param('id', ParseUuidParamPipe) id: string,
    @Body() dto: UpdateRankingTierDto,
  ) {
    const data = await this.service.update(id, dto);
    return { status: 'success' as const, data };
  }
}
