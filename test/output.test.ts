/**
 * Files going in and out: outputs that replace a file whole or leave it alone, documents in
 * whatever encoding they were saved, wrong kinds of file, and failures that reach the user as a
 * coded diagnostic instead of a stack trace. What is in the documents is other suites' business.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import assert from "node:assert/strict";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { check, convert, fixDocument } from "../src/index.js";
import { runIsolated } from "../src/isolate.js";
import { OutputError, writeAll, writeOutput } from "../src/util/output.js";
import { TextFileError, decodeText, encodeText } from "../src/util/textfile.js";

const cli = process.env.TEXWRIGHT_CLI ?? fileURLToPath(new URL("../src/cli.js", import.meta.url));
const tmp = mkdtempSync(join(tmpdir(), "texwright-output-"));
after(() => rmSync(tmp, { recursive: true, force: true }));

let n = 0;
const folder = (): string => {
  const d = join(tmp, `d${++n}`);
  mkdirSync(d);
  return d;
};
const run = (args: string[], cwd: string, input?: string | Buffer) => spawnSync(process.execPath, [cli, ...args], { cwd, encoding: "utf8", input });
/** Nothing texwright writes may stay behind under its temporary name. */
const noLeftovers = (dir: string) => assert.deepEqual(readdirSync(dir).filter((f) => f.endsWith(".tmp")), []);

/** Holds a file open from another program that shares only what `share` says; Windows only. */
async function hold(file: string, share: "None" | "ReadWrite"): Promise<ChildProcess> {
  const child = spawn("powershell", ["-NoProfile", "-Command", `$f=[IO.File]::Open('${file}','Open','Read','${share}'); 'held'; [Console]::In.ReadLine() | Out-Null; $f.Close()`], { stdio: ["pipe", "pipe", "ignore"] });
  await new Promise<void>((ready, fail) => {
    child.stdout!.once("data", () => ready());
    child.once("exit", () => fail(new Error("the file could not be held")));
  });
  return child;
}
const release = (child: ChildProcess) =>
  new Promise<void>((done) => {
    child.once("exit", () => done());
    child.stdin!.end("\n");
  });

describe("writing a file", () => {
  test("replaces it whole, makes missing folders and leaves nothing behind", () => {
    const d = folder();
    writeOutput(join(d, "a.txt"), "a long first version");
    writeOutput(join(d, "a.txt"), "second");
    assert.equal(readFileSync(join(d, "a.txt"), "utf8"), "second");
    writeOutput(join(d, "new", "folder", "b.txt"), "b");
    assert.equal(readFileSync(join(d, "new", "folder", "b.txt"), "utf8"), "b");
    noLeftovers(d);
  });

  test("says why it could not, and the old file is unchanged", () => {
    const d = folder();
    mkdirSync(join(d, "folder.pdf"));
    assert.throws(() => writeOutput(join(d, "folder.pdf"), "x"), (e: Error) => e instanceof OutputError && /is a folder/.test(e.message));
    writeFileSync(join(d, "file"), "f");
    assert.throws(() => writeOutput(join(d, "file", "x.pdf"), "x"), /not a folder/);
    writeFileSync(join(d, "ro.pdf"), "old");
    chmodSync(join(d, "ro.pdf"), 0o444);
    // An administrator on Unix may write to anything.
    if (process.platform === "win32" || process.getuid?.() !== 0) {
      assert.throws(() => writeOutput(join(d, "ro.pdf"), "x"), /write-protected/);
      assert.equal(readFileSync(join(d, "ro.pdf"), "utf8"), "old");
    }
    chmodSync(join(d, "ro.pdf"), 0o644);
    noLeftovers(d);
  });

  test("several files are written together or not at all", () => {
    const d = folder();
    writeFileSync(join(d, "a"), "old a");
    mkdirSync(join(d, "c"));
    assert.throws(() => writeAll([[join(d, "a"), "new a"], [join(d, "b"), "new b"], [join(d, "c"), "c"]]));
    assert.equal(readFileSync(join(d, "a"), "utf8"), "old a");
    assert.equal(existsSync(join(d, "b")), false);
    noLeftovers(d);
  });

  test("a PDF open in a viewer: a program that locks it is named, one that shares it is no obstacle", { skip: process.platform !== "win32" }, async () => {
    const d = folder();
    writeFileSync(join(d, "locked.pdf"), "old");
    writeFileSync(join(d, "shared.pdf"), "old and longer than the new one");
    const locked = await hold(join(d, "locked.pdf"), "None");
    const shared = await hold(join(d, "shared.pdf"), "ReadWrite");
    try {
      const r = await convert({ source: "# Hi\n", to: "pdf", output: join(d, "locked.pdf") });
      assert.equal(r.ok, false);
      assert.equal(r.output, undefined);
      const why = r.diagnostics.find((x) => x.code === "IO004")!;
      assert.match(why.message, /open in another program/);
      assert.match(why.hint!, /Close it/);
      writeOutput(join(d, "shared.pdf"), "new");
    } finally {
      await release(locked);
      await release(shared);
    }
    assert.equal(readFileSync(join(d, "locked.pdf"), "utf8"), "old");
    assert.equal(readFileSync(join(d, "shared.pdf"), "utf8"), "new");
    noLeftovers(d);
  });

  test("a render stopped by its time limit leaves no temporary file and the old output alone", async () => {
    const d = folder();
    writeFileSync(join(d, "out.pdf"), "old");
    const long = Array.from({ length: 3000 }, (_, k) => `Paragraph ${k} with $x_${k}$ and some words to set.\n`).join("\n");
    const r = await runIsolated({ op: "convert", options: { source: long, to: "pdf", output: join(d, "out.pdf") } }, 300);
    assert.equal(r.diagnostics[0]!.code, "TIME001");
    assert.equal(readFileSync(join(d, "out.pdf"), "utf8"), "old");
    noLeftovers(d);
  });
});

