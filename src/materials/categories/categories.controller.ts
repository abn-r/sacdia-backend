import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Request,
  UseGuards,
} from '@nestjs/common';
import { ParseUuidParamPipe } from '../../common/pipes/parse-uuid-param.pipe';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import {
  AuthorizationResource,
  RequirePermissions,
} from '../../common/decorators';
import { JwtAuthGuard, PermissionsGuard } from '../../common/guards';
import { PrismaService } from '../../prisma/prisma.service';
import {
  MATERIALS_MANAGE_INVENTORY,
  MATERIALS_READ,
} from '../shared/permissions';
import { resolveMaterialsActor } from '../shared/materials-actor';
import { resolveCategoryActor } from './category-actor';
import { CategoriesService } from './categories.service';
import { CreateCategoryDto } from './dto/create-category.dto';
import { UpdateCategoryDto } from './dto/update-category.dto';
import { CategoryAdminDto } from './dto/category.dto';

@ApiTags('Materials — Categories (admin)')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@AuthorizationResource({ type: 'active_assignment' })
@Controller('materials/categories')
export class CategoriesController {
  constructor(
    private readonly categoriesService: CategoriesService,
    private readonly prisma: PrismaService,
  ) {}

  // GET /materials/categories — admin list (includes inactive + product_count)
  @Get()
  @RequirePermissions(MATERIALS_READ)
  @ApiOperation({
    summary:
      'List all material categories (panel only; includes inactive; products_in_my_field when the reach is one field)',
  })
  @ApiResponse({ status: 200, type: CategoryAdminDto, isArray: true })
  @ApiResponse({
    status: 403,
    description: 'MATERIALS_PANEL_SCOPE_REQUIRED (club caller)',
  })
  async list(@Request() req: any): Promise<CategoryAdminDto[]> {
    const who = await resolveCategoryActor(this.prisma, req);
    return this.categoriesService.list(who);
  }

  // POST /materials/categories
  @Post()
  @RequirePermissions(MATERIALS_MANAGE_INVENTORY)
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Create a new material category' })
  @ApiResponse({ status: 201, type: CategoryAdminDto })
  @ApiResponse({ status: 409, description: 'slug already exists' })
  @ApiResponse({
    status: 403,
    description: 'MATERIALS_SUPERVISE_ONLY (union / division)',
  })
  async create(
    @Body() dto: CreateCategoryDto,
    @Request() req: any,
  ): Promise<CategoryAdminDto> {
    const actor = await resolveMaterialsActor(this.prisma, req);
    return this.categoriesService.create(dto, actor);
  }

  // PATCH /materials/categories/:id
  @Patch(':id')
  @RequirePermissions(MATERIALS_MANAGE_INVENTORY)
  @ApiOperation({ summary: 'Update an existing category' })
  @ApiParam({ name: 'id', type: String })
  @ApiResponse({ status: 200, type: CategoryAdminDto })
  @ApiResponse({
    status: 403,
    description:
      'MATERIALS_CATEGORY_SHARED (field operator, category used by another field) or MATERIALS_SUPERVISE_ONLY',
  })
  @ApiResponse({ status: 404, description: 'Category not found' })
  @ApiResponse({
    status: 409,
    description: 'Cannot deactivate a category with active products',
  })
  async update(
    @Param('id', ParseUuidParamPipe) id: string,
    @Body() dto: UpdateCategoryDto,
    @Request() req: any,
  ): Promise<CategoryAdminDto> {
    const who = await resolveCategoryActor(this.prisma, req);
    return this.categoriesService.update(id, dto, who);
  }

  // DELETE /materials/categories/:id — soft (active=false), blocked if products exist
  @Delete(':id')
  @RequirePermissions(MATERIALS_MANAGE_INVENTORY)
  @ApiOperation({
    summary:
      'Soft-delete a category (active=false). Blocked when products reference it.',
  })
  @ApiParam({ name: 'id', type: String })
  @ApiResponse({
    status: 200,
    schema: {
      properties: {
        id: { type: 'string' },
        active: { type: 'boolean', example: false },
      },
    },
  })
  @ApiResponse({
    status: 403,
    description:
      'MATERIALS_CATEGORY_SHARED (field operator, category used by another field) or MATERIALS_SUPERVISE_ONLY',
  })
  @ApiResponse({ status: 404, description: 'Category not found' })
  @ApiResponse({ status: 409, description: 'Category in use by products' })
  async softDelete(
    @Param('id', ParseUuidParamPipe) id: string,
    @Request() req: any,
  ): Promise<{ id: string; active: false }> {
    const who = await resolveCategoryActor(this.prisma, req);
    return this.categoriesService.softDelete(id, who);
  }
}
