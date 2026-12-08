import { Logger } from '@nestjs/common';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** PNG buffers of the brand marks; `null` when a file could not be read. */
export interface BrandLogos {
  sacdia: Buffer | null;
  iasd: Buffer | null;
}

const logger = new Logger('BrandLogos');

/**
 * Same resolution as the pinned tzdb: next to this module, so it works from
 * `src` (jest/ts-node) and from `dist` (nest-cli copies `assets/*.png`).
 */
export function resolveBrandAssetsDirectory(
  moduleDirectory = __dirname,
): string {
  return join(moduleDirectory, 'assets');
}

function readLogo(directory: string, file: string): Buffer | null {
  try {
    return readFileSync(join(directory, file));
  } catch (error) {
    logger.warn(
      `Brand logo ${file} could not be read; PDFs render without it: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
    return null;
  }
}

/** Reads both logos from `directory` without touching the cache. */
export function readBrandLogos(
  directory = resolveBrandAssetsDirectory(),
): BrandLogos {
  return {
    sacdia: readLogo(directory, 'sacdia-logo.png'),
    iasd: readLogo(directory, 'iasd-logo.png'),
  };
}

let cached: BrandLogos | undefined;

/** Loads the logos once per process and keeps the buffers. */
export function loadBrandLogos(): BrandLogos {
  cached ??= readBrandLogos();
  return cached;
}

/** The three club types; each has its official section logo. */
export type SectionKind = 'adventurers' | 'pathfinders' | 'master_guides';

const SECTION_FILES: Record<SectionKind, string> = {
  adventurers: 'section-aventureros.png',
  pathfinders: 'section-conquistadores.png',
  master_guides: 'section-guias-mayores.png',
};

function fold(value: string): string {
  return value.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

/**
 * Club type from its name, in any of the app's languages. Ids are not a
 * contract, so the type is matched by name, as the admin does. Null when the
 * name matches none of the three.
 */
export function resolveSectionKind(
  clubTypeName: string | null | undefined,
): SectionKind | null {
  const name = fold(clubTypeName ?? '');
  if (!name) return null;
  if (
    name.includes('guia') ||
    name.includes('master') ||
    name.includes('guide')
  ) {
    return 'master_guides';
  }
  if (name.includes('aventur') || name.includes('adventur')) {
    return 'adventurers';
  }
  if (
    name.includes('conquist') ||
    name.includes('pathfind') ||
    name.includes('desbrav')
  ) {
    return 'pathfinders';
  }
  return null;
}

const sectionCache = new Map<SectionKind, Buffer | null>();

/** The official logo of a club type, read once per process. */
export function loadSectionLogo(kind: SectionKind | null): Buffer | null {
  if (!kind) return null;
  if (!sectionCache.has(kind)) {
    sectionCache.set(
      kind,
      readLogo(resolveBrandAssetsDirectory(), SECTION_FILES[kind]),
    );
  }
  return sectionCache.get(kind) ?? null;
}
