#!/usr/bin/env node
/**
 * One mistake at a time, put into the same short report, given to texwright, Typst and pandoc: which of
 * them says something, and does it name the line? The clean report must pass in silence first, so a tool
 * that always complains scores nothing.
 *
 *   node bench/rivals/mistakes.mjs [--typst path/to/typst] [--pandoc path/to/pandoc] [--build dist] [--json out.json] [--verbose]
 *
 * Typst gets the same report in its own markup with the same mistake. Where a language has no such
 * mistake to make, the cell says so and is left out of that tool's count. It downloads nothing: name the
 * tools you have. The mistakes were chosen by the authors of texwright, so read the list, not only the sum.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const here = dirname(fileURLToPath(import.meta.url));
const { values } = parseArgs({
  options: { typst: { type: "string", default: "typst" }, pandoc: { type: "string", default: "pandoc" }, build: { type: "string", default: join(here, "..", "..", "dist") }, json: { type: "string" }, verbose: { type: "boolean", default: false } },
});

const MD = `---
title: Pump test report
author: R. Diaz
lang: en
bibliography: refs.bib
---

# Summary {#sec:summary}

The pump met its target flow in all runs [@smith2020]. @fig:flow shows the layout, @tbl:runs the
runs, and @eq:power the power. Details are in @sec:method and in [the method](#sec:method).

![Water flows from the tank to the pump](flow.svg){#fig:flow width=40%}

# Method {#sec:method}

We measured the flow three times.[^cal] The hydraulic power is

$$ P = \\frac{\\rho g Q H}{\\eta} $$ {#eq:power}

| Run | Flow | Head |
|:----|-----:|-----:|
| A   | 12.1 | 30.2 |
| B   | 12.4 | 29.8 |

Table: Flow and head by run. {#tbl:runs}

## Settings

The controller ran **without changes** with this file:

\`\`\`json
{ "rate": 5 }
\`\`\`

[^cal]: The meter was calibrated in May.

# References
`;
const TYP = `#set document(title: "Pump test report", author: "R. Diaz")
#set page(numbering: "1")
#set heading(numbering: "1.")
#set math.equation(numbering: "(1)")
#set par(justify: true)

= Summary <summary>

The pump met its target flow in all runs @smith2020. @flow shows the layout, @runs the
runs, and @power the power. Details are in @method and in #link(<method>)[the method].

#figure(image("flow.svg", width: 40%, alt: "Water flows from the tank to the pump"), caption: [Flow]) <flow>

= Method <method>

We measured the flow three times.#footnote[The meter was calibrated in May.] The hydraulic power is

$ P = (rho g Q H) / eta $ <power>

#figure(table(columns: 3,
  [Run], [Flow], [Head],
  [A], [12.1], [30.2],
  [B], [12.4], [29.8],
), caption: [Flow and head by run.]) <runs>

== Settings

The controller ran *without changes* with this file:

\`\`\`json
{ "rate": 5 }
\`\`\`

#bibliography("refs.bib")
`;
const BIB = `@article{smith2020,
  author = {Smith, Ann},
  title = {Pumps in practice},
  journal = {Journal of Pumps},
  year = {2020},
  volume = {3},
  pages = {1--9}
}
`;
const SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 60"><rect x="5" y="10" width="70" height="40" fill="#9cf"/><path d="M75 30H125" stroke="#000"/><rect x="125" y="10" width="70" height="40" fill="#fc9"/></svg>\n`;

const LONG = "pump_controller.settings.flow".concat("AndPressureAndTemperature".repeat(6));
const WIDE = Array.from({ length: 16 }, (_, i) => `measurement${i + 1}`);
const SUM = Array.from({ length: 30 }, (_, i) => i + 1);
/** name, the change to the Markdown, the change to the Typst source (null: no such mistake there); or a change to the bibliography. */
const MISTAKES = [
  { group: "names", name: "reference to a figure that does not exist", md: ["@fig:flow shows", "@fig:flwo shows"], typ: ["@flow shows", "@flwo shows"] },
  { group: "names", name: "misspelt citation key", md: ["[@smith2020]", "[@smth2020]"], typ: ["@smith2020", "@smth2020"] },
  { group: "names", name: "link to a section that does not exist", md: ["](#sec:method)", "](#sec:metod)"], typ: ["link(<method>)", "link(<metod>)"] },
  { group: "names", name: "same label used twice", md: ["## Settings", "## Settings {#sec:method}"], typ: ["== Settings", "== Settings <method>"] },
  { group: "names", name: "note mark without its note", md: ["[^cal]: The meter was calibrated in May.\n", ""], typ: null },
  { group: "files", name: "missing picture", md: ["(flow.svg)", "(flw.svg)"], typ: ['"flow.svg"', '"flw.svg"'] },
  { group: "files", name: "missing bibliography file", md: ["refs.bib", "ref.bib"], typ: ["refs.bib", "ref.bib"] },
  { group: "files", name: "bibliography entry without its closing brace", bib: ["year = {2020},", "year = {2020,"] },
  { group: "files", name: "bibliography entry given twice", bib: [/$/, "\n@article{smith2020,\n  author = {Smith, Bo},\n  title = {Another},\n  journal = {Other},\n  year = {2021}\n}\n"] },
  { group: "syntax", name: "misspelt command in a formula", md: ["\\rho", "\\roh"], typ: ["rho", "roh"] },
  { group: "syntax", name: "brace left open in a formula", md: ["{\\eta}", "{\\eta"], typ: ["(rho g Q H)", "(rho g Q H"] },
  { group: "syntax", name: "\\left without \\right", md: ["\\frac{\\rho g Q H}{\\eta}", "\\left( \\rho g Q H / \\eta"], typ: null },
  { group: "syntax", name: "formula never closed", md: ["We measured the flow three times.", "We measured $Q = 12 three times."], typ: ["We measured the flow three times.", "We measured $Q = 12 three times."] },
  { group: "syntax", name: "code block never closed", md: ['{ "rate": 5 }\n```', '{ "rate": 5 }'], typ: ['{ "rate": 5 }\n```', '{ "rate": 5 }'] },
  { group: "syntax", name: "bold never closed", md: ["**without changes**", "**without changes"], typ: ["*without changes*", "*without changes"] },
  { group: "syntax", name: "table row with a cell too many", md: ["| B   | 12.4 | 29.8 |", "| B   | 12.4 | 29.8 | 7.7 |"], typ: ["[29.8],", "[29.8], [7.7],"] },
  { group: "syntax", name: "table row with a cell missing", md: ["| B   | 12.4 | 29.8 |", "| B   | 12.4 |"], typ: ["[12.4], [29.8],", "[12.4],"] },
  { group: "syntax", name: "table without its row of dashes", md: ["|:----|-----:|-----:|\n", ""], typ: null },
  { group: "syntax", name: "heading without a space", md: ["## Settings", "##Settings"], typ: ["== Settings", "==Settings"] },
  { group: "page", name: "long identifier runs off the page", md: ["We measured", `We measured ${LONG}`], typ: ["We measured", `We measured ${LONG.replaceAll("_", "\\_")}`] },
  { group: "page", name: "table wider than the page", md: ["## Settings", `| ${WIDE.join(" | ")} |\n|${"---|".repeat(16)}\n| ${WIDE.map(() => "1234567.89").join(" | ")} |\n\n## Settings`], typ: ["== Settings", `#table(columns: 16, ${WIDE.map((w) => `[${w}]`).join(", ")}, ${WIDE.map(() => "[1234567.89]").join(", ")})\n\n== Settings`] },
  { group: "page", name: "formula wider than the page", md: ["## Settings", `$$ S = ${SUM.map((i) => `\\alpha_{${i}} x_{${i}}`).join(" \\cdot ")} $$\n\n## Settings`], typ: ["== Settings", `$ S = ${SUM.map((i) => `alpha_(${i}) x_(${i})`).join(" dot ")} $ <long>\n\n== Settings`] },
  { group: "page", name: "picture wider than the page", md: ["width=40%", "width=30cm"], typ: ["width: 40%", "width: 30cm"] },
  { group: "page", name: "character no font has", md: ["three times.", "three times \u{F8FFE}."], typ: ["three times.", "three times \u{F8FFE}."] },
  { group: "readers", name: "picture without a description", md: ["![Water flows from the tank to the pump]", "![]"], typ: [', alt: "Water flows from the tank to the pump"', ""] },
  { group: "readers", name: "heading level skipped", md: ["## Settings", "#### Settings"], typ: ["== Settings", "==== Settings"] },
  { group: "readers", name: "text too pale to read", md: ["We measured", "\\textcolor{#f4f4f4}{We measured}"], typ: ["We measured", '#text(fill: rgb("#f4f4f4"))[We measured]'] },
];

