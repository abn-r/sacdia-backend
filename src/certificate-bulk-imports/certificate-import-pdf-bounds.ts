export const CERTIFICATE_IMPORT_MAX_PDF_PAGES = 5;

const PDF_WHITESPACE = new Set([0, 9, 10, 12, 13, 32]);

/** Index just past the payload. Ignores only PDF whitespace after %%EOF. */
export function certificateImportPdfPayloadEnd(bytes: Buffer): number {
  let end = bytes.length;
  while (end > 0 && PDF_WHITESPACE.has(bytes[end - 1])) end--;
  return end;
}

/**
 * Highest `heap_size_limit` the validation child may start with. 48 MiB old
 * space + 5 MiB semi-space measures 72 MiB; anything above this means a heap
 * flag overrode the child's cap, so it must not read bytes.
 */
export const PDF_WORKER_HEAP_LIMIT_MAX_BYTES = 128 * 1024 * 1024;
