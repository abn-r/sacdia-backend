import { fork, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { ErrorCode } from '../common/errors/error-codes';
import {
  CERTIFICATE_IMPORT_MAX_PDF_PAGES,
  PDF_WORKER_HEAP_LIMIT_MAX_BYTES,
  certificateImportPdfPayloadEnd,
} from './certificate-import-pdf-bounds';
import { CERTIFICATE_IMPORT_MAX_BYTES } from './certificate-import-files.constants';

export { CERTIFICATE_IMPORT_MAX_PDF_PAGES, PDF_WORKER_HEAP_LIMIT_MAX_BYTES };

/**
 * Render Free, confirmed 2026-10-07: 512 MiB RAM and 0.1 CPU, no memory
 * metrics. render.yaml mirrors that live service ("API Sacdia", free).
 * Assumption, not a measurement: the Nest parent can already occupy ~300 MiB.
 * One validation may add at most 128 MiB of RSS (parent growth plus the
 * validation child), so a single attack stays inside the 512 MiB box.
 */
export const PDF_RENDER_FREE_RAM_BYTES = 512 * 1024 * 1024;
export const PDF_PARENT_RSS_ASSUMPTION_BYTES = 300 * 1024 * 1024;
export const PDF_VALIDATION_RSS_BUDGET_BYTES = 128 * 1024 * 1024;

/** One validation child per process. A second child would stack RSS. */
export const PDF_WORKER_MAX_ACTIVE = 1;
/** Waiters behind the active child. The next call is rejected with no child. */
export const PDF_WORKER_MAX_WAITING = 4;

/**
 * From `fork` until `{ ready: true }`. The child sends that after imports,
 * including pdf-lib. A 1-page child on this machine starts in ~140 ms. At
 * 0.1 CPU that can be about 10× slower, so the budget is 10 s and does not
 * include queue time or parse time.
 */
export const PDF_WORKER_STARTUP_DEADLINE_MS = 10_000;

/** From `{ ready: true }` until the child sends its parse result. */
export const PDF_PARSE_DEADLINE_MS = 2_000;

/**
 * confirm() queue wait. Flutter `receiveTimeout` is 15 s. Startup 10 s +
 * parse 2 s + this 2 s = 14 s, under that timeout even if startup is slow.
 */
export const PDF_CONFIRM_QUEUE_WAIT_MS = 2_000;

/**
 * OCR BullMQ queue wait. Not on the HTTP receive timeout. Four predecessors
 * can each use the startup budget and the parse budget.
 */
export const PDF_OCR_QUEUE_WAIT_MS =
  PDF_WORKER_MAX_WAITING *
  (PDF_WORKER_STARTUP_DEADLINE_MS + PDF_PARSE_DEADLINE_MS);

/**
 * How long the slot stays taken after the caller has a result, until the
 * killed child exits. If this expires, the slot is released anyway.
 */
export const PDF_WORKER_EXIT_WAIT_MS = 1_000;

export const PDF_WORKER_EXIT_TIMEOUT =
  'PDF validation worker did not exit before the release deadline';

/**
 * Old/young caps for the validation child, sized from legitimate PDFs (1
 * page, 5 pages, and a ~9.2 MiB synthetic scan), not from the xref bomb.
 * Those validations used ~20 MiB of heap. 48/16 leaves margin over the ~32 MiB
 * heapTotal. They become `--max-old-space-size` and `--max-semi-space-size`
 * (young generation ≈ 3 × semi-space) on the child, which measure a 72 MiB
 * `heap_size_limit`. The child process gets its own V8 flags whatever the
 * parent runs with (Render starts the parent with `--max-old-space-size=320`,
 * which would override a Worker's resourceLimits). ArrayBuffers are outside
 * this limit; the decode cap covers them.
 */
const PDF_WORKER_OLD_SPACE_MB = 48;
const PDF_WORKER_YOUNG_SPACE_MB = 16;
const PDF_WORKER_SEMI_SPACE_MB = Math.round(PDF_WORKER_YOUNG_SPACE_MB / 3);

/**
 * Environment variables the validation child may see. Everything else,
 * secrets and NODE_OPTIONS included, stays in the parent: NODE_OPTIONS could
 * carry heap flags that override the child's caps.
 */
const PDF_CHILD_ENV_ALLOWLIST = ['PATH', 'NODE_ENV', 'TZ', 'LANG', 'LC_ALL'];

export function buildPdfChildEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const result: NodeJS.ProcessEnv = {};
  for (const name of PDF_CHILD_ENV_ALLOWLIST) {
    if (env[name] !== undefined) result[name] = env[name];
  }
  return result;
}

