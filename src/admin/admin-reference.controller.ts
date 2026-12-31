import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ParseUuidParamPipe } from '../common/pipes/parse-uuid-param.pipe';
import type { Request as ExpressRequest } from 'express';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import {
  AuthorizationResource,
  RequirePermissions,
  GlobalRoles,
} from '../common/decorators';
import {
  JwtAuthGuard,
  PermissionsGuard,
  GlobalRolesGuard,
} from '../common/guards';
import { AdminReferenceService } from './admin-reference.service';
import { CatalogCacheService } from '../catalogs/catalog-cache.service';
import {
  CreateActivityTypeDto,
  CreateAllergyDto,
  CreateClubIdealDto,
  CreateClubTypeDto,
  CreateDiseaseDto,
  CreateEcclesiasticalYearDto,
  CreateHonorCategoryDto,
  HonorCategoryListQueryDto,
  CreateMedicineDto,
  CatalogsSummaryDto,
  CreateRelationshipTypeDto,
  UpdateActivityTypeDto,
  UpdateAllergyDto,
  UpdateClubIdealDto,
  UpdateClubTypeDto,
  UpdateDiseaseDto,
  UpdateEcclesiasticalYearDto,
  UpdateHonorCategoryDto,
  UpdateMedicineDto,
  UpdateRelationshipTypeDto,
} from './dto';
import { GlobalRole } from '../common/authorization/roles';
import { canChangeCatalogStatus } from './catalog-status.policy';
import { filterBySearch } from '../common/search/accent-insensitive';

@ApiTags('admin-reference')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, GlobalRolesGuard, PermissionsGuard)
@GlobalRoles(GlobalRole.ADMIN, GlobalRole.SUPER_ADMIN)
@AuthorizationResource({ type: 'global' })
@Controller('admin')
export class AdminReferenceController {
  constructor(
    private readonly referenceService: AdminReferenceService,
    private readonly catalogCache: CatalogCacheService,
  ) {}

  private getActorId(request: ExpressRequest & { user: { sub: string } }) {
    return request.user.sub;
  }

  // ========================================
  // CACHE MANAGEMENT
  // ========================================
  @Post('catalogs/cache/invalidate')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('catalogs:update')
  @ApiOperation({
    summary: 'Invalidate all catalog caches',
    description:
      'Forces a full cache purge for all catalog entities. ' +
      'Use this after bulk SQL seeds or imports that bypass the API layer.',
  })
  async invalidateCatalogCache() {
    await this.catalogCache.invalidateAll();
    return { status: 'success', message: 'Caché de catálogos invalidado' };
  }

  @Get('catalogs/summary')
  @RequirePermissions('catalogs:read')
  @ApiOperation({
    summary: 'Active and inactive row counts for every admin catalog',
    description:
      'One entry per catalog slug managed by the panel. certifications counts certification definitions (certifications.active).',
  })
  @ApiOkResponse({ type: CatalogsSummaryDto })
  async getCatalogsSummary() {
    const data = await this.referenceService.getCatalogsSummary();
    return { status: 'success', data };
  }

  // ========================================
  // ACTIVITY TYPES
  // ========================================

  @Get('activity-types')
  @RequirePermissions('catalogs:read')
  @ApiOperation({ summary: 'List activity types for admin management' })
  async listActivityTypes(@Query('search') search?: string) {
    const data = filterBySearch(
      await this.referenceService.listActivityTypes(),
      search,
      (item) => [item.name],
    );
    return { status: 'success', data };
  }

  @Post('activity-types')
  @RequirePermissions('catalogs:create')
  @ApiOperation({ summary: 'Create activity type' })
  async createActivityType(
    @Body() dto: CreateActivityTypeDto,
    @Req() req: ExpressRequest & { user: { sub: string } },
  ) {
    const data = await this.referenceService.createActivityType(
      dto,
      this.getActorId(req),
    );
    return { status: 'success', data };
  }

  @Patch('activity-types/:activityTypeId')
  @RequirePermissions('catalogs:update')
  @ApiOperation({ summary: 'Update activity type' })
  async updateActivityType(
    @Param('activityTypeId', ParseIntPipe) activityTypeId: number,
    @Body() dto: UpdateActivityTypeDto,
    @Req() req: ExpressRequest & { user: { sub: string } },
  ) {
    const data = await this.referenceService.updateActivityType(
      activityTypeId,
      dto,
      this.getActorId(req),
      canChangeCatalogStatus(req, { deletePermission: 'catalogs:delete' }),
    );
    return { status: 'success', data };
  }

