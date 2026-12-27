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
  Request,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiExtraModels,
  ApiOperation,
  ApiQuery,
  ApiTags,
  getSchemaPath,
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
import { AdminGeographyService } from './admin-geography.service';
import {
  CreateChurchDto,
  CreateCountryDto,
  CreateDivisionDto,
  CreateDistrictDto,
  CreateLocalFieldActiveOpenApiDto,
  CreateLocalFieldDto,
  CreateLocalFieldInactiveOpenApiDto,
  CreateUnionDto,
  UpdateChurchDto,
  UpdateCountryDto,
  UpdateDivisionDto,
  UpdateDistrictDto,
  UpdateLocalFieldDto,
  UpdateUnionDto,
} from './dto';
import { GlobalRole } from '../common/authorization/roles';
import { canChangeCatalogStatus } from './catalog-status.policy';
import { filterBySearch } from '../common/search/accent-insensitive';

@ApiTags('admin-geography')
@ApiBearerAuth()
@ApiExtraModels(
  CreateLocalFieldActiveOpenApiDto,
  CreateLocalFieldInactiveOpenApiDto,
)
@UseGuards(JwtAuthGuard, GlobalRolesGuard, PermissionsGuard)
@GlobalRoles(GlobalRole.ADMIN, GlobalRole.SUPER_ADMIN)
@AuthorizationResource({ type: 'global' })
@Controller('admin')
export class AdminGeographyController {
  constructor(private readonly geographyService: AdminGeographyService) {}

  @Get('divisions')
  @RequirePermissions('countries:read')
  @ApiOperation({
    summary: 'List institutional divisions for admin management',
  })
  async listDivisions(@Query('search') search?: string) {
    const data = filterBySearch(
      await this.geographyService.listDivisions(),
      search,
      (item) => [item.name],
    );
    return { status: 'success', data };
  }

  @Post('divisions')
  @RequirePermissions('countries:create')
  @ApiOperation({ summary: 'Create institutional division' })
  async createDivision(@Body() dto: CreateDivisionDto, @Request() req) {
    const data = await this.geographyService.createDivision(dto, req.user.sub);
    return { status: 'success', data };
  }

  @Patch('divisions/:id')
  @RequirePermissions('countries:update')
  @ApiOperation({ summary: 'Update institutional division' })
  async updateDivision(
    @Param('id', ParseIntPipe) divisionId: number,
    @Body() dto: UpdateDivisionDto,
    @Request() req,
  ) {
    const data = await this.geographyService.updateDivision(
      divisionId,
      dto,
      req.user.sub,
      canChangeCatalogStatus(req, { deletePermission: 'countries:delete' }),
    );
    return { status: 'success', data };
  }

  @Delete('divisions/:id')
  @RequirePermissions('countries:delete')
  @ApiOperation({ summary: 'Soft delete institutional division' })
  async deleteDivision(
    @Param('id', ParseIntPipe) divisionId: number,
    @Request() req,
  ) {
    const data = await this.geographyService.deleteDivision(
      divisionId,
      req.user.sub,
    );
    return { status: 'success', data };
  }

  @Get('countries')
  @RequirePermissions('countries:read')
  @ApiOperation({ summary: 'List countries for admin management' })
  async listCountries(@Query('search') search?: string) {
    const data = filterBySearch(
      await this.geographyService.listCountries(),
      search,
      (item) => [item.name],
    );
    return { status: 'success', data };
  }

  @Post('countries')
  @RequirePermissions('countries:create')
  @ApiOperation({ summary: 'Create country' })
  async createCountry(@Body() dto: CreateCountryDto, @Request() req) {
    const data = await this.geographyService.createCountry(dto, req.user.sub);
    return { status: 'success', data };
  }

  @Patch('countries/:countryId')
  @RequirePermissions('countries:update')
  @ApiOperation({ summary: 'Update country' })
  async updateCountry(
    @Param('countryId', ParseIntPipe) countryId: number,
    @Body() dto: UpdateCountryDto,
    @Request() req,
  ) {
    const data = await this.geographyService.updateCountry(
      countryId,
      dto,
      req.user.sub,
      canChangeCatalogStatus(req, { deletePermission: 'countries:delete' }),
    );
    return { status: 'success', data };
  }