const PDF_DECODE_CAP_UNAVAILABLE = 'PDF_DECODE_CAP_UNAVAILABLE';
export const PDF_WORKER_BUNDLE_MISSING =
  'PDF validation worker bundle is missing';
export const PDF_WORKER_HEAP_UNCAPPED =
  'PDF validation child heap limit is not capped';

/**
 * Default when the caller omits `queueFullCode`. The OCR worker passes
 * `CERTIFICATE_IMPORT_OCR_UNAVAILABLE`. confirm() passes
 * `CERTIFICATE_IMPORT_PDF_BUSY`, which is HTTP 429.
 */
const PDF_QUEUE_FULL = 'CERTIFICATE_IMPORT_OCR_UNAVAILABLE';

const PDF_CODES = new Set([
  'CERTIFICATE_IMPORT_PDF_INVALID',
  'CERTIFICATE_IMPORT_PDF_ENCRYPTED',
  'CERTIFICATE_IMPORT_PDF_TOO_MANY_PAGES',
]);

export type CertificateImportPdfDecodeStats = {
  maxBuffer: number;
  maxTotal: number;
  beyond: number;
  exceeded: boolean;
};

export type PdfValidationSchedule = (ms: number, fn: () => void) => () => void;

export type PdfValidationOptions = {
  schedule?: PdfValidationSchedule;
  startupDeadlineMs?: number;
  parseDeadlineMs?: number;
  queueWaitMs?: number;
  queueFullCode?: string;
  maxWaiting?: number;
  moduleFilename?: string;
  workerFileExists?: (path: string) => boolean;
  logError?: (message: string) => void;
  beforeWorker?: () => Promise<void> | void;
  /** Test only: the parent ignores `{ ready: true }` until this resolves. */
  holdReady?: boolean;
  releaseImports?: Promise<void>;
  workerExitWaitMs?: number;
  /** Test only: launch this file as-is (compiled JS, no tsx) instead of the module's worker. */
  workerFilename?: string;
  /** Test only: extra child flags, after the caps, so they win. */
  extraExecArgv?: string[];
  /** Test only: called with the child right after it is spawned. */
  onChildSpawned?: (child: ChildProcess) => void;
};

type PdfWorkerMessage = {
  ok?: boolean;
  pages?: number;
  code?: string;
  ready?: boolean;
  uncapped?: boolean;
  heapLimitBytes?: number;
  maxRssKb?: number;
} & Partial<CertificateImportPdfDecodeStats>;

type SlotWaiter = {
  resolve: () => void;
  reject: (error: unknown) => void;
  cancel: () => void;
};

type WorkerLaunch = {
  filename: string;
  execArgv: string[];
};

const nodeRequire = createRequire(__filename);
const logger = new Logger('CertificateImportPdf');

const realSchedule: PdfValidationSchedule = (ms, fn) => {
  const timer = setTimeout(fn, ms);
  return () => clearTimeout(timer);
};

let slotTaken = false;
const waiters: SlotWaiter[] = [];
let activeWorkers = 0;
let peakWorkers = 0;

export function pdfValidationWorkerPeak(): number {
  return peakWorkers;
}

export function resetPdfValidationWorkerPeak(): void {
  peakWorkers = activeWorkers;
}

export function pdfValidationActiveWorkers(): number {
  return activeWorkers;
}

/**
 * Parse the entire document. pdf-lib runs in a child process that is killed
 * after each call. PDFRef.of keeps every ref in a module-level pool that
 * never evicts, so the process is not recycled. Only one child runs at a
 * time: Render Free has 512 MiB and no memory metrics.
 */
