// In-memory tracker for background receipt-OCR jobs. A digitization run takes tens of
// seconds on the local GPU (OLLAMA_NUM_PARALLEL=1 on a 4 GB card), so the API starts it
// here and the client polls. State lives on globalThis (survives dev hot-reloads, dies
// with the process — no DB migration); at most one job may run at a time. Finished jobs
// are pruned after half an hour, and a stuck "running" job times out after five minutes
// so a hung promise can never lock the GPU forever.

export type ReceiptOcrState = "running" | "done" | "error";
export type ReceiptOcrStatus = ReceiptOcrState | "idle";

/** A known, client-safe OCR failure (its code maps to a translated message). */
export class ReceiptOcrControlledError extends Error {
  readonly code: string;
  model?: string;

  constructor(code: string, model?: string) {
    super(code);
    this.name = "ReceiptOcrControlledError";
    this.code = code;
    if (model) this.model = model;
  }
}

export interface ReceiptOcrJob {
  transactionId: number;
  /** The receipt photo this job was started for, to detect stale results. */
  receiptUrl: string | null;
  state: ReceiptOcrState;
  startedAt: number;
  finishedAt: number | null;
  /** Serialized digitize payload when state is "done". */
  result?: unknown;
  /** Error code (e.g. "notConfigured") when state is "error". */
  error?: string;
  model?: string;
  /** Set when the receipt photo changed (replace, rotate, remove) while running. */
  invalidated?: boolean;
}

const FINISHED_JOB_TTL_MS = 30 * 60_000;
/** 5 min > the ~180 s OCR budget plus cleanup: a hung runner still frees the slot. */
const MAX_RUNNING_JOB_MS = 5 * 60_000;

declare global {
  // eslint-disable-next-line no-var
  var __arcaReceiptOcrJobs: Map<number, ReceiptOcrJob> | undefined;
}

function jobs(): Map<number, ReceiptOcrJob> {
  if (!globalThis.__arcaReceiptOcrJobs) globalThis.__arcaReceiptOcrJobs = new Map();
  return globalThis.__arcaReceiptOcrJobs;
}

function pruneFinished(now: number): void {
  for (const [id, job] of jobs()) {
    if (job.state === "running") {
      // Server-side watchdog: a runner that never settles must not hold the GPU slot.
      if (now - job.startedAt > MAX_RUNNING_JOB_MS) {
        job.state = "error";
        job.error = "timeout";
        job.finishedAt = now;
      }
      continue;
    }
    if (job.finishedAt != null && now - job.finishedAt > FINISHED_JOB_TTL_MS) jobs().delete(id);
  }
}

export function getReceiptOcrJob(
  transactionId: number,
  expectedReceiptUrl?: string | null,
): ReceiptOcrJob | null {
  pruneFinished(Date.now());
  const job = jobs().get(transactionId) ?? null;
  if (!job || expectedReceiptUrl === undefined) return job;
  const stale = job.invalidated === true || job.receiptUrl !== (expectedReceiptUrl ?? null);
  if (stale && job.state !== "running") {
    // A finished job left over from another photo: never surface it; drop it.
    jobs().delete(transactionId);
    return null;
  }
  return job;
}

/** The transaction whose OCR job is currently running, if any (at most one exists). */
export function getActiveReceiptOcrTransactionId(): number | null {
  pruneFinished(Date.now());
  for (const job of jobs().values()) {
    if (job.state === "running") return job.transactionId;
  }
  return null;
}

/**
 * The receipt photo for this transaction changed (replace, rotate, remove): its OCR
 * outcome can never be shown for the new photo. A finished job is dropped at once; a
 * running one is marked so its result is discarded as soon as the runner settles (the
 * GPU slot stays busy until then).
 */
export function invalidateReceiptOcrJob(transactionId: number): void {
  const job = jobs().get(transactionId);
  if (!job) return;
  if (job.state === "running") {
    job.invalidated = true;
    return;
  }
  jobs().delete(transactionId);
}

/**
 * Starts a tracked background job. Resolves the runner's promise into a "done" job (its
 * value becomes the stored result) or an "error" job, so nothing goes unhandled while the
 * client is away. Refuses a second concurrent job with the transaction that holds the GPU.
 * Only controlled errors keep their code: an unexpected exception is logged by name and
 * reported as "ocrFailed", never as a raw message that could leak internals to clients.
 */
