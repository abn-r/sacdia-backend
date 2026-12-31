/**
 * AdminPhaseECatalogsController — Phase E i18n admin CRUD endpoints.
 *
 * All endpoints live under /api/v1/admin/* (matching the AdminModule controller prefix).
 * Guards: JwtAuthGuard + GlobalRolesGuard (admin|super-admin) + PermissionsGuard.
 *
 * Endpoint paths (kebab-case, REST-conventional):
 *   GET    /admin/classes
 *   POST   /admin/classes
 *   PATCH  /admin/classes/:id
 *   DELETE /admin/classes/:id
 *
 *   GET    /admin/class-modules
 *   POST   /admin/class-modules
 *   PATCH  /admin/class-modules/:id
 *   DELETE /admin/class-modules/:id
 *
 *   GET    /admin/class-sections
 *   POST   /admin/class-sections
 *   PATCH  /admin/class-sections/:id
 *   DELETE /admin/class-sections/:id
 *
 *   GET    /admin/finance-categories
 *   POST   /admin/finance-categories
 *   PATCH  /admin/finance-categories/:id
 *   DELETE /admin/finance-categories/:id
 *
 *   GET    /admin/inventory-categories
 *   POST   /admin/inventory-categories
 *   PATCH  /admin/inventory-categories/:id
 *   DELETE /admin/inventory-categories/:id
 *
 *   GET    /admin/honors-catalog
 *   POST   /admin/honors-catalog
 *   PATCH  /admin/honors-catalog/:id
 *   DELETE /admin/honors-catalog/:id
 *
 *   GET    /admin/master-honors
 *   POST   /admin/master-honors
 *   PATCH  /admin/master-honors/:id
 *   DELETE /admin/master-honors/:id
 */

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
  Req,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import 'multer';
import type { Request as ExpressRequest } from 'express';
import {
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
  ApiOperation,
  ApiQuery,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import {
  AuthorizationResource,
  GlobalRoles,
  RequirePermissions,
} from '../common/decorators';
import {
  JwtAuthGuard,
  GlobalRolesGuard,
  PermissionsGuard,
} from '../common/guards';
import { AdminPhaseECatalogsService } from './admin-phase-e-catalogs.service';
import { HonorAssetsService } from './honor-assets.service';
import {
  CreateClassDto,
  UpdateClassDto,
  CreateClassModuleDto,
  UpdateClassModuleDto,
  CreateClassSectionDto,
  UpdateClassSectionDto,
  CreateFinanceCategoryDto,
  UpdateFinanceCategoryDto,
  CreateInventoryCategoryDto,
  UpdateInventoryCategoryDto,
  CreateHonorCatalogDto,
  UpdateHonorCatalogDto,
  CreateMasterHonorDto,
  UpdateMasterHonorDto,
  CreateClassHonorDto,
  UpdateClassHonorDto,
  CreateClassPrerequisiteDto,
  UploadHonorAssetQueryDto,
} from './dto/phase-e-catalogs.dto';
import { GlobalRole } from '../common/authorization/roles';
import { canChangeCatalogStatus } from './catalog-status.policy';
import { filterBySearch } from '../common/search/accent-insensitive';

@ApiTags('Admin - Phase E Catalogs (i18n)')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, GlobalRolesGuard, PermissionsGuard)
@GlobalRoles(GlobalRole.ADMIN, GlobalRole.SUPER_ADMIN)
@AuthorizationResource({ type: 'global' })
@Controller('admin')
export class AdminPhaseECatalogsController {
  constructor(
    private readonly catalogsService: AdminPhaseECatalogsService,
    private readonly honorAssets: HonorAssetsService,
  ) {}

  private getActorId(
    request: ExpressRequest & { user: { sub: string } },
  ): string {
    return request.user.sub;
  }

  // ==========================================================================
  // CLASSES  →  /admin/classes
  // ==========================================================================

  @Get('classes')
  @RequirePermissions('catalogs:read')
  @ApiOperation({
    summary: 'List all classes with their full translations (admin editor)',
  })
  async findAllClasses(@Query('search') search?: string) {
    const data = filterBySearch(
      await this.catalogsService.findAllClasses(),
      search,
      (item) => [item.name],
    );
    return { status: 'success', data };
  }

