import {
  Controller,
  Get,
  Post,
  Param,
  Query,
  Body,
  ParseBoolPipe,
  ParseIntPipe,
  UseGuards,
} from '@nestjs/common';
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiBearerAuth,
  ApiParam,
  ApiQuery,
} from '@nestjs/swagger';
import { RequestsService } from './requests.service';
import {
  CreateTransferRequestDto,
  ReviewTransferRequestDto,
  CreateAssignmentRequestDto,
  ReviewAssignmentRequestDto,
} from './dto';
import {
  AuthorizationResource,
  RequirePermissions,
  CurrentUser,
} from '../common/decorators';
import { JwtAuthGuard, PermissionsGuard } from '../common/guards';
import { ParseUuidParamPipe } from '../common/pipes/parse-uuid-param.pipe';
import { ActingScope } from '../auth/acting-for/acting-scope.decorator';

@ApiTags('requests')
@Controller('requests')
@UseGuards(JwtAuthGuard, PermissionsGuard)
@AuthorizationResource({ type: 'active_assignment' })
@ApiBearerAuth()
export class RequestsController {
  constructor(private readonly requestsService: RequestsService) {}

  // ========================================
  // CLUB TRANSFERS
  // ========================================

  @Post('transfers')
  @RequirePermissions('requests:read')
  @ApiOperation({
    summary: 'Crear solicitud de transferencia',
    description:
      'Un miembro solicita transferirse de una sección de club a otra',
  })
  @ApiResponse({ status: 201, description: 'Solicitud creada' })
  @ApiResponse({
    status: 400,
    description: 'El usuario no pertenece a la sección de origen',
  })
  @ApiResponse({
    status: 409,
    description: 'Ya existe una solicitud pendiente',
  })
  async createTransferRequest(
    @Body() dto: CreateTransferRequestDto,
    @CurrentUser() user: { user_id: string },
  ) {
    return this.requestsService.createTransferRequest(
      user.user_id,
      dto.from_section_id ?? null,
      dto.to_section_id,
      dto.reason,
    );
  }

  @ActingScope('member:read')
  @Get('transfers')
  @RequirePermissions('requests:read')
  @ApiOperation({
    summary: 'Listar solicitudes de transferencia',
    description:
      'Sin sectionId lista las solicitudes propias y las de secciones (origen o destino) dentro del alcance del actor: secciones donde aprueba, secciones coordinadas o su territorio. Con sectionId lista las de esa sección (origen o destino) si está dentro del alcance del actor; si no, 403',
  })
  @ApiQuery({
    name: 'status',
    required: false,
    enum: ['pending', 'approved', 'rejected'],
    description: 'Filtrar por estado',
  })
  @ApiQuery({
    name: 'sectionId',
    required: false,
    type: Number,
    description: 'Filtrar por sección (origen o destino)',
  })
  @ApiQuery({
    name: 'mine',
    required: false,
    type: Boolean,
    description:
      'true: solo las solicitudes propias del actor, aunque su alcance cubra otras',
  })
  @ApiResponse({
    status: 200,
    description: 'Lista de solicitudes de transferencia',
  })
  async getTransferRequests(
    @CurrentUser() user: { user_id: string },
    @Query('status') status?: string,
    @Query('sectionId', new ParseIntPipe({ optional: true }))
    sectionId?: number,
    @Query('mine', new ParseBoolPipe({ optional: true }))
    mine?: boolean,
  ) {
    return this.requestsService.getTransferRequests({
      userId: user.user_id,
      status,
      sectionId,
      mine,
    });
  }

  @ActingScope('member:read')
  @Get('transfers/:requestId')
  @RequirePermissions('requests:read')
  @ApiOperation({
    summary: 'Obtener solicitud de transferencia',
    description:
      'Obtiene una solicitud de transferencia con sus relaciones. La ven el solicitante o el personal cuyo alcance cubre la sección de origen o destino',
  })
  @ApiParam({ name: 'requestId', type: String })
  @ApiResponse({
    status: 200,
    description: 'Solicitud de transferencia',
  })
  @ApiResponse({
    status: 404,
    description: 'Solicitud no encontrada o fuera del alcance del actor',
  })
  async getTransferRequest(
    @Param('requestId', ParseUuidParamPipe) requestId: string,
    @CurrentUser() user: { user_id: string },
  ) {
    return this.requestsService.getTransferRequest(requestId, user.user_id);
  }

