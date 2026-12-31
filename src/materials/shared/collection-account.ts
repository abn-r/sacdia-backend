import type { PrismaService } from '../../prisma/prisma.service';

/**
 * The account a Local Field charges Materiales orders to (decisions D6, D9).
 * `clabe` is always the 18 digits.
 */
export type ResolvedAccount = {
  source: 'field' | 'materials';
  bank_name: string;
  account_holder: string;
  clabe: string;
};

type MaterialConfigRow = {
  local_field_id: number;
  use_own_account: boolean;
  bank_name: string | null;
  account_holder: string | null;
  bank_account_clabe: string | null;
};

type FieldConfigRow = {
  local_field_id: number;
  active: boolean;
  bank_name: string | null;
  bank_holder: string | null;
  bank_clabe: string | null;
};

function filled(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

/**
 * Digits of a CLABE written with spaces or dashes ("0123 4567-..."). Anything
 * else (letters, other symbols) or a length other than 18 → null: the order
 * snapshot column is VarChar(18) and the field row has no format check.
 */
export function normalizeClabe(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const stripped = raw.replace(/[\s-]/g, '');
  return /^\d{18}$/.test(stripped) ? stripped : null;
}

/** Bank part of the field row is usable for Materiales (transfer only). */
export function fieldAccountOf(
  row: FieldConfigRow | undefined,
): ResolvedAccount | null {
  if (!row || !row.active) return null;
  const bankName = filled(row.bank_name);
  const holder = filled(row.bank_holder);
  const clabe = normalizeClabe(row.bank_clabe);
  if (!bankName || !holder || !clabe) return null;
  return {
    source: 'field',
    bank_name: bankName,
    account_holder: holder,
    clabe,
  };
}

/** The optional override kept in `material_config`. */
export function overrideAccountOf(
  row: MaterialConfigRow | undefined,
): ResolvedAccount | null {
  if (!row || !row.use_own_account) return null;
  const bankName = filled(row.bank_name);
  const holder = filled(row.account_holder);
  const clabe = row.bank_account_clabe;
  if (!bankName || !holder || !clabe || !/^\d{18}$/.test(clabe)) return null;
  return {
    source: 'materials',
    bank_name: bankName,
    account_holder: holder,
    clabe,
  };
}

/** Pure rule: override first, then the field row, else null ('missing'). */
export function pickCollectionAccount(
  config: MaterialConfigRow | undefined,
  fieldRow: FieldConfigRow | undefined,
): ResolvedAccount | null {
  return overrideAccountOf(config) ?? fieldAccountOf(fieldRow);
}

/**
 * Resolves the effective collection account of each local field with two
 * queries (never one per field). The table `field_payment_order_configs`
 * belongs to Seguros / Ordenes de pago: it is only READ here, with Prisma,
 * because that module does not export its service.
 */
export async function resolveCollectionAccount(
  prisma: Pick<PrismaService, 'materialConfig' | 'field_payment_order_configs'>,
  localFieldIds: number[],
): Promise<Map<number, ResolvedAccount | null>> {
  const result = new Map<number, ResolvedAccount | null>();
  if (localFieldIds.length === 0) return result;

  const [configs, fieldRows] = await Promise.all([
    prisma.materialConfig.findMany({
      where: { local_field_id: { in: localFieldIds } },
      select: {
        local_field_id: true,
        use_own_account: true,
        bank_name: true,
        account_holder: true,
        bank_account_clabe: true,
      },
    }),
    prisma.field_payment_order_configs.findMany({
      where: { local_field_id: { in: localFieldIds } },
      select: {
        local_field_id: true,
        active: true,
        bank_name: true,
        bank_holder: true,
        bank_clabe: true,
      },
    }),
  ]);

  const configById = new Map(configs.map((c) => [c.local_field_id, c]));
  const fieldById = new Map(fieldRows.map((f) => [f.local_field_id, f]));

  for (const id of localFieldIds) {
    result.set(
      id,
      pickCollectionAccount(configById.get(id), fieldById.get(id)),
    );
  }
  return result;
}
