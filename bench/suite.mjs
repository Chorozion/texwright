#!/usr/bin/env node
/**
 * The whole benchmark in one run: every corpus document as PDF, HTML and Word, every sample deck as
 * PowerPoint and slides, the quality report's score for each, how many deliberate mistakes are caught
 * and repaired, and the time it all takes. The numbers go to a JSON file that a later run compares with.
 *
 *   node bench/suite.mjs [--build dist] [--corpus bench/corpus] [--decks examples/slides] [--sets a,c]
 *                        [--json now.json] [--compare before.json]
 *
 * Word and PowerPoint files are checked against the package rules in test/ (built into dist/test); without
 * them those columns are left out. That says a file is well formed, not that Office was seen opening it.
 * With --compare the exit code is 1 when a document got worse; times are shown and never fail a run,
 * because a busy machine moves them more than most changes do.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const here = dirname(fileURLToPath(import.meta.url));
const { values } = parseArgs({
  options: {
    build: { type: "string", default: join(here, "..", "dist") },
    corpus: { type: "string", default: join(here, "corpus") },
    decks: { type: "string", default: join(here, "..", "examples", "slides") },
    sets: { type: "string" },
    json: { type: "string" },
    compare: { type: "string" },
  },
});

const dist = resolve(values.build);
const load = (...path) => import(pathToFileURL(join(dist, ...path)).href);
const { check, convert, fixDocument, quality } = await load("src", "index.js");
const optional = async (file, name) => (existsSync(join(dist, "test", file)) ? (await load("test", file))[name] : undefined);
const checkDocx = await optional("docx-validator.js", "checkDocx");
const validatePptx = await optional("pptx-validate.js", "validatePptx");

const count = (list, severity) => list.filter((d) => d.severity === severity).length;
const median = (list) => (list.length ? [...list].sort((a, b) => a - b)[list.length >> 1] : 0);
const round = (n) => Math.round(n * 10) / 10;

/** Runs one conversion: its problems, its size and its time. */
async function output(input, to, extra = {}) {
  const t0 = performance.now();
  const r = await convert({ input, to, ...extra });
  return { data: r.data, errors: count(r.diagnostics, "error"), warnings: count(r.diagnostics, "warning"), pages: r.stats.pages, bytes: r.data?.length ?? 0, ms: round(performance.now() - t0) };
}

/** The same without the bytes, and with the package checker's complaints. */
function summary(out, problems) {
  const { data, ...rest } = out;
  return { ...rest, ...(problems ? { invalid: data ? problems(data).length : 1 } : {}) };
}

function report(input) {
  const t0 = performance.now();
  const r = quality({ input });
  return { score: r.score, pass: r.pass, codes: [...new Set(r.findings.filter((f) => f.status !== "repaired" && f.severity !== "info").map((f) => f.code))].sort(), ms: round(performance.now() - t0) };
}

// ---------------------------------------------------------------- documents

const corpus = resolve(values.corpus);
const sets = readdirSync(corpus)
  .filter((name) => existsSync(join(corpus, name, "manifest.json")) && (!values.sets || values.sets.split(",").includes(name)))
  .sort();
const documents = [];
for (const set of sets) {
  for (const { file } of JSON.parse(readFileSync(join(corpus, set, "manifest.json"), "utf8"))) {
    const input = join(corpus, set, file);
    documents.push({
      file: `${set}/${file}`,
      pdf: summary(await output(input, "pdf")),
      html: summary(await output(input, "html")),
      docx: summary(await output(input, "docx"), checkDocx && ((b) => checkDocx(b).problems)),
      quality: report(input),
    });
  }
}

const decks = [];
for (const file of existsSync(values.decks) ? readdirSync(values.decks).filter((f) => /\.(md|tex)$/.test(f)).sort() : []) {
  const input = join(resolve(values.decks), file);
  decks.push({ file, pptx: summary(await output(input, "pptx"), validatePptx), pdf: summary(await output(input, "pdf")), quality: report(input) });
}

// ---------------------------------------------------------------- mistakes

/**
 * One mistake each, of the kinds people and language models make. `make` returns the damaged text, or
 * undefined when the document has nothing to damage that way.
 */
