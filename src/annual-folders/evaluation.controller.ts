import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ParseUuidParamPipe } from '../common/pipes/parse-uuid-param.pipe';
import {
  ApiBearerAuth,
  ApiBody,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { EvaluationService } from './evaluation.service';
import { AnnualFoldersService } from './annual-folders.service';
import { ConfirmUnionDto, EvaluateSectionDto, SetReviewerNoteDto } from './dto';
import {
  AuthorizationResource,
  CurrentUser,
  RequirePermissions,
} from '../common/decorators';
import { JwtAuthGuard, PermissionsGuard } from '../common/guards';

type CurrentUserPayload = {
  sub: string;
};

/**
 * Evaluation endpoints for annual evidence folders follow a deliberate
 * "read-wider-than-write" RBAC policy:
 *
 * - WRITE operations (evaluate section, reopen, set reviewer note) require
 *   `annual_folders:evaluate` at `type: 'global'`. Only LF and union-tier
 *   actors with the global permission can mutate evaluation state.
 *
 * - READ operations (`GET /:folderId/evaluations`) accept
 *   `annual_folders:evaluate` or `evidence_folders:read`, but
 *   AnnualFoldersService re-validates the real folder club/territory so a
 *   grant from another club cannot read this folder.
 *
 * Introduced by SDD `annual-folders-ownership-rework` (ADR-6). See
 * `docs/steering/runtime-sacdia.md` for the canon rationale.
 */
@ApiTags('Annual Evidence Folders - Evaluation')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('annual-folders')
export class EvaluationController {
  constructor(
    private readonly evaluationService: EvaluationService,
    private readonly annualFoldersService: AnnualFoldersService,
  ) {}

  // ========================================
  // EVALUATE A SECTION
  // ========================================

  @Post(':folderId/sections/:templateSectionId/evaluate')
  @RequirePermissions('annual_folders:evaluate')
  @AuthorizationResource({ type: 'global' })
  @ApiOperation({
    summary:
      'Validate or reject a section (apartado) of an annual evidence folder',
    description:
      'decision APPROVED (default) needs earned_points; REJECTED needs a reason ' +
      '(5-500 characters), only from SUBMITTED, and leaves the section at 0 points.',
  })
  @ApiParam({ name: 'folderId', description: 'Annual Evidence Folder UUID' })
  @ApiParam({ name: 'templateSectionId', description: 'Template section UUID' })
  @ApiResponse({ status: 201, description: 'Section evaluated' })
  @ApiResponse({ status: 401, description: 'Missing or invalid JWT' })
  @ApiResponse({
    status: 403,
    description: 'Missing annual_folders:evaluate (global) permission',
  })
  @ApiResponse({
    status: 400,
    description: 'Folder status invalid or earned_points exceeds max_points',
  })
  @ApiResponse({ status: 404, description: 'Folder or section not found' })
  async evaluateSection(
    @Param('folderId', ParseUuidParamPipe) folderId: string,
    @Param('templateSectionId', ParseUuidParamPipe) sectionId: string,
    @Body() dto: EvaluateSectionDto,
    @CurrentUser() user: CurrentUserPayload,
  ) {
    const data = await this.evaluationService.evaluateSection(
      folderId,
      sectionId,
      dto,
      user.sub,
    );
    return { status: 'success', data };
  }

  // ========================================
  // CLOSE A FOLDER (field action)
  // ========================================

  @Post(':folderId/close')
  @RequirePermissions('annual_folders:evaluate')
  @AuthorizationResource({ type: 'global' })
  @ApiOperation({
    summary: 'Close folder (field-level action)',
    description:
      'Closes an annual evidence folder that is not closed, has no section ' +
      'submitted or awaiting union confirmation, and is either ready to close ' +
      '(every required section evaluated) or past its closing date. What was ' +
      'not sent or was rejected stays at 0 points. ' +
      'Requires annual_folders:evaluate and the folder local field inside the ' +
      "actor's territory; club roles cannot close their own folder.",
  })
  @ApiParam({ name: 'folderId', description: 'Annual Evidence Folder UUID' })
  @ApiResponse({ status: 201, description: 'Folder closed' })
  @ApiResponse({
    status: 409,
    description: 'ANNUAL_FOLDER_NOT_CLOSABLE: the closing rule is not met',
  })
  @ApiResponse({
    status: 403,
    description:
      'Missing annual_folders:evaluate, or folder outside the actor territory',
  })
  @ApiResponse({ status: 404, description: 'Folder not found' })
  async closeFolder(
    @Param('folderId', ParseUuidParamPipe) folderId: string,
    @CurrentUser() user: CurrentUserPayload,
  ) {
    await this.evaluationService.assertFolderCloseAccess(folderId, user.sub);
    const data = await this.annualFoldersService.closeFolder(
      folderId,
      user.sub,
    );
    return { status: 'success', data };
  }

  // ========================================
  // REOPEN A SECTION
  // ========================================

  @Post(':folderId/sections/:templateSectionId/reopen')
  @RequirePermissions('annual_folders:evaluate')
  @AuthorizationResource({ type: 'global' })
  @ApiOperation({
    summary: 'Reopen a section for re-evaluation (removes existing evaluation)',
  })
  @ApiParam({ name: 'folderId', description: 'Annual Evidence Folder UUID' })
  @ApiParam({ name: 'templateSectionId', description: 'Template section UUID' })
  @ApiResponse({ status: 201, description: 'Section reopened' })
  @ApiResponse({ status: 401, description: 'Missing or invalid JWT' })
  @ApiResponse({
    status: 403,
    description: 'Missing annual_folders:evaluate (global) permission',
  })
  @ApiResponse({
    status: 400,
    description: 'Folder status does not allow reopening',
  })
  @ApiResponse({ status: 404, description: 'Folder or evaluation not found' })
  async reopenSection(
    @Param('folderId', ParseUuidParamPipe) folderId: string,
    @Param('templateSectionId', ParseUuidParamPipe) sectionId: string,
    @CurrentUser() user: CurrentUserPayload,
  ) {
    const data = await this.evaluationService.reopenSection(
      folderId,
      sectionId,
      user.sub,
    );
    return { status: 'success', data };
  }

  // ========================================
  // CONFIRM UNION EVALUATION
  // ========================================

  @Post(':folderId/sections/:templateSectionId/confirm-union')
  @RequirePermissions('annual_folders:evaluate')
  @AuthorizationResource({ type: 'global' })
  @ApiOperation({
    summary: 'Union actor confirms or overrides a pre-approved section',
    description:
      'Allows a union-tier actor to record a final APPROVED or REJECTED decision on a section that ' +
      'was pre-approved at local-field level. An optional note can be provided to document the ' +
      'rationale for any override. Requires annual_folders:evaluate at global scope.',
  })
  @ApiParam({ name: 'folderId', description: 'Annual Evidence Folder UUID' })
  @ApiParam({ name: 'templateSectionId', description: 'Template section UUID' })
  @ApiBody({ type: ConfirmUnionDto })
  @ApiResponse({
    status: 201,
    description: 'Union confirmation recorded',
    schema: {
      example: {
        status: 'success',
        data: {
          section_evaluation_id: '3fa85f64-5717-4562-b3fc-2c963f66afa6',
          union_decision: 'APPROVED',
          union_notes: 'Revisado y aprobado por la unión',
          union_confirmed_by: 'Juan Pérez',
          union_confirmed_at: '2026-04-14T10:00:00.000Z',
        },
      },
    },
  })
  @ApiResponse({
    status: 400,
    description: 'Section not pre-approved or folder status invalid',
  })
  @ApiResponse({ status: 401, description: 'Missing or invalid JWT' })
  @ApiResponse({
    status: 403,
    description: 'Missing annual_folders:evaluate (global) permission',
  })
  @ApiResponse({
    status: 404,
    description: 'Folder or section evaluation not found',
  })
  async confirmUnion(
    @Param('folderId', ParseUuidParamPipe) folderId: string,
    @Param('templateSectionId', ParseUuidParamPipe) sectionId: string,
    @Body() dto: ConfirmUnionDto,
    @CurrentUser() user: CurrentUserPayload,
  ) {
    const data = await this.evaluationService.confirmUnion(
      folderId,
      sectionId,
      dto,
      user.sub,
    );
    return { status: 'success', data };
  }

  // ========================================
  // GET FOLDER EVALUATIONS
  // ========================================

  // Read scope is intentionally WIDER than write scope — see class JSDoc.
  @Get(':folderId/evaluations')
  @RequirePermissions({
    permissions: ['annual_folders:evaluate', 'evidence_folders:read'],
    mode: 'any',
  })
  @AuthorizationResource({ type: 'active_assignment' })
  @ApiOperation({ summary: 'Get all section evaluations for a folder' })
  @ApiParam({ name: 'folderId', description: 'Annual Evidence Folder UUID' })
  @ApiResponse({ status: 200, description: 'List of section evaluations' })
  @ApiResponse({ status: 401, description: 'Missing or invalid JWT' })
  @ApiResponse({
    status: 403,
    description:
      'Requires annual_folders:evaluate or evidence_folders:read permission',
  })
  @ApiResponse({ status: 404, description: 'Folder not found' })
  async getFolderEvaluations(
    @Param('folderId', ParseUuidParamPipe) folderId: string,
    @CurrentUser() user: CurrentUserPayload,
  ) {
    await this.annualFoldersService.assertFolderReadAccessForUser(
      folderId,
      user.sub,
      ['annual_folders:evaluate', 'evidence_folders:read'],
    );
    const data = await this.evaluationService.getFolderEvaluations(folderId);
    return { status: 'success', data };
  }

  // ========================================
  // SET REVIEWER NOTE ON EVIDENCE
  // ========================================

  /**
   * Set or clear a granular reviewer note on a single evidence file.
   *
   * This is a surgical field for per-file feedback — it does NOT change the
   * section evaluation, folder status, or any points. It complements the
   * existing section-level notes in annual_folder_section_evaluations.
   *
   * Authorization: requires annual_folders:evaluate (global scope).
   * In practice: assistant-lf, director-lf, and higher global roles.
   *
   * Passing null or empty string clears the note and audit fields.
   */
  @Patch('evidences/:evidenceId/reviewer-note')
  @RequirePermissions('annual_folders:evaluate')
  @AuthorizationResource({ type: 'global' })
  @ApiOperation({
    summary: 'Set or clear a reviewer note on a specific evidence file',
    description:
      'Allows a local-field reviewer (assistant-lf, director-lf) to leave granular feedback on a single evidence file. ' +
      'Does NOT affect the section evaluation or folder status. ' +
      'Send null or empty string to clear an existing note.',
  })
  @ApiParam({ name: 'evidenceId', description: 'Evidence UUID' })
  @ApiBody({ type: SetReviewerNoteDto })
  @ApiResponse({
    status: 200,
    description: 'Reviewer note saved (or cleared) successfully',
    schema: {
      example: {
        status: 'success',
        data: {
          evidence_id: '3fa85f64-5717-4562-b3fc-2c963f66afa6',
          file_url: 'https://storage.example.com/evidence/acta-enero.pdf',
          file_name: 'acta-enero.pdf',
          notes: 'Acta de la reunión del 15 de enero',
          reviewer_note: 'Le falta la firma del secretario en la página 2.',
          reviewer_noted_by: 'Juan Pérez',
          reviewer_noted_at: '2026-04-13T14:00:00.000Z',
          section: { section_id: '...', name: 'Actas' },
          uploader: 'María García',
          reviewer: 'Juan Pérez',
        },
      },
    },
  })
  @ApiResponse({ status: 404, description: 'Evidence not found' })
  @ApiResponse({ status: 401, description: 'Missing or invalid JWT' })
  @ApiResponse({
    status: 403,
    description: 'Missing annual_folders:evaluate permission',
  })
  async setReviewerNote(
    @Param('evidenceId', ParseUuidParamPipe) evidenceId: string,
    @Body() dto: SetReviewerNoteDto,
    @CurrentUser() user: CurrentUserPayload,
  ) {
    const data = await this.annualFoldersService.setReviewerNote(
      evidenceId,
      dto,
      user.sub,
    );
    return { status: 'success', data };
  }
}
