import { getHeapStatistics } from 'node:v8';
import { PDF_WORKER_HEAP_LIMIT_MAX_BYTES } from './certificate-import-pdf-bounds';
import { parseCertificateImportPdf } from './certificate-import-pdf-parse';

/**
 * Entry point of the validation child process (`child_process.fork`).
 * Protocol: `{ ready: true }` after imports, then the parent sends
 * `{ bytes }` and the child answers with one result message. After its last
 * message the child idles until the parent kills it: exiting on its own could
 * beat the parent's read of that message and look like a crash.
 */
type Payload = {
  bytes?: Uint8Array;
};

function idle(): void {
  setInterval(() => undefined, 1_000_000);
}

function send(message: object): Promise<void> {
  return new Promise((resolve) => {
    if (typeof process.send !== 'function') return resolve();
    process.send(message, () => resolve());
  });
}

async function main(): Promise<void> {
  if (typeof process.send !== 'function') process.exit(1);
  process.on('disconnect', () => process.exit(1));

  // A process-level heap flag overrides the cap the parent asked for.
  const heapLimitBytes = getHeapStatistics().heap_size_limit;
  if (heapLimitBytes > PDF_WORKER_HEAP_LIMIT_MAX_BYTES) {
    await send({ uncapped: true, heapLimitBytes });
    return idle();
  }

  const received = new Promise<Payload>((resolve) => {
    process.once('message', (message) =>
      resolve(typeof message === 'object' && message !== null ? message : {}),
    );
  });
  await send({ ready: true });
  const payload = await received;

  const view = payload.bytes;
  const bytes =
    view instanceof Uint8Array
      ? Buffer.from(view.buffer, view.byteOffset, view.byteLength)
      : Buffer.alloc(0);

  let message: object;
  try {
    message = await parseCertificateImportPdf(bytes);
  } catch {
    message = {
      ok: false,
      code: 'CERTIFICATE_IMPORT_PDF_INVALID',
      maxBuffer: 0,
      maxTotal: 0,
      beyond: 0,
      exceeded: false,
    };
  }
  await send({ ...message, maxRssKb: process.resourceUsage().maxRSS });
  idle();
}

void main();
