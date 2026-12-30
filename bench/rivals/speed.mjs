#!/usr/bin/env node
/**
 * How long one command takes, texwright against Typst and pandoc, each started fresh every time.
 *
 *   node bench/rivals/speed.mjs [--typst path] [--pandoc path] [--build dist] [--rounds 5] [--json out.json]
 *
 * PDF: the same words and headings at four lengths, new words every round so that nobody answers from a
 * cache, A4 at 11 pt with justified, hyphenated text, in Markdown for texwright and in Typst's markup for
 * Typst. Word, PowerPoint and HTML: eight Markdown documents of the corpus, three rounds, against pandoc. The tools
 * take turns, in the other order every second round, and the medians are printed. "helper" is texwright
 * with `texwright warm on`, in a folder of its own that is removed afterwards.
 *
 * Plain text is the kindest case for everyone. texwright also checks the layout and tags the PDF for
 * screen readers in this time, and Typst tags its PDF too. It downloads nothing: name the tools you have.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { cpus, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const here = dirname(fileURLToPath(import.meta.url));
const { values } = parseArgs({
  options: { typst: { type: "string", default: "typst" }, pandoc: { type: "string", default: "pandoc" }, build: { type: "string", default: join(here, "..", "..", "dist") }, rounds: { type: "string", default: "5" }, json: { type: "string" } },
});
for (const t of ["typst", "pandoc"]) if (existsSync(values[t])) values[t] = resolve(values[t]);
const rounds = Math.max(1, Number(values.rounds) || 5);
const cli = resolve(values.build, "cli.mjs");
const work = mkdtempSync(join(tmpdir(), "texwright-speed-"));
const have = (exe) => !spawnSync(exe, ["--version"], { windowsHide: true }).error;
const median = (list) => [...list].sort((a, b) => a - b)[list.length >> 1];

const WORDS = "committee figures quarter region contract planned started earlier longer reviewed change budget report section method result measure sample value table model letter number consideration international responsibility of the and in to with for by from".split(" ");
/** The same text for both: `count` paragraphs of about ninety words, a heading before every eighth. */
function write(count, seed) {
  let r = seed * 7919 + 7;
  const n = (max) => (r = (r * 48271) % 2147483647) % max;
  const sentence = () => `The ${Array.from({ length: 22 }, () => WORDS[n(WORDS.length)]).join(" ")}.`;
  let md = "---\npapersize: a4\nmargin: 2.5cm\nfontsize: 11pt\n---\n\n# Report\n\n";
  let typ = '#set page(paper: "a4", margin: 2.5cm, numbering: "1")\n#set text(size: 11pt, lang: "en", hyphenate: true, font: "New Computer Modern")\n#set par(justify: true)\n= Report\n\n';
  for (let i = 0; i < count; i++) {
    if (i % 8 === 0) {
      md += `## Part ${i / 8 + 1}\n\n`;
      typ += `== Part ${i / 8 + 1}\n\n`;
    }
    const p = `${Array.from({ length: 4 }, sentence).join(" ")}\n\n`;
    md += p;
    typ += p;
  }
  writeFileSync(join(work, "a.md"), md);
  writeFileSync(join(work, "a.typ"), typ);
}

function time(exe, args, env = {}, cwd = work) {
  const t0 = performance.now();
  const r = spawnSync(exe, args, { cwd, encoding: "utf8", windowsHide: true, env: { ...process.env, TEXWRIGHT_WARM_DIR: join(work, "off"), ...env } });
  if (r.status !== 0) throw new Error(`${exe} ${args.join(" ")}: ${r.error?.message ?? r.stderr.slice(0, 400)}`);
  return performance.now() - t0;
}
/** Runs every entry of `tools` in turns; one round first that does not count. */
function race(tools, before = () => {}, count = rounds) {
  const times = Object.fromEntries(Object.keys(tools).map((k) => [k, []]));
  for (let i = -1; i < count; i++) {
    before(i + 2);
    const order = Object.keys(tools);
    for (const k of i % 2 ? order : order.reverse()) {
      const ms = tools[k]();
      if (i >= 0) times[k].push(ms);
    }
  }
  return Object.fromEntries(Object.entries(times).map(([k, t]) => [k, Math.round(median(t))]));
}

const helper = { TEXWRIGHT_WARM_DIR: join(work, "warm") };
const out = { node: process.version, processor: cpus()[0]?.model.trim(), rounds, pdf: [], formats: [] };
try {
  const typst = have(values.typst);
  const pandoc = have(values.pandoc);
  if (!typst) console.log("typst: not found, left out");
  if (!pandoc) console.log("pandoc: not found, left out");
  spawnSync(process.execPath, [cli, "warm", "on"], { env: { ...process.env, ...helper } });
  console.log("PDF, median ms of one command");
  for (const count of [3, 40, 250, 1000]) {
    let pages = 0;
    const row = race(
      {
        texwright: () => time(process.execPath, [cli, "a.md", "-o", "tw.pdf"]),
        "texwright, helper": () => time(process.execPath, [cli, "a.md", "-o", "twh.pdf"], helper),
        ...(typst ? { typst: () => time(values.typst, ["compile", "--ignore-system-fonts", "a.typ", "ty.pdf"]) } : {}),
      },
      (seed) => write(count, seed),
    );
    const said = spawnSync(process.execPath, [cli, "a.md", "-o", "tw.pdf"], { cwd: work, encoding: "utf8" });
    pages = Number(/\((\d+) pages?\)/.exec(said.stdout + said.stderr)?.[1] ?? 0);
    out.pdf.push({ pages, ...row });
    console.log(`  ${String(pages).padStart(3)} pages  ${Object.entries(row).map(([k, v]) => `${k} ${v}`).join("   ")}`);
  }
  if (pandoc) {
    const corpus = join(here, "..", "corpus");
    const docs = ["a", "b", "c", "d"].flatMap((s) => readdirSync(join(corpus, s)).filter((f) => f.endsWith(".md")).slice(0, 2).map((f) => join(corpus, s, f)));
    console.log(`Other formats, ${docs.length} documents, median ms of one command`);
    for (const to of ["html", "docx", "pptx"]) {
      const each = docs.map((d) =>
        race({
          texwright: () => time(process.execPath, [cli, d, "-o", join(work, `t.${to}`)], {}, dirname(d)),
          "texwright, helper": () => time(process.execPath, [cli, d, "-o", join(work, `th.${to}`)], helper, dirname(d)),
          pandoc: () => time(values.pandoc, [d, "-s", "--citeproc", ...(to === "html" ? ["--mathml"] : []), "-o", join(work, `p.${to}`)], {}, dirname(d)),
        }, undefined, Math.min(3, rounds)),
      );
      const row = Object.fromEntries(Object.keys(each[0]).map((k) => [k, median(each.map((e) => e[k]))]));
      const wins = each.filter((e) => e.texwright < e.pandoc).length;
      out.formats.push({ to, documents: docs.length, fasterThanPandoc: wins, ...row });
      console.log(`  ${to}  ${Object.entries(row).map(([k, v]) => `${k} ${v}`).join("   ")}   texwright quicker on ${wins} of ${docs.length}`);
    }
  }
  if (values.json) writeFileSync(values.json, `${JSON.stringify(out, null, 1)}\n`);
} finally {
  spawnSync(process.execPath, [cli, "warm", "off"], { env: { ...process.env, ...helper } });
  rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