  @Post('transfers/:requestId/review')
  @RequirePermissions('requests:review')
  @ApiOperation({
    summary: 'Revisar solicitud de transferencia',
    description:
      'Un director aprueba o rechaza una solicitud de transferencia. Si se aprueba, las asignaciones de rol se mueven a la nueva sección.',
  })
  @ApiParam({ name: 'requestId', type: String })
  @ApiResponse({
    status: 200,
    description: 'Solicitud revisada',
  })
  @ApiResponse({
    status: 404,
    description:
      'Solicitud no encontrada o la sección destino está fuera del alcance del revisor',
  })
  @ApiResponse({
    status: 409,
    description: 'La solicitud ya fue revisada',
  })
  async reviewTransferRequest(
    @Param('requestId', ParseUuidParamPipe) requestId: string,
    @Body() dto: ReviewTransferRequestDto,
    @CurrentUser() user: { user_id: string },
  ) {
    return this.requestsService.reviewTransfer(
      requestId,
      user.user_id,
      dto.action,
      dto.comment,
    );
  }

  // ========================================
  // ROLE ASSIGNMENTS
  // ========================================

  @Post('assignments')
  @RequirePermissions('requests:review')
  @ApiOperation({
    summary: 'Crear solicitud de asignación de rol',
    description:
      'Un asistente de campo local solicita la asignación de un rol a un miembro. Se validan los límites de slots del rol.',
  })
  @ApiResponse({ status: 201, description: 'Solicitud creada' })
  @ApiResponse({
    status: 404,
    description:
      'Sección (o fuera del alcance del solicitante), usuario o rol no encontrado',
  })
  @ApiResponse({
    status: 409,
    description:
      'Ya existe una solicitud pendiente o se alcanzó el límite de slots',
  })
  async createAssignmentRequest(
    @Body() dto: CreateAssignmentRequestDto,
    @CurrentUser() user: { user_id: string },
  ) {
    return this.requestsService.createAssignmentRequest(
      dto.club_section_id,
      dto.user_id,
      dto.role_id,
      user.user_id,
    );
  }

  @ActingScope('member:read')
  @Get('assignments')
  @RequirePermissions('requests:read')
  @ApiOperation({
    summary: 'Listar solicitudes de asignación de rol',
    description:
      'Lista las solicitudes propias (como destinatario o solicitante) y las de secciones dentro del alcance del actor: secciones donde aprueba, secciones coordinadas o su territorio. Filtros opcionales',
  })
  @ApiQuery({
    name: 'status',
    required: false,
    enum: ['pending', 'approved', 'rejected'],
    description: 'Filtrar por estado',
  })
  @ApiQuery({
    name: 'sectionId',
    required: false,
    type: Number,
    description: 'Filtrar por sección del club',
  })
  @ApiResponse({
    status: 200,
    description: 'Lista de solicitudes de asignación',
  })
  async getAssignmentRequests(
    @CurrentUser() user: { user_id: string },
    @Query('status') status?: string,
    @Query('sectionId', new ParseIntPipe({ optional: true }))
    sectionId?: number,
  ) {
    return this.requestsService.getAssignmentRequests({
      actorId: user.user_id,
      status,
      sectionId,
    });
  }

  @ActingScope('member:read')
  @Get('assignments/:requestId')
  @RequirePermissions('requests:read')
  @ApiOperation({
    summary: 'Obtener solicitud de asignación de rol',
    description:
      'Obtiene una solicitud de asignación de rol con sus relaciones. La ven el destinatario, el solicitante o el personal cuyo alcance cubre la sección',
  })
  @ApiParam({ name: 'requestId', type: String })
  @ApiResponse({
    status: 200,
    description: 'Solicitud de asignación de rol',
  })
  @ApiResponse({
    status: 404,
    description: 'Solicitud no encontrada o fuera del alcance del actor',
  })
  async getAssignmentRequest(
    @Param('requestId', ParseUuidParamPipe) requestId: string,
    @CurrentUser() user: { user_id: string },
  ) {
    return this.requestsService.getAssignmentRequest(requestId, user.user_id);
  }

  @Post('assignments/:requestId/review')
  @RequirePermissions('requests:review')
  @ApiOperation({
    summary: 'Revisar solicitud de asignación de rol',
    description:
      'Un director de campo local aprueba o rechaza una solicitud de asignación de rol. Si se aprueba, se crea la asignación de rol validando los límites de slots.',
  })
  @ApiParam({ name: 'requestId', type: String })
  @ApiResponse({
    status: 200,
    description: 'Solicitud revisada',
  })
  @ApiResponse({
    status: 404,
    description:
      'Solicitud no encontrada o la sección está fuera del alcance del revisor',
  })
  @ApiResponse({
    status: 409,
    description: 'La solicitud ya fue revisada o se alcanzó el límite de slots',
  })
  async reviewAssignmentRequest(
    @Param('requestId', ParseUuidParamPipe) requestId: string,
    @Body() dto: ReviewAssignmentRequestDto,
    @CurrentUser() user: { user_id: string },
  ) {
    return this.requestsService.reviewAssignment(
      requestId,
      user.user_id,
      dto.action,
      dto.comment,
    );
  }
}