export function startReceiptOcrJob(
  transactionId: number,
  receiptUrl: string | null,
  runner: () => Promise<unknown>,
): { started: true; job: ReceiptOcrJob } | { started: false; busyTransactionId: number } {
  const now = Date.now();
  pruneFinished(now);
  const active = getActiveReceiptOcrTransactionId();
  if (active != null) return { started: false, busyTransactionId: active };

  const job: ReceiptOcrJob = {
    transactionId,
    receiptUrl: receiptUrl ?? null,
    state: "running",
    startedAt: now,
    finishedAt: null,
  };
  jobs().set(transactionId, job);
  void (async () => {
    try {
      const result = await runner();
      if (job.invalidated || job.state !== "running") return;
      const model = (result as { ocrModel?: unknown } | null)?.ocrModel;
      job.state = "done";
      job.result = result;
      if (typeof model === "string") job.model = model;
    } catch (err) {
      if (job.invalidated || job.state !== "running") return;
      if (err instanceof ReceiptOcrControlledError) {
        job.state = "error";
        job.error = err.code;
        if (err.model) job.model = err.model;
      } else {
        console.error("[receipt-ocr]", err instanceof Error ? err.name : "error");
        job.state = "error";
        job.error = "ocrFailed";
      }
    } finally {
      job.finishedAt = Date.now();
      // An invalidated job must never surface (its photo is gone): drop it once its
      // runner settles, which also frees the GPU slot for the new photo.
      if (job.invalidated && jobs().get(transactionId) === job) {
        jobs().delete(transactionId);
      }
    }
  })().catch(() => {
    // The runner threw synchronously before the promise existed: mark the job failed.
    if (job.invalidated || job.state !== "running") return;
    job.state = "error";
    job.error = "ocrFailed";
    job.finishedAt = Date.now();
    if (jobs().get(transactionId) === job) jobs().delete(transactionId);
  });
  return { started: true, job };
}

/**
 * Acquires the single-GPU slot for a synchronous digitize run: refuses while ANY job is
 * running (another transaction, this same one, or an abandoned invalidated run), and
 * holds a "running" job in the map while the caller awaits digitizeReceipt, so a
 * concurrent async or sync POST is refused with the same ocrBusy rules.
 */
export function beginSyncReceiptOcrJob(
  transactionId: number,
  receiptUrl: string | null,
): { started: true; job: ReceiptOcrJob } | { started: false; busyTransactionId: number } {
  const now = Date.now();
  pruneFinished(now);
  const active = getActiveReceiptOcrTransactionId();
  if (active != null) return { started: false, busyTransactionId: active };

  const job: ReceiptOcrJob = {
    transactionId,
    receiptUrl: receiptUrl ?? null,
    state: "running",
    startedAt: now,
    finishedAt: null,
  };
  jobs().set(transactionId, job);
  return { started: true, job };
}

/**
 * Records the outcome of the synchronous run started by beginSyncReceiptOcrJob, so
 * pollers and the dialog see the same state a background run would leave behind. An
 * invalidated job (the photo changed mid-run) is dropped instead of stored.
 */
export function finishSyncReceiptOcrJob(
  job: ReceiptOcrJob,
  outcome: { result?: unknown; error?: string; model?: string },
): void {
  const now = Date.now();
  if (job.invalidated) {
    if (jobs().get(job.transactionId) === job) jobs().delete(job.transactionId);
    return;
  }
  job.state = outcome.error ? "error" : "done";
  job.finishedAt = now;
  if (outcome.error) job.error = outcome.error;
  else job.result = outcome.result;
  if (outcome.model) job.model = outcome.model;
}

/** Drops a job's stored state. Returns false (and changes nothing) while it is running. */
export function clearReceiptOcrJob(transactionId: number): boolean {
  const job = jobs().get(transactionId);
  if (!job) return true;
  if (job.state === "running") return false;
  jobs().delete(transactionId);
  return true;
}

export function clearAllReceiptOcrJobsForTests(): void {
  jobs().clear();
}