  @Delete('countries/:countryId')
  @RequirePermissions('countries:delete')
  @ApiOperation({ summary: 'Soft delete country' })
  async deleteCountry(
    @Param('countryId', ParseIntPipe) countryId: number,
    @Request() req,
  ) {
    const data = await this.geographyService.deleteCountry(
      countryId,
      req.user.sub,
    );
    return { status: 'success', data };
  }

  @Get('unions')
  @RequirePermissions('unions:read')
  @ApiOperation({ summary: 'List unions for admin management' })
  @ApiQuery({ name: 'countryId', required: false, type: Number })
  @ApiQuery({ name: 'divisionId', required: false, type: Number })
  async listUnions(
    @Query('countryId', new ParseIntPipe({ optional: true }))
    countryId?: number,
    @Query('divisionId', new ParseIntPipe({ optional: true }))
    divisionId?: number,
    @Query('search') search?: string,
  ) {
    const data = filterBySearch(
      await this.geographyService.listUnions({
        countryId,
        divisionId,
      }),
      search,
      (item) => [item.name],
    );
    return { status: 'success', data };
  }

  @Post('unions')
  @RequirePermissions('unions:create')
  @ApiOperation({ summary: 'Create union' })
  async createUnion(@Body() dto: CreateUnionDto, @Request() req) {
    const data = await this.geographyService.createUnion(dto, req.user.sub);
    return { status: 'success', data };
  }

  @Patch('unions/:id')
  @RequirePermissions('unions:update')
  @ApiOperation({ summary: 'Update union' })
  async updateUnion(
    @Param('id', ParseIntPipe) unionId: number,
    @Body() dto: UpdateUnionDto,
    @Request() req,
  ) {
    const data = await this.geographyService.updateUnion(
      unionId,
      dto,
      req.user.sub,
      canChangeCatalogStatus(req, { deletePermission: 'unions:delete' }),
    );
    return { status: 'success', data };
  }

  @Delete('unions/:id')
  @RequirePermissions('unions:delete')
  @ApiOperation({ summary: 'Soft delete union' })
  async deleteUnion(
    @Param('id', ParseIntPipe) unionId: number,
    @Request() req,
  ) {
    const data = await this.geographyService.deleteUnion(unionId, req.user.sub);
    return { status: 'success', data };
  }

  @Get('local-fields')
  @RequirePermissions('local_fields:read')
  @ApiOperation({ summary: 'List local fields for admin management' })
  @ApiQuery({ name: 'unionId', required: false, type: Number })
  async listLocalFields(
    @Query('unionId', new ParseIntPipe({ optional: true }))
    unionId?: number,
    @Query('search') search?: string,
  ) {
    const data = filterBySearch(
      await this.geographyService.listLocalFields(unionId),
      search,
      (item) => [item.name],
    );
    return { status: 'success', data };
  }

  @Post('local-fields')
  @RequirePermissions('local_fields:create')
  @ApiOperation({
    summary: 'Create local field',
    description:
      'timezone is required when active is omitted or true; it may be omitted only when active is false.',
  })
  @ApiBody({
    description:
      'OpenAPI oneOf: active/timezone conditional contract. Runtime still validates via CreateLocalFieldDto + service rules.',
    schema: {
      oneOf: [
        { $ref: getSchemaPath(CreateLocalFieldActiveOpenApiDto) },
        { $ref: getSchemaPath(CreateLocalFieldInactiveOpenApiDto) },
      ],
    },
  })
  async createLocalField(@Body() dto: CreateLocalFieldDto, @Request() req) {
    const data = await this.geographyService.createLocalField(
      dto,
      req.user.sub,
    );
    return { status: 'success', data };
  }

  @Patch('local-fields/:id')
  @RequirePermissions('local_fields:update')
  @ApiOperation({ summary: 'Update local field' })
  async updateLocalField(
    @Param('id', ParseIntPipe) localFieldId: number,
    @Body() dto: UpdateLocalFieldDto,
    @Request() req,
  ) {
    const data = await this.geographyService.updateLocalField(
      localFieldId,
      dto,
      req.user.sub,
      canChangeCatalogStatus(req, { deletePermission: 'local_fields:delete' }),
    );
    return { status: 'success', data };
  }

