import { CamporeeDivisionReadOnlyGuard } from '../common/guards/camporee-division-read-only.guard';
import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Put,
  Query,
  Request,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import { JwtAuthGuard, PermissionsGuard } from '../common/guards';
import {
  AuthorizationResource,
  RequirePermissions,
} from '../common/decorators';
import { DEFAULT_UPLOAD_OPTIONS } from '../common/constants/upload-limits.constants';
import { ParseUuidParamPipe } from '../common/pipes/parse-uuid-param.pipe';
import {
  ALLOWED_MIME_TYPES,
  FileValidationPipe,
} from '../common/pipes/file-validation.pipe';
import { CamporeeEventsService } from './camporee-events.service';
import {
  CloneFromTemplateDto,
  CreateCamporeeEventDto,
  ListCamporeeEventsFilterDto,
  ReplaceCamporeeEventScheduleBlocksDto,
  ReplaceCamporeeEventStaffAssignmentsDto,
  ReorderCamporeeEventDto,
  UpdateCamporeeEventDto,
} from './dto';

@ApiTags('camporee-events')
@ApiBearerAuth()
@Controller()
@UseGuards(JwtAuthGuard, PermissionsGuard, CamporeeDivisionReadOnlyGuard)
export class CamporeeEventsController {
  constructor(private readonly service: CamporeeEventsService) {}

  @Get('camporee-event-types')
  @RequirePermissions('camporee_events:read')
  @AuthorizationResource({ type: 'global' })
  @ApiOperation({ summary: 'List active camporee event types for event forms' })
  async listEventTypes() {
    const data = await this.service.listEventTypes();
    return { status: 'success', data };
  }

  // =========================================================================
  // LOCAL CAMPOREE events
  // =========================================================================

  @Get('local-camporees/:camporeeId/events')
  @RequirePermissions('camporee_events:read')
  @AuthorizationResource({ type: 'camporee', idParam: 'camporeeId' })
  @ApiOperation({ summary: 'List events for a local camporee' })
  @ApiParam({ name: 'camporeeId', type: Number })
  async listLocalEvents(
    @Param('camporeeId', ParseIntPipe) camporeeId: number,
    @Query() filters: ListCamporeeEventsFilterDto,
    @Request() req: any,
  ) {
    const result = await this.service.listEvents(camporeeId, 'local', filters, {
      actorId: req.user.sub,
    });
    return { status: 'success', ...result };
  }

  @Get('local-camporees/:camporeeId/events/preview')
  @RequirePermissions('camporee_events:read')
  @AuthorizationResource({ type: 'camporee', idParam: 'camporeeId' })
  @ApiOperation({
    summary:
      'List app-safe event preview for a local camporee, hiding agenda until configured release',
  })
  @ApiParam({ name: 'camporeeId', type: Number })
  async previewLocalEvents(
    @Param('camporeeId', ParseIntPipe) camporeeId: number,
    @Query() filters: ListCamporeeEventsFilterDto,
    @Request() req: any,
  ) {
    const result = await this.service.listEvents(camporeeId, 'local', filters, {
      actorId: req.user.sub,
      allowManagerBypass: false,
    });
    return { status: 'success', ...result };
  }

  @Post('local-camporees/:camporeeId/events')
  @RequirePermissions('camporee_events:create')
  @AuthorizationResource({ type: 'camporee', idParam: 'camporeeId' })
  @ApiOperation({ summary: 'Create custom event for a local camporee' })
  @ApiParam({ name: 'camporeeId', type: Number })
  async createLocalEvent(
    @Param('camporeeId', ParseIntPipe) camporeeId: number,
    @Body() dto: CreateCamporeeEventDto,
    @Request() req: any,
  ) {
    const data = await this.service.createEvent(
      camporeeId,
      'local',
      dto,
      req.user.sub,
    );
    return { status: 'success', data };
  }

  @Post('local-camporees/:camporeeId/events/from-template/:templateId')
  @RequirePermissions('camporee_events:create')
  @AuthorizationResource({ type: 'camporee', idParam: 'camporeeId' })
  @ApiOperation({
    summary: 'Clone a template as an event for a local camporee',
  })
  @ApiParam({ name: 'camporeeId', type: Number })
  @ApiParam({ name: 'templateId', type: Number })
  async cloneLocalFromTemplate(
    @Param('camporeeId', ParseIntPipe) camporeeId: number,
    @Param('templateId', ParseIntPipe) templateId: number,
    @Body() dto: CloneFromTemplateDto,
    @Request() req: any,
  ) {
    const data = await this.service.createFromTemplate(
      camporeeId,
      'local',
      templateId,
      dto,
      req.user.sub,
    );
    return { status: 'success', data };
  }

  // =========================================================================
  // UNION CAMPOREE events
  // =========================================================================

