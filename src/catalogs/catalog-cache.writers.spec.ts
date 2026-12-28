import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

/**
 * Tables behind the cached class detail and honor requirements.
 * Every write to them must bump its namespace after the commit; then update
 * the count here. `scripts/` and `prisma/seeds` are outside: after running one,
 * call `POST /admin/catalogs/cache/invalidate`.
 */
const TABLES =
  'classes|class_modules|class_sections|class_honors|class_prerequisites|honors|honor_requirements';

const WRITERS = {
  'admin/admin-honors.service.ts': 7,
  'admin/admin-phase-e-catalogs.service.ts': 17,
  // Only run from `scripts/import-adventurer-specialties.ts`.
  'honors/adventurer-specialties-importer.ts': 4,
};

describe('writers of the cached catalogs', () => {
  it('are all known', () => {
    const src = join(__dirname, '..');
    const write = new RegExp(
      `\\.(?:${TABLES})\\s*\\.(?:create|update|upsert|delete)(?:Many)?(?:AndReturn)?\\(`,
      'g',
    );
    const found: Record<string, number> = {};
    for (const entry of readdirSync(src, {
      recursive: true,
      withFileTypes: true,
    })) {
      if (!entry.isFile() || !/(?<!\.spec)\.ts$/.test(entry.name)) continue;
      const path = join(entry.parentPath, entry.name);
      const count = readFileSync(path, 'utf8').match(write)?.length ?? 0;
      if (count > 0) found[relative(src, path).replaceAll('\\', '/')] = count;
    }
    expect(found).toEqual(WRITERS);
  });
});
