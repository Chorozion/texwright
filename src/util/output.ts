/**
 * Writing files so that a failure never costs the old one: the new content goes to a temporary
 * file in the same folder, which is then renamed into place. Readers see the old file or the
 * new one, never half of either.
 *
 * It does not flush to the disk hardware (that costs more than setting a page), so it protects
 * against crashes, full disks and locked files, not against losing power.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import { accessSync, chmodSync, closeSync, constants, ftruncateSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync, writeSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { threadId } from "node:worker_threads";

/** A file that could not be written; `message` says why in plain words, `hint` what to do. */
export class OutputError extends Error {
  constructor(
    readonly path: string,
    message: string,
    readonly hint?: string,
  ) {
    super(message);
  }
}

/** Why writing failed, when `e` is this module's error; for callers that load it only when they write. */
export function outputProblem(e: unknown): { path: string; message: string; hint?: string } | undefined {
  return e instanceof OutputError ? { path: e.path, message: e.message, hint: e.hint } : undefined;
}

let counter = 0;
/** Names of temporary files: short, so that they fit wherever the real name does, and unique per process and thread. */
const tempName = (): string => `.texwright-${process.pid}-${threadId}-${++counter}.tmp`;

/** Errors that mean "not now": another program (a PDF viewer, a virus scanner, a sync client) holds the file. */
const HELD = new Set(["EPERM", "EACCES", "EBUSY"]);

/** Waits without an event loop turn; only between attempts to replace a held file. */
function pause(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Writes `data` to `path`, creating missing folders. Throws OutputError, and then an existing
 * file is as it was and no temporary file is left.
 */
export function writeOutput(path: string, data: string | Uint8Array): void {
  let target = resolve(path);
  let exists = false;
  let mode: number | undefined;
  try {
    // Through a symbolic link: the file it names is replaced, not the link.
    if (lstatSync(target).isSymbolicLink()) target = realpathSync(target);
    const st = statSync(target);
    if (st.isDirectory()) throw new OutputError(path, `${path} is a folder`, "Give the name of a file, e.g. " + join(path, "document.pdf"));
    // A device or a pipe (/dev/stdout, NUL) has nothing to protect and cannot be renamed over.
    if (!st.isFile()) return direct(path, target, data);
    exists = true;
    mode = st.mode;
  } catch (e) {
    if (e instanceof OutputError) throw e;
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw failure(path, e);
  }
  if (exists) {
    // Renaming would replace a write-protected file without asking on some systems.
    try {
      accessSync(target, constants.W_OK);
    } catch {
      throw new OutputError(path, `${path} is write-protected`, "Clear its read-only flag, or write to another name");
    }
  } else {
    // sx: a missing output folder is made, not reported: it is what the caller asked for, and costs an agent a round trip otherwise.
    try {
      mkdirSync(dirname(target), { recursive: true });
    } catch (e) {
      throw failure(path, e);
    }
  }
  const tmp = join(dirname(target), tempName());
  try {
    writeFileSync(tmp, data, { flag: "wx" });
    if (mode !== undefined && process.platform !== "win32") chmodSync(tmp, mode & 0o7777);
  } catch (e) {
    remove(tmp);
    // A folder that takes no new files may still hold a file that can be written.
    if (exists && ["EACCES", "EPERM", "EROFS"].includes((e as NodeJS.ErrnoException).code ?? "")) return overwrite(path, target, data);
    throw failure(path, e);
  }
  for (let attempt = 0; ; attempt++) {
    try {
      renameSync(tmp, target);
      return;
    } catch (e) {
      const held = HELD.has((e as NodeJS.ErrnoException).code ?? "");
      // Virus scanners let go within milliseconds; a viewer does not. About half a second in all.
      if (held && attempt < 6) {
        pause(8 << attempt);
        continue;
      }
      remove(tmp);
      if (held && exists) return overwrite(path, target, data);
      throw failure(path, e);
    }
  }
}

/** Writes several files, or none: when one fails, those already written are put back (or removed, when they are new). */
export function writeAll(files: readonly (readonly [path: string, data: string | Uint8Array])[]): void {
  const done: [string, Uint8Array | undefined][] = [];
  try {
    for (const [path, data] of files) {
      const old = contents(path);
      writeOutput(path, data);
      done.push([path, old]);
    }
  } catch (e) {
    for (const [path, old] of done.reverse()) {
      try {
        if (old) writeOutput(path, old);
        else rmSync(path, { force: true });
      } catch {
        // The first failure is the one to report.
      }
    }
    throw e;
  }
}

function contents(path: string): Uint8Array | undefined {
  try {
    return readFileSync(path);
  } catch {
    return undefined;
  }
}

function direct(path: string, target: string, data: string | Uint8Array): void {
  try {
    writeFileSync(target, data);
  } catch (e) {
    throw failure(path, e);
  }
}

/**
 * Writes over a file that cannot be replaced: some programs hold a file open but let others write
 * to it. The old content is put back if the write fails halfway.
 */
function overwrite(path: string, target: string, data: string | Uint8Array): void {
  let fd: number;
  let old: Uint8Array;
  try {
    old = readFileSync(target);
    fd = openSync(target, "r+");
  } catch (e) {
    throw failure(path, e, true);
  }
  const put = (bytes: Uint8Array) => {
    for (let at = 0; at < bytes.length; ) at += writeSync(fd, bytes, at, bytes.length - at, at);
    ftruncateSync(fd, bytes.length);
  };
  try {
    put(typeof data === "string" ? Buffer.from(data, "utf8") : data);
  } catch (e) {
    try {
      put(old);
    } catch {
      // The disk took neither; the first failure is the one to report.
    }
    throw failure(path, e);
  } finally {
    closeSync(fd);
  }
}

function remove(tmp: string): void {
  try {
    rmSync(tmp, { force: true });
  } catch {
    // Held as well: nothing more can be done from here.
  }
}

/** Removes temporary files that a stopped worker thread of this process left in a folder. */
export function sweepTemporary(folder: string, thread: number): void {
  try {
    for (const n of readdirSync(folder)) if (n.startsWith(`.texwright-${process.pid}-${thread}-`)) remove(join(folder, n));
  } catch {
    // No such folder: nothing was left in it.
  }
}

function failure(path: string, error: unknown, held = false): OutputError {
  const e = error as NodeJS.ErrnoException;
  switch (e.code) {
    case "EPERM":
    case "EACCES":
    case "EBUSY":
      return held || e.code === "EBUSY"
        ? new OutputError(path, `${path} is open in another program that locks it`, "Close it there (a PDF viewer, Word), or write to another name")
        : new OutputError(path, `${path} cannot be written: access was denied`, `Check the permissions of ${dirname(resolve(path))}, or write somewhere else`);
    case "EROFS":
      return new OutputError(path, `${path} cannot be written: the disk is read-only`, "Write to another folder");
    case "ENOSPC":
    case "EDQUOT":
      return new OutputError(path, `${path} cannot be written: the disk is full`, "Free some space; the previous file, if there was one, is unchanged");
    case "ENOTDIR":
    case "EEXIST":
      return new OutputError(path, `${path} cannot be written: part of its path is a file, not a folder`, "Give another folder");
    case "ENAMETOOLONG":
      return new OutputError(path, `${path} cannot be written: the name is too long`, "Use a shorter name");
    case "ENOENT":
    case "EINVAL":
      return new OutputError(path, `${path} cannot be written: ${basename(path)} is not a possible file name here`, 'Windows allows no < > : " | ? * in names');
    default:
      return new OutputError(path, `${path} cannot be written (${e.code ?? String(e.message).split("\n")[0]})`);
  }
}