  @Delete('activity-types/:activityTypeId')
  @RequirePermissions('catalogs:delete')
  @ApiOperation({ summary: 'Soft delete activity type' })
  async deleteActivityType(
    @Param('activityTypeId', ParseIntPipe) activityTypeId: number,
    @Req() req: ExpressRequest & { user: { sub: string } },
  ) {
    const data = await this.referenceService.deleteActivityType(
      activityTypeId,
      this.getActorId(req),
    );
    return { status: 'success', data };
  }

  @Get('relationship-types')
  @RequirePermissions('catalogs:read')
  @ApiOperation({ summary: 'List relationship types for admin management' })
  async listRelationshipTypes(@Query('search') search?: string) {
    const data = filterBySearch(
      await this.referenceService.listRelationshipTypes(),
      search,
      (item) => [item.name],
    );
    return { status: 'success', data };
  }

  @Post('relationship-types')
  @RequirePermissions('catalogs:create')
  @ApiOperation({ summary: 'Create relationship type' })
  async createRelationshipType(
    @Body() dto: CreateRelationshipTypeDto,
    @Req() req: ExpressRequest & { user: { sub: string } },
  ) {
    const data = await this.referenceService.createRelationshipType(
      dto,
      this.getActorId(req),
    );
    return { status: 'success', data };
  }

  @Patch('relationship-types/:relationshipTypeId')
  @RequirePermissions('catalogs:update')
  @ApiOperation({ summary: 'Update relationship type' })
  async updateRelationshipType(
    @Param('relationshipTypeId', ParseUuidParamPipe) relationshipTypeId: string,
    @Body() dto: UpdateRelationshipTypeDto,
    @Req() req: ExpressRequest & { user: { sub: string } },
  ) {
    const data = await this.referenceService.updateRelationshipType(
      relationshipTypeId,
      dto,
      this.getActorId(req),
      canChangeCatalogStatus(req, { deletePermission: 'catalogs:delete' }),
    );
    return { status: 'success', data };
  }

  @Delete('relationship-types/:relationshipTypeId')
  @RequirePermissions('catalogs:delete')
  @ApiOperation({ summary: 'Soft delete relationship type' })
  async deleteRelationshipType(
    @Param('relationshipTypeId', ParseUuidParamPipe) relationshipTypeId: string,
    @Req() req: ExpressRequest & { user: { sub: string } },
  ) {
    const data = await this.referenceService.deleteRelationshipType(
      relationshipTypeId,
      this.getActorId(req),
    );
    return { status: 'success', data };
  }

  @Get('allergies')
  @RequirePermissions('catalogs:read')
  @ApiOperation({ summary: 'List allergies for admin management' })
  async listAllergies(@Query('search') search?: string) {
    const data = filterBySearch(
      await this.referenceService.listAllergies(),
      search,
      (item) => [item.name],
    );
    return { status: 'success', data };
  }

  @Post('allergies')
  @RequirePermissions('catalogs:create')
  @ApiOperation({ summary: 'Create allergy' })
  async createAllergy(
    @Body() dto: CreateAllergyDto,
    @Req() req: ExpressRequest & { user: { sub: string } },
  ) {
    const data = await this.referenceService.createAllergy(
      dto,
      this.getActorId(req),
    );
    return { status: 'success', data };
  }

  @Patch('allergies/:allergyId')
  @RequirePermissions('catalogs:update')
  @ApiOperation({ summary: 'Update allergy' })
  async updateAllergy(
    @Param('allergyId', ParseIntPipe) allergyId: number,
    @Body() dto: UpdateAllergyDto,
    @Req() req: ExpressRequest & { user: { sub: string } },
  ) {
    const data = await this.referenceService.updateAllergy(
      allergyId,
      dto,
      this.getActorId(req),
      canChangeCatalogStatus(req, { deletePermission: 'catalogs:delete' }),
    );
    return { status: 'success', data };
  }

