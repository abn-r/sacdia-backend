import { ForbiddenException, Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import {
  assertPanelActor,
  canOperateOn,
  type MaterialsActor,
} from '../shared/materials-actor';
import {
  fieldAccountOf,
  pickCollectionAccount,
} from '../shared/collection-account';
import type { CollectionItemDto } from './dto/collection.dto';

/** '•••• 1234' from whatever digits the stored CLABE has; null when none. */
function maskClabe(raw: string | null | undefined): string | null {
  const digits = (raw ?? '').replace(/\D/g, '');
  if (!digits) return null;
  return `•••• ${digits.slice(-4)}`;
}

/**
 * K1 — «Cobro y entrega». One entry per local field of the reach (also the
 * ones without a `material_config` row): the effective collection account,
 * the field's payment instructions, the Materiales override, shipping and
 * pickup. Three queries whatever the number of fields.
 */
@Injectable()
export class CollectionService {
  constructor(private readonly prisma: PrismaService) {}

  async list(
    actor: MaterialsActor,
    localFieldId: number | undefined,
    holdsConfigurePermission: boolean,
  ): Promise<CollectionItemDto[]> {
    assertPanelActor(actor);

    const reach = actor.readLocalFieldIds;
    if (
      localFieldId !== undefined &&
      reach !== 'all' &&
      !reach.includes(localFieldId)
    ) {
      throw new ForbiddenException({
        code: 'local_field_scope_violation',
        message: 'That local_field is outside your territory.',
      });
    }

    const fields = await this.prisma.local_fields.findMany({
      where:
        localFieldId !== undefined
          ? { local_field_id: localFieldId }
          : reach === 'all'
            ? { active: true }
            : { local_field_id: { in: reach } },
      orderBy: { name: 'asc' },
      select: { local_field_id: true, name: true, abbreviation: true },
    });
    if (fields.length === 0) return [];

    const ids = fields.map((f) => f.local_field_id);
    const [configs, fieldRows, inReview] = await Promise.all([
      this.prisma.materialConfig.findMany({
        where: { local_field_id: { in: ids } },
        select: {
          local_field_id: true,
          use_own_account: true,
          bank_name: true,
          account_holder: true,
          bank_account_clabe: true,
          envio_centavos_default: true,
          pickup_address: true,
          updated_at: true,
        },
      }),
      this.prisma.field_payment_order_configs.findMany({
        where: { local_field_id: { in: ids } },
        select: {
          local_field_id: true,
          active: true,
          bank_name: true,
          bank_holder: true,
          bank_clabe: true,
          modified_at: true,
        },
      }),
      // Orders still in review are the ones that will copy the account when
      // approved.
      this.prisma.materialOrder.groupBy({
        by: ['local_field_id'],
        where: { local_field_id: { in: ids }, estado: 'en_revision' },
        _count: { _all: true },
      }),
    ]);
    const inReviewById = new Map(
      inReview.map((g) => [g.local_field_id, g._count._all]),
    );
    const configById = new Map(configs.map((c) => [c.local_field_id, c]));
    const fieldRowById = new Map(fieldRows.map((f) => [f.local_field_id, f]));

    const items = fields.map((field): CollectionItemDto => {
      const config = configById.get(field.local_field_id);
      const fieldRow = fieldRowById.get(field.local_field_id);
      const canConfigure =
        holdsConfigurePermission && canOperateOn(actor, field.local_field_id);
      const effective = pickCollectionAccount(config, fieldRow);

      const account = effective
        ? {
            source: effective.source,
            bank_name: effective.bank_name,
            account_holder: effective.account_holder,
            clabe: canConfigure
              ? effective.clabe
              : (maskClabe(effective.clabe) as string),
            updated_at:
              (effective.source === 'materials'
                ? config?.updated_at
                : fieldRow?.modified_at
              )?.toISOString() ?? null,
          }
        : null;

      const hasOverrideData =
        !!config &&
        !!(
          config.bank_name ||
          config.account_holder ||
          config.bank_account_clabe
        );

      return {
        local_field: {
          local_field_id: field.local_field_id,
          name: field.name,
          abbreviation: field.abbreviation,
        },
        account_status: account ? 'ready' : 'missing',
        account,
        field_account: fieldRow
          ? {
              bank_name: fieldRow.bank_name,
              account_holder: fieldRow.bank_holder,
              clabe_masked: maskClabe(fieldRow.bank_clabe),
              // Whoever configures the field already reads it in full in
              // Órdenes de pago › Instrucciones de pago.
              clabe: canConfigure
                ? (fieldRow.bank_clabe ?? '').replace(/\D/g, '') || null
                : null,
              usable: fieldAccountOf(fieldRow) !== null,
              updated_at: fieldRow.modified_at.toISOString(),
            }
          : null,
        materials_account:
          canConfigure && hasOverrideData && config
            ? {
                bank_name: config.bank_name,
                account_holder: config.account_holder,
                clabe: config.bank_account_clabe,
              }
            : null,
        use_own_account: config?.use_own_account ?? false,
        envio_centavos_default: config?.envio_centavos_default ?? 0,
        pickup_address: config?.pickup_address ?? null,
        updated_at: config?.updated_at?.toISOString() ?? null,
        orders_in_review: inReviewById.get(field.local_field_id) ?? 0,
        viewer: { can_configure: canConfigure },
      };
    });

    // Fields without a usable account first, then by name (already ordered).
    return items.sort(
      (a, b) =>
        Number(a.account_status === 'ready') -
          Number(b.account_status === 'ready') ||
        a.local_field.name.localeCompare(b.local_field.name),
    );
  }
}
