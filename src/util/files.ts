/**
 * Reading the files a document is made of. A server or an agent renders the same document again
 * and again, and on Windows opening a file costs a millisecond or more (the virus scanner looks at
 * it each time) while asking for its size and times costs almost nothing. So a file that has not
 * changed since it was last read is answered from memory.
 *
 * It does not check whether a path may be read: callers do that first, on every read.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import { type BigIntStats, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { Lru } from "./lru.js";

interface Kept {
  bytes: Uint8Array;
  stamp: string;
}

const kept = new Lru<Kept>("files", 256, 48 * 1024 * 1024);

/** Coarsest clock of a common file system (FAT counts two seconds), with room. */
const SETTLED_MS = 3000;

/** The file itself, its size, and when its content and its record last changed. */
const stampOf = (s: BigIntStats): string => `${s.dev}/${s.ino}/${s.size}/${s.mtimeNs}/${s.ctimeNs}`;

/** The bytes of a file, not to be changed by the caller. Throws what readFileSync throws. */
export function readBytes(path: string): Uint8Array {
  const abs = resolve(path);
  const before = statSync(abs, { bigint: true });
  const stamp = stampOf(before);
  const hit = kept.get(abs);
  if (hit && hit.stamp === stamp) return hit.bytes;
  const bytes = readFileSync(abs);
  // sx! a file written twice within one tick of the clock has the same times both times, so one written
  // just now is not kept; nor is one that changed while it was read.
  const changed = Number((before.mtimeNs > before.ctimeNs ? before.mtimeNs : before.ctimeNs) / 1_000_000n);
  if (before.isFile() && Date.now() - changed > SETTLED_MS && stampOf(statSync(abs, { bigint: true })) === stamp) kept.set(abs, { bytes, stamp }, bytes.length + 1);
  return bytes;
}