  @Delete('allergies/:allergyId')
  @RequirePermissions('catalogs:delete')
  @ApiOperation({ summary: 'Soft delete allergy' })
  async deleteAllergy(
    @Param('allergyId', ParseIntPipe) allergyId: number,
    @Req() req: ExpressRequest & { user: { sub: string } },
  ) {
    const data = await this.referenceService.deleteAllergy(
      allergyId,
      this.getActorId(req),
    );
    return { status: 'success', data };
  }

  @Get('diseases')
  @RequirePermissions('catalogs:read')
  @ApiOperation({ summary: 'List diseases for admin management' })
  async listDiseases(@Query('search') search?: string) {
    const data = filterBySearch(
      await this.referenceService.listDiseases(),
      search,
      (item) => [item.name],
    );
    return { status: 'success', data };
  }

  @Post('diseases')
  @RequirePermissions('catalogs:create')
  @ApiOperation({ summary: 'Create disease' })
  async createDisease(
    @Body() dto: CreateDiseaseDto,
    @Req() req: ExpressRequest & { user: { sub: string } },
  ) {
    const data = await this.referenceService.createDisease(
      dto,
      this.getActorId(req),
    );
    return { status: 'success', data };
  }

  @Patch('diseases/:diseaseId')
  @RequirePermissions('catalogs:update')
  @ApiOperation({ summary: 'Update disease' })
  async updateDisease(
    @Param('diseaseId', ParseIntPipe) diseaseId: number,
    @Body() dto: UpdateDiseaseDto,
    @Req() req: ExpressRequest & { user: { sub: string } },
  ) {
    const data = await this.referenceService.updateDisease(
      diseaseId,
      dto,
      this.getActorId(req),
      canChangeCatalogStatus(req, { deletePermission: 'catalogs:delete' }),
    );
    return { status: 'success', data };
  }

  @Delete('diseases/:diseaseId')
  @RequirePermissions('catalogs:delete')
  @ApiOperation({ summary: 'Soft delete disease' })
  async deleteDisease(
    @Param('diseaseId', ParseIntPipe) diseaseId: number,
    @Req() req: ExpressRequest & { user: { sub: string } },
  ) {
    const data = await this.referenceService.deleteDisease(
      diseaseId,
      this.getActorId(req),
    );
    return { status: 'success', data };
  }

  @Get('club-ideals')
  @RequirePermissions('catalogs:read')
  @ApiOperation({ summary: 'List club ideals for admin' })
  async listClubIdeals(@Query('search') search?: string) {
    const data = filterBySearch(
      await this.referenceService.listClubIdeals(),
      search,
      (item) => [item.name, item.ideal],
    );
    return { status: 'success', data };
  }

  @Post('club-ideals')
  @GlobalRoles(GlobalRole.SUPER_ADMIN)
  @RequirePermissions('catalogs:create')
  @ApiOperation({ summary: 'Create club ideal (super-admin only)' })
  async createClubIdeal(
    @Body() dto: CreateClubIdealDto,
    @Req() req: ExpressRequest & { user: { sub: string } },
  ) {
    const data = await this.referenceService.createClubIdeal(
      dto,
      this.getActorId(req),
    );
    return { status: 'success', data };
  }

  @Patch('club-ideals/:clubIdealId')
  @RequirePermissions('catalogs:update')
  @ApiOperation({
    summary: 'Update club ideal (admin: edit only; super-admin: full edit)',
  })
  async updateClubIdeal(
    @Param('clubIdealId', ParseIntPipe) clubIdealId: number,
    @Body() dto: UpdateClubIdealDto,
    @Req() req: ExpressRequest & { user: { sub: string } },
  ) {
    const data = await this.referenceService.updateClubIdeal(
      clubIdealId,
      dto,
      this.getActorId(req),
      canChangeCatalogStatus(req, {
        deletePermission: 'catalogs:delete',
        superAdminOnly: true,
      }),
    );
    return { status: 'success', data };
  }

  @Delete('club-ideals/:clubIdealId')
  @GlobalRoles(GlobalRole.SUPER_ADMIN)
  @RequirePermissions('catalogs:delete')
  @ApiOperation({ summary: 'Soft delete club ideal (super-admin only)' })
  async deleteClubIdeal(
    @Param('clubIdealId', ParseIntPipe) clubIdealId: number,
    @Req() req: ExpressRequest & { user: { sub: string } },
  ) {
    const data = await this.referenceService.deleteClubIdeal(
      clubIdealId,
      this.getActorId(req),
    );
    return { status: 'success', data };
  }

