import { Controller, Get, Param, Query, UseGuards } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import {
  Audit,
  AuthorizationResource,
  GlobalRoles,
  RequirePermissions,
} from '../common/decorators';
import {
  GlobalRolesGuard,
  JwtAuthGuard,
  PermissionsGuard,
} from '../common/guards';
import { AuditLogsService } from './audit-logs.service';
import {
  AdminAuditActorsDto,
  AdminAuditCountsDto,
  AdminAuditLogDetailWithPivotsDto,
  AdminAuditLogPageDto,
} from './dto/admin-audit-log.response.dto';
import {
  AdminAuditLogFiltersQueryDto,
  ListAdminAuditActorsQueryDto,
  ListAdminAuditLogsQueryDto,
} from './dto/list-admin-audit-logs.query.dto';
import { GlobalRole } from '../common/authorization/roles';

@ApiTags('admin-audit-logs')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, GlobalRolesGuard, PermissionsGuard)
@GlobalRoles(GlobalRole.SUPER_ADMIN)
@RequirePermissions('audit:read')
@AuthorizationResource({ type: 'global' })
@Audit({ skip: true })
@Controller('admin/audit-logs')
export class AdminAuditLogsController {
  constructor(private readonly auditLogs: AuditLogsService) {}

  @Get()
  @AuthorizationResource({
    type: 'global',
    bind: [{ kind: 'club', source: 'query', field: 'club_id', optional: true }],
  })
  @ApiOperation({
    summary: 'List global audit logs',
    description:
      'Super-admin only. Cursor-paginated newest first. List omits changes and request_context. No territorial scope.',
  })
  @ApiOkResponse({ type: AdminAuditLogPageDto })
  async list(@Query() query: ListAdminAuditLogsQueryDto) {
    const data = await this.auditLogs.listAdmin(query);
    return { status: 'success', data };
  }

  // Static routes go BEFORE `:id` or `counts` / `actors` would be read as an id.
  @Get('counts')
  @AuthorizationResource({
    type: 'global',
    bind: [{ kind: 'club', source: 'query', field: 'club_id', optional: true }],
  })
  @ApiOperation({
    summary: 'Audit log totals for the same filters as the list',
    description:
      'Super-admin only. Same filters as the list minus kind, limit and cursor: totals per kind, distinct people, denied rows and the account with most failed logins.',
  })
  @ApiOkResponse({ type: AdminAuditCountsDto })
  async counts(@Query() query: AdminAuditLogFiltersQueryDto) {
    const data = await this.auditLogs.countsAdmin(query);
    return { status: 'success', data };
  }

  @Get('actors')
  @ApiOperation({
    summary: 'Top actors of a period',
    description:
      'Super-admin only. Top 100 actors by number of rows in the period, plus how many rows have no actor.',
  })
  @ApiOkResponse({ type: AdminAuditActorsDto })
  async actors(@Query() query: ListAdminAuditActorsQueryDto) {
    const data = await this.auditLogs.listActorsAdmin(query);
    return { status: 'success', data };
  }

  @Get(':id')
  @ApiOperation({
    summary: 'Get one audit log',
    description:
      'Includes changes (domain events only), request_context and pivots (totals of rows sharing actor, target, entity, IP or correlation id). Never a request body.',
  })
  @ApiParam({ name: 'id', description: 'audit_log_id as decimal string' })
  @ApiOkResponse({ type: AdminAuditLogDetailWithPivotsDto })
  async getById(@Param('id') id: string) {
    const data = await this.auditLogs.getById(id);
    return { status: 'success', data };
  }
}