  @Get('union-camporees/:camporeeId/events')
  @RequirePermissions('camporee_events:read')
  @AuthorizationResource({ type: 'union_camporee', idParam: 'camporeeId' })
  @ApiOperation({ summary: 'List events for a union camporee' })
  @ApiParam({ name: 'camporeeId', type: Number })
  async listUnionEvents(
    @Param('camporeeId', ParseIntPipe) camporeeId: number,
    @Query() filters: ListCamporeeEventsFilterDto,
    @Request() req: any,
  ) {
    const result = await this.service.listEvents(camporeeId, 'union', filters, {
      actorId: req.user.sub,
    });
    return { status: 'success', ...result };
  }

  @Get('union-camporees/:camporeeId/events/preview')
  @RequirePermissions('camporee_events:read')
  @AuthorizationResource({ type: 'union_camporee', idParam: 'camporeeId' })
  @ApiOperation({
    summary:
      'List app-safe event preview for a union camporee, hiding agenda until configured release',
  })
  @ApiParam({ name: 'camporeeId', type: Number })
  async previewUnionEvents(
    @Param('camporeeId', ParseIntPipe) camporeeId: number,
    @Query() filters: ListCamporeeEventsFilterDto,
    @Request() req: any,
  ) {
    const result = await this.service.listEvents(camporeeId, 'union', filters, {
      actorId: req.user.sub,
      allowManagerBypass: false,
    });
    return { status: 'success', ...result };
  }

  @Post('union-camporees/:camporeeId/events')
  @RequirePermissions('camporee_events:create')
  @AuthorizationResource({
    type: 'union_camporee',
    idParam: 'camporeeId',
    organizerOnly: true,
  })
  @ApiOperation({ summary: 'Create custom event for a union camporee' })
  @ApiParam({ name: 'camporeeId', type: Number })
  async createUnionEvent(
    @Param('camporeeId', ParseIntPipe) camporeeId: number,
    @Body() dto: CreateCamporeeEventDto,
    @Request() req: any,
  ) {
    const data = await this.service.createEvent(
      camporeeId,
      'union',
      dto,
      req.user.sub,
    );
    return { status: 'success', data };
  }

  @Post('union-camporees/:camporeeId/events/from-template/:templateId')
  @RequirePermissions('camporee_events:create')
  @AuthorizationResource({
    type: 'union_camporee',
    idParam: 'camporeeId',
    organizerOnly: true,
  })
  @ApiOperation({
    summary: 'Clone a template as an event for a union camporee',
  })
  @ApiParam({ name: 'camporeeId', type: Number })
  @ApiParam({ name: 'templateId', type: Number })
  async cloneUnionFromTemplate(
    @Param('camporeeId', ParseIntPipe) camporeeId: number,
    @Param('templateId', ParseIntPipe) templateId: number,
    @Body() dto: CloneFromTemplateDto,
    @Request() req: any,
  ) {
    const data = await this.service.createFromTemplate(
      camporeeId,
      'union',
      templateId,
      dto,
      req.user.sub,
    );
    return { status: 'success', data };
  }

  // =========================================================================
  // INSTANCE mutations (scope-independent)
  // =========================================================================

  @Get('camporee-events/:eventId')
  @RequirePermissions('camporee_events:read')
  @AuthorizationResource({ type: 'camporee_event', idParam: 'eventId' })
  @ApiOperation({ summary: 'Get a camporee event instance by ID' })
  @ApiParam({ name: 'eventId', type: Number })
  async getEvent(@Param('eventId', ParseIntPipe) eventId: number) {
    const data = await this.service.getEvent(eventId);
    return { status: 'success', data };
  }

  @Patch('camporee-events/:eventId')
  @RequirePermissions('camporee_events:update')
  @AuthorizationResource({ type: 'camporee_event', idParam: 'eventId' })
  @ApiOperation({ summary: 'Update a camporee event instance (overrides)' })
  @ApiParam({ name: 'eventId', type: Number })
  async updateEvent(
    @Param('eventId', ParseIntPipe) eventId: number,
    @Body() dto: UpdateCamporeeEventDto,
    @Request() req: any,
  ) {
    const data = await this.service.updateEvent(eventId, dto, req.user.sub);
    return { status: 'success', data };
  }

  @Get('camporee-events/:eventId/staff-assignments')
  @RequirePermissions('camporee_events:read')
  @AuthorizationResource({ type: 'camporee_event', idParam: 'eventId' })
  @ApiOperation({ summary: 'List staff assignments for a camporee event' })
  @ApiParam({ name: 'eventId', type: Number })
  async listEventStaffAssignments(
    @Param('eventId', ParseIntPipe) eventId: number,
  ) {
    const data = await this.service.listEventStaffAssignments(eventId);
    return { status: 'success', data };
  }

