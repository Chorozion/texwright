/**
 * The helper that stays running between commands (src/warm.ts): the same answers as without it,
 * and nothing for anyone who does not know its key. Each test has a folder of its own, so a
 * helper the person really uses is never touched.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHmac, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { connect, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const CLI = fileURLToPath(new URL("../cli.mjs", import.meta.url));
const root = mkdtempSync(join(tmpdir(), "tw-warm-"));
const homes: string[] = [];

/** A folder for one helper, and a way to run commands with it. */
function place(name: string) {
  const home = join(root, name, "state");
  const work = join(root, name, "work");
  mkdirSync(work, { recursive: true });
  homes.push(home);
  const env: NodeJS.ProcessEnv = { ...process.env, TEXWRIGHT_WARM_DIR: home, SOURCE_DATE_EPOCH: "1700000000" };
  for (const k of ["TEXWRIGHT_DEBUG", "TEXWRIGHT_NO_CACHE", "TEXWRIGHT_WORKER_MB", "TZ"]) delete env[k];
  const run = (args: string[], extra: NodeJS.ProcessEnv = {}, input?: string) => {
    const r = spawnSync(process.execPath, [CLI, ...args], { cwd: work, env: { ...env, ...extra }, input, encoding: "utf8", timeout: 60_000 });
    return { code: r.status, out: r.stdout, err: r.stderr };
  };
  const address = () => {
    const f = existsSync(home) ? readdirSync(home).find((x) => x.endsWith(".json")) : undefined;
    if (!f) return undefined;
    // The helper may still be writing it: half a file means "not there yet", as it does to a command.
    try {
      return JSON.parse(readFileSync(join(home, f), "utf8")) as { address: string; key: string; pid: number };
    } catch {
      return undefined;
    }
  };
  /** Turns it on and waits for the helper. */
  const on = async () => {
    assert.equal(run(["warm", "on"]).code, 0);
    for (let i = 0; i < 150 && !address(); i++) await new Promise((r) => setTimeout(r, 100));
    assert.ok(address(), "the helper started");
  };
  return { home, work, run, address, on };
}

const frame = (b: Uint8Array) => {
  const head = Buffer.alloc(4);
  head.writeUInt32LE(b.length);
  return Buffer.concat([head, b]);
};
/** Sends bytes, answers the first reply with more, and gives everything heard until the line closes. */
function talk(address: string, first: Buffer, next?: (heard: Buffer) => Buffer): Promise<Buffer> {
  return new Promise((done) => {
    const s = connect(address);
    let heard = Buffer.alloc(0);
    let sent = false;
    s.on("data", (b) => {
      heard = Buffer.concat([heard, b]);
      if (next && !sent && heard.length >= 68) {
        sent = true;
        s.write(next(heard));
      }
    });
    s.on("error", () => undefined);
    s.on("close", () => done(heard));
    setTimeout(() => s.destroy(), 8000).unref();
    s.write(first);
  });
}

