/**
 * A helper that stays running between commands, so that each one skips the start-up work
 * (`texwright warm on`). A fresh process spends most of a short run loading modules and fonts and
 * waiting for the JavaScript engine to compile hot code; the helper has all of that behind it.
 *
 * Off unless the person turns it on: a command-line tool should not leave processes behind
 * unasked. On, the first command starts the helper and does its own work; later ones hand theirs
 * over. The helper leaves after ten minutes without work. Whenever it is missing, busy, of
 * another build or slow to answer, a command does the work itself, with the same result.
 *
 * Who can reach it: the same user on this computer. It listens on a named pipe (Windows) or a
 * socket in a private folder, never on the network. Its random name and a random key are in a
 * file only the user can read, and both sides prove they know the key before anything else is said,
 * so another account can neither ask the helper for files nor pose as it.
 *
 * It keeps no history. What it runs is src/isolate.ts, one request at a time.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import { spawn } from "node:child_process";
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { type Socket, connect, createServer } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { deserialize, serialize } from "node:v8";
import { type IsolatedRequest, type IsolatedResult, runIsolated, warmUpIsolated } from "./isolate.js";
import { packageRoot } from "./write/assets.js";

/** The helper leaves after this long without a request. */
const IDLE_MS = 10 * 60_000;
/** A helper that has not said who it is by then is not waited for. */
const HELLO_MS = 400;
/** "No limit" for a timer: the longest one setTimeout takes. */
const FOREVER = 2 ** 31 - 1;
/** Before the other side has proved itself, it may send this much. */
const HELLO_BYTES = 1024;
const MAX_BYTES = 1024 * 1024 * 1024;

/** Settings read once at start or shown on this process's own terminal: such a command runs by itself. */
const OWN = ["TEXWRIGHT_DEBUG", "TEXWRIGHT_NO_CACHE", "TEXWRIGHT_WORKER_MB", "TZ"];

interface Running {
  address: string;
  key: string;
  pid: number;
}
interface Order {
  cwd: string;
  epoch: string | undefined;
  timeoutMs: number;
  req: IsolatedRequest;
}

/** The user's own folder for the switch and the helper's address. TEXWRIGHT_WARM_DIR names another (tests). */
function home(): string {
  const env = process.env;
  if (env.TEXWRIGHT_WARM_DIR) return env.TEXWRIGHT_WARM_DIR;
  if (process.platform === "win32") return join(env.LOCALAPPDATA || join(homedir(), "AppData", "Local"), "texwright", "warm");
  if (process.platform === "darwin") return join(homedir(), "Library", "Application Support", "texwright", "warm");
  return join(env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "texwright", "warm");
}

const switchFile = (): string => join(home(), "on");

/** True when the person has turned the helper on. The only cost to everyone else. */
export const warmIsOn = (): boolean => existsSync(switchFile());

/** Names this very build: another version, or a rebuilt one, never answers for it. */
function build(): string {
  const root = packageRoot();
  const code = [join(root, "dist", "texwright-core.js"), join(root, "dist", "src", "cli.js")].find((f) => existsSync(f)) ?? root;
  const st = statSync(code);
  return createHash("sha256").update(`${code}\n${st.size}\n${st.mtimeMs}\n${process.version}`).digest("hex").slice(0, 16);
}

const runFile = (id: string): string => join(home(), `${id}.json`);

function running(id: string): Running | undefined {
  try {
    const r = JSON.parse(readFileSync(runFile(id), "utf8")) as Running;
    return typeof r.address === "string" && typeof r.key === "string" ? r : undefined;
  } catch {
    return undefined;
  }
}

const proof = (key: string, side: "helper" | "command", nonce: Buffer): Buffer => createHmac("sha256", Buffer.from(key, "hex")).update(side).update(nonce).digest();
const same = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && timingSafeEqual(a, b);