export async function assertCertificateImportPdf(
  bytes: Buffer,
  options: PdfValidationOptions = {},
): Promise<number> {
  if (bytes.length > CERTIFICATE_IMPORT_MAX_BYTES) {
    throw new BadRequestException('CERTIFICATE_IMPORT_FILE_TOO_LARGE');
  }
  const end = certificateImportPdfPayloadEnd(bytes);
  if (
    bytes.length < 5 ||
    bytes.subarray(0, 5).toString('ascii') !== '%PDF-' ||
    end < 5 ||
    bytes.subarray(end - 5, end).toString('ascii') !== '%%EOF'
  ) {
    throw new BadRequestException('CERTIFICATE_IMPORT_PDF_INVALID');
  }

  const launch = workerLaunch(options);
  const queued = takeSlot(options);
  if (queued) await queued;
  let releaseOwned = false;
  try {
    if (options.beforeWorker) await options.beforeWorker();
    const message = await validateInChild(bytes, options, launch, () => {
      releaseOwned = true;
    });
    if (message.code === PDF_DECODE_CAP_UNAVAILABLE) {
      throw new Error('PDF decode cap is not installed');
    }
    const stats = decodeStats(message);
    if (message.ok !== true) {
      const code =
        message.code != null && PDF_CODES.has(message.code)
          ? message.code
          : 'CERTIFICATE_IMPORT_PDF_INVALID';
      throw pdfFailure(code, stats);
    }
    if (!Number.isInteger(message.pages) || (message.pages ?? 0) <= 0) {
      throw pdfFailure('CERTIFICATE_IMPORT_PDF_INVALID', stats);
    }
    if ((message.pages ?? 0) > CERTIFICATE_IMPORT_MAX_PDF_PAGES) {
      throw pdfFailure('CERTIFICATE_IMPORT_PDF_TOO_MANY_PAGES', stats);
    }
    return message.pages as number;
  } finally {
    if (!releaseOwned) releaseSlot();
  }
}

function pdfFailure(
  code: string,
  stats: CertificateImportPdfDecodeStats,
): BadRequestException {
  const error = new BadRequestException(code);
  Object.assign(error, { pdfDecode: stats });
  return error;
}

function decodeStats(
  message: PdfWorkerMessage,
): CertificateImportPdfDecodeStats {
  return {
    maxBuffer: numberOrZero(message.maxBuffer),
    maxTotal: numberOrZero(message.maxTotal),
    beyond: numberOrZero(message.beyond),
    exceeded: message.exceeded === true,
  };
}

