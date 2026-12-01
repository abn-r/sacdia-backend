/**
 * upload-missing-honor-images.ts
 *
 * Uploads honor patch images that the catalog already references but that are
 * missing from the HONORS_IMAGES bucket. Each local file `<name>.png` goes to
 * the relative key `<name>.png`, so the URL stored in `honors.honor_image`
 * starts working without touching the database.
 *
 * Never overwrites: a key that already exists is skipped and reported.
 *
 * HOW TO RUN
 * ----------
 * Dry-run (default; validates the files and prints the plan):
 *   pnpm exec tsx scripts/upload-missing-honor-images.ts --dir <folder>
 *
 * Apply (uploads, then checks every public URL answers 200):
 *   pnpm exec tsx scripts/upload-missing-honor-images.ts --dir <folder> --apply
 *
 * Needs the R2 variables of the HONORS_IMAGES bucket (.env).
 */

import 'dotenv/config';

import fs from 'node:fs/promises';
import path from 'node:path';

import { ConfigService } from '@nestjs/config';

import { StorageBucketAlias } from '../src/common/services/file-storage.service';
import { R2FileStorageService } from '../src/common/services/r2-file-storage.service';

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const SAFE_NAME = /^[a-z0-9][a-z0-9_-]*\.png$/;
const MAX_BYTES = 5 * 1024 * 1024;

function getArg(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index === -1 ? undefined : process.argv[index + 1];
}

async function publicStatus(url: string): Promise<number> {
  const response = await fetch(url, { method: 'HEAD' });
  return response.status;
}

async function main(): Promise<void> {
  const dirArg = getArg('--dir');
  if (!dirArg) throw new Error('--dir <folder> is required');
  const dir = path.resolve(dirArg);
  const apply = process.argv.includes('--apply');

  const names = (await fs.readdir(dir))
    .filter((n) => !n.startsWith('.'))
    .sort();
  const errors: string[] = [];
  const files: { name: string; buffer: Buffer }[] = [];
  for (const name of names) {
    if (!SAFE_NAME.test(name)) {
      errors.push(`${name}: unexpected file name`);
      continue;
    }
    const buffer = await fs.readFile(path.join(dir, name));
    if (!buffer.subarray(0, PNG_MAGIC.length).equals(PNG_MAGIC)) {
      errors.push(`${name}: not a PNG`);
    } else if (buffer.length > MAX_BYTES) {
      errors.push(`${name}: larger than ${MAX_BYTES} bytes`);
    } else {
      files.push({ name, buffer });
    }
  }

  console.log(`Folder: ${dir}`);
  console.log(`Valid PNG files: ${files.length}; rejected: ${errors.length}`);
  if (errors.length > 0) {
    for (const error of errors) console.error(`- ${error}`);
    process.exitCode = 1;
    return;
  }

  if (!apply) {
    console.log('Dry-run only. Add --apply to upload.');
    return;
  }

  const storage = new R2FileStorageService(new ConfigService(process.env));
  let uploaded = 0;
  // The storage service answers the same error for "key already exists" and
  // for a failed upload, so both land here.
  const notUploaded: string[] = [];
  const urls: string[] = [];
  for (const [index, file] of files.entries()) {
    try {
      const result = await storage.upload(
        StorageBucketAlias.HONORS_IMAGES,
        file.name,
        file.buffer,
        { contentType: 'image/png', overwrite: false },
      );
      uploaded += 1;
      urls.push(result.url);
      console.log(`[${index + 1}/${files.length}] uploaded ${result.url}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      notUploaded.push(`${file.name}: ${message}`);
      console.log(
        `[${index + 1}/${files.length}] NOT uploaded ${file.name}: ${message}`,
      );
    }
  }

  let reachable = 0;
  const unreachable: string[] = [];
  for (const url of urls) {
    const status = await publicStatus(url);
    if (status === 200) reachable += 1;
    else unreachable.push(`${status} ${url}`);
  }

  console.log(
    `\nUploaded: ${uploaded}; not uploaded (already exists or failed): ${notUploaded.length}`,
  );
  console.log(`Public URL check: ${reachable}/${urls.length} answer 200`);
  for (const line of [...notUploaded, ...unreachable]) {
    console.log(`- ${line}`);
  }
  if (notUploaded.length > 0 || unreachable.length > 0) process.exitCode = 1;
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
