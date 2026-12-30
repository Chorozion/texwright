/**
 * The speedups that must change nothing: the Rust font code against the
 * TypeScript it stands in for, words shaped once, streams compressed side by
 * side, and code that waits until something needs it.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, describe, it } from "node:test";
import { pathToFileURL, fileURLToPath } from "node:url";
import { type Font, FontError, bundledFont, bundledFontPath, parseFont } from "../src/font/index.js";
import { useNative } from "../src/font/native.js";
import type { Glyphs, HNode } from "../src/layout/types.js";
import { hyphenateList, shapeText } from "../src/layout/text.js";
import { num } from "../src/pdf/serialize.js";
import { createPdfWriter } from "../src/pdf/writer.js";
import { setCachesEnabled } from "../src/util/lru.js";

const root = fileURLToPath(new URL("../..", import.meta.url));
const bytes = new Uint8Array(readFileSync(bundledFontPath("LMRoman", "Regular")));

/** Everything the Rust answers for one font, or the message of the error. */
function answers(data: Uint8Array, native: boolean): string {
  useNative(native);
  const attempt = (f: () => unknown): unknown => {
    try {
      return f();
    } catch (e) {
      assert.ok(e instanceof FontError || e instanceof RangeError, String(e));
      return `error: ${(e as Error).message}`;
    }
  };
  const font = attempt(() => parseFont(data));
  if (typeof font === "string") return font;
  const f = font as Font;
  const out: unknown[] = [];
  for (let g = 0; g < f.glyphCount; g += 3) out.push(attempt(() => f.bounds(g)), attempt(() => f.outline(g)));
  out.push(attempt(() => Buffer.from(f.subset([5, 36, 40, 41, 90, 200])).toString("base64")));
  return JSON.stringify(out);
}