  @Post('classes')
  @RequirePermissions('catalogs:create')
  @ApiOperation({ summary: 'Create a class with optional translations' })
  async createClass(
    @Body() dto: CreateClassDto,
    @Req() req: ExpressRequest & { user: { sub: string } },
  ) {
    const data = await this.catalogsService.createClass(
      dto,
      this.getActorId(req),
    );
    return { status: 'success', data };
  }

  @Patch('classes/:id')
  @RequirePermissions('catalogs:update')
  @ApiOperation({ summary: 'Update a class and upsert/delete translations' })
  async updateClass(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateClassDto,
    @Req() req: ExpressRequest & { user: { sub: string } },
  ) {
    const data = await this.catalogsService.updateClass(
      id,
      dto,
      this.getActorId(req),
      canChangeCatalogStatus(req, { deletePermission: 'catalogs:delete' }),
    );
    return { status: 'success', data };
  }

  @Delete('classes/:id')
  @RequirePermissions('catalogs:delete')
  @ApiOperation({ summary: 'Soft-delete a class (active = false)' })
  async deleteClass(
    @Param('id', ParseIntPipe) id: number,
    @Req() req: ExpressRequest & { user: { sub: string } },
  ) {
    const data = await this.catalogsService.deleteClass(
      id,
      this.getActorId(req),
    );
    return { status: 'success', data };
  }

  // ==========================================================================
  // CLASS HONORS  →  /admin/classes/:classId/honors
  // ==========================================================================

  @Get('classes/:classId/honors')
  @RequirePermissions('catalogs:read')
  @ApiOperation({
    summary: 'List class-honor relations for a class (includes inactive)',
  })
  @ApiQuery({
    name: 'active',
    required: false,
    type: Boolean,
    description: 'Optional filter by active flag',
  })
  async findClassHonors(
    @Param('classId', ParseIntPipe) classId: number,
    @Query('active') active?: string,
  ) {
    const activeFilter =
      active === undefined
        ? undefined
        : active === 'true'
          ? true
          : active === 'false'
            ? false
            : undefined;
    const data = await this.catalogsService.findClassHonors(
      classId,
      activeFilter,
    );
    return { status: 'success', data };
  }

  @Post('classes/:classId/honors')
  @RequirePermissions('catalogs:create')
  @ApiOperation({ summary: 'Create a class-honor relation' })
  async createClassHonor(
    @Param('classId', ParseIntPipe) classId: number,
    @Body() dto: CreateClassHonorDto,
    @Req() req: ExpressRequest & { user: { sub: string } },
  ) {
    const data = await this.catalogsService.createClassHonor(
      classId,
      dto,
      this.getActorId(req),
    );
    return { status: 'success', data };
  }

  @Patch('classes/:classId/honors/:classHonorId')
  @RequirePermissions('catalogs:update')
  @ApiOperation({
    summary: 'Update class-honor module assignment (null clears the module)',
  })
  async updateClassHonor(
    @Param('classId', ParseIntPipe) classId: number,
    @Param('classHonorId', ParseIntPipe) classHonorId: number,
    @Body() dto: UpdateClassHonorDto,
    @Req() req: ExpressRequest & { user: { sub: string } },
  ) {
    const data = await this.catalogsService.updateClassHonor(
      classId,
      classHonorId,
      dto,
      this.getActorId(req),
    );
    return { status: 'success', data };
  }

  @Delete('classes/:classId/honors/:classHonorId')
  @RequirePermissions('catalogs:delete')
  @ApiOperation({ summary: 'Soft-delete a class-honor relation' })
  async deleteClassHonor(
    @Param('classId', ParseIntPipe) classId: number,
    @Param('classHonorId', ParseIntPipe) classHonorId: number,
    @Req() req: ExpressRequest & { user: { sub: string } },
  ) {
    const data = await this.catalogsService.deleteClassHonor(
      classId,
      classHonorId,
      this.getActorId(req),
    );
    return { status: 'success', data };
  }