/** Messages on a socket: four bytes of length, then the bytes. `limit` may grow once the other side is known. */
class Line {
  limit = HELLO_BYTES;
  private held: Buffer[] = [];
  private size = 0;
  private want: ((b: Buffer | undefined) => void) | undefined;
  private closed = false;
  constructor(readonly socket: Socket) {
    socket.on("data", (b) => {
      this.held.push(b);
      this.size += b.length;
      this.look();
    });
    const end = () => {
      this.closed = true;
      this.look();
    };
    socket.on("error", end);
    socket.on("close", end);
    socket.on("end", end);
  }
  private look(): void {
    if (!this.want) return;
    if (this.size >= 4) {
      if (this.held[0]!.length < 4) this.held = [Buffer.concat(this.held)];
      const n = this.held[0]!.readUInt32LE(0);
      if (n > this.limit) {
        this.socket.destroy();
        this.closed = true;
      } else if (this.size >= 4 + n) {
        const all = this.held.length === 1 ? this.held[0]! : Buffer.concat(this.held);
        this.held = all.length > 4 + n ? [all.subarray(4 + n)] : [];
        this.size -= 4 + n;
        this.give(all.subarray(4, 4 + n));
        return;
      }
    }
    if (this.closed) this.give(undefined);
  }
  private give(b: Buffer | undefined): void {
    const want = this.want!;
    this.want = undefined;
    want(b);
  }
  /** The next message; undefined when the other side is gone or sent too much. */
  read(): Promise<Buffer | undefined> {
    return new Promise((r) => {
      this.want = r;
      this.look();
    });
  }
  write(b: Uint8Array): void {
    const head = Buffer.alloc(4);
    head.writeUInt32LE(b.length);
    this.socket.cork();
    this.socket.write(head);
    if (b.length) this.socket.write(b);
    this.socket.uncork();
  }
}

// ------------------------------------------------------------------ the command's side

/** Does the request in the helper. undefined: do it yourself (and a helper is on its way for next time). */
export async function runWarm(req: IsolatedRequest, timeoutMs?: number): Promise<IsolatedResult | undefined> {
  if (!warmIsOn() || OWN.some((k) => process.env[k])) return undefined;
  let id: string;
  try {
    id = build();
  } catch {
    return undefined;
  }
  const r = running(id);
  const got = r ? await ask(r, { cwd: process.cwd(), epoch: process.env.SOURCE_DATE_EPOCH, timeoutMs: timeoutMs ?? FOREVER, req }) : "missing";
  if (got === "missing") {
    startHelper();
    return undefined;
  }
  return got === "busy" ? undefined : got;
}

async function ask(r: Running, order: Order): Promise<IsolatedResult | "missing" | "busy"> {
  const socket = connect(r.address);
  const line = new Line(socket);
  const late = setTimeout(() => socket.destroy(), HELLO_MS);
  try {
    const nonce = randomBytes(32);
    line.write(nonce);
    const hello = await line.read();
    if (hello?.length !== 64 || !same(hello.subarray(0, 32), proof(r.key, "helper", nonce))) return "missing";
    clearTimeout(late);
    line.limit = MAX_BYTES;
    line.write(proof(r.key, "command", hello.subarray(32)));
    line.write(serialize(order));
    const answer = await line.read();
    // A helper that dies over a document says nothing; doing it here says what is wrong.
    if (!answer) return "missing";
    return answer.length ? (deserialize(answer) as IsolatedResult) : "busy";
  } finally {
    clearTimeout(late);
    socket.destroy();
  }
}

/** Starts a helper that outlives this command. It holds none of the command's files, pipes or folders. */
function startHelper(): void {
  try {
    const child = spawn(process.execPath, [process.argv[1]!, "warm", "serve"], { detached: true, stdio: "ignore", windowsHide: true, cwd: home() });
    child.on("error", () => undefined);
    child.unref();
  } catch {
    // Not allowed here (a sandbox): commands go on doing their own work.
  }
}

// ------------------------------------------------------------------ the helper's side

