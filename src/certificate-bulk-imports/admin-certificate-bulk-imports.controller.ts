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
  ApiBearerAuth,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import { JwtAuthGuard, GlobalRolesGuard } from '../common/guards';
import { ExactGlobalRoles } from '../common/decorators';
import { SkipPermissions } from '../common/decorators/skip-permissions.decorator';
import { AdminCertificateBulkImportsService } from './admin-certificate-bulk-imports.service';
import {
  ApproveCertificateImportDto,
  ListCertificateImportsQueryDto,
  RejectCertificateImportDto,
} from './dto';
import { GlobalRole } from '../common/authorization/roles';

interface AuthenticatedRequest {
  user: { sub: string };
}

@ApiTags('admin-certificate-bulk-imports')
@ApiBearerAuth()
@Controller('admin/certificate-bulk-imports')
@UseGuards(JwtAuthGuard, GlobalRolesGuard)
@ExactGlobalRoles(
  GlobalRole.SUPER_ADMIN,
  GlobalRole.ADMIN,
  GlobalRole.ASSISTANT_ADMIN,
  GlobalRole.DIRECTOR_LF,
  GlobalRole.ASSISTANT_LF,
)
@SkipPermissions()
export class AdminCertificateBulkImportsController {
  constructor(private readonly service: AdminCertificateBulkImportsService) {}

  @Get()
  @ApiOperation({
    summary:
      'Listar cargas por certificado por pestaña (decide, member, done) con conteos',
  })
  async list(
    @Request() req: AuthenticatedRequest,
    @Query() query: ListCertificateImportsQueryDto,
  ) {
    const data = await this.service.list(req.user.sub, query);
    return { status: 'success', data };
  }

  @Get(':batchId')
  @ApiOperation({ summary: 'Obtener detalle de carga por certificado' })
  @ApiParam({ name: 'batchId', description: 'ID UUID del lote' })
  async getDetail(
    @Request() req: AuthenticatedRequest,
    @Param('batchId') batchId: string,
  ) {
    const data = await this.service.getDetail(req.user.sub, batchId);
    return { status: 'success', data };
  }

  @Post(':batchId/items/:itemId/approve')
  @ApiOperation({ summary: 'Aprobar una fila del lote' })
  async approveItem(
    @Request() req: AuthenticatedRequest,
    @Param('batchId') batchId: string,
    @Param('itemId') itemId: string,
    @Body() dto: ApproveCertificateImportDto,
  ) {
    const data = await this.service.approveItem(
      req.user.sub,
      batchId,
      itemId,
      dto,
    );
    return { status: 'success', data };
  }

  @Post(':batchId/items/:itemId/reject')
  @ApiOperation({ summary: 'Rechazar una fila del lote con motivo' })
  async rejectItem(
    @Request() req: AuthenticatedRequest,
    @Param('batchId') batchId: string,
    @Param('itemId') itemId: string,
    @Body() dto: RejectCertificateImportDto,
  ) {
    const data = await this.service.rejectItem(
      req.user.sub,
      batchId,
      itemId,
      dto,
    );
    return { status: 'success', data };
  }
}