describe("the command line reports file problems with a code", () => {
  const cases: [string, string[], RegExp][] = [
    ["output is a folder", ["doc.md", "-o", "dir.pdf"], /IO004: dir\.pdf is a folder/],
    ["preview into a folder's name", ["preview", "doc.md", "-o", "dir.png"], /IO004/],
    ["input is a folder", ["dir.pdf"], /IO001: .*it is a folder/],
    ["input is missing, with a near name", ["dco.md"], /IO001: .*no such file[\s\S]*doc\.md/],
    ["input is a PDF", ["check", "real.pdf"], /IO001: .*it is a PDF, not text/],
    ["input is binary", ["check", "noise.md"], /IO001: .*binary file/],
  ];
  const d = folder();
  writeFileSync(join(d, "doc.md"), "# Hi\n\nText.\n");
  mkdirSync(join(d, "dir.pdf"));
  mkdirSync(join(d, "dir.png"));
  writeFileSync(join(d, "real.pdf"), "%PDF-1.7\n%\u00ff\n");
  writeFileSync(join(d, "noise.md"), Buffer.from(Array.from({ length: 3000 }, (_, k) => (k * 7919) % 256)));
  for (const [name, args, want] of cases) {
    test(name, () => {
      const r = run(args, d);
      assert.equal(r.status, 1, r.stderr);
      assert.match(r.stderr, want);
      assert.doesNotMatch(r.stderr + r.stdout, /\n\s+at /);
    });
  }

  test("a missing output folder is made", () => {
    const r = run(["doc.md", "-o", "out/deep/doc.pdf"], d);
    assert.equal(r.status, 0, r.stderr);
    assert.match(readFileSync(join(d, "out", "deep", "doc.pdf"), "latin1").slice(0, 8), /^%PDF-1/);
  });

  test("a misspelt command is named, not taken for a file", () => {
    const r = run(["chekc", "doc.md"], d);
    assert.equal(r.status, 2);
    assert.match(r.stderr, /unknown command "chekc"; did you mean "texwright check doc\.md"/);
    assert.match(run(["render", "doc.md"], d).stderr, /texwright doc\.md -o/);
  });

  test("large output reaches a slow reader whole", async () => {
    writeFileSync(join(d, "big.md"), "A paragraph of text.\n\n".repeat(20_000));
    const child = spawn(process.execPath, [cli, "big.md", "-o", "-", "-t", "json"], { cwd: d, stdio: ["ignore", "pipe", "ignore"] });
    // sx! The reader listens from the start and then stops dead. With no listener yet, Node 20 on Windows
    // throws the child's output away itself; a mere await would let Node go on emptying the pipe.
    let text = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => {
      if (!text) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1500);
      text += chunk;
    });
    await new Promise((r) => child.on("close", r));
    assert.equal(JSON.parse(text).blocks.length, 20_000);
  });
});