  // ==========================================================================
  // CLASS PREREQUISITES  →  /admin/classes/:classId/prerequisites
  // ==========================================================================

  @Get('classes/:classId/prerequisites')
  @RequirePermissions('catalogs:read')
  @ApiOperation({
    summary: 'List class prerequisites (includes inactive)',
  })
  @ApiQuery({
    name: 'active',
    required: false,
    type: Boolean,
    description: 'Optional filter by active flag',
  })
  async findClassPrerequisites(
    @Param('classId', ParseIntPipe) classId: number,
    @Query('active') active?: string,
  ) {
    const activeFilter =
      active === undefined
        ? undefined
        : active === 'true'
          ? true
          : active === 'false'
            ? false
            : undefined;
    const data = await this.catalogsService.findClassPrerequisites(
      classId,
      activeFilter,
    );
    return { status: 'success', data };
  }

  @Post('classes/:classId/prerequisites')
  @RequirePermissions('catalogs:create')
  @ApiOperation({
    summary: 'Create a class prerequisite with cycle validation',
  })
  async createClassPrerequisite(
    @Param('classId', ParseIntPipe) classId: number,
    @Body() dto: CreateClassPrerequisiteDto,
    @Req() req: ExpressRequest & { user: { sub: string } },
  ) {
    const data = await this.catalogsService.createClassPrerequisite(
      classId,
      dto,
      this.getActorId(req),
    );
    return { status: 'success', data };
  }

  @Delete('classes/:classId/prerequisites/:prerequisiteId')
  @RequirePermissions('catalogs:delete')
  @ApiOperation({ summary: 'Soft-delete a class prerequisite' })
  async deleteClassPrerequisite(
    @Param('classId', ParseIntPipe) classId: number,
    @Param('prerequisiteId', ParseIntPipe) prerequisiteId: number,
    @Req() req: ExpressRequest & { user: { sub: string } },
  ) {
    const data = await this.catalogsService.deleteClassPrerequisite(
      classId,
      prerequisiteId,
      this.getActorId(req),
    );
    return { status: 'success', data };
  }

  // ==========================================================================
  // CLASS MODULES  →  /admin/class-modules
  // ==========================================================================

  @Get('class-modules')
  @RequirePermissions('catalogs:read')
  @ApiOperation({
    summary:
      'List all class modules with their full translations (admin editor)',
  })
  @ApiQuery({
    name: 'classId',
    required: false,
    type: Number,
    description: 'Filter by class_id',
  })
  async findAllClassModules(
    @Query('classId') classId?: string,
    @Query('search') search?: string,
  ) {
    const data = filterBySearch(
      await this.catalogsService.findAllClassModules(
        classId ? Number(classId) : undefined,
      ),
      search,
      (item) => [item.name],
    );
    return { status: 'success', data };
  }

  @Post('class-modules')
  @RequirePermissions('catalogs:create')
  @ApiOperation({ summary: 'Create a class module with optional translations' })
  async createClassModule(
    @Body() dto: CreateClassModuleDto,
    @Req() req: ExpressRequest & { user: { sub: string } },
  ) {
    const data = await this.catalogsService.createClassModule(
      dto,
      this.getActorId(req),
    );
    return { status: 'success', data };
  }

  @Patch('class-modules/:id')
  @RequirePermissions('catalogs:update')
  @ApiOperation({
    summary: 'Update a class module and upsert/delete translations',
  })
  async updateClassModule(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateClassModuleDto,
    @Req() req: ExpressRequest & { user: { sub: string } },
  ) {
    const data = await this.catalogsService.updateClassModule(
      id,
      dto,
      this.getActorId(req),
      canChangeCatalogStatus(req, { deletePermission: 'catalogs:delete' }),
    );
    return { status: 'success', data };
  }

  @Delete('class-modules/:id')
  @RequirePermissions('catalogs:delete')
  @ApiOperation({ summary: 'Soft-delete a class module (active = false)' })
  async deleteClassModule(
    @Param('id', ParseIntPipe) id: number,
    @Req() req: ExpressRequest & { user: { sub: string } },
  ) {
    const data = await this.catalogsService.deleteClassModule(
      id,
      this.getActorId(req),
    );
    return { status: 'success', data };
  }