  @Put('camporee-events/:eventId/staff-assignments')
  @RequirePermissions('camporee_events:update')
  @AuthorizationResource({ type: 'camporee_event', idParam: 'eventId' })
  @ApiOperation({ summary: 'Replace staff assignments for a camporee event' })
  @ApiParam({ name: 'eventId', type: Number })
  async replaceEventStaffAssignments(
    @Param('eventId', ParseIntPipe) eventId: number,
    @Body() dto: ReplaceCamporeeEventStaffAssignmentsDto,
    @Request() req: any,
  ) {
    const data = await this.service.replaceEventStaffAssignments(
      eventId,
      dto,
      req.user.sub,
    );
    return { status: 'success', data };
  }

  @Put('camporee-events/:eventId/schedule-blocks')
  @RequirePermissions('camporee_events:update')
  @AuthorizationResource({ type: 'camporee_event', idParam: 'eventId' })
  @ApiOperation({
    summary:
      'Replace optional schedule blocks and club-section assignments for a camporee event',
  })
  @ApiParam({ name: 'eventId', type: Number })
  async replaceScheduleBlocks(
    @Param('eventId', ParseIntPipe) eventId: number,
    @Body() dto: ReplaceCamporeeEventScheduleBlocksDto,
    @Request() req: any,
  ) {
    const data = await this.service.replaceScheduleBlocks(
      eventId,
      dto,
      req.user.sub,
    );
    return { status: 'success', data };
  }

  @Get('camporee-events/:eventId/attachments')
  @RequirePermissions('camporee_events:read')
  @AuthorizationResource({ type: 'camporee_event', idParam: 'eventId' })
  @ApiOperation({
    summary: 'List attachments (images/PDFs) of a camporee event',
  })
  @ApiParam({ name: 'eventId', type: Number })
  async listEventAttachments(@Param('eventId', ParseIntPipe) eventId: number) {
    const data = await this.service.listAttachments(eventId);
    return { status: 'success', data };
  }

  @Post('camporee-events/:eventId/attachments')
  @RequirePermissions('camporee_events:update')
  @AuthorizationResource({ type: 'camporee_event', idParam: 'eventId' })
  @UseInterceptors(FileInterceptor('file', DEFAULT_UPLOAD_OPTIONS))
  @ApiOperation({
    summary:
      'Upload an attachment (JPG, PNG, WebP or PDF, max 10MB) to a camporee event',
  })
  @ApiParam({ name: 'eventId', type: Number })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      properties: { file: { type: 'string', format: 'binary' } },
    },
  })
  async uploadEventAttachment(
    @Param('eventId', ParseIntPipe) eventId: number,
    @UploadedFile(
      new FileValidationPipe({
        maxSize: 10 * 1024 * 1024,
        allowedMimeTypes: ALLOWED_MIME_TYPES.IMAGES_AND_DOCUMENTS,
      }),
    )
    file: Express.Multer.File,
    @Request() req: any,
  ) {
    const data = await this.service.uploadAttachment(
      eventId,
      file,
      req.user.sub,
    );
    return { status: 'success', data };
  }

  @Delete('camporee-events/:eventId/attachments/:attachmentId')
  @RequirePermissions('camporee_events:update')
  @AuthorizationResource({ type: 'camporee_event', idParam: 'eventId' })
  @ApiOperation({ summary: 'Soft delete an attachment of a camporee event' })
  @ApiParam({ name: 'eventId', type: Number })
  @ApiParam({ name: 'attachmentId', type: String })
  async deleteEventAttachment(
    @Param('eventId', ParseIntPipe) eventId: number,
    @Param('attachmentId', ParseUuidParamPipe) attachmentId: string,
    @Request() req: any,
  ) {
    const data = await this.service.deleteAttachment(
      eventId,
      attachmentId,
      req.user.sub,
    );
    return { status: 'success', data };
  }

  @Delete('camporee-events/:eventId')
  @RequirePermissions('camporee_events:delete')
  @AuthorizationResource({ type: 'camporee_event', idParam: 'eventId' })
  @ApiOperation({ summary: 'Soft delete a camporee event instance' })
  @ApiParam({ name: 'eventId', type: Number })
  async deleteEvent(
    @Param('eventId', ParseIntPipe) eventId: number,
    @Request() req: any,
  ) {
    const data = await this.service.deleteEvent(eventId, req.user.sub);
    return { status: 'success', data };
  }

  @Patch('camporee-events/:eventId/reorder')
  @RequirePermissions('camporee_events:update')
  @AuthorizationResource({ type: 'camporee_event', idParam: 'eventId' })
  @ApiOperation({
    summary: 'Update display_order of a camporee event instance',
  })
  @ApiParam({ name: 'eventId', type: Number })
  async reorderEvent(
    @Param('eventId', ParseIntPipe) eventId: number,
    @Body() dto: ReorderCamporeeEventDto,
    @Request() req: any,
  ) {
    const data = await this.service.reorderEvent(eventId, dto, req.user.sub);
    return { status: 'success', data };
  }
}