describe("text files in other encodings", () => {
  const source = "# Prüfung\n\nCafé, naïve, “quoted”.\n";
  const cases: [string, Buffer][] = [
    ["utf-8", Buffer.from(source, "utf8")],
    ["utf-8-bom", Buffer.from(`\ufeff${source}`, "utf8")],
    ["utf-16le", Buffer.from(`\ufeff${source}`, "utf16le")],
    ["utf-16be", Buffer.from(`\ufeff${source}`, "utf16le").swap16()],
    ["windows-1252", Buffer.from(encodeText(source, "windows-1252")!)],
  ];
  for (const [encoding, bytes] of cases) {
    test(encoding, async () => {
      assert.deepEqual(decodeText(bytes), { text: source, encoding });
      assert.deepEqual(Buffer.from(encodeText(source, encoding as "utf-8")!), bytes);
      const d = folder();
      writeFileSync(join(d, "doc.md"), bytes);
      const r = await convert({ input: join(d, "doc.md"), to: "html" });
      assert.match(r.data as string, /Prüfung[\s\S]*Café, naïve/);
      assert.equal(r.ok, true);
      assert.deepEqual(r.diagnostics.map((x) => [x.code, x.line, x.col]), encoding === "windows-1252" ? [["IO005", 1, 5]] : []);
    });
  }

  test("UTF-16 without a mark is recognized; an included file and a bibliography are read the same way", async () => {
    assert.equal(decodeText(Buffer.from(source, "utf16le")).encoding, "utf-16le");
    const d = folder();
    writeFileSync(join(d, "main.tex"), "\\documentclass{article}\\begin{document}\\input{part} \\cite{m}\\bibliography{refs}\\end{document}");
    writeFileSync(join(d, "part.tex"), Buffer.from("\ufeffFrom the part: é.", "utf16le"));
    writeFileSync(join(d, "refs.bib"), Buffer.from("\ufeff@book{m, author={Müller, A}, title={T}, year=2001}", "utf16le"));
    const r = await convert({ input: join(d, "main.tex"), to: "html" });
    assert.match(r.data as string, /From the part: é[\s\S]*Müller/);
    assert.deepEqual(r.diagnostics, []);
  });

  test("fixes are written back in the file's own encoding", () => {
    const d = folder();
    const f = join(d, "doc.tex");
    writeFileSync(f, encodeText("\\documentclass{article}\n\\usepackage[latin1]{inputenc}\n\\begin{document}\nCafé \\begin{itemise}\\item a\\end{itemise}\n\\end{document}\n", "windows-1252")!);
    const r = fixDocument({ input: f });
    assert.equal(r.ok, true, JSON.stringify(r.diagnostics));
    assert.ok(r.applied.length);
    const now = decodeText(readFileSync(f));
    assert.equal(now.encoding, "windows-1252");
    assert.match(now.text, /Café \\begin\{itemize\}/);
  });

  test("files that are not text are refused by name", () => {
    assert.throws(() => decodeText(Buffer.from("PK\u0003\u0004..."), "a.docx"), (e: Error) => e instanceof TextFileError && /a Word file/.test(e.message));
    assert.throws(() => decodeText(Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2])), /a picture/);
  });

  test("an empty document is reported, not passed over", () => {
    assert.deepEqual(check({ source: "", from: "markdown" }).diagnostics.map((x) => [x.code, x.severity]), [["IO006", "warning"]]);
    assert.deepEqual(check({ source: "---\ntitle: Only a title\n---\n", from: "markdown" }).diagnostics, []);
  });
});

test("SOURCE_DATE_EPOCH fixes the printed date and time too", async () => {
  const before = process.env.SOURCE_DATE_EPOCH;
  process.env.SOURCE_DATE_EPOCH = "1700000000"; // 2023-11-14 22:13:20 UTC
  try {
    const tex = await convert({ source: "\\documentclass{article}\\usepackage{datetime}\\begin{document}\\currenttime, \\today\\end{document}", from: "latex", to: "html" });
    assert.match(String(tex.data), /22:13, November 14, 2023/);
    const md = await convert({ source: "---\ntitle: T\ndate: today\n---\n\nText.", from: "markdown", to: "html" });
    assert.match(String(md.data), /November 14, 2023/);
  } finally {
    if (before === undefined) delete process.env.SOURCE_DATE_EPOCH;
    else process.env.SOURCE_DATE_EPOCH = before;
  }
});