  // ========================================
  // CLUB TYPES
  // ========================================

  @Get('club-types')
  @RequirePermissions('catalogs:read')
  @ApiOperation({ summary: 'List all club types for admin management' })
  async listClubTypes(@Query('search') search?: string) {
    const data = filterBySearch(
      await this.referenceService.listClubTypes(),
      search,
      (item) => [item.name],
    );
    return { status: 'success', data };
  }

  @Post('club-types')
  @GlobalRoles(GlobalRole.SUPER_ADMIN)
  @RequirePermissions('catalogs:create')
  @ApiOperation({ summary: 'Create club type (super-admin only)' })
  async createClubType(
    @Body() dto: CreateClubTypeDto,
    @Req() req: ExpressRequest & { user: { sub: string } },
  ) {
    const data = await this.referenceService.createClubType(
      dto,
      this.getActorId(req),
    );
    return { status: 'success', data };
  }

  @Patch('club-types/:clubTypeId')
  @RequirePermissions('catalogs:update')
  @ApiOperation({
    summary: 'Update club type (admin: edit only; super-admin: full edit)',
  })
  async updateClubType(
    @Param('clubTypeId', ParseIntPipe) clubTypeId: number,
    @Body() dto: UpdateClubTypeDto,
    @Req() req: ExpressRequest & { user: { sub: string } },
  ) {
    const data = await this.referenceService.updateClubType(
      clubTypeId,
      dto,
      this.getActorId(req),
      canChangeCatalogStatus(req, {
        deletePermission: 'catalogs:delete',
        superAdminOnly: true,
      }),
    );
    return { status: 'success', data };
  }

  @Delete('club-types/:clubTypeId')
  @GlobalRoles(GlobalRole.SUPER_ADMIN)
  @RequirePermissions('catalogs:delete')
  @ApiOperation({ summary: 'Soft delete club type (super-admin only)' })
  async deleteClubType(
    @Param('clubTypeId', ParseIntPipe) clubTypeId: number,
    @Req() req: ExpressRequest & { user: { sub: string } },
  ) {
    const data = await this.referenceService.deleteClubType(
      clubTypeId,
      this.getActorId(req),
    );
    return { status: 'success', data };
  }

  @Get('honor-categories')
  @RequirePermissions('honor_categories:read')
  @ApiOperation({ summary: 'List honor categories for admin management' })
  async listHonorCategories(@Query() query: HonorCategoryListQueryDto) {
    const data = await this.referenceService.listHonorCategories(query);
    return { status: 'success', data };
  }

  @Post('honor-categories')
  @RequirePermissions('honor_categories:create')
  @ApiOperation({ summary: 'Create honor category' })
  async createHonorCategory(
    @Body() dto: CreateHonorCategoryDto,
    @Req() req: ExpressRequest & { user: { sub: string } },
  ) {
    const data = await this.referenceService.createHonorCategory(
      dto,
      this.getActorId(req),
    );
    return { status: 'success', data };
  }

  @Get('honor-categories/:id')
  @RequirePermissions('honor_categories:read')
  @ApiOperation({ summary: 'Get honor category by ID' })
  async getHonorCategory(@Param('id', ParseIntPipe) id: number) {
    const data = await this.referenceService.getHonorCategory(id);
    return { status: 'success', data };
  }

  @Patch('honor-categories/:id')
  @RequirePermissions('honor_categories:update')
  @ApiOperation({ summary: 'Update honor category' })
  async updateHonorCategory(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateHonorCategoryDto,
    @Req() req: ExpressRequest & { user: { sub: string } },
  ) {
    const data = await this.referenceService.updateHonorCategory(
      id,
      dto,
      this.getActorId(req),
      canChangeCatalogStatus(req, {
        deletePermission: 'honor_categories:delete',
      }),
    );
    return { status: 'success', data };
  }

  @Delete('honor-categories/:id')
  @RequirePermissions('honor_categories:delete')
  @ApiOperation({ summary: 'Soft delete honor category' })
  async deleteHonorCategory(
    @Param('id', ParseIntPipe) id: number,
    @Req() req: ExpressRequest & { user: { sub: string } },
  ) {
    const data = await this.referenceService.deleteHonorCategory(
      id,
      this.getActorId(req),
    );
    return { status: 'success', data };
  }

