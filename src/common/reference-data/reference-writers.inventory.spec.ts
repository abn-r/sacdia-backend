import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

/** Tables whose rows are remembered by `reference-memory.ts`. */
const TABLES = [
  'clubs',
  'club_sections',
  'club_types',
  'divisions',
  'countries',
  'unions',
  'local_fields',
  'districts',
  'churches',
  'ecclesiastical_years',
  'system_config',
  'insurance_cycle_configs',
].join('|');

const DELEGATE_WRITE = new RegExp(
  `\\.\\s*(${TABLES})\\s*\\.\\s*(?:create|createMany|createManyAndReturn|update|updateMany|updateManyAndReturn|upsert|delete|deleteMany)\\s*\\(`,
  'g',
);

const SQL_WRITE = new RegExp(
  `\\b(?:INSERT\\s+INTO|UPDATE|DELETE\\s+FROM)\\s+(?:"?public"?\\.)?"?(${TABLES})\\b`,
  'g',
);

interface Writer {
  tables: string[];
  /** File that forgets for a helper that runs inside its transaction. */
  clearedBy?: string;
}

const WRITERS: Record<string, Writer> = {
  'admin/admin-geography.service.ts': {
    tables: [
      'churches',
      'countries',
      'districts',
      'divisions',
      'local_fields',
      'unions',
    ],
  },
  'admin/admin-reference.service.ts': {
    tables: ['club_types', 'ecclesiastical_years'],
  },
  'clubs/clubs.service.ts': { tables: ['club_sections', 'clubs'] },
  'insurance/insurance-annual-config.service.ts': {
    tables: ['insurance_cycle_configs'],
  },
  'insurance/insurance-config.service.ts': {
    tables: ['insurance_cycle_configs'],
  },
  'notifications/notification-category-settings.service.ts': {
    tables: ['system_config'],
  },
  'system-config/system-config.service.ts': { tables: ['system_config'] },
  'year-end/year-end-commit.ts': {
    tables: ['ecclesiastical_years'],
    clearedBy: 'year-end/year-end-closure.service.ts',
  },
};

const SRC = join(__dirname, '../..');

function productionFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      return entry.name === '__tests__' ? [] : productionFiles(path);
    }
    return /\.ts$/.test(entry.name) && !/[.-]spec\.ts$/.test(entry.name)
      ? [path]
      : [];
  });
}

function writtenTables(source: string): string[] {
  const found = [DELEGATE_WRITE, SQL_WRITE].flatMap((pattern) =>
    Array.from(source.matchAll(pattern), (match) => match[1]),
  );
  return [...new Set(found)].sort();
}

describe('reference data writers inventory', () => {
  it('sees delegate writes across lines and raw SQL', () => {
    expect(
      writtenTables(
        'await tx.clubs\n  .update({});\nUPDATE "public"."unions" SET;\nDELETE FROM districts',
      ),
    ).toEqual(['clubs', 'districts', 'unions']);
    expect(
      writtenTables('tx.clubs.findMany(); UPDATE unions_translations SET'),
    ).toEqual([]);
  });

  it('every writer of a remembered table is registered', () => {
    const found: Record<string, string[]> = {};
    for (const path of productionFiles(SRC)) {
      const tables = writtenTables(readFileSync(path, 'utf8'));
      if (tables.length) found[relative(SRC, path)] = tables;
    }
    const registered = Object.fromEntries(
      Object.entries(WRITERS).map(([file, { tables }]) => [file, tables]),
    );

    // If this fails: the file writes a table that is served from memory. Call
    // forgetReferenceData(this.prisma, group) after the commit (or
    // invalidateCurrentYearCache() for ecclesiastical_years), never inside the
    // $transaction callback, then list the file and its tables in WRITERS.
    expect(found).toEqual(registered);
  });

  it.each(Object.entries(WRITERS))('%s forgets what it writes', (file, w) => {
    const source = readFileSync(join(SRC, w.clearedBy ?? file), 'utf8');

    // If this fails: after the write commits, call
    // forgetReferenceData(this.prisma, group) or invalidateCurrentYearCache().
    expect(source).toMatch(
      /\b(forgetReferenceData|invalidateCurrentYearCache)\(/,
    );
  });
});
