#!/usr/bin/env node
/**
 * Whether two builds write the same output: PDF and HTML bytes and diagnostics of every bench
 * document, example and LaTeX stress file, with the date fixed. For work that must not change
 * output, such as making the engine faster.
 *
 *   node scripts/output-compare.mjs <old dist> <new dist> [--match text]
 *
 * Exits 1 when anything differs and says what. It does not say which of the two is right.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const match = process.argv.includes("--match") ? process.argv[process.argv.indexOf("--match") + 1] : "";

function documents() {
  const out = [];
  const walk = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory()) walk(join(dir, e.name));
      else if (/\.(md|tex)$/.test(e.name) && !/^README/i.test(e.name)) out.push(join(dir, e.name));
    }
  };
  for (const d of ["bench/corpus", "examples", "test/latex-stress"]) walk(join(root, d));
  return out.filter((f) => f.includes(match)).sort();
}

if (process.argv[2] === "--child") {
  const api = await import(pathToFileURL(join(process.argv[3], "texwright.mjs")).href);
  const sha = (data) => createHash("sha256").update(data ?? "").digest("hex").slice(0, 16);
  const all = {};
  for (const input of documents()) {
    const r = {};
    for (const to of ["pdf", "html"]) {
      const res = await api.convert({ input, to });
      r[to] = sha(res.data);
      r[`${to} diagnostics`] = res.diagnostics.map((d) => `${d.line ?? ""}:${d.col ?? ""} ${d.code} ${d.message} | ${d.hint ?? ""} | ${JSON.stringify(d.fix ?? "")}`);
    }
    all[relative(root, input)] = r;
  }
  process.stdout.write(JSON.stringify(all));
} else {
  const [a, b] = process.argv.slice(2, 4).map((d) => {
    const r = spawnSync(process.execPath, [fileURLToPath(import.meta.url), "--child", resolve(d), "--match", match], { encoding: "utf8", maxBuffer: 2 ** 28, env: { ...process.env, SOURCE_DATE_EPOCH: "1700000000" } });
    if (r.status !== 0) throw new Error(r.stderr);
    return JSON.parse(r.stdout);
  });
  let differ = 0;
  for (const f of Object.keys(a)) {
    const what = Object.keys(a[f]).filter((k) => JSON.stringify(a[f][k]) !== JSON.stringify(b[f][k]));
    if (!what.length) continue;
    differ++;
    process.stdout.write(`${f}: ${what.join(", ")}\n`);
    for (const k of what.filter((w) => w.endsWith("diagnostics")).slice(0, 1)) {
      for (const d of a[f][k].filter((x) => !b[f][k].includes(x)).slice(0, 4)) process.stdout.write(`  - ${d}\n`);
      for (const d of b[f][k].filter((x) => !a[f][k].includes(x)).slice(0, 4)) process.stdout.write(`  + ${d}\n`);
    }
  }
  process.stdout.write(`${Object.keys(a).length} documents, ${differ} differ\n`);
  process.exit(differ ? 1 : 0);
}