  // ==========================================================================
  // CLASS SECTIONS  →  /admin/class-sections
  // ==========================================================================

  @Get('class-sections')
  @RequirePermissions('catalogs:read')
  @ApiOperation({
    summary:
      'List all class sections with their full translations (admin editor)',
  })
  @ApiQuery({
    name: 'moduleId',
    required: false,
    type: Number,
    description: 'Filter by module_id',
  })
  async findAllClassSections(
    @Query('moduleId') moduleId?: string,
    @Query('search') search?: string,
  ) {
    const data = filterBySearch(
      await this.catalogsService.findAllClassSections(
        moduleId ? Number(moduleId) : undefined,
      ),
      search,
      (item) => [item.name],
    );
    return { status: 'success', data };
  }

  @Post('class-sections')
  @RequirePermissions('catalogs:create')
  @ApiOperation({
    summary: 'Create a class section with optional translations',
  })
  async createClassSection(
    @Body() dto: CreateClassSectionDto,
    @Req() req: ExpressRequest & { user: { sub: string } },
  ) {
    const data = await this.catalogsService.createClassSection(
      dto,
      this.getActorId(req),
    );
    return { status: 'success', data };
  }

  @Patch('class-sections/:id')
  @RequirePermissions('catalogs:update')
  @ApiOperation({
    summary: 'Update a class section and upsert/delete translations',
  })
  async updateClassSection(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateClassSectionDto,
    @Req() req: ExpressRequest & { user: { sub: string } },
  ) {
    const data = await this.catalogsService.updateClassSection(
      id,
      dto,
      this.getActorId(req),
      canChangeCatalogStatus(req, { deletePermission: 'catalogs:delete' }),
    );
    return { status: 'success', data };
  }

  @Delete('class-sections/:id')
  @RequirePermissions('catalogs:delete')
  @ApiOperation({ summary: 'Soft-delete a class section (active = false)' })
  async deleteClassSection(
    @Param('id', ParseIntPipe) id: number,
    @Req() req: ExpressRequest & { user: { sub: string } },
  ) {
    const data = await this.catalogsService.deleteClassSection(
      id,
      this.getActorId(req),
    );
    return { status: 'success', data };
  }

  // ==========================================================================
  // FINANCE CATEGORIES  →  /admin/finance-categories
  // ==========================================================================

  @Get('finance-categories')
  @RequirePermissions('catalogs:read')
  @ApiOperation({
    summary:
      'List all finance categories with their full translations (admin editor)',
  })
  async findAllFinanceCategories(@Query('search') search?: string) {
    const data = filterBySearch(
      await this.catalogsService.findAllFinanceCategories(),
      search,
      (item) => [item.name],
    );
    return { status: 'success', data };
  }

  @Post('finance-categories')
  @RequirePermissions('catalogs:create')
  @ApiOperation({
    summary: 'Create a finance category with optional translations',
  })
  async createFinanceCategory(
    @Body() dto: CreateFinanceCategoryDto,
    @Req() req: ExpressRequest & { user: { sub: string } },
  ) {
    const data = await this.catalogsService.createFinanceCategory(
      dto,
      this.getActorId(req),
    );
    return { status: 'success', data };
  }

  @Patch('finance-categories/:id')
  @RequirePermissions('catalogs:update')
  @ApiOperation({
    summary: 'Update a finance category and upsert/delete translations',
  })
  async updateFinanceCategory(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateFinanceCategoryDto,
    @Req() req: ExpressRequest & { user: { sub: string } },
  ) {
    const data = await this.catalogsService.updateFinanceCategory(
      id,
      dto,
      this.getActorId(req),
      canChangeCatalogStatus(req, { deletePermission: 'catalogs:delete' }),
    );
    return { status: 'success', data };
  }

