import { Controller, Get, Query, Request, UseGuards } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import {
  AuthorizationResource,
  RequirePermissions,
} from '../../common/decorators';
import { JwtAuthGuard, PermissionsGuard } from '../../common/guards';
import { PrismaService } from '../../prisma/prisma.service';
import { MATERIALS_CONFIGURE, MATERIALS_READ } from '../shared/permissions';
import { resolveMaterialsActor } from '../shared/materials-actor';
import { CollectionService } from './collection.service';
import { CollectionItemDto, CollectionQueryDto } from './dto/collection.dto';

@ApiTags('Materials — Collection')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@AuthorizationResource({ type: 'active_assignment' })
@Controller('materials/collection')
export class CollectionController {
  constructor(
    private readonly collectionService: CollectionService,
    private readonly prisma: PrismaService,
  ) {}

  // GET /materials/collection — «Cobro y entrega» (panel only)
  @Get()
  @RequirePermissions(MATERIALS_READ)
  @AuthorizationResource({
    type: 'active_assignment',
    bind: [
      {
        kind: 'local_field',
        source: 'query',
        field: 'local_field_id',
        optional: true,
      },
    ],
  })
  @ApiOperation({
    summary:
      'Collection account, shipping and pickup of every local field in the reach (fields without account first)',
  })
  @ApiResponse({ status: 200, type: CollectionItemDto, isArray: true })
  @ApiResponse({
    status: 403,
    description:
      'MATERIALS_PANEL_SCOPE_REQUIRED (club caller), ADMIN_USER_SCOPE_MISSING or local_field_scope_violation',
  })
  async list(
    @Query() query: CollectionQueryDto,
    @Request() req: any,
  ): Promise<CollectionItemDto[]> {
    const actor = await resolveMaterialsActor(this.prisma, req);
    const permissions: string[] =
      req.authorization?.effective?.permissions ?? [];
    return this.collectionService.list(
      actor,
      query.local_field_id,
      permissions.includes(MATERIALS_CONFIGURE),
    );
  }
}