/** Runs the helper until it has been idle for `idleMs`, or is stopped. */
export async function serveWarm(idleMs = IDLE_MS): Promise<void> {
  const dir = home();
  if (!warmIsOn()) return;
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (process.platform !== "win32") chmodSync(dir, 0o700);
  process.chdir(dir);
  const id = build();
  const old = running(id);
  if (old && (await alive(old))) return;
  const name = randomBytes(16).toString("hex");
  // Unix socket paths may have some 100 characters: the name is kept short.
  const me: Running = { address: process.platform === "win32" ? `\\\\.\\pipe\\texwright-${name}` : join(dir, `${name.slice(0, 12)}.sock`), key: randomBytes(32).toString("hex"), pid: process.pid };

  let busy = false;
  let leave: () => void = () => undefined;
  const left = new Promise<void>((r) => {
    leave = r;
  });
  let timer = setTimeout(leave, idleMs);
  const server = createServer(async (socket) => {
    const line = new Line(socket);
    const late = setTimeout(() => socket.destroy(), 5000);
    const nonce = await line.read();
    if (nonce?.length !== 32) return void socket.destroy();
    const mine = randomBytes(32);
    line.write(Buffer.concat([proof(me.key, "helper", nonce), mine]));
    const said = await line.read();
    // sx!: nothing of a caller's is unpacked, and nothing long is read, before this.
    if (!said || !same(said, proof(me.key, "command", mine))) return void socket.destroy();
    line.limit = MAX_BYTES;
    const bytes = await line.read();
    clearTimeout(late);
    if (!bytes) return void socket.destroy();
    if (!bytes.length) {
      socket.end();
      return leave();
    }
    let order: Order;
    try {
      order = deserialize(bytes) as Order;
    } catch {
      return void socket.destroy();
    }
    if (busy) return void line.write(new Uint8Array(0));
    busy = true;
    clearTimeout(timer);
    const gone = new AbortController();
    socket.on("close", () => gone.abort());
    try {
      process.chdir(order.cwd);
      if (order.epoch === undefined) delete process.env.SOURCE_DATE_EPOCH;
      else process.env.SOURCE_DATE_EPOCH = order.epoch;
      const result = await runIsolated(order.req, order.timeoutMs, gone.signal);
      if (!socket.destroyed) line.write(serialize(result));
    } catch {
      socket.destroy();
    } finally {
      // Not left standing in the person's folder: Windows would not let them move or delete it.
      process.chdir(dir);
      busy = false;
      timer = setTimeout(leave, idleMs);
    }
  });
  await new Promise<void>((up, no) => {
    server.once("error", no);
    server.listen(me.address, up);
  });
  if (process.platform !== "win32") chmodSync(me.address, 0o600);
  warmUpIsolated();
  writeFileSync(runFile(id), JSON.stringify(me), { mode: 0o600 });
  // Turned off while this was starting: "off" takes the switch away first and then looks for helpers, so it
  // either finds the file just written, or was too early for it and has the switch gone by now.
  if (!warmIsOn()) leave();
  await left;
  if (running(id)?.key === me.key) rmSync(runFile(id), { force: true });
  server.close();
}

/** Whether the helper of this address answers and knows the key; with `stop`, tells it to leave. */
async function alive(r: Running, stop = false): Promise<boolean> {
  const socket = connect(r.address);
  const line = new Line(socket);
  const late = setTimeout(() => socket.destroy(), HELLO_MS);
  const nonce = randomBytes(32);
  line.write(nonce);
  const hello = await line.read();
  clearTimeout(late);
  const known = hello?.length === 64 && same(hello.subarray(0, 32), proof(r.key, "helper", nonce));
  if (known && stop) {
    line.write(proof(r.key, "command", hello.subarray(32)));
    // An empty order: leave.
    line.write(new Uint8Array(0));
    await line.read();
  }
  socket.destroy();
  return known;
}

// ------------------------------------------------------------------ texwright warm ...

/** `texwright warm on | off | status | stop`: gives what to print. */
export async function warmCommand(word: string | undefined): Promise<string | undefined> {
  const dir = home();
  if (word === "on") {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(switchFile(), "");
    startHelper();
    return "warm: on. Commands hand their work to a helper that stays for ten minutes after the last one; `texwright warm off` ends it.";
  }
  if (word === "off" || word === "stop") {
    if (word === "off") rmSync(switchFile(), { force: true });
    const n = await stopAll(dir);
    return `warm: ${word === "off" ? "off" : warmIsOn() ? "on" : "off"}, ${n} helper${n === 1 ? "" : "s"} stopped`;
  }
  if (word === undefined || word === "status") {
    const r = running(build());
    const up = r !== undefined && (await alive(r));
    return `warm: ${warmIsOn() ? "on" : "off"}, helper ${up ? `running (process ${r.pid})` : "not running"}`;
  }
  return undefined;
}

/** Stops every helper that knows its key, of whatever build. No process is ever killed. */
async function stopAll(dir: string): Promise<number> {
  let n = 0;
  for (const f of existsSync(dir) ? readdirSync(dir) : []) {
    const id = /^([0-9a-f]{16})\.json$/.exec(f)?.[1];
    const r = id ? running(id) : undefined;
    if (r && (await alive(r, true))) n++;
    if (id) rmSync(join(dir, f), { force: true });
  }
  return n;
}
