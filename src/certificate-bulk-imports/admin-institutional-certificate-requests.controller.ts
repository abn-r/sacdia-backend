import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Query,
  Request,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { ListInstitutionalCertificateRequestsQueryDto } from './dto/list-institutional-certificate-requests-query.dto';
import { JwtAuthGuard, GlobalRolesGuard } from '../common/guards';
import { GlobalRoles } from '../common/decorators';
import { SkipPermissions } from '../common/decorators/skip-permissions.decorator';
import { InstitutionalCertificateRequestsService } from './institutional-certificate-requests.service';
import {
  ApproveInstitutionalCertificateRequestDto,
  RejectInstitutionalCertificateRequestDto,
} from './dto/review-institutional-certificate-request.dto';
import { GlobalRole } from '../common/authorization/roles';

interface AuthenticatedRequest {
  user: { sub: string };
}

@ApiTags('admin-certificate-import-institutional-requests')
@ApiBearerAuth()
@Controller('admin/certificate-import-institutional-requests')
@UseGuards(JwtAuthGuard, GlobalRolesGuard)
@GlobalRoles(GlobalRole.SUPER_ADMIN)
@SkipPermissions()
export class AdminInstitutionalCertificateRequestsController {
  constructor(
    private readonly service: InstitutionalCertificateRequestsService,
  ) {}

  @Get()
  @ApiOperation({
    summary: 'Bandeja institucional de certificados',
    description:
      'Filtros: status, class_id, local_field_id, q. `sort` por fecha de envío ' +
      '(`oldest` por defecto con status=PENDING_REVIEW, `newest` en el resto). ' +
      '`counts` trae PENDING_REVIEW / APPROVED / REJECTED con los mismos filtros salvo `status`.',
  })
  @ApiOkResponse({
    description:
      '{ items, total, page, limit, counts: { PENDING_REVIEW, APPROVED, REJECTED } }',
  })
  @ApiBadRequestResponse({
    description: 'CERTIFICATE_IMPORT_STATUS_INVALID, o query inválida (sort).',
  })
  async list(
    @Request() req: AuthenticatedRequest,
    @Query() query: ListInstitutionalCertificateRequestsQueryDto,
  ) {
    const data = await this.service.listForReview(
      req.user.sub,
      query.page ?? 1,
      query.limit ?? 20,
      {
        status: query.status,
        classId: query.class_id,
        localFieldId: query.local_field_id,
        q: query.q,
        sort: query.sort,
      },
    );
    return { status: 'success', data };
  }

  @Get(':requestId')
  @ApiOperation({
    summary: 'Detalle institucional para el superadministrador',
    description:
      'Cada fila trae `source` (MANUAL | OCR). El detalle suma: file, source_page, guide_major.investiture_year, ' +
      'predecessor (incluye file_name, file_type y uploaded_at de su archivo) y events con performed_by_name.',
  })
  async getOne(
    @Request() req: AuthenticatedRequest,
    @Param('requestId') requestId: string,
  ) {
    const data = await this.service.getForReview(req.user.sub, requestId);
    return { status: 'success', data };
  }

  @Post(':requestId/approve')
  @ApiOperation({
    summary: 'Validar solicitud institucional sin crear una inscripción',
    description:
      'Sincroniza la fila de la carga (APPROVED) y el estado del lote en la misma transacción.',
  })
  @ApiBadRequestResponse({
    description:
      'CERTIFICATE_IMPORT_DATE_REQUIRED, CERTIFICATE_IMPORT_BIRTHDAY_REQUIRED, ' +
      'CERTIFICATE_IMPORT_CLASS_MINIMUM_AGE_REQUIRED, CERTIFICATE_IMPORT_AGE_BELOW_MINIMUM, ' +
      'CERTIFICATE_IMPORT_YEAR_NOT_FOUND, CERTIFICATE_IMPORT_YEAR_AMBIGUOUS, ' +
      'CERTIFICATE_IMPORT_AUTHORIZATION_PENDING, CERTIFICATE_IMPORT_REVISION_CONFLICT, ' +
      'CERTIFICATE_IMPORT_DECISION_IMMUTABLE.',
  })
  @ApiForbiddenResponse({
    description:
      'CERTIFICATE_IMPORT_INSTITUTIONAL_FORBIDDEN, CERTIFICATE_IMPORT_INSTITUTIONAL_SELF_REVIEW.',
  })
  async approve(
    @Request() req: AuthenticatedRequest,
    @Param('requestId') requestId: string,
    @Body() dto: ApproveInstitutionalCertificateRequestDto,
  ) {
    const data = await this.service.approve(req.user.sub, requestId, dto);
    return { status: 'success', data };
  }

  @Post(':requestId/reject')
  @ApiOperation({
    summary: 'Rechazar solicitud institucional con motivo',
    description:
      'Sincroniza la fila de la carga (REJECTED con el motivo) y el estado del lote en la misma transacción.',
  })
  @ApiBadRequestResponse({
    description:
      'CERTIFICATE_IMPORT_REJECTION_REASON_REQUIRED, CERTIFICATE_IMPORT_REVISION_CONFLICT, ' +
      'CERTIFICATE_IMPORT_DECISION_IMMUTABLE.',
  })
  @ApiForbiddenResponse({
    description:
      'CERTIFICATE_IMPORT_INSTITUTIONAL_FORBIDDEN, CERTIFICATE_IMPORT_INSTITUTIONAL_SELF_REVIEW.',
  })
  async reject(
    @Request() req: AuthenticatedRequest,
    @Param('requestId') requestId: string,
    @Body() dto: RejectInstitutionalCertificateRequestDto,
  ) {
    const data = await this.service.reject(req.user.sub, requestId, dto);
    return { status: 'success', data };
  }
}
