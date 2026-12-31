/**
 * Run a conversion in a worker thread with a wall-clock limit.
 *
 * Parsing is synchronous, so a document that is slow to parse would
 * otherwise block the whole process. Long-lived hosts (the MCP server) run
 * every request this way: a request that runs over its limit is stopped and
 * reported as TIME001, and other requests are unaffected.
 *
 * Starting a worker means loading every module again, which costs more than
 * checking a typical document, so a worker that has answered a request stays
 * warm for the next one. Each request still has a worker to itself: requests
 * that arrive while it is busy get workers of their own, up to a limit past
 * which they wait their turn, and only one worker is kept once they are done. A worker that runs over its limit or fails is
 * terminated, and the next request starts a fresh one. An idle worker
 * whose memory has grown past a limit is replaced. An idle worker does not
 * keep the process alive.
 */

import { availableParallelism } from "node:os";
import { dirname, resolve } from "node:path";
import { SHARE_ENV, Worker } from "node:worker_threads";
import type { Diagnostic, Fix } from "./diagnostics.js";
import type { ConvertOptions, Placement, PreviewOptions, QualityOptions, QualityReport, RenderedPage } from "./index.js";
import type { Outline } from "./outline.js";
import { sweepTemporary } from "./util/output.js";

export interface IsolatedResult {
  ok: boolean;
  diagnostics: Diagnostic[];
  output?: string;
  stats?: { pages?: number; passes?: number; ms: number };
  /** For op "convert" to Markdown: the pictures written beside it, relative to it. */
  media?: string[];
  /** For op "outline". */
  outline?: Outline;
  /** For op "fix": the fixes written, and safe fixes that could not be placed. */
  applied?: Fix[];
  skipped?: Fix[];
  /** For ops "convert" (PDF) and "preview": where things landed. */
  placement?: Placement[];
  /** For op "preview". */
  pageCount?: number;
  pages?: RenderedPage[];
  /** For op "quality". */
  quality?: QualityReport;
}

export interface IsolatedRequest {
  op: "convert" | "check" | "outline" | "fix" | "preview" | "quality";
  options: ConvertOptions | PreviewOptions | QualityOptions;
}

/** A request as posted to a worker, and its answer. */
export interface WorkerRequest {
  id: number;
  req: IsolatedRequest;
}
export interface WorkerResponse {
  id: number;
  result: IsolatedResult;
}
/** What a worker posts once it has rested after an answer: the memory it holds, in bytes (see WORKER_LIMIT_BYTES). */
export interface WorkerMemory {
  memory: number;
}

// In the single-file bundle (scripts/bundle.mjs) import.meta also names the
// bundle's worker entry, which loads one file instead of every module under
// dist/src.
const WORKER_URL = new URL((import.meta as ImportMeta & { texwrightWorker?: string }).texwrightWorker ?? "./worker.js", import.meta.url);

/** Workers that have finished a request and wait for the next one. */
const idle: Worker[] = [];
const MAX_IDLE = 1;
/**
 * What a worker may hold between requests (live heap and buffers; it collects garbage to tell),
 * so that a long-running host stays bounded however many documents pass through (requests that
 * follow each other without a pause may take it to three times that). Past it the
 * worker empties its caches, and an idle worker still past it is replaced by a fresh one.
 * TEXWRIGHT_WORKER_MB sets another limit.
 */
export const WORKER_LIMIT_BYTES = (Number(process.env.TEXWRIGHT_WORKER_MB) || 128) * 2 ** 20;
let lastId = 0;

function startWorker(): Worker {
  // SHARE_ENV: a warm worker sees the environment as it is now (SOURCE_DATE_EPOCH and the like), not as it was when it started.
  // An 8 MB young generation instead of V8's 32 or so: some 20 MB less resident, measured no slower.
  const worker = new Worker(WORKER_URL, { env: SHARE_ENV, resourceLimits: { maxYoungGenerationSizeMb: 8 } });
  // A worker that dies while idle leaves the pool; one that fails during a request is handled there.
  const leave = () => {
    const k = idle.indexOf(worker);
    if (k >= 0) idle.splice(k, 1);
  };
  worker.on("error", leave);
  worker.on("exit", leave);
  // Grown too big: replaced while idle, its successor loading while the caller reads the answer.
  worker.on("message", (msg: WorkerMemory | WorkerResponse) => {
    if (!("memory" in msg) || msg.memory <= WORKER_LIMIT_BYTES) return;
    const k = idle.indexOf(worker);
    if (k < 0) return;
    idle.splice(k, 1);
    void worker.terminate();
    warmUpIsolated();
  });
  return worker;
}