describe("the helper between commands", () => {
  after(() => {
    for (const h of homes) spawnSync(process.execPath, [CLI, "warm", "off"], { env: { ...process.env, TEXWRIGHT_WARM_DIR: h }, timeout: 20_000 });
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });

  it("is off, and leaves nothing behind, until asked for", () => {
    const p = place("off");
    writeFileSync(join(p.work, "a.md"), "# Hi\n");
    assert.equal(p.run(["a.md"]).code, 0);
    assert.equal(existsSync(p.home), false);
    assert.match(p.run(["warm"]).out, /^warm: off, helper not running/);
    assert.equal(p.run(["warm", "sideways"]).code, 2);
  });

  it("gives the same files, messages and exit codes as a command on its own", async () => {
    const p = place("same");
    writeFileSync(join(p.work, "a.md"), "---\ntitle: A\n---\n\n# Intro {#sec:intro}\n\nSee @sec:intro and $x^2$.\n\n| a | b |\n|---|---|\n| 1 | 2 |\n");
    writeFileSync(join(p.work, "bad.md"), "# Intro {#sec:intro}\n\nSee @sec:intr.\n");
    const jobs = [
      ["a.md", "-o", "OUT.pdf"], ["a.md", "-o", "OUT.html"], ["a.md", "-o", "OUT.docx"], ["a.md", "-o", "OUT.pptx"], ["a.md", "-o", "-", "-t", "html"],
      ["check", "a.md"], ["check", "bad.md", "--diagnostics", "json"], ["outline", "a.md"], ["report", "a.md", "--json"], ["preview", "a.md", "-o", "OUT.png"], ["missing.md"], ["a.md", "-o", "a.md"],
    ];
    const all = () =>
      jobs.map((j) => {
        const out = j.find((x) => x.startsWith("OUT."));
        const r = p.run(j);
        return { j, code: r.code, out: r.out.replace(/"ms": [\d.]+/g, ""), err: r.err.replace(/\d+(\.\d+)? m?s/g, ""), file: out ? readFileSync(join(p.work, out)).toString("base64") : "" };
      });
    const alone = all();
    await p.on();
    const pid = p.address()!.pid;
    const warm = all();
    for (let i = 0; i < jobs.length; i++) assert.deepEqual(warm[i], alone[i]);
    // Input on stdin goes over too, and fixes are written.
    assert.equal(p.run(["check", "-"], {}, "# Hi\n").code, 0);
    assert.equal(p.run(["check", "bad.md", "--fix"]).code, 0);
    assert.match(readFileSync(join(p.work, "bad.md"), "utf8"), /@sec:intro\./);
    assert.equal(p.address()!.pid, pid, "one helper did it all");
    assert.match(p.run(["warm", "status"]).out, new RegExp(`^warm: on, helper running \\(process ${pid}\\)`));
    // The folder is not held: it can go while the helper runs.
    rmSync(p.work, { recursive: true });
    mkdirSync(p.work);
    assert.match(p.run(["warm", "off"]).out, /^warm: off, 1 helper stopped/);
    assert.match(p.run(["warm"]).out, /^warm: off, helper not running/);
  });

  it("takes each command's own date setting", async () => {
    const p = place("env");
    writeFileSync(join(p.work, "a.md"), "---\ntitle: A\ndate: today\n---\n\nHi\n");
    await p.on();
    for (const [epoch, year] of [["1000000000", "2001"], ["1700000000", "2023"]]) {
      assert.equal(p.run(["a.md", "-o", "a.html"], { SOURCE_DATE_EPOCH: epoch }).code, 0);
      assert.match(readFileSync(join(p.work, "a.html"), "utf8"), new RegExp(year!));
    }
  });

  it("answers nobody who does not know the key", async () => {
    const p = place("key");
    await p.on();
    const { address, key } = p.address()!;
    // A stranger hears a proof and a nonce, and then the line closes, whatever is sent.
    for (const wrong of [frame(randomBytes(32)), frame(Buffer.alloc(0)), frame(randomBytes(900)), Buffer.from([255, 255, 255, 127, 1, 2, 3])]) {
      assert.equal((await talk(address, frame(randomBytes(32)), () => wrong)).length, 68);
    }
    assert.equal((await talk(address, frame(randomBytes(5)))).length, 0);
    assert.equal((await talk(address, Buffer.from("GET / HTTP/1.1\r\n\r\n"))).length, 0);
    // The helper's own proof sent back is not a caller's proof.
    assert.equal((await talk(address, frame(randomBytes(32)), (h) => frame(h.subarray(4, 36)))).length, 68);
    // The right key with something that is no request: the line closes, the helper lives.
    const garbage = await talk(address, frame(randomBytes(32)), (h) => Buffer.concat([frame(createHmac("sha256", Buffer.from(key, "hex")).update("command").update(h.subarray(36, 68)).digest()), frame(randomBytes(64))]));
    assert.equal(garbage.length, 68);
    assert.match(p.run(["warm"]).out, /helper running/);
  });

  it("does not outlive being turned off while it starts", async () => {
    const p = place("quick");
    for (const wait of [0, 40, 80, 120, 160]) {
      assert.equal(p.run(["warm", "on"]).code, 0);
      await new Promise((r) => setTimeout(r, wait));
      assert.equal(p.run(["warm", "off"]).code, 0);
      // The file goes when the helper does; one still starting has a moment to notice.
      await new Promise((r) => setTimeout(r, 700));
      for (let i = 0; i < 40 && p.address(); i++) await new Promise((r) => setTimeout(r, 100));
      assert.equal(p.address(), undefined, `off ${wait} ms after on`);
    }
    // Started by hand with the switch off, it leaves at once.
    assert.equal(p.run(["warm", "serve"]).code, 0);
    assert.equal(p.address(), undefined);
  });

  it("is not fooled by another program at its address", async () => {
    const p = place("squat");
    writeFileSync(join(p.work, "a.md"), "# Hi\n");
    await p.on();
    const file = join(p.home, readdirSync(p.home).find((f) => f.endsWith(".json"))!);
    const real = readFileSync(file, "utf8");
    assert.match(p.run(["warm", "stop"]).out, /1 helper stopped/);
    const heard: number[] = [];
    const fake = createServer((s) => {
      const me = heard.push(0) - 1;
      s.on("error", () => undefined);
      s.on("data", (b) => {
        heard[me]! += b.length;
        s.write(frame(randomBytes(64)));
      });
    });
    const address = process.platform === "win32" ? `\\\\.\\pipe\\tw-test-${randomBytes(6).toString("hex")}` : join(root, "fake.sock");
    await new Promise<void>((ok) => fake.listen(address, ok));
    writeFileSync(file, JSON.stringify({ ...JSON.parse(real), address }));
    const { spawn } = await import("node:child_process");
    const code = await new Promise((ok) => spawn(process.execPath, [CLI, "a.md", "-o", "a.pdf"], { cwd: p.work, env: { ...process.env, TEXWRIGHT_WARM_DIR: p.home }, stdio: "ignore" }).on("exit", ok));
    // The command, let down here, starts a new helper, which asks at this address too: every caller is heard out first.
    await new Promise((ok) => fake.close(ok));
    assert.equal(code, 0);
    assert.equal(readFileSync(join(p.work, "a.pdf")).subarray(0, 5).toString(), "%PDF-");
    assert.equal(heard[0], 36, "the command sent its nonce");
    assert.ok(heard.every((n) => n <= 36), `a nonce at most, nothing of the document: ${heard.join(", ")}`);
  });
});