  @Delete('local-fields/:id')
  @RequirePermissions('local_fields:delete')
  @ApiOperation({ summary: 'Soft delete local field' })
  async deleteLocalField(
    @Param('id', ParseIntPipe) localFieldId: number,
    @Request() req,
  ) {
    const data = await this.geographyService.deleteLocalField(
      localFieldId,
      req.user.sub,
    );
    return { status: 'success', data };
  }

  @Get('districts')
  @RequirePermissions('local_fields:read')
  @ApiOperation({ summary: 'List districts for admin management' })
  @ApiQuery({ name: 'localFieldId', required: false, type: Number })
  async listDistricts(
    @Query('localFieldId', new ParseIntPipe({ optional: true }))
    localFieldId?: number,
    @Query('search') search?: string,
  ) {
    const data = filterBySearch(
      await this.geographyService.listDistricts(localFieldId),
      search,
      (item) => [item.name],
    );
    return { status: 'success', data };
  }

  @Post('districts')
  @RequirePermissions('local_fields:create')
  @ApiOperation({ summary: 'Create district' })
  async createDistrict(@Body() dto: CreateDistrictDto, @Request() req) {
    const data = await this.geographyService.createDistrict(dto, req.user.sub);
    return { status: 'success', data };
  }

  @Patch('districts/:districtId')
  @RequirePermissions('local_fields:update')
  @ApiOperation({ summary: 'Update district' })
  async updateDistrict(
    @Param('districtId', ParseIntPipe) districtId: number,
    @Body() dto: UpdateDistrictDto,
    @Request() req,
  ) {
    const data = await this.geographyService.updateDistrict(
      districtId,
      dto,
      req.user.sub,
      canChangeCatalogStatus(req, { deletePermission: 'local_fields:delete' }),
    );
    return { status: 'success', data };
  }

  @Delete('districts/:districtId')
  @RequirePermissions('local_fields:delete')
  @ApiOperation({ summary: 'Soft delete district' })
  async deleteDistrict(
    @Param('districtId', ParseIntPipe) districtId: number,
    @Request() req,
  ) {
    const data = await this.geographyService.deleteDistrict(
      districtId,
      req.user.sub,
    );
    return { status: 'success', data };
  }

  @Get('churches')
  @RequirePermissions('churches:read')
  @ApiOperation({ summary: 'List churches for admin management' })
  @ApiQuery({ name: 'districtId', required: false, type: Number })
  async listChurches(
    @Query('districtId', new ParseIntPipe({ optional: true }))
    districtId?: number,
    @Query('search') search?: string,
  ) {
    const data = filterBySearch(
      await this.geographyService.listChurches(districtId),
      search,
      (item) => [item.name],
    );
    return { status: 'success', data };
  }

  @Post('churches')
  @RequirePermissions('churches:create')
  @ApiOperation({ summary: 'Create church' })
  async createChurch(@Body() dto: CreateChurchDto, @Request() req) {
    const data = await this.geographyService.createChurch(dto, req.user.sub);
    return { status: 'success', data };
  }

  @Patch('churches/:churchId')
  @RequirePermissions('churches:update')
  @ApiOperation({ summary: 'Update church' })
  async updateChurch(
    @Param('churchId', ParseIntPipe) churchId: number,
    @Body() dto: UpdateChurchDto,
    @Request() req,
  ) {
    const data = await this.geographyService.updateChurch(
      churchId,
      dto,
      req.user.sub,
      canChangeCatalogStatus(req, { deletePermission: 'churches:delete' }),
    );
    return { status: 'success', data };
  }

  @Delete('churches/:churchId')
  @RequirePermissions('churches:delete')
  @ApiOperation({ summary: 'Soft delete church' })
  async deleteChurch(
    @Param('churchId', ParseIntPipe) churchId: number,
    @Request() req,
  ) {
    const data = await this.geographyService.deleteChurch(
      churchId,
      req.user.sub,
    );
    return { status: 'success', data };
  }
}
