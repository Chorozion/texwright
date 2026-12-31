/**
 * What a worker does between requests: it answers first, keeps its caches while more work follows,
 * and says how much memory it holds once it has rested.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { Worker } from "node:worker_threads";
import type { WorkerMemory, WorkerRequest, WorkerResponse } from "../src/isolate.js";

const request = (id: number): WorkerRequest => ({ id, req: { op: "check", options: { source: `# Part ${id}\n\nSome text.\n`, from: "markdown" } } });

/** Runs a worker, handing each message to `on` until it says the test is over. */
function talk(env: NodeJS.ProcessEnv, on: (msg: WorkerResponse | WorkerMemory, worker: Worker) => boolean): Promise<void> {
  const worker = new Worker(new URL("../src/worker.js", import.meta.url), { env });
  return new Promise<void>((done, fail) => {
    const timer = setTimeout(() => fail(new Error("the worker went quiet")), 30_000);
    worker.on("error", fail);
    worker.on("message", (msg: WorkerResponse | WorkerMemory) => {
      try {
        if (!on(msg, worker)) return;
        clearTimeout(timer);
        done();
      } catch (e) {
        fail(e as Error);
      }
    });
    worker.postMessage(request(1));
  }).finally(() => worker.terminate());
}

test("memory is reported once, after the last of several requests in a row", async () => {
  const seen: string[] = [];
  await talk({ ...process.env, TEXWRIGHT_WORKER_MB: "4000" }, (msg, worker) => {
    if ("memory" in msg) {
      seen.push("memory");
      assert.ok(msg.memory > 0);
      return true;
    }
    assert.equal(msg.result.ok, true);
    seen.push(`answer ${msg.id}`);
    if (msg.id < 4) worker.postMessage(request(msg.id + 1));
    return false;
  });
  assert.deepEqual(seen, ["answer 1", "answer 2", "answer 3", "answer 4", "memory"]);
});

test("a worker far past its limit looks at its memory without resting", async () => {
  const seen: string[] = [];
  await talk({ ...process.env, TEXWRIGHT_WORKER_MB: "1" }, (msg, worker) => {
    seen.push("memory" in msg ? "memory" : `answer ${msg.id}`);
    // The next request goes out within the rest: a worker that rested first would answer it before reporting.
    if (!("memory" in msg) && msg.id === 1) setTimeout(() => worker.postMessage(request(2)), 100);
    return seen.length === 4;
  });
  assert.deepEqual(seen, ["answer 1", "memory", "answer 2", "memory"]);
});
