import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import {
  assertCanOperate,
  type MaterialsActor,
} from '../shared/materials-actor';
import { resolveCollectionAccount } from '../shared/collection-account';
import type { UpdateConfigDto } from './dto/update-config.dto';
import type { ConfigDto } from './dto/config.dto';

const CONFIG_SELECT = {
  local_field_id: true,
  bank_name: true,
  bank_account_clabe: true,
  account_holder: true,
  envio_centavos_default: true,
  pickup_address: true,
  delivery_options: true,
  updated_at: true,
} as const;

const CLABE_PATTERN = /^\d{18}$/;

@Injectable()
export class ConfigService {
  private readonly logger = new Logger(ConfigService.name);

  constructor(private readonly prisma: PrismaService) {}

  // ---------------------------------------------------------------------------
  // GET — REQ-CFG-001
  // Returns the materials config row for a specific local_field. If no row
  // exists yet (campo hasn't been configured), returns zero-defaults so the
  // admin form can render with empty fields.
  // ---------------------------------------------------------------------------

  async get(localFieldId: number): Promise<ConfigDto> {
    const [row, accounts] = await Promise.all([
      this.prisma.materialConfig.findUnique({
        where: { local_field_id: localFieldId },
        select: { ...CONFIG_SELECT, use_own_account: true },
      }),
      resolveCollectionAccount(this.prisma, [localFieldId]),
    ]);
    const account = accounts.get(localFieldId) ?? null;

    // bank_* carry the EFFECTIVE account (override or field instructions).
    // No row yet → placeholder so the UI can render an empty form.
    return {
      local_field_id: localFieldId,
      bank_name: account?.bank_name ?? null,
      bank_account_clabe: account?.clabe ?? null,
      account_holder: account?.account_holder ?? null,
      account_source: account?.source ?? null,
      use_own_account: row?.use_own_account ?? false,
      envio_centavos_default: row?.envio_centavos_default ?? 0,
      pickup_address: row?.pickup_address ?? null,
      delivery_options: row?.delivery_options ?? [],
      updated_at: row?.updated_at ?? null,
    };
  }

  // ---------------------------------------------------------------------------
  // LIST — unscoped callers see every LF; territorial callers pass ids.
  // ---------------------------------------------------------------------------

  async listAll(): Promise<ConfigDto[]> {
    return this.listForScope(undefined);
  }

  async listForScope(
    localFieldIds: number | number[] | undefined,
  ): Promise<ConfigDto[]> {
    if (localFieldIds === undefined) {
      return this.prisma.materialConfig.findMany({
        select: CONFIG_SELECT,
        orderBy: { local_field_id: 'asc' },
      });
    }

    const ids = Array.isArray(localFieldIds) ? localFieldIds : [localFieldIds];
    if (ids.length === 0) {
      return [];
    }

    return this.prisma.materialConfig.findMany({
      where: { local_field_id: { in: ids } },
      select: CONFIG_SELECT,
      orderBy: { local_field_id: 'asc' },
    });
  }

  // ---------------------------------------------------------------------------
  // UPSERT — REQ-CFG-002
  // Per-LF row. We upsert so callers can create the row implicitly on first
  // PATCH (matches the empty-form placeholder behaviour of get()).
  // ---------------------------------------------------------------------------

  async upsert(
    localFieldId: number,
    dto: UpdateConfigDto,
    userId: string,
    actor: MaterialsActor,
  ): Promise<ConfigDto> {
    assertCanOperate(actor, localFieldId);

    // Verify the local_field exists. Without this an arbitrary integer would
    // produce a foreign key violation deep in the upsert.
    const lf = await this.prisma.local_fields.findUnique({
      where: { local_field_id: localFieldId },
      select: { local_field_id: true },
    });
    if (!lf) {
      throw new NotFoundException({
        code: 'local_field_not_found',
        message: `Local field ${localFieldId} not found`,
      });
    }

    // The override account must be complete whenever it is switched on,
    // judged on the state AFTER this update.
    const current = await this.prisma.materialConfig.findUnique({
      where: { local_field_id: localFieldId },
      select: {
        bank_name: true,
        account_holder: true,
        bank_account_clabe: true,
        use_own_account: true,
      },
    });
    const finalUseOwn =
      dto.use_own_account ?? current?.use_own_account ?? false;
    if (finalUseOwn) {
      const name = (
        dto.bank_name !== undefined ? dto.bank_name : current?.bank_name
      )?.trim();
      const holder = (
        dto.account_holder !== undefined
          ? dto.account_holder
          : current?.account_holder
      )?.trim();
      const clabe =
        dto.bank_account_clabe !== undefined
          ? dto.bank_account_clabe
          : current?.bank_account_clabe;
      if (!name || !holder || !clabe || !CLABE_PATTERN.test(clabe)) {
        throw new BadRequestException({
          code: 'override_account_incomplete',
          message:
            'use_own_account needs bank_name, account_holder and an 18-digit bank_account_clabe',
        });
      }
    }

    const updateData: Prisma.MaterialConfigUncheckedUpdateInput = {
      updated_by: userId,
    };
    if (dto.use_own_account !== undefined)
      updateData.use_own_account = dto.use_own_account;

    if (dto.bank_name !== undefined) updateData.bank_name = dto.bank_name;
    if (dto.bank_account_clabe !== undefined)
      updateData.bank_account_clabe = dto.bank_account_clabe;
    if (dto.account_holder !== undefined)
      updateData.account_holder = dto.account_holder;
    if (dto.envio_centavos_default !== undefined)
      updateData.envio_centavos_default = dto.envio_centavos_default;
    if (dto.pickup_address !== undefined)
      updateData.pickup_address = dto.pickup_address;
    if (dto.delivery_options !== undefined)
      updateData.delivery_options =
        dto.delivery_options as Prisma.InputJsonValue;

    const updated = await this.prisma.materialConfig.upsert({
      where: { local_field_id: localFieldId },
      update: updateData,
      create: {
        local_field_id: localFieldId,
        use_own_account: dto.use_own_account ?? false,
        bank_name: dto.bank_name ?? null,
        bank_account_clabe: dto.bank_account_clabe ?? null,
        account_holder: dto.account_holder ?? null,
        envio_centavos_default: dto.envio_centavos_default ?? 0,
        pickup_address: dto.pickup_address ?? null,
        delivery_options:
          dto.delivery_options !== undefined
            ? (dto.delivery_options as Prisma.InputJsonValue)
            : [],
        updated_by: userId,
      },
      select: { local_field_id: true },
    });

    this.logger.log({
      event: 'config.upserted',
      local_field_id: localFieldId,
      updated_by: userId,
    });

    // Same shape as GET: bank_* are the effective account.
    return this.get(updated.local_field_id);
  }
}