/**
 * Starts a worker ahead of the first request, so that a long-lived host does
 * not pay for loading the modules when the first request arrives.
 */
export function warmUpIsolated(): void {
  if (idle.length) return;
  const worker = startWorker();
  worker.unref();
  idle.push(worker);
}

/**
 * Workers answering at once. Each holds some 60 MB and a core, so a client that sends fifty
 * requests together is served faster in turns than all at once.
 */
const MAX_BUSY = Math.max(2, Math.min(6, Math.floor(availableParallelism() / 2)));
let busy = 0;
const waiting: (() => void)[] = [];

/** Runs a request in a worker. The time limit counts from when it starts, not while it waits for a free worker. An aborted request stops at once (its answer is TIME001, for nobody). */
export async function runIsolated(req: IsolatedRequest, timeoutMs: number, signal?: AbortSignal): Promise<IsolatedResult> {
  if (busy >= MAX_BUSY) await new Promise<void>((go) => waiting.push(go));
  else busy++;
  try {
    return await runNow(req, timeoutMs, signal);
  } finally {
    // The slot passes to the next in line, or is given back.
    const next = waiting.shift();
    if (next) next();
    else busy--;
  }
}

function stopped(message: string, hint: string): IsolatedResult {
  return { ok: false, diagnostics: [{ code: "TIME001", severity: "error", message, hint }] };
}

function runNow(req: IsolatedRequest, timeoutMs: number, signal: AbortSignal | undefined): Promise<IsolatedResult> {
  if (signal?.aborted) return Promise.resolve(stopped("Cancelled", "The caller cancelled the request"));
  return new Promise((resolvePromise) => {
    const worker = idle.pop() ?? startWorker();
    const thread = worker.threadId;
    worker.ref();
    const id = ++lastId;
    let settled = false;
    const finish = (result: IsolatedResult, reusable: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      worker.off("message", onMessage);
      worker.off("error", onError);
      worker.off("exit", onExit);
      signal?.removeEventListener("abort", onAbort);
      if (reusable) {
        resolvePromise(result);
        if (idle.length < MAX_IDLE) {
          worker.unref();
          idle.push(worker);
        } else void worker.terminate();
        return;
      }
      // Stopped mid-write, a worker can leave a temporary file beside what it was writing.
      const { output, input } = req.options as ConvertOptions;
      void worker.terminate().then(() => {
        const written = req.op === "fix" ? input : output;
        if (written) sweepTemporary(dirname(resolve(written)), thread);
        resolvePromise(result);
      });
    };
    const seconds = timeoutMs / 1000;
    const timer = setTimeout(
      () => finish(stopped(`Stopped after ${seconds < 10 ? Math.round(seconds * 10) / 10 : Math.round(seconds)} s`, "The document may contain something pathological (a huge table, runaway macros); split it up or simplify it"), false),
      timeoutMs,
    );
    const onAbort = () => finish(stopped("Cancelled", "The caller cancelled the request"), false);
    signal?.addEventListener("abort", onAbort, { once: true });
    const onMessage = (msg: WorkerResponse | WorkerMemory) => {
      if ("id" in msg && msg.id === id) finish(msg.result, true);
    };
    const onError = (e: Error) =>
      finish({ ok: false, diagnostics: [workerProblem(e as NodeJS.ErrnoException)] }, false);
    const onExit = (code: number) => finish({ ok: false, diagnostics: [workerProblem(new Error(`its worker stopped with code ${code}`))] }, false);
    worker.on("message", onMessage);
    worker.on("error", onError);
    worker.on("exit", onExit);
    worker.postMessage({ id, req } satisfies WorkerRequest);
  });
}

/** Why a worker died, as a diagnostic: out of memory is the document's size, anything else a bug. */
function workerProblem(e: NodeJS.ErrnoException): Diagnostic {
  if (e.code === "ERR_WORKER_OUT_OF_MEMORY") {
    return { code: "MEM001", severity: "error", message: "Stopped: the document needs more memory than there is", hint: "Split it into parts, or make its largest table, picture or code block smaller" };
  }
  return { code: "INT001", severity: "error", message: `texwright failed on this document: ${e.message.split("\n")[0]}`, hint: "This is a bug in texwright, not in your document. Please report it with the input" };
}