const work = mkdtempSync(join(tmpdir(), "texwright-rivals-"));
const run = (exe, args) => {
  const r = spawnSync(exe, args, { cwd: work, encoding: "utf8", timeout: 60000, windowsHide: true });
  if (r.error) return undefined;
  return { status: r.status, text: `${r.stdout ?? ""}\n${r.stderr ?? ""}` };
};
const cli = resolve(values.build, "cli.mjs");
for (const t of ["typst", "pandoc"]) if (existsSync(values[t])) values[t] = resolve(values[t]);
/** Each tool: run it, and say how many problems it named and whether one has a line number. */
const TOOLS = {
  texwright: () => {
    const r = run(process.execPath, [cli, "report", "a.md", "--json"]);
    if (!r) return undefined;
    const j = JSON.parse(r.text);
    const all = j.findings ?? j.diagnostics;
    return { said: all.map((d) => `${d.code}|${d.severity}|${d.where?.line ?? d.line ?? ""}|${d.message}`), raw: j };
  },
  typst: () => {
    const r = run(values.typst, ["compile", "--diagnostic-format", "short", "a.typ", "typst.pdf"]);
    return r && { said: r.text.split("\n").filter((l) => /(error|warning):/.test(l)).map((l) => `${l.trim()}`) };
  },
  pandoc: () => {
    const r = run(values.pandoc, ["a.md", "-s", "--citeproc", "--mathml", "-o", "pandoc.html"]);
    return r && { said: r.text.split("\n").filter((l) => l.trim()) };
  },
};
const put = (m) => {
  const change = (text, how) => { if (!how) return text; const out = text.replace(how[0], () => how[1]); if (out === text) throw new Error(`nothing changed: ${m.name}`); return out; };
  writeFileSync(join(work, "a.md"), change(MD, m?.md));
  writeFileSync(join(work, "a.typ"), change(TYP, m?.typ));
  writeFileSync(join(work, "refs.bib"), change(BIB, m?.bib));
};
try {
  writeFileSync(join(work, "flow.svg"), SVG);
  put();
  const clean = {};
  const rows = MISTAKES.map(({ group, name }) => ({ group, name }));
  const tools = [];
  for (const [t, go] of Object.entries(TOOLS)) {
    const r = go();
    if (!r) { console.log(`${t}: not found, left out`); continue; }
    tools.push(t);
    clean[t] = r.said;
    if (r.said.length) console.log(`${t} on the clean report: ${r.said.join(" // ").slice(0, 600)}`);
  }
  MISTAKES.forEach((m, i) => {
    put(m);
    for (const t of tools) {
      if (t === "typst" && m.typ === null) { rows[i][t] = "n/a"; continue; }
      const said = TOOLS[t]().said.filter((s) => !clean[t].includes(s));
      const line = said.some((s) => (t === "texwright" ? /^\w+\|\w+\|\d+\|/ : t === "typst" ? /\.\w+:\d+:\d+/ : /line \d+/).test(s));
      rows[i][t] = said.length ? (line ? "yes, with the line" : "yes") : "no";
      if (values.verbose) console.log(`${m.name} | ${t}: ${said.join(" // ").slice(0, 260) || "-"}`);
    }
  });
  console.log(`\n${"mistake".padEnd(48)}${tools.map((t) => t.padEnd(20)).join("")}`);
  for (const r of rows) console.log(`${r.name.padEnd(48)}${tools.map((t) => r[t].padEnd(20)).join("")}`);
  for (const t of tools) { const made = rows.filter((r) => r[t] !== "n/a"); console.log(`${t}: said something about ${made.filter((r) => r[t] !== "no").length} of ${made.length}, named the line for ${made.filter((r) => r[t] === "yes, with the line").length}`); }
  if (values.json) writeFileSync(values.json, `${JSON.stringify(rows, null, 1)}\n`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