  @Delete('finance-categories/:id')
  @RequirePermissions('catalogs:delete')
  @ApiOperation({ summary: 'Soft-delete a finance category (active = false)' })
  async deleteFinanceCategory(
    @Param('id', ParseIntPipe) id: number,
    @Req() req: ExpressRequest & { user: { sub: string } },
  ) {
    const data = await this.catalogsService.deleteFinanceCategory(
      id,
      this.getActorId(req),
    );
    return { status: 'success', data };
  }

  // ==========================================================================
  // INVENTORY CATEGORIES  →  /admin/inventory-categories
  // ==========================================================================

  @Get('inventory-categories')
  @RequirePermissions('catalogs:read')
  @ApiOperation({
    summary:
      'List all inventory categories with their full translations (admin editor)',
  })
  async findAllInventoryCategories(@Query('search') search?: string) {
    const data = filterBySearch(
      await this.catalogsService.findAllInventoryCategories(),
      search,
      (item) => [item.name],
    );
    return { status: 'success', data };
  }

  @Post('inventory-categories')
  @RequirePermissions('catalogs:create')
  @ApiOperation({
    summary: 'Create an inventory category with optional translations',
  })
  async createInventoryCategory(
    @Body() dto: CreateInventoryCategoryDto,
    @Req() req: ExpressRequest & { user: { sub: string } },
  ) {
    const data = await this.catalogsService.createInventoryCategory(
      dto,
      this.getActorId(req),
    );
    return { status: 'success', data };
  }

  @Patch('inventory-categories/:id')
  @RequirePermissions('catalogs:update')
  @ApiOperation({
    summary: 'Update an inventory category and upsert/delete translations',
  })
  async updateInventoryCategory(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateInventoryCategoryDto,
    @Req() req: ExpressRequest & { user: { sub: string } },
  ) {
    const data = await this.catalogsService.updateInventoryCategory(
      id,
      dto,
      this.getActorId(req),
      canChangeCatalogStatus(req, { deletePermission: 'catalogs:delete' }),
    );
    return { status: 'success', data };
  }

  @Delete('inventory-categories/:id')
  @RequirePermissions('catalogs:delete')
  @ApiOperation({
    summary: 'Soft-delete an inventory category (active = false)',
  })
  async deleteInventoryCategory(
    @Param('id', ParseIntPipe) id: number,
    @Req() req: ExpressRequest & { user: { sub: string } },
  ) {
    const data = await this.catalogsService.deleteInventoryCategory(
      id,
      this.getActorId(req),
    );
    return { status: 'success', data };
  }

  // ==========================================================================
  // HONORS CATALOG  →  /admin/honors-catalog
  // NOTE: Path avoids conflict with existing /admin/honors (requirements/review)
  // ==========================================================================

  @Get('honors-catalog')
  @RequirePermissions('honors:read')
  @ApiOperation({
    summary: 'List all honors with their full translations (admin editor)',
  })
  async findAllHonors(@Query('search') search?: string) {
    const data = filterBySearch(
      await this.catalogsService.findAllHonors(),
      search,
      (item) => [item.name],
    );
    return { status: 'success', data };
  }

