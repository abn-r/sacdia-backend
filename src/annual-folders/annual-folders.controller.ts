import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { ParseUuidParamPipe } from '../common/pipes/parse-uuid-param.pipe';
import { FileInterceptor } from '@nestjs/platform-express';
import { DEFAULT_UPLOAD_OPTIONS } from '../common/constants/upload-limits.constants';
import 'multer';
import {
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import {
  FileValidationPipe,
  ALLOWED_MIME_TYPES,
} from '../common/pipes/file-validation.pipe';
import { AnnualFoldersService } from './annual-folders.service';
import {
  CopyTemplateDto,
  CreateTemplateDto,
  CreateTemplateSectionDto,
  UpdateTemplateDto,
  UpdateTemplateSectionDto,
  UploadEvidenceDto,
  UpdateEvidenceDto,
} from './dto';
import {
  AuthorizationResource,
  CurrentUser,
  RequirePermissions,
} from '../common/decorators';
import { JwtAuthGuard, PermissionsGuard } from '../common/guards';

type CurrentUserPayload = {
  sub: string;
};

function parseOptionalBoolean(value?: string): boolean | undefined {
  if (value === undefined || value === '') return undefined;
  if (value === 'true') return true;
  if (value === 'false') return false;
  return undefined;
}

// ========================================
// TEMPLATE MANAGEMENT (Admin)
// ========================================

@ApiTags('Annual Evidence Folders - Templates')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@AuthorizationResource({ type: 'global' })
@Controller('annual-folders/templates')
export class AnnualFolderTemplatesController {
  constructor(private readonly service: AnnualFoldersService) {}

  @Post()
  @RequirePermissions('annual_folder_templates:create')
  @ApiOperation({ summary: 'Create folder template for a club type and year' })
  @ApiResponse({ status: 201, description: 'Template created' })
  @ApiResponse({
    status: 409,
    description: 'Template already exists for this combination',
  })
  async createTemplate(
    @Body() dto: CreateTemplateDto,
    @CurrentUser() user: CurrentUserPayload,
  ) {
    const data = await this.service.createTemplate(dto, user.sub);
    return { status: 'success', data };
  }

  @Get(':templateId')
  @RequirePermissions('annual_folder_templates:read')
  @ApiOperation({ summary: 'Get template by ID with all sections' })
  @ApiParam({ name: 'templateId', description: 'Template UUID' })
  @ApiResponse({ status: 200, description: 'Template details' })
  @ApiResponse({ status: 404, description: 'Template not found' })
  async getTemplate(
    @Param('templateId', ParseUuidParamPipe) templateId: string,
  ) {
    const data = await this.service.getTemplate(templateId);
    return { status: 'success', data };
  }

  @Get()
  @RequirePermissions('annual_folder_templates:read')
  @ApiOperation({
    summary: 'List templates or get template by club type and year',
    description:
      'Without query params returns the admin template list. With club_type_id and year_id returns the active matching template for backward compatibility.',
  })
  @ApiQuery({
    name: 'club_type_id',
    required: false,
    description: 'Club type ID',
    example: 2,
  })
  @ApiQuery({
    name: 'year_id',
    required: false,
    description: 'Ecclesiastical year ID',
    example: 1,
  })
  @ApiQuery({
    name: 'active',
    required: false,
    description: 'Filter by active status when listing templates',
    example: true,
  })
  @ApiResponse({ status: 200, description: 'Template list or template detail' })
  @ApiResponse({
    status: 404,
    description: 'Template not found when club_type_id + year_id are provided',
  })
  async listTemplatesOrGetByClubTypeAndYear(
    @Query('club_type_id', new ParseIntPipe({ optional: true }))
    clubTypeId?: number,
    @Query('year_id', new ParseIntPipe({ optional: true })) yearId?: number,
    @Query('active') active?: string,
  ) {
    const hasLookup = clubTypeId !== undefined || yearId !== undefined;
    if (hasLookup) {
      if (clubTypeId === undefined || yearId === undefined) {
        const data = await this.service.listTemplates({
          club_type_id: clubTypeId,
          ecclesiastical_year_id: yearId,
          active: parseOptionalBoolean(active),
        });
        return { status: 'success', data };
      }

      const data = await this.service.getTemplateByClubTypeAndYear(
        clubTypeId,
        yearId,
      );
      return { status: 'success', data };
    }

    const data = await this.service.listTemplates({
      active: parseOptionalBoolean(active),
    });
    return { status: 'success', data };
  }

  @Patch(':templateId')
  @RequirePermissions('annual_folder_templates:update')
  @ApiOperation({ summary: 'Update annual folder template metadata' })
  @ApiParam({ name: 'templateId', description: 'Template UUID' })
  @ApiResponse({ status: 200, description: 'Template updated' })
  @ApiResponse({ status: 404, description: 'Template not found' })
  async updateTemplate(
    @Param('templateId', ParseUuidParamPipe) templateId: string,
    @Body() dto: UpdateTemplateDto,
    @CurrentUser() user: CurrentUserPayload,
  ) {
    const data = await this.service.updateTemplate(templateId, dto, user.sub);
    return { status: 'success', data };
  }

  @Post(':templateId/copy')
  @RequirePermissions('annual_folder_templates:create')
  @ApiOperation({ summary: 'Copy an annual folder template as a draft' })
  @ApiParam({ name: 'templateId', description: 'Source template UUID' })
  @ApiResponse({ status: 201, description: 'Template draft copied' })
  @ApiResponse({ status: 404, description: 'Template not found' })
  async copyTemplate(
    @Param('templateId', ParseUuidParamPipe) templateId: string,
    @Body() dto: CopyTemplateDto,
    @CurrentUser() user: CurrentUserPayload,
  ) {
    const data = await this.service.copyTemplate(templateId, dto, user.sub);
    return { status: 'success', data };
  }

  @Post(':templateId/sections')
  @RequirePermissions('annual_folder_templates:update')
  @ApiOperation({ summary: 'Add section to template' })
  @ApiParam({ name: 'templateId', description: 'Template UUID' })
  @ApiResponse({ status: 201, description: 'Section added' })
  @ApiResponse({ status: 404, description: 'Template not found' })
  async addSection(
    @Param('templateId', ParseUuidParamPipe) templateId: string,
    @Body() dto: CreateTemplateSectionDto,
    @CurrentUser() user: CurrentUserPayload,
  ) {
    const data = await this.service.addTemplateSection(
      templateId,
      dto,
      user.sub,
    );
    return { status: 'success', data };
  }

  @Patch('sections/:templateSectionId')
  @RequirePermissions('annual_folder_templates:update')
  @ApiOperation({ summary: 'Update template section' })
  @ApiParam({ name: 'templateSectionId', description: 'Section UUID' })
  @ApiResponse({ status: 200, description: 'Section updated' })
  @ApiResponse({ status: 404, description: 'Section not found' })
  async updateSection(
    @Param('templateSectionId', ParseUuidParamPipe) sectionId: string,
    @Body() dto: UpdateTemplateSectionDto,
    @CurrentUser() user: CurrentUserPayload,
  ) {
    const data = await this.service.updateTemplateSection(
      sectionId,
      dto,
      user.sub,
    );
    return { status: 'success', data };
  }

  @Delete('sections/:templateSectionId')
  @RequirePermissions('annual_folder_templates:delete')
  @ApiOperation({ summary: 'Remove template section' })
  @ApiParam({ name: 'templateSectionId', description: 'Section UUID' })
  @ApiResponse({ status: 200, description: 'Section deleted' })
  @ApiResponse({ status: 404, description: 'Section not found' })
  @ApiResponse({ status: 409, description: 'Section has evidences' })
  async removeSection(
    @Param('templateSectionId', ParseUuidParamPipe) sectionId: string,
    @CurrentUser() user: CurrentUserPayload,
  ) {
    const data = await this.service.removeTemplateSection(sectionId, user.sub);
    return { status: 'success', ...data };
  }

  @Delete(':templateId')
  @RequirePermissions('annual_folder_templates:delete')
  @ApiOperation({ summary: 'Delete a draft annual folder template' })
  @ApiParam({ name: 'templateId', description: 'Template UUID' })
  @ApiResponse({ status: 200, description: 'Template draft deleted' })
  @ApiResponse({ status: 400, description: 'Template is not a draft' })
  @ApiResponse({ status: 404, description: 'Template not found' })
  @ApiResponse({ status: 409, description: 'Template has generated folders' })
  async removeTemplate(
    @Param('templateId', ParseUuidParamPipe) templateId: string,
    @CurrentUser() user: CurrentUserPayload,
  ) {
    const data = await this.service.removeTemplate(templateId, user.sub);
    return { status: 'success', ...data };
  }
}

// ========================================
// ANNUAL FOLDER OPERATIONS (Club level)
// ========================================

@ApiTags('Annual Evidence Folders')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@AuthorizationResource({ type: 'active_assignment' })
@Controller('annual-folders')
export class AnnualFoldersController {
  constructor(private readonly service: AnnualFoldersService) {}

  @Post('enrollments/:enrollmentId')
  @RequirePermissions('evidence_folders:update')
  @ApiOperation({
    summary: 'Create annual evidence folder for a club enrollment',
  })
  @ApiParam({ name: 'enrollmentId', description: 'Club enrollment UUID' })
  @ApiResponse({ status: 201, description: 'Annual Evidence Folder created' })
  @ApiResponse({ status: 404, description: 'Enrollment or template not found' })
  @ApiResponse({
    status: 409,
    description: 'Folder already exists for enrollment',
  })
  async createFolderForEnrollment(
    @Param('enrollmentId', ParseUuidParamPipe) enrollmentId: string,
    @CurrentUser() user: CurrentUserPayload,
  ) {
    const data = await this.service.createFolderForEnrollment(
      enrollmentId,
      user.sub,
    );
    return { status: 'success', data };
  }

  // Read-only roles (division) hold `annual_folders:read` instead of
  // `annual_folders:evaluate`: they see the queue and cannot write.
  @Get('evaluation/queue')
  @RequirePermissions({
    permissions: ['annual_folders:evaluate', 'annual_folders:read'],
    mode: 'any',
  })
  @AuthorizationResource({ type: 'global' })
  @ApiOperation({
    summary: 'List annual evidence folders available for evaluation',
    description:
      'Returns a paginated, human-readable queue so evaluators can find folders by club, section, field, template, or year instead of by UUID. ' +
      'Each folder is in exactly one situation (cerrada > por_evaluar > en_union > con_el_club > lista_para_cerrar). ' +
      'The response carries `counts` per situation, computed with every filter except `situation`.',
  })
  @ApiQuery({
    name: 'situation',
    required: false,
    enum: [
      'por_evaluar',
      'en_union',
      'con_el_club',
      'lista_para_cerrar',
      'cerrada',
    ],
    description: 'Exclusive situation of the folder. Default: por_evaluar',
  })
  @ApiQuery({
    name: 'search',
    required: false,
    description:
      'Search by club, section, local field, union, template, or type',
  })
  @ApiQuery({
    name: 'status',
    required: false,
    enum: ['needs_review', 'submitted', 'preapproved', 'evaluated', 'all'],
    description:
      'Legacy queue filter, used only when `situation` is not sent. Default: needs_review',
  })
  @ApiQuery({
    name: 'folder_status',
    required: false,
    enum: ['open', 'submitted', 'under_evaluation', 'evaluated', 'closed'],
    description: 'Actual folder status filter',
  })
  @ApiQuery({ name: 'union_id', required: false, type: Number })
  @ApiQuery({ name: 'local_field_id', required: false, type: Number })
  @ApiQuery({ name: 'club_type_id', required: false, type: Number })
  @ApiQuery({ name: 'year_id', required: false, type: Number })
  @ApiQuery({ name: 'created_from', required: false, type: String })
  @ApiQuery({ name: 'created_to', required: false, type: String })
  @ApiQuery({ name: 'submitted_from', required: false, type: String })
  @ApiQuery({ name: 'submitted_to', required: false, type: String })
  @ApiQuery({ name: 'progress_min', required: false, type: Number })
  @ApiQuery({ name: 'progress_max', required: false, type: Number })
  @ApiQuery({
    name: 'page',
    required: false,
    type: Number,
    description: 'Page number. Default: 1',
  })
  @ApiQuery({
    name: 'limit',
    required: false,
    type: Number,
    description: 'Results per page. Default: 25, max: 100',
  })
  @ApiResponse({
    status: 200,
    description:
      'Evaluation queue. Each item carries `oldest_submitted_at` (oldest submission among SUBMITTED and PREAPPROVED_LF sections), ' +
      '`missing_required_sections_count` (required template sections still missing or PENDING) and `closed_at` (null unless closed).',
  })
  @ApiResponse({
    status: 400,
    description:
      'Invalid `situation` value (ANNUAL_FOLDER_QUEUE_SITUATION_INVALID)',
  })
  @ApiResponse({
    status: 403,
    description:
      'Missing annual_folders:evaluate or annual_folders:read permission',
  })
  async getEvaluationQueue(
    @CurrentUser() user: CurrentUserPayload,
    @Query('search') search?: string,
    @Query('situation') situation?: string,
    @Query('status')
    status?: 'needs_review' | 'submitted' | 'preapproved' | 'evaluated' | 'all',
    @Query('folder_status') folderStatus?: string,
    @Query('union_id', new ParseIntPipe({ optional: true })) unionId?: number,
    @Query('local_field_id', new ParseIntPipe({ optional: true }))
    localFieldId?: number,
    @Query('club_type_id', new ParseIntPipe({ optional: true }))
    clubTypeId?: number,
    @Query('year_id', new ParseIntPipe({ optional: true })) yearId?: number,
    @Query('created_from') createdFrom?: string,
    @Query('created_to') createdTo?: string,
    @Query('submitted_from') submittedFrom?: string,
    @Query('submitted_to') submittedTo?: string,
    @Query('progress_min', new ParseIntPipe({ optional: true }))
    progressMin?: number,
    @Query('progress_max', new ParseIntPipe({ optional: true }))
    progressMax?: number,
    @Query('page', new ParseIntPipe({ optional: true })) page?: number,
    @Query('limit', new ParseIntPipe({ optional: true })) limit?: number,
  ) {
    const data = await this.service.getEvaluationQueue(user.sub, {
      search,
      situation: situation?.trim() || undefined,
      status,
      folder_status: folderStatus,
      union_id: unionId,
      local_field_id: localFieldId,
      club_type_id: clubTypeId,
      year_id: yearId,
      created_from: createdFrom,
      created_to: createdTo,
      submitted_from: submittedFrom,
      submitted_to: submittedTo,
      progress_min: progressMin,
      progress_max: progressMax,
      page,
      limit,
    });
    return { status: 'success', data };
  }

  @Get(':folderId')
  @RequirePermissions('evidence_folders:read')
  @ApiOperation({
    summary: 'Get annual evidence folder with sections and evidences',
  })
  @ApiParam({ name: 'folderId', description: 'Annual Evidence Folder UUID' })
  @ApiResponse({
    status: 200,
    description: 'Folder details',
    schema: {
      example: {
        status: 'success',
        data: {
          annual_folder_id: '3fa85f64-5717-4562-b3fc-2c963f66afa6',
          status: 'open',
          submitted_at: null,
          closed_at: null,
          evaluated_at: null,
          created_at: '2026-04-14T10:00:00.000Z',
          total_earned_points: 0,
          total_max_points: 100,
          progress_percentage: 0,
          local_camporee_id: 5,
          union_camporee_id: null,
          requires_union_confirmation: false,
          club_enrollment: {},
          template: {},
          sections: [],
          total_sections: 0,
          total_evidences: 0,
        },
      },
    },
  })
  @ApiResponse({ status: 404, description: 'Folder not found' })
  async getFolder(
    @Param('folderId', ParseUuidParamPipe) folderId: string,
    @CurrentUser() user: CurrentUserPayload,
  ) {
    const data = await this.service.getFolder(folderId, user.sub);
    return { status: 'success', data };
  }

  @Get('by-enrollment/:enrollmentId')
  @RequirePermissions('evidence_folders:read')
  @ApiOperation({ summary: 'Get annual evidence folder by enrollment ID' })
  @ApiParam({ name: 'enrollmentId', description: 'Club enrollment UUID' })
  @ApiResponse({
    status: 200,
    description: 'Folder details',
    schema: {
      example: {
        status: 'success',
        data: {
          annual_folder_id: '3fa85f64-5717-4562-b3fc-2c963f66afa6',
          status: 'open',
          submitted_at: null,
          closed_at: null,
          evaluated_at: null,
          created_at: '2026-04-14T10:00:00.000Z',
          total_earned_points: 0,
          total_max_points: 100,
          progress_percentage: 0,
          local_camporee_id: null,
          union_camporee_id: 12,
          requires_union_confirmation: true,
          club_enrollment: {},
          template: {},
          sections: [],
          total_sections: 0,
          total_evidences: 0,
        },
      },
    },
  })
  @ApiResponse({ status: 404, description: 'Folder not found for enrollment' })
  async getFolderByEnrollment(
    @Param('enrollmentId', ParseUuidParamPipe) enrollmentId: string,
    @CurrentUser() user: CurrentUserPayload,
  ) {
    const data = await this.service.getFolderByEnrollment(
      enrollmentId,
      user.sub,
    );
    return { status: 'success', data };
  }

  @Post(':folderId/sections/:templateSectionId/evidences')
  @RequirePermissions('evidence_folders:update')
  @UseInterceptors(FileInterceptor('file', DEFAULT_UPLOAD_OPTIONS))
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'Upload evidence to a folder section' })
  @ApiParam({ name: 'folderId', description: 'Annual Evidence Folder UUID' })
  @ApiParam({ name: 'templateSectionId', description: 'Template section UUID' })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file'],
      properties: {
        file: {
          type: 'string',
          format: 'binary',
          description: 'Evidence file (image or PDF, max 5MB)',
        },
        notes: {
          type: 'string',
          description: 'Optional notes about the evidence',
          example: 'Acta de la reunión del 15 de enero',
        },
      },
    },
  })
  @ApiResponse({ status: 201, description: 'Evidence uploaded' })
  @ApiResponse({
    status: 400,
    description: 'Folder is not open or invalid file',
  })
  @ApiResponse({ status: 404, description: 'Folder or section not found' })
  async uploadEvidence(
    @Param('folderId', ParseUuidParamPipe) folderId: string,
    @Param('templateSectionId', ParseUuidParamPipe) sectionId: string,
    @UploadedFile(
      new FileValidationPipe({
        allowedMimeTypes: ALLOWED_MIME_TYPES.IMAGES_AND_DOCUMENTS,
      }),
    )
    file: Express.Multer.File,
    @Body() dto: UploadEvidenceDto,
    @CurrentUser() user: CurrentUserPayload,
  ) {
    const data = await this.service.uploadEvidence(
      folderId,
      sectionId,
      dto,
      user.sub,
      file,
    );
    return { status: 'success', data };
  }

  @Patch('evidences/:evidenceId')
  @RequirePermissions('evidence_folders:update')
  @ApiOperation({ summary: 'Update evidence metadata' })
  @ApiParam({ name: 'evidenceId', description: 'Evidence UUID' })
  @ApiResponse({ status: 200, description: 'Evidence updated' })
  @ApiResponse({ status: 400, description: 'Folder is not open' })
  @ApiResponse({ status: 404, description: 'Evidence not found' })
  async updateEvidence(
    @Param('evidenceId', ParseUuidParamPipe) evidenceId: string,
    @Body() dto: UpdateEvidenceDto,
    @CurrentUser() user: CurrentUserPayload,
  ) {
    const data = await this.service.updateEvidence(evidenceId, dto, user.sub);
    return { status: 'success', data };
  }

  @Delete('evidences/:evidenceId')
  @RequirePermissions('evidence_folders:update')
  @ApiOperation({ summary: 'Delete evidence' })
  @ApiParam({ name: 'evidenceId', description: 'Evidence UUID' })
  @ApiResponse({ status: 200, description: 'Evidence deleted' })
  @ApiResponse({ status: 400, description: 'Folder is not open' })
  @ApiResponse({ status: 404, description: 'Evidence not found' })
  async deleteEvidence(
    @Param('evidenceId', ParseUuidParamPipe) evidenceId: string,
    @CurrentUser() user: CurrentUserPayload,
  ) {
    const data = await this.service.deleteEvidence(evidenceId, user.sub);
    return { status: 'success', ...data };
  }

  /**
   * Section status — club user or coordinator read operation.
   * Returns the current snapshot for one section: evidence count,
   * submission record (if any), and evaluation record (if any).
   */
  @Get(':folderId/sections/:templateSectionId/status')
  @RequirePermissions('evidence_folders:read')
  @ApiOperation({
    summary:
      'Get the current status of a single section within an annual evidence folder',
    description:
      'Returns section metadata, evidence count, submission record (if submitted), and evaluation record (if evaluated). Useful for the Flutter app to show per-section progress.',
  })
  @ApiParam({ name: 'folderId', description: 'Annual Evidence Folder UUID' })
  @ApiParam({ name: 'templateSectionId', description: 'Template section UUID' })
  @ApiResponse({ status: 200, description: 'Section status snapshot' })
  @ApiResponse({ status: 404, description: 'Folder or section not found' })
  async getSectionStatus(
    @Param('folderId', ParseUuidParamPipe) folderId: string,
    @Param('templateSectionId', ParseUuidParamPipe) sectionId: string,
    @CurrentUser() user: CurrentUserPayload,
  ) {
    const data = await this.service.getSectionStatus(
      folderId,
      sectionId,
      user.sub,
    );
    return { status: 'success', data };
  }

  /**
   * Per-section submit — club user operation.
   * Marks a single section as submitted. The folder-level status is NOT changed.
   * The Flutter app should call this after uploading evidence for each section.
   */
  @Post(':folderId/sections/:templateSectionId/submit')
  @RequirePermissions('evidence_folders:update')
  @ApiOperation({
    summary: 'Submit a single section of an annual evidence folder',
    description:
      'Club-user operation. Records that the user has finished uploading evidence for this section. Does NOT change the overall folder status.',
  })
  @ApiParam({ name: 'folderId', description: 'Annual Evidence Folder UUID' })
  @ApiParam({ name: 'templateSectionId', description: 'Template section UUID' })
  @ApiResponse({ status: 201, description: 'Section submitted' })
  @ApiResponse({
    status: 400,
    description: 'Folder is not open or section has no evidence',
  })
  @ApiResponse({ status: 404, description: 'Folder or section not found' })
  async submitSection(
    @Param('folderId', ParseUuidParamPipe) folderId: string,
    @Param('templateSectionId', ParseUuidParamPipe) sectionId: string,
    @CurrentUser() user: CurrentUserPayload,
  ) {
    const data = await this.service.submitSection(
      folderId,
      sectionId,
      user.sub,
    );
    return { status: 'success', data };
  }

  /**
   * Folder-level submit — club direction / secretariat operation only.
   * Permission: annual_folders:submit (NOT evidence_folders:update).
   * Operational club users submit individual sections; the director or
   * secretary sends the complete folder for institutional review.
   */
  @Post(':folderId/submit')
  @RequirePermissions('annual_folders:submit')
  @ApiOperation({
    summary: 'Submit entire folder for review (director/secretariat only)',
    description:
      "Changes folder status from 'open' to 'submitted'. Restricted to club direction/secretariat (annual_folders:submit permission). Club users should submit per-section instead.",
  })
  @ApiParam({ name: 'folderId', description: 'Annual Evidence Folder UUID' })
  @ApiResponse({ status: 200, description: 'Folder submitted' })
  @ApiResponse({ status: 400, description: 'Folder is not open' })
  @ApiResponse({ status: 404, description: 'Folder not found' })
  async submitFolder(
    @Param('folderId', ParseUuidParamPipe) folderId: string,
    @CurrentUser() user: CurrentUserPayload,
  ) {
    const data = await this.service.submitFolder(folderId, user.sub);
    return { status: 'success', data };
  }
}
