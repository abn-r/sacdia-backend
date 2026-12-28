import { AdminPhaseECatalogsService } from '../admin/admin-phase-e-catalogs.service';
import { ClassesService } from '../classes/classes.service';
import { ErrorCode } from '../common/errors/error-codes';
import {
  CatalogCacheService,
  CLASSES_CACHE_NAMESPACE,
  HONORS_CACHE_NAMESPACE,
} from './catalog-cache.service';

/** Stores JSON, as Redis does, so a cached read never shares references. */
function memoryCache() {
  const store = new Map<string, string>();
  return new CatalogCacheService({
    get: (key: string) =>
      Promise.resolve(
        store.has(key) ? (JSON.parse(store.get(key)!) as unknown) : undefined,
      ),
    set: (key: string, value: unknown) => {
      store.set(key, JSON.stringify(value));
      return Promise.resolve(value);
    },
    del: (key: string) => Promise.resolve(store.delete(key)),
  } as never);
}

/** A service with only the given fields, whatever its constructor order. */
function build<T>(type: { prototype: T }, fields: object): T {
  return Object.assign(
    Object.create(type.prototype as object) as object,
    { logger: { log: jest.fn(), warn: jest.fn() } },
    fields,
  ) as T;
}

describe('catalog reads served from the cache', () => {
  let catalogCache: CatalogCacheService;

  beforeEach(() => {
    catalogCache = memoryCache();
  });

  describe('class detail', () => {
    let locale: string;
    const findClass = jest.fn();
    const translationService = {
      getCurrentLocale: () => locale,
      translateMany: (rows: object[]) => rows.map((row) => ({ ...row })),
      validateTranslations: jest.fn(),
      upsertTranslations: jest.fn(),
    };
    let classes: ClassesService;

    beforeEach(() => {
      locale = 'es';
      findClass.mockReset().mockImplementation(() =>
        Promise.resolve({
          class_id: 7,
          name: 'Amigo',
          prerequisites: [],
          class_modules: [],
        }),
      );
      classes = build(ClassesService, {
        prisma: { classes: { findUnique: findClass } },
        translationService,
        catalogCache,
      });
    });

    it('reads the database once per class and language', async () => {
      const first = await classes.findOne(7);
      expect(await classes.findOne(7)).toEqual(first);
      expect(await classes.getModules(7)).toEqual([]);
      expect(findClass).toHaveBeenCalledTimes(1);

      locale = 'en';
      await classes.findOne(7);
      await classes.findOne(8);
      expect(findClass).toHaveBeenCalledTimes(3);
    });

    it.each([CLASSES_CACHE_NAMESPACE, HONORS_CACHE_NAMESPACE])(
      'reads it again after a change in %s',
      async (namespace) => {
        await classes.findOne(7);
        await catalogCache.bumpEpoch(namespace);
        await classes.findOne(7);
        expect(findClass).toHaveBeenCalledTimes(2);
      },
    );

    it('does not remember a class that does not exist', async () => {
      findClass.mockResolvedValueOnce(null);
      await expect(classes.findOne(7)).rejects.toMatchObject({
        code: ErrorCode.CLASS_NOT_FOUND,
      });
      await expect(classes.findOne(7)).resolves.toMatchObject({ class_id: 7 });
    });

    it.each<[string, (admin: AdminPhaseECatalogsService) => Promise<unknown>]>([
      [
        'a class honor is removed',
        (admin) => admin.deleteClassHonor(7, 1, 'a'),
      ],
      [
        'a prerequisite is removed',
        (admin) => admin.deleteClassPrerequisite(7, 1, 'a'),
      ],
      ['a section is removed', (admin) => admin.deleteClassSection(1, 'a')],
    ])('reads it again when %s', async (_case, write) => {
      const row = { class_honor_id: 1, section_id: 1, active: true };
      const table = {
        findFirst: jest.fn().mockResolvedValue(row),
        findUnique: jest.fn().mockResolvedValue(row),
        update: jest.fn().mockResolvedValue(row),
      };
      const admin = build(AdminPhaseECatalogsService, {
        prisma: {
          class_honors: table,
          class_prerequisites: table,
          class_sections: table,
        },
        translationService,
        catalogCache,
      });

      await classes.findOne(7);
      await write(admin);
      await classes.findOne(7);
      expect(findClass).toHaveBeenCalledTimes(2);
    });
  });
});
