import { AdminCamporeeEventTypesController } from './admin-camporee-event-types.controller';
import { AdminGeographyController } from './admin-geography.controller';
import { AdminPhaseECatalogsController } from './admin-phase-e-catalogs.controller';
import { AdminReferenceController } from './admin-reference.controller';

const ROWS = [{ name: 'Ácaro del polvo' }, { name: 'Polen' }];

/** A service whose every list method resolves the same rows. */
const listing = () =>
  new Proxy({}, { get: () => () => Promise.resolve(ROWS) }) as never;

type Handler = (...args: unknown[]) => Promise<{ data: unknown }>;

const cases: Array<[new (...args: never[]) => object, string, number]> = [
  ...[
    'listActivityTypes',
    'listRelationshipTypes',
    'listAllergies',
    'listDiseases',
    'listClubIdeals',
    'listClubTypes',
    'listMedicines',
  ].map((m) => [AdminReferenceController, m, 0] as const),
  ...(
    [
      ['findAllClasses', 0],
      ['findAllClassModules', 1],
      ['findAllClassSections', 1],
      ['findAllFinanceCategories', 0],
      ['findAllInventoryCategories', 0],
      ['findAllHonors', 0],
      ['findAllMasterHonors', 0],
    ] as const
  ).map(([m, n]) => [AdminPhaseECatalogsController, m, n] as const),
  ...(
    [
      ['listDivisions', 0],
      ['listCountries', 0],
      ['listUnions', 2],
      ['listLocalFields', 1],
      ['listDistricts', 1],
      ['listChurches', 1],
    ] as const
  ).map(([m, n]) => [AdminGeographyController, m, n] as const),
  [AdminCamporeeEventTypesController, 'list', 0],
] as never;

describe('admin catalog list search', () => {
  it.each(cases)(
    '%p.%s filters by search ignoring accents',
    async (Controller, method, filtersBeforeSearch) => {
      const controller = new (Controller as new (...args: never[]) => object)(
        ...([listing(), listing()] as never[]),
      ) as unknown as Record<string, Handler>;
      const before = new Array(filtersBeforeSearch).fill(undefined);

      await expect(
        controller[method](...before, 'acaro'),
      ).resolves.toMatchObject({ data: [ROWS[0]] });
      await expect(
        controller[method](...before, 'zzzz'),
      ).resolves.toMatchObject({ data: [] });
    },
  );
});
