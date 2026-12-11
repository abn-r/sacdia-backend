import {
  Controller,
  Get,
  Param,
  Query,
  UseGuards,
  ParseEnumPipe,
  ParseIntPipe,
  Req,
  Logger,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import {
  SECTION_RANKING_SORTS,
  SectionRankingsService,
  type SectionRankingSort,
} from './section-rankings.service';
import {
  AuthorizationResource,
  RequirePermissions,
} from '../../common/decorators';
import { JwtAuthGuard, PermissionsGuard } from '../../common/guards';
import { SectionRankingListResponseDto } from './dto/section-ranking-response.dto';
import { MemberRankingResponseDto } from '../member-rankings/dto/member-ranking-response.dto';

@ApiTags('Section Rankings')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@AuthorizationResource({ type: 'active_assignment' })
@Controller('section-rankings')
export class SectionRankingsController {
  private readonly logger = new Logger(SectionRankingsController.name);

  constructor(private readonly service: SectionRankingsService) {}

  // ========================================
  // STATIC ROUTES FIRST
  // (no static routes in Task 13 — placeholder comment mirrors Task 12 pattern)
  // ========================================

  // ========================================
  // DYNAMIC ROUTES AFTER static ones
  // (:sectionId/members before root GET to preserve ordering convention)
  // ========================================

  @Get(':sectionId/members')
  @AuthorizationResource({
    type: 'active_assignment',
    bind: [
      { kind: 'club_section_membership', source: 'param', field: 'sectionId' },
    ],
  })
  @RequirePermissions({
    permissions: [
      'section_rankings:read_club',
      'section_rankings:read_lf',
      'section_rankings:read_union',
      'section_rankings:read_division',
      'section_rankings:read_global',
    ],
    mode: 'any',
  })
  @ApiOperation({
    summary:
      'Get members for a specific section ordered by rank_position ASC NULLS LAST',
    description:
      'Returns enrollment rankings for the given section, ordered by rank_position ascending with nulls last. ' +
      'Access is validated against the caller RBAC scope (same 3-tier waterfall as GET /). ' +
      'sectionId is an INTEGER (not UUID).',
  })
  @ApiParam({
    name: 'sectionId',
    type: Number,
    description: 'Club section ID (integer)',
  })
  @ApiQuery({ name: 'year_id', required: true, type: Number })
  @ApiResponse({ status: 200, type: [MemberRankingResponseDto] })
  @ApiResponse({ status: 401, description: 'Missing or invalid JWT' })
  @ApiResponse({
    status: 403,
    description:
      'MEMBER_RANKING_SCOPE_DENIED — caller does not have access to this section',
  })
  @ApiResponse({
    status: 404,
    description: 'MEMBER_RANKING_NOT_FOUND — section does not exist',
  })
  async getMembers(
    @Param('sectionId', ParseIntPipe) sectionId: number,
    @Query('year_id', ParseIntPipe) yearId: number,
    @Req() req: any,
  ): Promise<MemberRankingResponseDto[]> {
    this.logger.log(`getMembers: sectionId=${sectionId} yearId=${yearId}`);
    return this.service.getMembers(
      sectionId,
      yearId,
      req.authorizationProfile ?? req.authorization,
    );
  }

  @Get()
  @AuthorizationResource({
    type: 'active_assignment',
    bind: [
      {
        kind: 'local_field',
        source: 'query',
        field: 'local_field_id',
        optional: true,
      },
      { kind: 'union', source: 'query', field: 'union_id', optional: true },
    ],
  })
  @RequirePermissions({
    permissions: [
      'section_rankings:read_club',
      'section_rankings:read_lf',
      'section_rankings:read_union',
      'section_rankings:read_division',
      'section_rankings:read_global',
    ],
    mode: 'any',
  })
  @ApiOperation({
    summary: 'List section rankings (paginated, RBAC scope-filtered)',
    description:
      'Returns a paginated list of section rankings filtered by the caller RBAC scope. ' +
      'Director-club callers see only sections in their own club. ' +
      'Global admins see all sections. ' +
      'Ordered by rank_position ASC NULLS LAST (sort=rank, default) or by composite_score_pct ASC NULLS LAST (sort=progress_asc). ' +
      "local_field_id, union_id and club_type_id narrow the caller's scope (ANDed); the territory ids are bound to the caller. " +
      '`summary` counts the filtered sections by score band.',
  })
  @ApiQuery({ name: 'year_id', required: true, type: Number })
  @ApiQuery({ name: 'club_id', required: false, type: Number })
  @ApiQuery({ name: 'local_field_id', required: false, type: Number })
  @ApiQuery({ name: 'union_id', required: false, type: Number })
  @ApiQuery({ name: 'club_type_id', required: false, type: Number })
  @ApiQuery({
    name: 'sort',
    required: false,
    enum: ['rank', 'progress_asc'],
  })
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiResponse({
    status: 200,
    description: 'Paginated list of section rankings',
    type: SectionRankingListResponseDto,
  })
  @ApiResponse({ status: 401, description: 'Missing or invalid JWT' })
  @ApiResponse({
    status: 403,
    description:
      'MEMBER_RANKING_SCOPE_DENIED — caller has no section_rankings permission',
  })
  async list(
    @Req() req: any,
    @Query('year_id', ParseIntPipe) yearId: number,
    @Query('club_id') clubIdRaw?: string,
    @Query('page') pageRaw?: string,
    @Query('limit') limitRaw?: string,
    @Query('local_field_id', new ParseIntPipe({ optional: true }))
    localFieldId?: number,
    @Query('union_id', new ParseIntPipe({ optional: true }))
    unionId?: number,
    @Query('club_type_id', new ParseIntPipe({ optional: true }))
    clubTypeId?: number,
    @Query('sort', new ParseEnumPipe(SECTION_RANKING_SORTS, { optional: true }))
    sort?: SectionRankingSort,
  ): Promise<SectionRankingListResponseDto> {
    this.logger.log(`list: yearId=${yearId} clubId=${clubIdRaw}`);
    return this.service.list({
      profile: req.authorizationProfile ?? req.authorization,
      clubId: clubIdRaw !== undefined ? Number(clubIdRaw) : undefined,
      yearId,
      page: pageRaw !== undefined ? Number(pageRaw) : 1,
      limit: limitRaw !== undefined ? Number(limitRaw) : 20,
      localFieldId,
      unionId,
      clubTypeId,
      sort,
    });
  }
}
