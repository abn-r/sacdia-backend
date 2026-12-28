import { AdminGeographyService } from '../../admin/admin-geography.service';
import { AdminReferenceService } from '../../admin/admin-reference.service';
import { ClubsService } from '../../clubs/clubs.service';
import { InsuranceAnnualConfigService } from '../../insurance/insurance-annual-config.service';
import { InsuranceConfigService } from '../../insurance/insurance-config.service';
import { PrismaService } from '../../prisma/prisma.service';
import { SystemConfigService } from '../../system-config/system-config.service';
import { EcclesiasticalYearService } from '../services/ecclesiastical-year.service';
import { InstitutionalHierarchyService } from '../services/institutional-hierarchy.service';
import { type ReferenceGroup, rememberReference } from './reference-memory';
import { applicationClientStub } from './reference-memory.testing';

/** Remembers a value now; the returned check tells if it has been forgotten. */
async function probe(prisma: PrismaService, group: ReferenceGroup) {
  const load = jest.fn().mockResolvedValue(1);
  const read = () => rememberReference(prisma, group, 'probe', load);
  await read();
  return async () => {
    await read();
    return load.mock.calls.length > 1;
  };
}

/** Any dependency whose methods only need to resolve. */
const inert = () =>
  new Proxy({}, { get: () => jest.fn().mockResolvedValue(undefined) }) as never;

const committed = (value: unknown) => jest.fn().mockResolvedValue(value);
const failed = () => jest.fn().mockRejectedValue(new Error('rolled back'));

describe.each([
  ['committed', false],
  ['failed', true],
])('reference data writers: %s write', (_name, fails) => {
  const outcome = (value: unknown) => (fails ? failed() : committed(value));

  async function expectForgotten(
    prisma: PrismaService,
    groups: ReferenceGroup[],
    write: () => Promise<unknown>,
  ) {
    const checks = await Promise.all(
      groups.map((group) => probe(prisma, group)),
    );

    if (fails) await expect(write()).rejects.toThrow('rolled back');
    else await write();

    for (const forgotten of checks) {
      await expect(forgotten()).resolves.toBe(!fails);
    }
  }

  it('geography forgets territory and clubs', async () => {
    const prisma = applicationClientStub({
      countries: { findFirst: committed(null) },
      $transaction: outcome({ country_id: 1 }),
    });
    const service = new AdminGeographyService(
      prisma,
      inert(),
      inert(),
      inert(),
    );

    await expectForgotten(prisma, ['territory', 'clubs'], () =>
      service.createCountry({ name: 'México', abbreviation: 'MX' }, 'actor'),
    );
  });

  it('club types forget clubs', async () => {
    const prisma = applicationClientStub({
      club_types: { findFirst: committed(null) },
      $transaction: outcome({ club_type_id: 1 }),
    });
    const service = new AdminReferenceService(
      prisma,
      inert(),
      inert(),
      inert(),
      inert(),
    );

    await expectForgotten(prisma, ['clubs'], () =>
      service.createClubType({ name: 'Aventureros' }, 'actor'),
    );
  });

  it('ecclesiastical years forget years', async () => {
    const prisma = applicationClientStub({
      $transaction: outcome({ year_id: 1 }),
    });
    const service = new AdminReferenceService(
      prisma,
      inert(),
      inert(),
      new EcclesiasticalYearService(prisma, {} as never, {} as never),
      inert(),
    );

    await expectForgotten(prisma, ['years'], () =>
      service.createEcclesiasticalYear(
        { start_date: '2027-01-01', end_date: '2027-12-31' },
        'actor',
      ),
    );
  });

  it('clubs forget the club hierarchy', async () => {
    const $queryRaw = committed([{ division_id: 1 }]);
    const prisma = applicationClientStub({
      $queryRaw,
      clubs: {
        findUnique: committed({ club_id: 6 }),
        update: outcome({ club_id: 6 }),
      },
      club_sections: { findMany: committed([]) },
    });
    const service = new ClubsService(
      prisma,
      inert(),
      inert(),
      inert(),
      inert(),
      inert(),
      inert(),
      inert(),
      inert(),
      inert(),
      inert(),
      inert(),
      inert(),
    );
    const hierarchy = new InstitutionalHierarchyService(prisma);
    await hierarchy.resolveCurrent({ clubId: 6 });

    await expectForgotten(prisma, ['clubs'], () =>
      service.update(6, { name: 'Orión' }),
    );

    await hierarchy.resolveCurrent({ clubId: 6 });
    expect($queryRaw).toHaveBeenCalledTimes(fails ? 1 : 2);
  });

  it('system config forgets settings', async () => {
    const prisma = applicationClientStub({
      system_config: {
        findUnique: committed({ config_value: '5' }),
      },
      $transaction: outcome({ config_value: '10' }),
    });
    const service = new SystemConfigService(prisma, inert());

    await expectForgotten(prisma, ['settings'], () =>
      service.updateByKey('reports.auto_generate_day', '10', 'actor'),
    );
  });

  it('annual insurance config forgets settings', async () => {
    const prisma = applicationClientStub({
      $transaction: outcome(undefined),
      local_fields: {
        findUnique: committed({ local_field_id: 3, name: 'Campo' }),
      },
      club_sections: { findMany: committed([]) },
      field_payment_order_configs: { findFirst: committed(null) },
    });
    const service = new InsuranceAnnualConfigService(prisma, {
      getCurrentYear: committed(null),
    } as never);

    await expectForgotten(prisma, ['settings'], () =>
      service.upsertConfig(
        { purchase_deadline: '2026-05-01', prices: [] },
        { userId: 'actor', localFieldId: 3 },
      ),
    );
  });

  it('insurance cycles forget settings', async () => {
    const prisma = applicationClientStub({
      insurance_products: {
        findUnique: committed({ local_field_id: 3 }),
        findFirst: committed({ local_field_id: 3 }),
      },
      ecclesiastical_years: {
        findUnique: committed({
          year_id: 1,
          start_date: new Date('2026-01-01'),
          end_date: new Date('2026-12-31'),
        }),
      },
      insurance_cycle_configs: {
        findFirst: committed(null),
        create: outcome({ insurance_cycle_config_id: 1 }),
      },
    });
    const service = new InsuranceConfigService(prisma);

    await expectForgotten(prisma, ['settings'], () =>
      service.createCycle(
        {
          insurance_product_id: 10,
          ecclesiastical_year_id: 1,
          club_type_id: 3,
          unit_cost: 125.5,
          purchase_deadline: '2026-03-31',
          timezone: 'America/Mexico_City',
        },
        { userId: 'actor', localFieldId: 3 },
      ),
    );
  });
});
