import {
  Controller,
  Get,
  ParseEnumPipe,
  ParseIntPipe,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiQuery,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import {
  AuthorizationResource,
  RequirePermissions,
} from '../../common/decorators';
import { JwtAuthGuard, PermissionsGuard } from '../../common/guards';
import { AnnualRankingsService } from './annual-rankings.service';
import {
  AnnualRankingTerritorySummaryService,
  TERRITORY_SUMMARY_SCOPES,
} from './annual-ranking-territory-summary.service';
import {
  AnnualRankingTerritorySummaryParentDto,
  AnnualRankingTerritorySummaryResponseDto,
  AnnualRankingTerritorySummaryRowDto,
} from './dto/annual-ranking-territory-summary-response.dto';

import type {
  AnnualRankingLeaderboardRowDto,
  AnnualRankingWithoutEvaluatedFolderDto,
} from './dto/annual-ranking-leaderboard-response.dto';

@ApiTags('Annual Rankings')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@AuthorizationResource({ type: 'active_assignment' })
@Controller('annual-rankings')
export class AnnualRankingsController {
  constructor(
    private readonly service: AnnualRankingsService,
    private readonly territorySummary: AnnualRankingTerritorySummaryService,
  ) {}

  @Get()
  @RequirePermissions('rankings:read')
  @ApiOperation({
    summary: 'List annual club rankings for administration',
    description:
      'Returns a local-field leaderboard by club type and year. ' +
      'This endpoint is for admin/management views; mobile uses the section scorecard endpoint.',
  })
  @ApiQuery({ name: 'local_field_id', required: true, type: Number })
  @ApiQuery({ name: 'club_type_id', required: true, type: Number })
  @ApiQuery({ name: 'year_id', required: true, type: Number })
  @ApiResponse({
    status: 200,
    description:
      'Annual ranking leaderboard envelope; `without_evaluated_folder` lists the active sections of the field and type with no evaluated folder for the year (by club name)',
  })
  @ApiResponse({ status: 401, description: 'Missing or invalid JWT' })
  @ApiResponse({
    status: 403,
    description: 'Caller cannot read the requested local field leaderboard',
  })
  async list(
    @Query('local_field_id', ParseIntPipe) localFieldId: number,
    @Query('club_type_id', ParseIntPipe) clubTypeId: number,
    @Query('year_id', ParseIntPipe) yearId: number,
    @Req() req: any,
  ): Promise<{
    status: 'success';
    data: AnnualRankingLeaderboardRowDto[];
    total: number;
    without_evaluated_folder: AnnualRankingWithoutEvaluatedFolderDto[];
  }> {
    const result = await this.service.getLeaderboard(
      { localFieldId, yearId, clubTypeId },
      req.authorizationProfile ?? req.authorization,
    );

    return {
      status: 'success',
      data: result.data,
      total: result.total,
      without_evaluated_folder: result.without_evaluated_folder,
    };
  }

  @Get('territory-summary')
  @RequirePermissions('rankings:read')
  @AuthorizationResource({
    type: 'active_assignment',
    bind: [
      { kind: 'union', source: 'query', field: 'union_id', optional: true },
      {
        kind: 'local_field',
        source: 'query',
        field: 'local_field_id',
        optional: true,
      },
    ],
  })
  @ApiOperation({
    summary: 'Annual progress summary per child territory',
    description:
      "With union_id: that union's local fields. Without it: the children of the caller's own unit " +
      '(a Division actor gets its unions, a Union actor its local fields). ' +
      'With local_field_id: no rows, only the parent block of that field. ' +
      'With scope=all (super-admin only): every division, each with its unions in `children`. ' +
      'Each row carries clubs, configured fields, sections, evaluated folders and evaluated sections by tier; ' +
      '`parent` totals them and lists up to 5 sections closest to their next tier. ' +
      "union_id and local_field_id are bound to the caller's territory. There is no division_id: divisions have no tenant binding.",
  })
  @ApiQuery({ name: 'union_id', required: false, type: Number })
  @ApiQuery({ name: 'local_field_id', required: false, type: Number })
  @ApiQuery({
    name: 'club_type_id',
    required: false,
    type: Number,
    description:
      'Limits sections, configs, evaluated folders and snapshots to one club type',
  })
  @ApiQuery({
    name: 'scope',
    required: false,
    enum: ['all'],
    description: 'Super-admin only: divisions with their unions',
  })
  @ApiQuery({
    name: 'year_id',
    required: false,
    type: Number,
    description: 'Defaults to the current ecclesiastical year',
  })
  @ApiResponse({
    status: 200,
    description: 'Summary rows and parent envelope',
    type: AnnualRankingTerritorySummaryResponseDto,
  })
  @ApiResponse({
    status: 400,
    description:
      'No union_id and the caller has no division or union scope, or scope / local_field_id combined with another territory',
  })
  @ApiResponse({ status: 401, description: 'Missing or invalid JWT' })
  @ApiResponse({
    status: 403,
    description: 'Requested territory is outside the caller scope',
  })
  async territorySummaryList(
    @Query('union_id', new ParseIntPipe({ optional: true }))
    unionId: number | undefined,
    @Query('year_id', new ParseIntPipe({ optional: true }))
    yearId: number | undefined,
    @Req() req: any,
    @Query('local_field_id', new ParseIntPipe({ optional: true }))
    localFieldId?: number,
    @Query('club_type_id', new ParseIntPipe({ optional: true }))
    clubTypeId?: number,
    @Query(
      'scope',
      new ParseEnumPipe(TERRITORY_SUMMARY_SCOPES, { optional: true }),
    )
    scope?: 'all',
  ): Promise<{
    status: 'success';
    data: AnnualRankingTerritorySummaryRowDto[];
    parent: AnnualRankingTerritorySummaryParentDto;
  }> {
    const { data, parent } = await this.territorySummary.getSummary(
      { unionId, yearId, localFieldId, clubTypeId, scope },
      req.authorizationProfile ?? req.authorization,
    );
    return { status: 'success', data, parent };
  }
}