function numberOrZero(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function takeSlot(options: PdfValidationOptions): Promise<void> | undefined {
  if (!slotTaken) {
    slotTaken = true;
    return undefined;
  }
  const maxWaiting = options.maxWaiting ?? PDF_WORKER_MAX_WAITING;
  const queueFullCode = options.queueFullCode ?? PDF_QUEUE_FULL;
  if (waiters.length >= maxWaiting) {
    throw queueFullException(queueFullCode);
  }
  const schedule = options.schedule ?? realSchedule;
  const queueWaitMs = options.queueWaitMs ?? PDF_OCR_QUEUE_WAIT_MS;
  return new Promise((resolve, reject) => {
    const waiter: SlotWaiter = {
      resolve,
      reject,
      cancel: () => undefined,
    };
    waiter.cancel = schedule(queueWaitMs, () => {
      const index = waiters.indexOf(waiter);
      if (index < 0) return;
      waiters.splice(index, 1);
      reject(queueFullException(queueFullCode));
    });
    waiters.push(waiter);
  });
}

function queueFullException(code: string): HttpException {
  if (code === ErrorCode.CERTIFICATE_IMPORT_PDF_BUSY) {
    return new HttpException(code, HttpStatus.TOO_MANY_REQUESTS);
  }
  return new BadRequestException(code);
}

function releaseSlot(): void {
  const next = waiters.shift();
  if (!next) {
    slotTaken = false;
    return;
  }
  next.cancel();
  next.resolve();
}

function workerLaunch(options: PdfValidationOptions): WorkerLaunch {
  if (options.workerFilename) {
    return { filename: options.workerFilename, execArgv: [] };
  }
  const moduleFilename = options.moduleFilename ?? __filename;
  const exists = options.workerFileExists ?? existsSync;
  const compiled = join(__dirname, 'certificate-import-pdf.worker.js');
  if (moduleFilename.endsWith('.js')) {
    if (!exists(compiled)) {
      const log =
        options.logError ?? ((message: string) => logger.error(message));
      log(PDF_WORKER_BUNDLE_MISSING);
      throw new Error(PDF_WORKER_BUNDLE_MISSING);
    }
    return { filename: compiled, execArgv: [] };
  }
  return {
    filename: join(__dirname, 'certificate-import-pdf.worker.ts'),
    execArgv: ['--import', nodeRequire.resolve('tsx')],
  };
}

function validateInChild(
  bytes: Buffer,
  options: PdfValidationOptions,
  launch: WorkerLaunch,
  onStarted: () => void,
): Promise<PdfWorkerMessage> {
  const schedule = options.schedule ?? realSchedule;
  const startupMs = options.startupDeadlineMs ?? PDF_WORKER_STARTUP_DEADLINE_MS;
  const parseMs = options.parseDeadlineMs ?? PDF_PARSE_DEADLINE_MS;
  const exitWaitMs = options.workerExitWaitMs ?? PDF_WORKER_EXIT_WAIT_MS;
  const log = options.logError ?? ((message: string) => logger.error(message));
  // fork() defaults execArgv to the parent's, so it is always set here.
  const child = fork(launch.filename, [], {
    execArgv: [
      ...launch.execArgv,
      `--max-old-space-size=${PDF_WORKER_OLD_SPACE_MB}`,
      `--max-semi-space-size=${PDF_WORKER_SEMI_SPACE_MB}`,
      ...(options.extraExecArgv ?? []),
    ],
    env: buildPdfChildEnv(process.env),
    serialization: 'advanced',
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });
  onStarted();
  activeWorkers += 1;
  if (activeWorkers > peakWorkers) peakWorkers = activeWorkers;

  return new Promise((resolve, reject) => {
    let resultSettled = false;
    let released = false;
    let shutdownStarted = false;
    let parseArmed = false;
    let readySeen = false;
    let readyGateOpen = options.holdReady !== true;
    let cancelStartup: () => void = () => undefined;
    let cancelParse: () => void = () => undefined;
    let cancelExitWait: () => void = () => undefined;
    const invalid = () =>
      reject(pdfFailure('CERTIFICATE_IMPORT_PDF_INVALID', emptyStats()));
    const releaseResources = () => {
      if (released) return;
      released = true;
      cancelExitWait();
      activeWorkers -= 1;
      releaseSlot();
    };
    const beginShutdown = () => {
      if (shutdownStarted || released) return;
      shutdownStarted = true;
      cancelExitWait = schedule(exitWaitMs, () => {
        log(PDF_WORKER_EXIT_TIMEOUT);
        releaseResources();
      });
      try {
        child.kill('SIGKILL');
      } catch {
        releaseResources();
      }
    };
    const fail = () => {
      if (resultSettled) return;
      resultSettled = true;
      cancelStartup();
      cancelParse();
      invalid();
      beginShutdown();
    };
    const armParse = () => {
      if (parseArmed || resultSettled) return;
      parseArmed = true;
      cancelStartup();
      cancelParse = schedule(parseMs, () => fail());
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      child.send({ bytes: copy }, (err) => {
        if (err) fail();
      });
    };
    child.once('exit', () => {
      if (!resultSettled) {
        resultSettled = true;
        cancelStartup();
        cancelParse();
        invalid();
      }
      releaseResources();
    });
    child.once('error', () => fail());
    try {
      options.onChildSpawned?.(child);
      cancelStartup = schedule(startupMs, () => fail());
      if (options.holdReady && options.releaseImports) {
        void Promise.resolve(options.releaseImports).then(() => {
          readyGateOpen = true;
          if (readySeen) armParse();
        });
      }
    } catch {
      fail();
      return;
    }
    child.on('message', (message: PdfWorkerMessage) => {
      if (resultSettled) return;
      if (message?.ready === true) {
        readySeen = true;
        if (readyGateOpen) armParse();
        return;
      }
      resultSettled = true;
      cancelStartup();
      cancelParse();
      if (message?.uncapped === true) {
        const mib = Math.round(numberOrZero(message.heapLimitBytes) / 1048576);
        log(`${PDF_WORKER_HEAP_UNCAPPED}: ${mib} MiB`);
        reject(new Error(PDF_WORKER_HEAP_UNCAPPED));
      } else {
        resolve(message ?? {});
      }
      beginShutdown();
    });
  });
}

function emptyStats(): CertificateImportPdfDecodeStats {
  return { maxBuffer: 0, maxTotal: 0, beyond: 0, exceeded: false };
}