const once = (text, find, put) => (find.test(text) ? text.replace(find, put) : undefined);
const MISTAKES = [
  { name: "a letter missing in a reference", make: (t) => once(t, /(@(?:fig|tbl|eq|sec|thm):|\\(?:eq|c|auto)?ref\{)([\w:-]{3,})\b/, (_, a, b) => a + b.slice(0, -2) + b.slice(-1)) },
  { name: "a letter doubled in a citation key", make: (t) => once(t, /(\[@|\\cite[pt]?\{)([A-Za-z])([\w:-]{3,})/, (_, a, b, c) => a + b + b + c) },
  { name: "a letter missing in a command", make: (t) => once(t, /\\(frac|alpha|beta|sigma|lambda|sqrt|partial|mathbb)\b/, (_, c) => `\\${c.slice(0, -2)}${c.slice(-1)}`) },
  { name: "a brace left open in a formula", make: (t) => once(t, /(\\(?:frac|sqrt|mathbb|text)\{[^{}$\n]+)\}(?=[^\n]*\$)/, (_, a) => a) },
  { name: "an image's name misspelt", make: (t) => once(t, /(\]\(|\\includegraphics(?:\[[^\]]*\])?\{)([\w/-]{3,})(\.\w+)?/, (m, a, b, c, at, all) => (/^https?$/.test(b) || !/\.(svg|png|jpe?g)/.test(all.slice(at, at + m.length + 8)) ? m : `${a}${b.slice(0, -2)}${b.slice(-1)}${c ?? ""}`)) },
  { name: "a code fence left open", make: (t) => once(t, /^(```\w+\n(?:(?!```)[^\n]*\n)+)```[ \t]*$/m, (_, a) => a) },
];
const mistakes = MISTAKES.map((m) => ({ name: m.name, tried: 0, caught: 0, repaired: 0, missed: [] }));
// Fixes are written to files, so the damaged documents live in a copy of the corpus that is thrown away.
const work = mkdtempSync(join(tmpdir(), "texwright-bench-"));
try {
  const loud = (list) => list.filter((d) => d.severity !== "info").length;
  for (const set of sets) cpSync(join(corpus, set), join(work, set), { recursive: true });
  for (const { file } of documents) {
    const input = join(work, file);
    const text = readFileSync(input, "utf8");
    const before = loud(check({ input }).diagnostics);
    MISTAKES.forEach((m, k) => {
      const damaged = m.make(text);
      if (damaged === undefined || damaged === text) return;
      writeFileSync(input, damaged);
      const row = mistakes[k];
      row.tried++;
      // Caught: said with an error or a warning that the untouched document does not have.
      if (loud(check({ input }).diagnostics) <= before) row.missed.push(file);
      else {
        row.caught++;
        if (loud(fixDocument({ input }).diagnostics) <= before) row.repaired++;
      }
      writeFileSync(input, text);
    });
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}

// ---------------------------------------------------------------- time

const cli = join(dist, "cli.mjs");
const cold = (args) => {
  const times = [];
  for (let k = 0; k < 6; k++) {
    const t0 = performance.now();
    spawnSync(process.execPath, [cli, ...args], { stdio: "ignore" });
    if (k) times.push(performance.now() - t0);
  }
  return round(median(times));
};
const first = documents.length ? join(corpus, documents[0].file) : undefined;
const time = {
  "start (--version)": cold(["--version"]),
  ...(first ? { "first check in a new process": cold(["check", first]) } : {}),
  "a document as PDF, warm": round(median(documents.map((d) => d.pdf.ms))),
  "a document as Word, warm": round(median(documents.map((d) => d.docx.ms))),
  "a document's quality report, warm": round(median(documents.map((d) => d.quality.ms))),
  "a deck as PowerPoint, warm": round(median(decks.map((d) => d.pptx.ms))),
};

// ---------------------------------------------------------------- report

const now = { node: process.version, checkedPackages: { docx: !!checkDocx, pptx: !!validatePptx }, documents, decks, mistakes, time };
const of = (k, n) => `${k}/${n}${n ? ` (${Math.round((100 * k) / n)}%)` : ""}`;
const good = (list, pick) => of(list.filter(pick).length, list.length);
const quiet = (o) => !o.errors && !o.warnings;
const scores = documents.map((d) => d.quality.score);
console.log(`${documents.length} documents`);
console.log(`  PDF clean (no errors or warnings)     ${good(documents, (d) => quiet(d.pdf))}`);
console.log(`  HTML clean                            ${good(documents, (d) => quiet(d.html))}`);
console.log(`  Word clean                            ${good(documents, (d) => quiet(d.docx))}`);
if (checkDocx) console.log(`  Word package well formed              ${good(documents, (d) => d.docx.invalid === 0)}`);
console.log(`  quality report passes                 ${good(documents, (d) => d.quality.pass)}, median score ${median(scores)}, lowest ${Math.min(...scores)}`);
console.log(`${decks.length} decks`);
if (validatePptx) console.log(`  PowerPoint package well formed        ${good(decks, (d) => d.pptx.invalid === 0)}`);
console.log(`  quality report passes                 ${good(decks, (d) => d.quality.pass)}`);
console.log("one mistake put in at a time            caught             repaired by itself");
for (const m of mistakes) console.log(`  ${m.name.padEnd(36)}  ${of(m.caught, m.tried).padEnd(17)}  ${of(m.repaired, m.tried)}`);
console.log("time, median ms");
for (const [k, v] of Object.entries(time)) console.log(`  ${k.padEnd(36)}  ${v}`);
if (values.json) writeFileSync(values.json, `${JSON.stringify(now, null, 1)}\n`);

if (values.compare) {
  const old = JSON.parse(readFileSync(values.compare, "utf8"));
  const worse = [];
  const better = [];
  const weigh = (name, a, b, up) => {
    if (a === undefined || b === undefined || a === b) return;
    (up === b > a ? better : worse).push(`${name}: ${a} -> ${b}`);
  };
  for (const [list, kinds] of [["documents", ["pdf", "html", "docx"]], ["decks", ["pptx", "pdf"]]]) {
    const was = new Map(old[list].map((d) => [d.file, d]));
    for (const d of now[list]) {
      const o = was.get(d.file);
      if (!o) continue;
      for (const kind of kinds) for (const what of ["errors", "warnings", "invalid"]) weigh(`${d.file} ${kind} ${what}`, o[kind]?.[what], d[kind][what], false);
      weigh(`${d.file} score`, o.quality.score, d.quality.score, true);
    }
  }
  for (const m of mistakes) {
    const o = old.mistakes.find((x) => x.name === m.name);
    if (o?.tried === m.tried) for (const what of ["caught", "repaired"]) weigh(`${m.name}, ${what}`, o[what], m[what], true);
  }
  console.log(`\ncompared with ${values.compare}: ${better.length} better, ${worse.length} worse`);
  for (const w of worse) console.log(`  worse   ${w}`);
  for (const b of better) console.log(`  better  ${b}`);
  for (const [k, v] of Object.entries(time)) if (old.time[k]) console.log(`  time    ${k}: ${old.time[k]} -> ${v} ms`);
  if (worse.length) process.exitCode = 1;
}