  @Get('medicines')
  @RequirePermissions('catalogs:read')
  @ApiOperation({ summary: 'List medicines for admin management' })
  async listMedicines(@Query('search') search?: string) {
    const data = filterBySearch(
      await this.referenceService.listMedicines(),
      search,
      (item) => [item.name],
    );
    return { status: 'success', data };
  }

  @Post('medicines')
  @RequirePermissions('catalogs:create')
  @ApiOperation({ summary: 'Create medicine' })
  async createMedicine(
    @Body() dto: CreateMedicineDto,
    @Req() req: ExpressRequest & { user: { sub: string } },
  ) {
    const data = await this.referenceService.createMedicine(
      dto,
      this.getActorId(req),
    );
    return { status: 'success', data };
  }

  @Patch('medicines/:medicineId')
  @RequirePermissions('catalogs:update')
  @ApiOperation({ summary: 'Update medicine' })
  async updateMedicine(
    @Param('medicineId', ParseIntPipe) medicineId: number,
    @Body() dto: UpdateMedicineDto,
    @Req() req: ExpressRequest & { user: { sub: string } },
  ) {
    const data = await this.referenceService.updateMedicine(
      medicineId,
      dto,
      this.getActorId(req),
      canChangeCatalogStatus(req, { deletePermission: 'catalogs:delete' }),
    );
    return { status: 'success', data };
  }

  @Delete('medicines/:medicineId')
  @RequirePermissions('catalogs:delete')
  @ApiOperation({ summary: 'Soft delete medicine' })
  async deleteMedicine(
    @Param('medicineId', ParseIntPipe) medicineId: number,
    @Req() req: ExpressRequest & { user: { sub: string } },
  ) {
    const data = await this.referenceService.deleteMedicine(
      medicineId,
      this.getActorId(req),
    );
    return { status: 'success', data };
  }

  @Get('ecclesiastical-years')
  @RequirePermissions('ecclesiastical_years:read')
  @ApiOperation({ summary: 'List ecclesiastical years for admin management' })
  async listEcclesiasticalYears() {
    const data = await this.referenceService.listEcclesiasticalYears();
    return { status: 'success', data };
  }

  @Post('ecclesiastical-years')
  @GlobalRoles(GlobalRole.SUPER_ADMIN)
  @RequirePermissions('ecclesiastical_years:create')
  @ApiOperation({ summary: 'Create ecclesiastical year' })
  async createEcclesiasticalYear(
    @Body() dto: CreateEcclesiasticalYearDto,
    @Req() req: ExpressRequest & { user: { sub: string } },
  ) {
    const data = await this.referenceService.createEcclesiasticalYear(
      dto,
      this.getActorId(req),
    );
    return { status: 'success', data };
  }

  @Patch('ecclesiastical-years/:yearId')
  @RequirePermissions('ecclesiastical_years:update')
  @ApiOperation({ summary: 'Update ecclesiastical year' })
  async updateEcclesiasticalYear(
    @Param('yearId', ParseIntPipe) yearId: number,
    @Body() dto: UpdateEcclesiasticalYearDto,
    @Req() req: ExpressRequest & { user: { sub: string } },
  ) {
    const data = await this.referenceService.updateEcclesiasticalYear(
      yearId,
      dto,
      this.getActorId(req),
      canChangeCatalogStatus(req, {
        deletePermission: 'ecclesiastical_years:delete',
        superAdminOnly: true,
      }),
    );
    return { status: 'success', data };
  }

  @Delete('ecclesiastical-years/:yearId')
  @GlobalRoles(GlobalRole.SUPER_ADMIN)
  @RequirePermissions('ecclesiastical_years:delete')
  @ApiOperation({ summary: 'Soft delete ecclesiastical year' })
  async deleteEcclesiasticalYear(
    @Param('yearId', ParseIntPipe) yearId: number,
    @Req() req: ExpressRequest & { user: { sub: string } },
  ) {
    const data = await this.referenceService.deleteEcclesiasticalYear(
      yearId,
      this.getActorId(req),
    );
    return { status: 'success', data };
  }
}