describe("native: the Rust font code", () => {
  afterEach(() => void useNative(process.env.TEXWRIGHT_NATIVE !== "off"));

  it("is there and gives what the TypeScript gives", () => {
    assert.equal(useNative(true), true);
    assert.ok(answers(bytes, false) === answers(bytes, true));
  });

  it("gives the same for damaged fonts, errors included", () => {
    // A fixed sequence, so a failure can be repeated.
    let seed = 20261229;
    const next = (n: number) => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) % n;
    for (let round = 0; round < 12; round++) {
      const bad = bytes.slice(0, round % 4 === 3 ? bytes.length - next(bytes.length >> 1) : bytes.length);
      for (let k = 0; k < 40; k++) bad[1000 + next(bad.length - 1000)] = next(256);
      assert.ok(answers(bad, false) === answers(bad, true), `round ${round}`);
      assert.equal(useNative(true), true, "the module is still in use");
    }
  });

  it("names nothing of the machine it was built on", () => {
    const text = readFileSync(join(root, "native", "texwright.wasm"), "latin1");
    assert.ok(!/[A-Za-z]:[\\/]+(Users|texwright)|\/(home|Users)\/[a-z]+\/\.(cargo|rustup)/i.test(text));
    assert.ok(!text.includes(homedir()));
  });

  it("is not needed: without the file, or turned off, the PDF is the same", () => {
    const dir = mkdtempSync(join(tmpdir(), "tw-native-"));
    try {
      for (const f of ["dist/cli.mjs", "dist/worker.mjs", "dist/texwright.mjs", "dist/texwright-core.js", "package.json", "fonts", "themes", "brands", "hyphenation"]) cpSync(join(root, f), join(dir, f), { recursive: true });
      const doc = join(dir, "a.md");
      writeFileSync(doc, "# A title\n\nSome *text* and $x^2$.\n");
      const pdf = (cli: string, extra: NodeJS.ProcessEnv = {}) => {
        const out = join(dir, "a.pdf");
        const r = spawnSync(process.execPath, [cli, doc, "-o", out], { encoding: "utf8", env: { ...process.env, SOURCE_DATE_EPOCH: "1700000000", ...extra } });
        assert.equal(r.status, 0, r.stderr);
        return readFileSync(out);
      };
      const cli = join(root, "dist", "cli.mjs");
      const usual = pdf(cli);
      assert.ok(!existsSync(join(dir, "native")));
      assert.ok(usual.equals(pdf(join(dir, "dist", "cli.mjs"))), "without the file");
      assert.ok(usual.equals(pdf(cli, { TEXWRIGHT_NATIVE: "off" })), "turned off");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("native: words shaped once", () => {
  after(() => setCachesEnabled(process.env.TEXWRIGHT_NO_CACHE !== "1"));
  const font = bundledFont("LMRoman", "Regular");
  const plain = (nodes: HNode[]) => JSON.stringify(nodes, (k, v) => (k === "font" ? (v as Font).postscriptName : v));

  it("gives the same nodes the second time, in every style", () => {
    const text = "Office AVATAR Tofu flow, wavy; the the caf\u00e9 cafe\u0301 \u00c5ngstr\u00f6m a\u0332b 1/2 \u20ac5 well\u2014known";
    for (const size of [10, 7.5]) {
      for (const style of [{}, { kerning: false }, { ligatures: false }, { color: [1, 0, 0] as [number, number, number] }]) {
        const o = { fonts: font, size, ...style };
        const hyphenated = () => plain(hyphenateList(shapeText(text, o), (w) => (w.length > 4 ? [2] : [])));
        setCachesEnabled(false);
        const [once, cut] = [plain(shapeText(text, o)), hyphenated()];
        setCachesEnabled(true);
        for (let i = 0; i < 3; i++) {
          assert.equal(plain(shapeText(text, o)), once);
          assert.equal(hyphenated(), cut);
        }
      }
    }
  });

  it("does not mix up colors or sizes", () => {
    const one = (o: object) => shapeText("word", { fonts: font, size: 10, ...o })[0] as Glyphs;
    assert.equal(one({}).color, undefined);
    assert.deepEqual(one({ color: [0, 0, 1] }).color, [0, 0, 1]);
    assert.equal(one({}).color, undefined);
    assert.ok(Math.abs(one({ size: 20 }).width - 2 * one({}).width) < 1e-9);
  });
});

describe("native: writing the PDF", () => {
  it("writes numbers with at most four decimals", () => {
    for (const [v, s] of [[0.5, "0.5"], [-0.25, "-0.25"], [12.3456, "12.3456"], [-0.0001, "-0.0001"], [0.00001, "0"], [-0.00001, "0"], [1.05, "1.05"], [100.0101, "100.0101"], [999999999.9999, "999999999.9999"], [3, "3"]] as [number, string][]) assert.equal(num(v), s);
    for (let i = 1; i < 20000; i += 7) assert.equal(num(i / 10000), String(i / 10000));
  });

  it("gives the same bytes compressed side by side", async () => {
    const font = bundledFont("LMRoman", "Regular");
    const draw = () => {
      const w = createPdfWriter();
      for (let p = 0; p < 6; p++) {
        const page = w.addPage(400, 400);
        for (let k = 0; k < 400; k++) page.glyphs(font, 9, 20 + (k % 17), 20 + k * 0.8 + p, [36 + ((k * (p + 3)) % 50)], [5], ["a"]);
      }
      w.setInfo({ date: new Date(1.7e12) });
      return w;
    };
    setCachesEnabled(false);
    try {
      const [a, b] = [draw(), draw()];
      const aside = await a.finishAside!();
      assert.ok(Buffer.from(aside).equals(Buffer.from(b.finish())));
      assert.ok(Buffer.from(a.finish()).equals(Buffer.from(aside)), "finish() after it");
      assert.throws(() => a.addPage(10, 10), /finished/);
    } finally {
      setCachesEnabled(process.env.TEXWRIGHT_NO_CACHE !== "1");
    }
  });
});

describe("native: starting a command", () => {
  it("keeps compiled code for each format, not only the first one written", () => {
    const dir = mkdtempSync(join(tmpdir(), "tw-code-"));
    try {
      const doc = join(dir, "a.md");
      writeFileSync(doc, "# A title\n\nSome *text*.\n");
      const env = { ...process.env, LOCALAPPDATA: dir, XDG_CACHE_HOME: dir, HOME: dir };
      delete (env as NodeJS.ProcessEnv).NODE_DISABLE_COMPILE_CACHE;
      const formats = () => {
        const files = readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".bin"));
        assert.equal(files.length, 1);
        const kept = readFileSync(join(dir, files[0]!));
        return (JSON.parse(kept.subarray(0, kept.indexOf(10)).toString()) as string[]).filter((m) => m.startsWith("format "));
      };
      const write = (ext: string) => assert.equal(spawnSync(process.execPath, [join(root, "dist", "cli.mjs"), doc, "-o", join(dir, `a.${ext}`)], { env }).status, 0);
      write("pdf");
      assert.deepEqual(formats(), ["format md", "format pdf"]);
      write("html");
      assert.deepEqual(formats(), ["format html", "format md", "format pdf"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("loads the Office, slide and chart code only when it is needed", () => {
    const dir = mkdtempSync(join(tmpdir(), "tw-load-"));
    try {
      mkdirSync(dir, { recursive: true });
      const doc = join(dir, "a.md");
      writeFileSync(doc, "# A title\n\nSome *text*, a list and $x^2$.\n\n- one\n- two\n");
      const code = `import(${JSON.stringify(pathToFileURL(join(root, "dist", "texwright.mjs")).href)}).then(async (m) => { m.check({ input: ${JSON.stringify(doc)} }); const check = m.__texwrightLoaded(); await m.convert({ input: ${JSON.stringify(doc)}, to: "pdf" }); console.log(JSON.stringify({ check, pdf: m.__texwrightLoaded() })); })`;
      const r = spawnSync(process.execPath, ["-e", code], { encoding: "utf8" });
      assert.equal(r.status, 0, r.stderr);
      const { check, pdf } = JSON.parse(r.stdout) as { check: string[]; pdf: string[] };
      const early = /^(slides|charts|parse\/docx|raster|diagram|tikz|pstricks|svg)\/|^ooxml\/(?!ziperror)/;
      assert.deepEqual(check.filter((f) => early.test(f) || /^(layout|font|pdf)\//.test(f)), []);
      assert.deepEqual(pdf.filter((f) => early.test(f)), []);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
