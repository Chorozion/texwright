/**
 * `texwright explain`: every code has an entry, and the examples do what they say: `before` raises
 * the code and `after` does not. An example that stops being true fails here.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { CODES, type Code } from "../src/diagnostics.js";
import { EXPLANATIONS, explain, formatExplanation } from "../src/explain.js";
import { convert } from "../src/index.js";

const cli = process.env.TEXWRIGHT_CLI ?? fileURLToPath(new URL("../src/cli.js", import.meta.url));
const tmp = mkdtempSync(join(tmpdir(), "texwright-explain-"));
after(() => rmSync(tmp, { recursive: true, force: true }));

const FROM = { md: "markdown", tex: "latex", json: "json" } as const;

/** Codes the example raises; a bibliography is given to a document that cites its entry. */
async function codesOf(lang: string, text: string, to: "pdf" | "html"): Promise<{ codes: string[]; errors: string[] }> {
  const bib = lang === "bib";
  if (bib) writeFileSync(join(tmp, "refs.bib"), text);
  const r = await convert({
    source: bib ? "---\nbibliography: refs.bib\n---\n\nSee [@knuth84]." : text,
    from: bib ? "markdown" : FROM[lang as keyof typeof FROM],
    to,
    baseDir: tmp,
  });
  return { codes: r.diagnostics.map((d) => d.code), errors: r.diagnostics.map((d) => `${d.code} ${d.message}`) };
}

describe("explain", () => {
  test("every code has an entry with something to say, and no entry is left over", () => {
    assert.deepEqual(Object.keys(EXPLANATIONS).sort(), Object.keys(CODES).sort());
    for (const [code, e] of Object.entries(EXPLANATIONS)) {
      assert.ok(e.means.length > 30 && e.cause.length > 10, code);
      assert.equal(e.before === undefined, e.after === undefined, `${code}: an example has both halves`);
      assert.equal(e.before === undefined, e.lang === undefined, `${code}: an example names its language`);
      assert.doesNotMatch(e.means + e.cause, /—|–/, code);
    }
  });

  for (const [code, e] of Object.entries(EXPLANATIONS)) {
    if (!e.lang || !(e.lang in FROM || e.lang === "bib")) continue;
    test(`${code}: the example is real`, async () => {
      const to = code.startsWith("HTML") ? "html" : "pdf";
      const before = await codesOf(e.lang!, e.before!, to);
      assert.ok(before.codes.includes(code), `before raises ${before.errors.join("; ") || "nothing"}`);
      const now = await codesOf(e.lang!, e.after!, to);
      assert.deepEqual(now.errors, []);
    });
  }

  test("codes are found however they are typed, and a near miss is named", () => {
    assert.equal(explain(" ref001 ").found?.code, "REF001");
    assert.equal((explain("MATH01") as { near?: string }).near, "MATH001");
    assert.match(formatExplanation(explain("REF001").found!), /^REF001 \(error\)[\s\S]*Usual cause:[\s\S]*Before:\n {4}#/);
  });

  test("on the command line", () => {
    const ok = spawnSync(process.execPath, [cli, "explain", "ltx003"], { encoding: "utf8" });
    assert.equal(ok.status, 0);
    assert.match(ok.stdout, /LTX003 \(error\)/);
    const json = JSON.parse(spawnSync(process.execPath, [cli, "explain", "REF001", "CITE001", "--json"], { encoding: "utf8" }).stdout) as { code: Code }[];
    assert.deepEqual(json.map((j) => j.code), ["REF001", "CITE001"]);
    const bad = spawnSync(process.execPath, [cli, "explain", "NOPE999"], { encoding: "utf8" });
    assert.equal(bad.status, 2);
    assert.match(bad.stderr, /there is no diagnostic code "NOPE999"/);
  });
});
