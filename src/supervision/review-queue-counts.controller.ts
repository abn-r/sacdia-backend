import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentUser } from '../common/decorators';
import { SkipPermissions } from '../common/decorators/skip-permissions.decorator';
import { JwtAuthGuard } from '../common/guards';
import {
  MembershipPendingSectionsResponseDto,
  ReviewQueueCountsQueryDto,
  ReviewQueueCountsResponseDto,
} from './dto/review-queue-counts.dto';
import { ReviewQueueCountsService } from './review-queue-counts.service';

type CurrentUserPayload = {
  sub?: string;
  user_id?: string;
};

@ApiTags('review-queues')
@Controller('review-queues')
@UseGuards(JwtAuthGuard)
// No single permission fits an aggregate over every queue: each count checks
// the permission or role of its own queue and is null when the actor lacks it.
@SkipPermissions()
@ApiBearerAuth()
export class ReviewQueueCountsController {
  constructor(private readonly counts: ReviewQueueCountsService) {}

  @Get('counts')
  @ApiOperation({
    summary: 'Pendientes de cada bandeja de revisión del actor',
    description:
      'Un conteo por bandeja, igual al que devuelve el listado de esa bandeja en su estado pendiente para el mismo actor (mismo alcance, mismo where). null: el actor no puede abrir esa bandeja, o su conteo falló (el error se registra y no afecta a las demás). Con `include=oldest` agrega `oldest`: por bandeja, la fecha ISO del pendiente más antiguo (mismo where que el conteo), o null si el conteo es null o 0 o su lectura falló. Sin `include` la respuesta no trae la clave `oldest`. Sin caché de servidor.',
  })
  @ApiResponse({
    status: 200,
    description: 'Conteos por bandeja',
    type: ReviewQueueCountsResponseDto,
  })
  @ApiResponse({ status: 400, description: 'include distinto de oldest' })
  @ApiResponse({ status: 401, description: 'Missing or invalid JWT' })
  async getCounts(
    @CurrentUser() user: CurrentUserPayload,
    @Query() query: ReviewQueueCountsQueryDto,
  ) {
    const actorId = user.user_id ?? user.sub ?? 'unknown';
    if (query.include === 'oldest') {
      const data = await this.counts.getCounts(actorId, {
        includeOldest: true,
      });
      return { status: 'success', data };
    }
    const counts = await this.counts.getCounts(actorId);
    return { status: 'success', data: { counts } };
  }

  @Get('membership-sections')
  @ApiOperation({
    summary: 'Secciones con solicitudes de membresía pendientes del actor',
    description:
      'Desglose por sección del contador `membership` de GET /review-queues/counts: mismo alcance, así que la suma de `pending` es igual a ese contador. Solo secciones con pendientes, primero las de más pendientes. Lista vacía sin club_members:approve ni consent:verify. Sin caché de servidor.',
  })
  @ApiResponse({
    status: 200,
    description: 'Secciones con pendientes',
    type: MembershipPendingSectionsResponseDto,
  })
  @ApiResponse({ status: 401, description: 'Missing or invalid JWT' })
  async getMembershipSections(@CurrentUser() user: CurrentUserPayload) {
    const sections = await this.counts.getMembershipSections(
      user.user_id ?? user.sub ?? 'unknown',
    );
    return { status: 'success', data: { sections } };
  }
}
