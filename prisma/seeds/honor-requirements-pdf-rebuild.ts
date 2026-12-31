import type { Pool } from 'pg';
import * as fs from 'fs';
import * as path from 'path';

/** In order: the second one fixes honors the first one does not touch. */
const REPAIR_MIGRATIONS = [
  '20261226150000_honor_requirements_from_pdfs',
  '20261226160000_honor_requirements_repeated_sub_items',
];

/**
 * Restores the requirements copied from the original PDFs.
 *
 * The seeds read `docs/working/honors-especialidades/`, where blank answer
 * lines were taken as requirements, sub-items were numbered out of place and
 * some texts repeat them, so on their own they bring that damage back. The
 * migrations cannot do it in a new database: they run before the honors exist
 * and skip them. Their SQL is idempotent, and each multi-statement query runs
 * as a single transaction.
 */
export async function applyHonorRequirementsPdfRebuild(
  pool: Pool,
): Promise<void> {
  for (const name of REPAIR_MIGRATIONS) {
    const file = path.resolve(
      __dirname,
      '../migrations',
      name,
      'migration.sql',
    );
    await pool.query(fs.readFileSync(file, 'utf-8'));
  }
  console.log('   Requirements restored from the original PDFs.');
}
