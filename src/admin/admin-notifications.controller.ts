import {
  Body,
  Controller,
  Get,
  HttpStatus,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { Response } from 'express';
import {
  AuthorizationResource,
  GlobalRoles,
  RequirePermissions,
} from '../common/decorators';
import { SkipPermissions } from '../common/decorators/skip-permissions.decorator';
import { JwtAuthGuard, GlobalRolesGuard } from '../common/guards';
import {
  AdminComposeNotificationDto,
  AdminNotificationAudienceQueryDto,
  AdminNotificationAutoGroupParamsDto,
  AdminNotificationCategoryHistoryQueryDto,
  AdminNotificationCategoryImpactQueryDto,
  AdminNotificationDestinationsQueryDto,
  AdminNotificationPeopleQueryDto,
  AdminNotificationRecipientsQueryDto,
  AdminNotificationSendsQueryDto,
  AdminNotificationSummaryQueryDto,
  AdminSendToTerritoryDto,
  AdminSendToUserDto,
  NotificationCategorySettingDto,
  NotificationStatsQueryDto,
  NotificationStatsResponseDto,
  PatchNotificationCategorySettingDto,
} from './dto';
import { AdminNotificationsService } from './admin-notifications.service';
import { NotificationCategorySettingsService } from '../notifications/notification-category-settings.service';
import { NotificationAudienceService } from '../notifications/audience/notification-audience.service';
import { NotificationHistoryService } from '../notifications/history/notification-history.service';
import { AdminNotificationSendsService } from '../notifications/sends/admin-notification-sends.service';
import type { AdminDispatchResult } from '../notifications/notifications.service';
import { GlobalRole } from '../common/authorization/roles';
import type { ResolvedAuthorizationProfile } from '../common/services/authorization-context.service';

type AdminRequest = {
  user: { sub: string };
  authorizationProfile?: ResolvedAuthorizationProfile;
};

/**
 * Notificaciones V2 (panel). Only super-admin, admin and assistant-admin
 * (alias of admin) pass the class gate. Reads need
 * `notifications:read_history`; sends to one person `notifications:send`;
 * «Por territorio y rol» / «Todos» `notifications:broadcast`. Category
 * switches keep the global-role gate only.
 */
@ApiTags('admin-notifications')
@ApiBearerAuth()
@Controller('admin/notifications')
@UseGuards(JwtAuthGuard, GlobalRolesGuard)
@GlobalRoles(GlobalRole.ADMIN, GlobalRole.SUPER_ADMIN)
export class AdminNotificationsController {
  constructor(
    private readonly adminNotificationsService: AdminNotificationsService,
    private readonly categorySettingsService: NotificationCategorySettingsService,
    private readonly audience: NotificationAudienceService,
    private readonly history: NotificationHistoryService,
    private readonly sends: AdminNotificationSendsService,
  ) {}

  private viewer(req: AdminRequest) {
    return this.audience.resolveViewer(req.authorizationProfile, req.user.sub);
  }

  @Get('stats')
  @RequirePermissions('notifications:read_history')
  @AuthorizationResource({ type: 'global' })
  @ApiOperation({
    summary: 'FCM notification delivery metrics for administrators (legacy)',
    description:
      'Returns active/inactive FCM token counts and a per-day delivery success rate. ' +
      'Kept this round; the V2 panel reads /sends/summary.',
  })
  @ApiOkResponse({
    description: 'Notification delivery stats',
    type: NotificationStatsResponseDto,
  })
  @ApiResponse({ status: 401, description: 'Missing or invalid JWT' })
  @ApiResponse({
    status: 403,
    description: 'Not an admin, or missing notifications:read_history',
  })
  async getStats(
    @Query() query: NotificationStatsQueryDto,
  ): Promise<NotificationStatsResponseDto> {
    return this.adminNotificationsService.getStats(query);
  }

  // ---------------------------------------------------------------------------
  // Reads
  // ---------------------------------------------------------------------------

  @Get('sends')
  @RequirePermissions('notifications:read_history')
  @AuthorizationResource({ type: 'global' })
  @ApiOperation({
    summary: 'Day-grouped sends (manual and automatic) in the viewer territory',
  })
  async listSends(
    @Query() query: AdminNotificationSendsQueryDto,
    @Req() req: AdminRequest,
  ) {
    return this.history.listSends(await this.viewer(req), query);
  }

  @Get('sends/summary')
  @RequirePermissions('notifications:read_history')
  @AuthorizationResource({ type: 'global' })
  @ApiOperation({ summary: 'Manual sends summary («Últimos 30 días»)' })
  async sendsSummary(
    @Query() query: AdminNotificationSummaryQueryDto,
    @Req() req: AdminRequest,
  ) {
    return this.history.summary(await this.viewer(req), query.days ?? 30);
  }

  @Get('sends/:logId')
  @RequirePermissions('notifications:read_history')
  @AuthorizationResource({ type: 'global' })
  @ApiOperation({ summary: 'Manual send sheet' })
  @ApiResponse({ status: 404, description: 'NOTIF_NOT_FOUND' })
  async getSend(
    @Param('logId', ParseIntPipe) logId: number,
    @Req() req: AdminRequest,
  ) {
    return this.history.getSend(await this.viewer(req), logId);
  }

  @Get('sends/:logId/recipients')
  @RequirePermissions('notifications:read_history')
  @AuthorizationResource({ type: 'global' })
  @ApiOperation({ summary: 'Recipients of a manual send in the viewer scope' })
  async getSendRecipients(
    @Param('logId', ParseIntPipe) logId: number,
    @Query() query: AdminNotificationRecipientsQueryDto,
    @Req() req: AdminRequest,
  ) {
    return this.history.recipients(await this.viewer(req), logId, query);
  }

  @Get('auto/:day/:source')
  @RequirePermissions('notifications:read_history')
  @AuthorizationResource({ type: 'global' })
  @ApiOperation({ summary: 'Automatic group sheet (one source on one day)' })
  @ApiResponse({ status: 400, description: 'NOTIF_SOURCE_INVALID' })
  @ApiResponse({ status: 404, description: 'NOTIF_NOT_FOUND' })
  async getAutoGroup(
    @Param() params: AdminNotificationAutoGroupParamsDto,
    @Req() req: AdminRequest,
  ) {
    return this.history.autoGroup(
      await this.viewer(req),
      params.day,
      params.source,
    );
  }

  // ---------------------------------------------------------------------------
  // Compose helpers
  // ---------------------------------------------------------------------------

  @Get('audience')
  @RequirePermissions('notifications:broadcast')
  @AuthorizationResource({ type: 'global' })
  @ApiOperation({ summary: 'People a territory or «Todos» send would reach' })
  async audiencePreview(
    @Query() query: AdminNotificationAudienceQueryDto,
    @Req() req: AdminRequest,
  ) {
    const viewer = await this.viewer(req);
    if (query.kind === 'all') {
      const preview = await this.audience.allPreview(viewer);
      return {
        people: preview.people,
        with_app: preview.with_app,
        inbox_only: Math.max(preview.people - preview.with_app, 0),
        by_audience: null,
      };
    }
    const level = query.level!;
    const id = query.id!;
    const node = await this.audience.loadNodeInScope(viewer, level, id);
    const preview = await this.audience.territoryPreview(
      node,
      { level, id, clubTypeId: query.club_type_id },
      query.audience,
    );
    return {
      people: preview.people,
      with_app: preview.with_app,
      inbox_only: Math.max(preview.people - preview.with_app, 0),
      by_audience: preview.by_audience,
    };
  }

  @Get('destinations')
  @RequirePermissions('notifications:broadcast')
  @AuthorizationResource({ type: 'global' })
  @ApiOperation({ summary: 'Node picker of «Por territorio y rol»' })
  async destinations(
    @Query() query: AdminNotificationDestinationsQueryDto,
    @Req() req: AdminRequest,
  ) {
    return this.audience.destinations(
      await this.viewer(req),
      query.level,
      query.id,
    );
  }

  @Get('people')
  @RequirePermissions('notifications:send')
  @AuthorizationResource({ type: 'global' })
  @ApiOperation({
    summary: '«Nombre, correo o club» search in the viewer scope',
  })
  async people(
    @Query() query: AdminNotificationPeopleQueryDto,
    @Req() req: AdminRequest,
  ) {
    return this.audience.searchPeople(
      await this.viewer(req),
      query.q,
      query.limit ?? 10,
    );
  }

  // ---------------------------------------------------------------------------
  // Sends (201; 200 when `client_request_id` repeats)
  // ---------------------------------------------------------------------------

  private sendResponse(result: AdminDispatchResult, res: Response) {
    res.status(result.repeated ? HttpStatus.OK : HttpStatus.CREATED);
    return {
      log_id: result.log_id,
      people: result.people,
      queued: result.queued,
    };
  }

  @Post('sends/user')
  @RequirePermissions('notifications:send')
  @AuthorizationResource({ type: 'global' })
  @ApiOperation({ summary: 'Send to one person in the sender territory' })
  async sendToUser(
    @Body() dto: AdminSendToUserDto,
    @Req() req: AdminRequest,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.sends.sendToUser(await this.viewer(req), dto);
    return this.sendResponse(result, res);
  }

  @Post('sends/territory')
  @RequirePermissions('notifications:broadcast')
  @AuthorizationResource({ type: 'global' })
  @ApiOperation({ summary: 'Send «Por territorio y rol»' })
  async sendToTerritory(
    @Body() dto: AdminSendToTerritoryDto,
    @Req() req: AdminRequest,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.sends.sendToTerritory(
      await this.viewer(req),
      dto,
    );
    return this.sendResponse(result, res);
  }

  @Post('sends/all')
  @RequirePermissions('notifications:broadcast')
  @AuthorizationResource({ type: 'global' })
  @ApiOperation({ summary: 'Send «Todos» (the sender territory, S1)' })
  async sendToAll(
    @Body() dto: AdminComposeNotificationDto,
    @Req() req: AdminRequest,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.sends.sendToAll(await this.viewer(req), dto);
    return this.sendResponse(result, res);
  }

  // ---------------------------------------------------------------------------
  // Automatic notices (global-role gate only)
  // ---------------------------------------------------------------------------

  @Get('categories')
  @SkipPermissions()
  @ApiOperation({
    summary: 'List global notification category delivery settings',
    description:
      'Additive fields: legacy, legacy_target, sources, reach, sent_30d, last_change.',
  })
  @ApiOkResponse({
    description: 'Notification category settings',
    type: NotificationCategorySettingDto,
    isArray: true,
  })
  async listCategorySettings() {
    return this.categorySettingsService.listCategoryRows();
  }

  @Get('categories/:category/impact')
  @SkipPermissions()
  @ApiOperation({ summary: 'People affected by switching a category' })
  @ApiResponse({ status: 400, description: 'NOTIF_INVALID_CATEGORY' })
  async categoryImpact(
    @Param('category') category: string,
    @Query() query: AdminNotificationCategoryImpactQueryDto,
  ) {
    return this.categorySettingsService.impact(
      category,
      query.field,
      query.value,
    );
  }

  @Get('categories/:category/history')
  @SkipPermissions()
  @ApiOperation({ summary: 'Audited changes of a category switch' })
  @ApiResponse({ status: 400, description: 'NOTIF_INVALID_CATEGORY' })
  async categoryHistory(
    @Param('category') category: string,
    @Query() query: AdminNotificationCategoryHistoryQueryDto,
  ) {
    return this.categorySettingsService.categoryHistory(
      category,
      query.limit ?? 20,
    );
  }

  @Patch('categories')
  @SkipPermissions()
  @ApiOperation({
    summary: 'Update a notification category delivery setting (audited)',
  })
  @ApiOkResponse({
    description: 'Updated notification category settings',
    type: NotificationCategorySettingDto,
    isArray: true,
  })
  async patchCategorySetting(
    @Body() dto: PatchNotificationCategorySettingDto,
    @Req() req: AdminRequest,
  ): Promise<NotificationCategorySettingDto[]> {
    return this.adminNotificationsService.patchCategorySetting(
      req.user.sub,
      dto.category,
      {
        mobileEnabled: dto.mobileEnabled,
        defaultEnabled: dto.defaultEnabled,
      },
    );
  }
}
