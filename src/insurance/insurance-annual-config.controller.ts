import {
  Body,
  Controller,
  Get,
  ParseIntPipe,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiQuery,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import {
  AuthorizationResource,
  RequirePermissions,
} from '../common/decorators';
import { JwtAuthGuard, PermissionsGuard } from '../common/guards';
import { AppForbiddenException } from '../common/errors/app.exception';
import { ErrorCode } from '../common/errors/error-codes';
import type { ResolvedAuthorizationProfile } from '../common/services/authorization-context.service';
import { UpsertInsuranceAnnualConfigDto } from './dto/insurance-annual-config.dto';
import { InsuranceAnnualConfigService } from './insurance-annual-config.service';
import { InsuranceConfigScopeResolver } from './insurance-config-scope';

type AnnualConfigRequest = {
  authorizationProfile?: ResolvedAuthorizationProfile;
  user?: { sub?: string; user_id?: string; userId?: string };
};

const LOCAL_FIELD_QUERY = {
  name: 'local_field_id',
  required: false,
  type: Number,
  description:
    'Campo Local a configurar (solo super-admin sin Campo Local propio)',
} as const;

@ApiTags('insurance')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller()
export class InsuranceAnnualConfigController {
  constructor(
    private readonly service: InsuranceAnnualConfigService,
    private readonly configScope: InsuranceConfigScopeResolver,
  ) {}

  @Get('insurance/annual-config')
  @ApiQuery(LOCAL_FIELD_QUERY)
  @RequirePermissions('insurance:configure')
  @AuthorizationResource({
    type: 'global',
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
      'Seguro anual del Campo Local: precio por tipo de club y una fecha límite para el año eclesiástico vigente (el producto queda oculto)',
  })
  @ApiResponse({
    status: 200,
    description:
      '{ local_field, year, purchase_deadline, deadline_locked, timezone, club_types[], has_payment_instructions, multiple_products }',
  })
  async get(
    @Req() request: AnnualConfigRequest,
    @Query('local_field_id', new ParseIntPipe({ optional: true }))
    localFieldId?: number,
  ) {
    const actor = this.resolveActor(request, localFieldId);
    return {
      status: 'success',
      data: await this.service.getConfig(actor.localFieldId),
    };
  }

  @Put('insurance/annual-config')
  @ApiQuery(LOCAL_FIELD_QUERY)
  @RequirePermissions('insurance:configure')
  @AuthorizationResource({
    type: 'global',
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
      'Fija precios por tipo de club y la fecha límite del Campo Local en una transacción; crea el producto oculto si no existe',
  })
  @ApiResponse({
    status: 200,
    description: 'Misma forma que GET /insurance/annual-config',
  })
  @ApiResponse({
    status: 409,
    description:
      'INSURANCE_CYCLE_DEADLINE_LOCKED (compra confirmada y fecha distinta) o INSURANCE_ANNUAL_CONFIG_NO_YEAR (sin año vigente)',
  })
  async put(
    @Body() dto: UpsertInsuranceAnnualConfigDto,
    @Req() request: AnnualConfigRequest,
    @Query('local_field_id', new ParseIntPipe({ optional: true }))
    localFieldId?: number,
  ) {
    return {
      status: 'success',
      data: await this.service.upsertConfig(
        dto,
        this.resolveActor(request, localFieldId),
      ),
    };
  }

  private resolveActor(
    request: AnnualConfigRequest,
    requestedLocalFieldId?: number,
  ) {
    const profile = request.authorizationProfile;
    const userId =
      request.user?.sub ?? request.user?.user_id ?? request.user?.userId;
    if (!profile || !userId) {
      throw new AppForbiddenException(ErrorCode.GUARD_USER_NOT_AUTHENTICATED);
    }
    return {
      userId,
      ...this.configScope.resolve(profile, requestedLocalFieldId),
    };
  }
}