  /**
   * Uploads an honor image or material PDF and returns its public URL. The
   * form saves that URL with create or update, so it also works before the
   * honor exists. Either honors:create or honors:update allows it.
   */
  @Post('honors-catalog/assets')
  @RequirePermissions({
    permissions: ['honors:create', 'honors:update'],
    mode: 'any',
  })
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: 10 * 1024 * 1024 } }),
  )
  @ApiConsumes('multipart/form-data')
  @ApiOperation({
    summary: 'Upload an honor image or material PDF',
    description:
      'kind=image: PNG, JPEG or WebP up to 5 MB. kind=material: PDF up to 10 MB. The MIME must match the file bytes. Returns the public URL to save in honor_image or material_url.',
  })
  @ApiQuery({ name: 'kind', enum: ['image', 'material'] })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file'],
      properties: { file: { type: 'string', format: 'binary' } },
    },
  })
  @ApiResponse({ status: 201, description: '{ kind, url, key }' })
  @ApiResponse({
    status: 400,
    description:
      'HONOR_ASSET_FILE_REQUIRED, FILE_TYPE_INVALID or HONOR_FILE_TOO_LARGE',
  })
  async uploadHonorAsset(
    @Query() query: UploadHonorAssetQueryDto,
    @UploadedFile() file: Express.Multer.File | undefined,
  ) {
    const data = await this.honorAssets.upload(query.kind, file);
    return { status: 'success', data };
  }

  @Post('honors-catalog')
  @RequirePermissions('honors:create')
  @ApiOperation({ summary: 'Create an honor with optional translations' })
  async createHonor(
    @Body() dto: CreateHonorCatalogDto,
    @Req() req: ExpressRequest & { user: { sub: string } },
  ) {
    const data = await this.catalogsService.createHonor(
      dto,
      this.getActorId(req),
    );
    return { status: 'success', data };
  }

  @Patch('honors-catalog/:id')
  @RequirePermissions('honors:update')
  @ApiOperation({ summary: 'Update an honor and upsert/delete translations' })
  async updateHonor(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateHonorCatalogDto,
    @Req() req: ExpressRequest & { user: { sub: string } },
  ) {
    const data = await this.catalogsService.updateHonor(
      id,
      dto,
      this.getActorId(req),
      canChangeCatalogStatus(req, { deletePermission: 'honors:delete' }),
    );
    return { status: 'success', data };
  }

  @Delete('honors-catalog/:id')
  @RequirePermissions('honors:delete')
  @ApiOperation({ summary: 'Soft-delete an honor (active = false)' })
  async deleteHonor(
    @Param('id', ParseIntPipe) id: number,
    @Req() req: ExpressRequest & { user: { sub: string } },
  ) {
    const data = await this.catalogsService.deleteHonor(
      id,
      this.getActorId(req),
    );
    return { status: 'success', data };
  }

  // ==========================================================================
  // MASTER HONORS  →  /admin/master-honors
  // ==========================================================================

  @Get('master-honors')
  @RequirePermissions('honors:read')
  @ApiOperation({
    summary:
      'List all master honors with their full translations (admin editor)',
  })
  async findAllMasterHonors(@Query('search') search?: string) {
    const data = filterBySearch(
      await this.catalogsService.findAllMasterHonors(),
      search,
      (item) => [item.name],
    );
    return { status: 'success', data };
  }

  @Post('master-honors')
  @RequirePermissions('honors:create')
  @ApiOperation({ summary: 'Create a master honor with optional translations' })
  async createMasterHonor(
    @Body() dto: CreateMasterHonorDto,
    @Req() req: ExpressRequest & { user: { sub: string } },
  ) {
    const data = await this.catalogsService.createMasterHonor(
      dto,
      this.getActorId(req),
    );
    return { status: 'success', data };
  }

  @Patch('master-honors/:id')
  @RequirePermissions('honors:update')
  @ApiOperation({
    summary: 'Update a master honor and upsert/delete translations',
  })
  async updateMasterHonor(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateMasterHonorDto,
    @Req() req: ExpressRequest & { user: { sub: string } },
  ) {
    const data = await this.catalogsService.updateMasterHonor(
      id,
      dto,
      this.getActorId(req),
      canChangeCatalogStatus(req, { deletePermission: 'honors:delete' }),
    );
    return { status: 'success', data };
  }

  @Delete('master-honors/:id')
  @RequirePermissions('honors:delete')
  @ApiOperation({ summary: 'Soft-delete a master honor (active = false)' })
  async deleteMasterHonor(
    @Param('id', ParseIntPipe) id: number,
    @Req() req: ExpressRequest & { user: { sub: string } },
  ) {
    const data = await this.catalogsService.deleteMasterHonor(
      id,
      this.getActorId(req),
    );
    return { status: 'success', data };
  }

  @Post('master-honors/:id/recalculate')
  @RequirePermissions('honors:update')
  @ApiOperation({
    summary: 'Queue recalculation of affected users for one master honor',
  })
  async recalculateMasterHonor(
    @Param('id', ParseIntPipe) id: number,
    @Req() req: ExpressRequest & { user: { sub: string } },
  ) {
    const data = await this.catalogsService.recalculateMasterHonor(
      id,
      this.getActorId(req),
    );
    return { status: 'success', data };
  }
}
