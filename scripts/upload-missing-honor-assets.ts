/**
 * upload-missing-honor-assets.ts
 *
 * Uploads honor assets that the catalog already references but that are
 * missing from their bucket: patch images (HONORS_IMAGES, the URL stored in
 * `honors.honor_image`) or requirement PDFs (HONORS_PDF, the URL stored in
 * `honors.material_url`). Each local file `<name>.<ext>` goes to the relative
 * key `<name>.<ext>`, so the stored URL starts working without touching the
 * database.
 *
 * Never overwrites: a key that already exists is skipped and reported.
 *
 * HOW TO RUN
 * ----------
 * Dry-run (default; validates the files and prints the plan):
 *   pnpm exec tsx scripts/upload-missing-honor-assets.ts --kind images --dir <folder>
 *   pnpm exec tsx scripts/upload-missing-honor-assets.ts --kind pdf --dir <folder>
 *
 * Apply (uploads, then checks every public URL answers 200):
 *   pnpm exec tsx scripts/upload-missing-honor-assets.ts --kind pdf --dir <folder> --apply
 *
 * Needs the R2 variables of the target bucket (.env).
 */

import 'dotenv/config';

import fs from 'node:fs/promises';
import path from 'node:path';

import { ConfigService } from '@nestjs/config';

import { StorageBucketAlias } from '../src/common/services/file-storage.service';
import { R2FileStorageService } from '../src/common/services/r2-file-storage.service';

interface AssetKind {
  bucket: StorageBucketAlias;
  label: string;
  safeName: RegExp;
  magic: Buffer;
  contentType: string;
  maxBytes: number;
}

const KINDS: Record<string, AssetKind> = {
  images: {
    bucket: StorageBucketAlias.HONORS_IMAGES,
    label: 'PNG',
    safeName: /^[a-z0-9][a-z0-9_-]*\.png$/,
    magic: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    contentType: 'image/png',
    maxBytes: 5 * 1024 * 1024,
  },
  pdf: {
    bucket: StorageBucketAlias.HONORS_PDF,
    label: 'PDF',
    safeName: /^[a-z0-9][a-z0-9_-]*\.pdf$/,
    magic: Buffer.from('%PDF-', 'ascii'),
    contentType: 'application/pdf',
    maxBytes: 20 * 1024 * 1024,
  },
};

function getArg(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index === -1 ? undefined : process.argv[index + 1];
}

async function publicStatus(url: string): Promise<number> {
  const response = await fetch(url, { method: 'HEAD' });
  return response.status;
}

async function main(): Promise<void> {
  const kindArg = getArg('--kind');
  const kind = kindArg ? KINDS[kindArg] : undefined;
  if (!kind) {
    throw new Error(`--kind is required: ${Object.keys(KINDS).join(' | ')}`);
  }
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
    if (!kind.safeName.test(name)) {
      errors.push(`${name}: unexpected file name`);
      continue;
    }
    const buffer = await fs.readFile(path.join(dir, name));
    if (!buffer.subarray(0, kind.magic.length).equals(kind.magic)) {
      errors.push(`${name}: not a ${kind.label}`);
    } else if (buffer.length > kind.maxBytes) {
      errors.push(`${name}: larger than ${kind.maxBytes} bytes`);
    } else {
      files.push({ name, buffer });
    }
  }

  console.log(`Folder: ${dir}`);
  console.log(`Bucket: ${kind.bucket}`);
  console.log(
    `Valid ${kind.label} files: ${files.length}; rejected: ${errors.length}`,
  );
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
      const result = await storage.upload(kind.bucket, file.name, file.buffer, {
        contentType: kind.contentType,
        overwrite: false,
      });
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
