import {
  normalizeClabe,
  pickCollectionAccount,
  resolveCollectionAccount,
} from './collection-account';

const CLABE = '012345678901234567';

const field = (over: Record<string, unknown> = {}) => ({
  local_field_id: 1,
  active: true,
  bank_name: 'BBVA',
  bank_holder: 'Campo Local',
  bank_clabe: CLABE,
  ...over,
});
const config = (over: Record<string, unknown> = {}) => ({
  local_field_id: 1,
  use_own_account: false,
  bank_name: 'Banorte',
  account_holder: 'Tesorería',
  bank_account_clabe: '765432109876543210',
  ...over,
});

describe('normalizeClabe', () => {
  it('strips spaces and dashes', () => {
    expect(normalizeClabe('0123 4567-8901 2345 67')).toBe(CLABE);
  });
  it.each([null, '', '12345', '01234567890123456a', `${CLABE}9`])(
    'rejects %p',
    (value) => {
      expect(normalizeClabe(value)).toBeNull();
    },
  );
});

describe('pickCollectionAccount', () => {
  it('uses the materials override when use_own_account is on and valid', () => {
    expect(
      pickCollectionAccount(config({ use_own_account: true }), field()),
    ).toEqual({
      source: 'materials',
      bank_name: 'Banorte',
      account_holder: 'Tesorería',
      clabe: '765432109876543210',
    });
  });

  it('ignores the override columns while use_own_account is off', () => {
    expect(pickCollectionAccount(config(), field())).toEqual({
      source: 'field',
      bank_name: 'BBVA',
      account_holder: 'Campo Local',
      clabe: CLABE,
    });
  });

  it('falls back to the field row when the override is incomplete', () => {
    const result = pickCollectionAccount(
      config({ use_own_account: true, bank_account_clabe: '123' }),
      field(),
    );
    expect(result?.source).toBe('field');
  });

  it('reads a field CLABE written with spaces and dashes', () => {
    const result = pickCollectionAccount(
      undefined,
      field({ bank_clabe: '0123 4567-8901 2345 67' }),
    );
    expect(result?.clabe).toBe(CLABE);
  });

  it('a field with cash instructions only is missing', () => {
    expect(
      pickCollectionAccount(
        undefined,
        field({ bank_name: null, bank_holder: null, bank_clabe: null }),
      ),
    ).toBeNull();
  });

  it.each([
    ['inactive row', { active: false }],
    ['blank holder', { bank_holder: '   ' }],
    ['CLABE with letters', { bank_clabe: '01234567890123456x' }],
    ['CLABE not 18 digits', { bank_clabe: '0123456789' }],
  ])('%s is missing', (_label, over) => {
    expect(pickCollectionAccount(undefined, field(over))).toBeNull();
  });

  it('no rows at all is missing', () => {
    expect(pickCollectionAccount(undefined, undefined)).toBeNull();
  });
});

describe('resolveCollectionAccount', () => {
  it('reads both tables once for every field and maps each id', async () => {
    const prisma = {
      materialConfig: {
        findMany: jest
          .fn()
          .mockResolvedValue([
            config({ local_field_id: 2, use_own_account: true }),
          ]),
      },
      field_payment_order_configs: {
        findMany: jest.fn().mockResolvedValue([field({ local_field_id: 1 })]),
      },
    };
    const result = await resolveCollectionAccount(prisma as never, [1, 2, 3]);
    expect(prisma.materialConfig.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.field_payment_order_configs.findMany).toHaveBeenCalledTimes(
      1,
    );
    expect(result.get(1)?.source).toBe('field');
    expect(result.get(2)?.source).toBe('materials');
    expect(result.get(3)).toBeNull();
  });

  it('does not query for an empty list', async () => {
    const prisma = {
      materialConfig: { findMany: jest.fn() },
      field_payment_order_configs: { findMany: jest.fn() },
    };
    expect((await resolveCollectionAccount(prisma as never, [])).size).toBe(0);
    expect(prisma.materialConfig.findMany).not.toHaveBeenCalled();
  });
});
