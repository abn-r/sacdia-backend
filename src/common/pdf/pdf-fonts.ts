import { Logger } from '@nestjs/common';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { resolveBrandAssetsDirectory } from './brand-logos';

/** Weights of Geist the report PDFs use, by the name they are registered under. */
export const PDF_FONT = {
  regular: 'Geist',
  medium: 'Geist-Medium',
  semibold: 'Geist-SemiBold',
  bold: 'Geist-Bold',
} as const;

export type PdfFontWeight = keyof typeof PDF_FONT;

const FILES: Record<PdfFontWeight, string> = {
  regular: 'Geist-Regular.ttf',
  medium: 'Geist-Medium.ttf',
  semibold: 'Geist-SemiBold.ttf',
  bold: 'Geist-Bold.ttf',
};

// Built-in fonts stand in when a TTF is missing, so a bad deploy still prints.
const FALLBACK: Record<PdfFontWeight, string> = {
  regular: 'Helvetica',
  medium: 'Helvetica',
  semibold: 'Helvetica-Bold',
  bold: 'Helvetica-Bold',
};

const logger = new Logger('PdfFonts');

type FontBuffers = Partial<Record<PdfFontWeight, Buffer>>;

/** Reads the Geist files from `directory` without touching the cache. */
export function readPdfFonts(
  directory = join(resolveBrandAssetsDirectory(), 'fonts'),
): FontBuffers {
  const buffers: FontBuffers = {};
  for (const weight of Object.keys(FILES) as PdfFontWeight[]) {
    try {
      buffers[weight] = readFileSync(join(directory, FILES[weight]));
    } catch (error) {
      logger.warn(
        `Font ${FILES[weight]} could not be read; PDFs fall back to Helvetica: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }
  return buffers;
}

let cached: FontBuffers | undefined;

/**
 * Registers Geist on `doc` and returns the font name to use for each weight
 * (the Helvetica fallback for a weight whose file could not be read).
 */
export function registerPdfFonts(
  doc: PDFKit.PDFDocument,
  buffers: FontBuffers = (cached ??= readPdfFonts()),
): Record<PdfFontWeight, string> {
  const names = { ...FALLBACK };
  for (const weight of Object.keys(FILES) as PdfFontWeight[]) {
    const buffer = buffers[weight];
    if (!buffer) continue;
    doc.registerFont(PDF_FONT[weight], buffer);
    names[weight] = PDF_FONT[weight];
  }
  return names;
}
