/**
 * Layout checks, table fitting, layout repair, the drawn-page check and the
 * quality report. Every check is shown to fail on something built to fail,
 * and to stay quiet on the same thing done right.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { type Finding, check, convert, formatReport, preview, quality, qualityJsonSchema } from "../src/index.js";
import { buildPages, glue, hpack, kern, shapeText, tagBox, vpack } from "../src/layout/index.js";
import type { VNode } from "../src/layout/types.js";
import { createMcpServer } from "../src/mcp.js";
import { type PageGeometry, inspectPages } from "../src/quality/inspect.js";
import { deductions, scoreOf } from "../src/quality/report.js";
import { createVisualWriter, samplePages } from "../src/quality/visual.js";
import { encodePng } from "../src/raster/index.js";
import { repairDocument } from "../src/repair.js";
import { breakableText } from "../src/typeset/breaks.js";
import { theme } from "../src/typeset/style.js";
import { fitTable, shareOut } from "../src/typeset/tablefit.js";
import { validate } from "../src/util/validate.js";
import { pdfText } from "./pdftext.js";

const FM = "---\ntitle: T\nlang: en\n---\n\n";
const WORDS = "Paragraph text that fills the page with ordinary words, one after another, so that the lines add up. ";
const pdf = (source: string, extra: object = {}) => convert({ source, to: "pdf", ...extra });
const codes = (ds: { code: string; severity: string }[]) => ds.filter((d) => d.severity !== "info").map((d) => d.code);
const ZW = "\u200b";

const a11y = (source: string, extra: object = {}) => quality({ source, ...extra }).findings.filter((f) => f.code.startsWith("A11Y"));

describe("breaks", () => {
  test("addresses, paths and identifiers break at their separators, never next to a stub", () => {
    assert.equal(breakableText("https://example.com/a/bcd/efgh", 2).split(ZW).join("|"), "https://|example.|com/|a/bcd/|efgh");
    assert.equal(breakableText("get_customer_renewal_date", 2).split(ZW).join("|"), "get_|customer_|renewal_|date");
    assert.equal(breakableText("calculateWeightedAverage", 2).split(ZW).join("|"), "calculate|Weighted|Average");
  });
  test("numbers, dates and ordinary words are left whole", () => {
    for (const t of ["1,234,567,890.12", "2026-01-15", "12/31/2026", "-1,234.5678901%", "Internationalization", "$1,250,000.00", "1/128"]) assert.equal(breakableText(t, 2), t, t);
  });
  test("a hash breaks in groups; the last resort breaks anywhere but keeps marks on their letters", () => {
    assert.ok(breakableText("9f86d081884c7d659a2feaa0c55ad015", 2).split(ZW).every((p) => p.length <= 8));
    assert.equal(breakableText("ae\u0301o", 3), `a${ZW}e\u0301${ZW}o`);
  });
});

describe("table widths", () => {
  const least = (w: number[]) => () => w;
  test("the least each column needs comes first, the rest in proportion", () => {
    assert.deepEqual(shareOut([100, 300], [50, 50], 200).map((w) => Math.round(w)), [67, 133]);
  });
  test("gives way in order: padding, then size, then nothing", () => {
    assert.equal(fitTable([100, 100], null, 230, 10, least([90, 90]), false)?.pad, 6);
    assert.equal(fitTable([100, 100], null, 194, 10, least([90, 90]), false)?.pad, 3);
    const small = fitTable([100, 100], null, 180, 10, least([90, 90]), false)!;
    assert.ok(small.scale < 1 && small.scale >= 0.7);
    assert.equal(fitTable([100, 100], null, 100, 10, least([90, 90]), false), null);
    const forced = fitTable([100, 100], null, 100, 10, (l) => (l === 3 ? [8, 8] : [90, 90]), true)!;
    assert.ok(forced.needs! > 100);
    assert.ok(forced.widths.reduce((a, w) => a + w, 0) + 4 * forced.pad <= 100.01);
  });
  test("given widths are honored where the content allows", () => {
    assert.deepEqual(fitTable([50, 50], [100, 76], 200, 10, least([40, 40]), false)!.widths, [100, 76]);
    const raised = fitTable([50, 50], [20, 156], 200, 10, least([40, 40]), false)!;
    assert.ok(raised.widths[0]! >= 40 && Math.abs(raised.widths[0]! + raised.widths[1]! - 176) < 0.01);
  });
});

describe("tables", () => {
  const wide = `${FM}| ${Array.from({ length: 10 }, (_, k) => `Configuration${k}`).join(" | ")} |\n|${"---|".repeat(10)}\n| ${Array.from({ length: 10 }, () => "Kubernetes").join(" | ")} |\n`;
  test("a table too wide for the column is fitted and the repair reported", async () => {
    const on = await pdf(wide);
    assert.deepEqual(codes(on.diagnostics), []);
    assert.match(on.diagnostics.find((d) => d.code === "LAY007")!.message, /^Table fitted to the column: .*\(page 1\)$/);
    // The same table with repair off is the control: the check does see it.
    for (const off of [await pdf(wide, { layoutRepair: false }), await pdf(wide.replace("lang: en", "lang: en\nlayout-repair: false"))]) {
      assert.deepEqual(codes(off.diagnostics), ["LAY006"]);
      assert.equal(off.diagnostics.some((d) => d.code === "LAY007"), false);
    }
  });
  test("numbers that cannot wrap turn the page sideways", async () => {
    const row = Array.from({ length: 14 }, () => "1,234,567").join(" | ");
    const r = preview({ source: `${FM}${WORDS}\n\n| ${row} |\n|${"---:|".repeat(14)}\n| ${row} |\n\n${WORDS}\n`, dpi: 20, pages: [1, 2] });
    assert.deepEqual(codes(r.diagnostics), []);
    assert.ok(r.pages[0]!.width < r.pages[0]!.height && r.pages[1]!.width > r.pages[1]!.height);
  });
  test("a table that fits nowhere breaks its words and says so", async () => {
    const row = Array.from({ length: 40 }, () => "123,456").join(" | ");
    const r = await pdf(`${FM}| ${row} |\n|${"---|".repeat(40)}\n| ${row} |\n`);
    assert.ok(r.diagnostics.some((d) => d.code === "LAY006" && /keep its words whole/.test(d.message)));
  });
  test("a long table continues with its header; every row is drawn once", async () => {
    const rows = Array.from({ length: 150 }, (_, k) => `| r${k}x | value |`).join("\n");
    for (const caption of ["", "\n: A caption {#tbl:t}\n"]) {
      const src = `${FM}${WORDS}\n\n| Name | Value |\n|---|---|\n${rows}\n${caption}\nAfter.\n`;
      const r = await pdf(src);
      assert.deepEqual(codes(r.diagnostics), []);
      assert.ok(r.stats.pages! >= 3);
      assert.ok(r.diagnostics.some((d) => d.code === "LAY007" && /header repeated/.test(d.message)));
      const off = await pdf(src, { layoutRepair: false });
      assert.ok(codes(off.diagnostics).includes("LAY001"));
    }
  });
  test("a \\multirow cell taller than its rows does not reach the next one", async () => {
    const tex = String.raw`\documentclass{article}\usepackage{multirow}\begin{document}
\begin{tabular}{p{2cm}l}
\multirow{2}{2cm}{one two three four five six seven eight nine ten eleven twelve thirteen fourteen} & a \\
 & b \\
\multirow{2}{2cm}{one two three four five six seven eight nine ten eleven twelve thirteen fourteen} & c \\
 & d \\
\end{tabular}
\end{document}`;
    const r = await convert({ source: tex, from: "latex", to: "pdf" });
    assert.deepEqual(codes(r.diagnostics), []);
  });
  test("a note in a wrapped table is numbered once", () => {
    const cell = "some words that make this column wrap over lines ";
    const src = `${FM}Text.[^a]\n\n| A | B |\n|---|---|\n| ${cell.repeat(4)}[^b] | ${cell.repeat(4)} |\n\n[^a]: First.\n[^b]: Second.\n`;
    const two = preview({ source: src, dpi: 72 }).pages[0]!.png;
    const plain = preview({ source: src.replace("[^b] |", " |").replace("Text.[^a]", "Text.[^a]"), dpi: 72 }).pages[0]!.png;
    assert.notDeepEqual(two, plain);
    assert.deepEqual(codes(quality({ source: src }).findings), []);
  });
});

describe("layout repair", () => {
  test("a hash in the text is broken; without repair it sticks out", async () => {
    const src = `${FM}The checksum is ${"9f86d081884c7d65".repeat(8)} and must match.\n`;
    assert.deepEqual(codes((await pdf(src)).diagnostics), []);
    const off = await pdf(src, { layoutRepair: false });
    const d = off.diagnostics.find((x) => x.code === "LAY001")!;
    assert.match(d.message, /sticks out of the text area by \d+\.\dpt on page 1/);
    assert.equal(d.line, 6);
  });
  test("a formula far too wide is broken after its operators", async () => {
    const sum = Array.from({ length: 34 }, (_, k) => `a_{${k}} x^{${k}}`).join(" + ");
    const r = await pdf(`${FM}$$ f(x) = ${sum} $$ {#eq:p}\n`);
    assert.deepEqual(codes(r.diagnostics), []);
    assert.ok(r.diagnostics.some((d) => /broken over several lines/.test(d.message)));
  });
  test("two lines on a last page are pulled back; a longer page is left", async () => {
    let pulled = 0;
    for (let n = 28; n < 44; n++) {
      const src = `${FM}${Array.from({ length: n }, () => WORDS + WORDS).join("\n\n")}\n`;
      const on = await pdf(src);
      const off = await pdf(src, { layoutRepair: false });
      assert.ok(on.stats.pages! <= off.stats.pages!);
      if (on.stats.pages! < off.stats.pages!) {
        pulled++;
        assert.ok(on.diagnostics.some((d) => d.code === "LAY007" && /^A page held one/.test(d.message)));
      }
    }
    assert.ok(pulled >= 1 && pulled <= 6, String(pulled));
  });
  test("a line or two left over before a page break are pulled back too", async () => {
    let pulled = 0;
    for (let n = 28; n < 44; n++) {
      const src = `${FM}${Array.from({ length: n }, () => WORDS + WORDS).join("\n\n")}\n\n\\newpage\n\nThe next part.\n`;
      const on = await pdf(src);
      const off = await pdf(src, { layoutRepair: false });
      if (on.stats.pages! < off.stats.pages!) {
        pulled++;
        assert.ok(on.diagnostics.some((d) => d.code === "LAY007" && /^A page held one/.test(d.message)));
        const seen = (layoutRepair: boolean) => quality({ source: src, layoutRepair }).findings.some((f) => f.code === "VIS002" && f.severity === "warning");
        assert.equal(seen(true), false);
        assert.equal(seen(false), true);
      }
    }
    assert.ok(pulled >= 1 && pulled <= 6, String(pulled));
    // A page someone meant to be short is theirs.
    const own = `${FM}One.\n\n\\newpage\n\nTwo.\n\n\\newpage\n\nThree.\n`;
    const r = await pdf(own);
    assert.equal(r.stats.pages, 3);
    assert.ok(!r.diagnostics.some((d) => d.code === "LAY007"));
    assert.deepEqual(quality({ source: own }).findings.filter((f) => f.code === "VIS002").map((f) => f.severity), ["info"]);
  });
  test("a callout longer than a page goes on in a second box", async () => {
    const src = `${FM}::: note\n${Array.from({ length: 16 }, () => WORDS.repeat(4)).join("\n\n")}\n:::\n`;
    assert.deepEqual(codes((await pdf(src)).diagnostics), []);
    assert.ok(codes((await pdf(src, { layoutRepair: false })).diagnostics).includes("LAY001"));
  });
  test("a bad value of layout-repair is reported", () => {
    assert.ok(check({ source: "---\nlayout-repair: perhaps\n---\n\nText.\n" }).diagnostics.some((d) => d.code === "OPT001"));
  });
});

// Pages put together by hand, so that they are wrong in one known way.
const T = theme("article");
const GEOMETRY: PageGeometry = { pageWidth: 300, pageHeight: 400, margins: { top: 50, left: 50, right: 50, bottom: 50 } };
const word = (text: string, size = 10) => hpack(shapeText(text, { fonts: T.serif.regular, size })).box;
const scene = (list: VNode[], extra: object = {}) => buildPages(list, { textHeight: 300, textWidth: 200, ...extra }).pages;

describe("inspection of laid-out pages", () => {
  const line = (text: string, n: number) => tagBox(hpack([word(text)], { width: 200 }).box, { kind: "text", pos: { line: n, col: 1 } });
  test("two paragraphs on top of each other", () => {
    const r = inspectPages(scene([line("The first paragraph", 1), kern(-8), line("The second paragraph", 2)]), () => GEOMETRY);
    assert.deepEqual(r.problems.map((p) => p.code), ["LAY008"]);
    assert.match(r.problems[0]!.message, /"The first paragraph".*"The second paragraph".*overlap on page 1/);
    assert.equal(r.problems[0]!.pos!.line, 2);
    const [x, y, w, h] = r.problems[0]!.box;
    assert.ok(x >= 50 && y >= 50 && w > 50 && h >= 1.5);
    assert.equal(inspectPages(scene([line("The first paragraph", 1), glue(2), line("The second paragraph", 2)]), () => GEOMETRY).problems.length, 0);
  });
  test("a table past the column, past the paper, and a cell past its column", () => {
    const table = (w: number) => tagBox(vpack([hpack([tagBox(word("cell"), { kind: "cell", inner: { left: 0, right: 100 } }), kern(w), word("end")]).box]).box, { kind: "table", pos: { line: 7, col: 1 } });
    const wide = inspectPages(scene([table(200)]), () => GEOMETRY, { elements: true });
    assert.deepEqual(wide.problems.map((p) => [p.code, p.element, p.measured.side]), [["LAY006", "table", "right"]]);
    assert.ok(wide.elements.some((e) => e.kind === "cell"));
    assert.match(inspectPages(scene([table(260)]), () => GEOMETRY).problems[0]!.message, /past the edge of the page/);
    assert.equal(inspectPages(scene([table(100)]), () => GEOMETRY).problems.length, 0);
    const cell = tagBox(hpack([word("Internationalization")], { width: 20 }).box, { kind: "cell", pos: { line: 3, col: 2 }, inner: { left: 0, right: 20 } });
    const p = inspectPages(scene([cell]), () => GEOMETRY).problems;
    assert.deepEqual(p.map((x) => [x.code, x.element, x.pos?.line]), [["LAY001", "cell", 3]]);
  });
  test("a page foot that runs into the page number", async () => {
    const r = await pdf(`${FM}Text.\n`, { footer: "A very long footer text that goes on and on until it reaches the middle of the page and beyond" });
    assert.ok(r.diagnostics.some((d) => d.code === "LAY008" && /page foot/.test(d.message)));
    assert.equal((await pdf(`${FM}Text.\n`, { footer: "Short" })).diagnostics.length, 0);
  });
});

describe("the drawn page", () => {
  const draw = (fn: (p: ReturnType<ReturnType<typeof createVisualWriter>["addPage"]>, w: ReturnType<typeof createVisualWriter>) => void, pages = 1) => {
    const w = createVisualWriter();
    w.look(pages, () => GEOMETRY);
    for (let k = 0; k < pages; k++) fn(w.addPage(300, 400), w);
    return w.result();
  };
  const text = (p: Parameters<Parameters<typeof draw>[0]>[0], s: string, x: number, y: number, size = 10, color?: [number, number, number]) => {
    let at = x;
    for (const n of shapeText(s, { fonts: T.serif.regular, size })) {
      if (n.t === "glyphs") p.glyphs(n.font, n.size, at, y, n.gids, n.advances, n.text, color);
      if ("width" in n) at += n.width ?? 0;
    }
  };
  const seen = (r: ReturnType<typeof draw>) => r.findings.map((f) => f.code);

  test("a good page has nothing to report", () => {
    const r = draw((p) => {
      text(p, "The first line of the page", 50, 340);
      text(p, "The second line of the page", 50, 328);
    });
    assert.deepEqual(seen(r), []);
    assert.ok(r.pages[0]!.ink > 0 && r.pages[0]!.filled > 0);
  });
  test("ink in each margin", () => {
    for (const [side, x, y] of [["left", 10, 200], ["right", 252, 200], ["bottom", 100, 3]] as const) {
      const r = draw((p) => {
        text(p, "Text where it belongs", 60, 340);
        text(p, "margin", x, y);
      });
      assert.deepEqual(r.findings.map((f) => [f.code, f.measured!.side]), [["VIS001", side]]);
    }
  });
  test("text over text and text over a picture, either way round", () => {
    assert.deepEqual(seen(draw((p) => (text(p, "overprinted words", 60, 200), text(p, "another sentence", 62, 202)))), ["VIS003"]);
    const png = encodePng(2, 2, new Uint8Array([200, 30, 30, 30, 200, 30, 30, 30, 200, 90, 90, 90]));
    for (const first of [true, false]) {
      const r = draw((p, w) => {
        const img = w.addImage(png);
        if (first) p.image(img, 60, 150, 100, 80);
        text(p, "words over a picture", 70, 190);
        if (!first) p.image(img, 60, 150, 100, 80);
      });
      assert.ok(seen(r).includes("VIS003"), String(first));
    }
  });
  test("blank and nearly empty pages, but not at the ends", () => {
    let n = 0;
    const r = draw((p) => {
      n++;
      if (n === 2) return;
      text(p, "One line", 60, 340);
      if (n !== 3 && n !== 5) for (let y = 330; y > 60; y -= 12) text(p, "more lines", 60, y);
    }, 5);
    assert.deepEqual(r.findings.map((f) => [f.code, f.where.page, f.severity]), [["VIS002", 2, "warning"], ["VIS002", 3, "info"]]);
  });
  test("missing glyphs, tiny and faint text", () => {
    assert.deepEqual(seen(draw((p) => p.glyphs(T.serif.regular, 10, 60, 200, [0], [6], ["\u4e2d"]))), ["VIS004"]);
    assert.deepEqual(seen(draw((p) => text(p, "unreadable", 60, 200, 3))), ["VIS005"]);
    assert.deepEqual(seen(draw((p) => text(p, "pale words", 60, 200, 10, [0.9, 0.9, 0.85]))), ["VIS005"]);
    assert.deepEqual(seen(draw((p) => { p.rect(50, 180, 200, 40, [0.1, 0.1, 0.3]); text(p, "white on navy", 60, 200, 10, [1, 1, 1]); })), []);
  });
  test("a long document is sampled, ends included", () => {
    const s = samplePages(1000);
    assert.ok(s.length <= 60 && s.includes(1) && s.includes(1000) && s.some((p) => p > 400 && p < 600));
    assert.equal(samplePages(12).length, 12);
  });
});

describe("accessibility", () => {
  test("each check speaks, with its line", () => {
    const src = [
      "# One", "", "### Three", "", "#", "", "See [here](https://example.com) and [the user guide](https://example.com/guide).", "",
      "| | |", "|---|---|", "| a | b |", "| c | d |", "",
      '[Late]{color="#aa0000"} entries are marked in red.', "",
    ].join("\n");
    const got = a11y(src);
    const at = (c: string) => got.filter((f) => f.code === c).map((f) => f.where.line);
    assert.equal(got.filter((f) => f.code === "A11Y004").length, 2);
    assert.deepEqual(at("A11Y003"), [3]);
    assert.deepEqual(at("A11Y006"), [7]);
    assert.equal(at("A11Y005").length, 1);
    assert.equal(at("A11Y007").length, 1);
  });
  test("a document that does it right is quiet, and check() stays as it was", () => {
    assert.deepEqual(a11y(`${FM}# One\n\n## Two\n\nSee [the user guide](https://example.com).\n\n| A | B |\n|---|---|\n| a | b |\n| c | d |\n`), []);
    assert.deepEqual(check({ source: "# One\n\n### Three\n\nSee [here](https://example.com).\n" }).diagnostics, []);
  });
  test("text set too small is found on the page", () => {
    const tex = "\\documentclass{article}\\title{T}\\begin{document}{\\tiny This is far too small to read.}\\end{document}";
    assert.ok(quality({ source: tex, from: "latex" }).findings.some((f) => f.code === "A11Y009" && f.where.page === 1 && f.where.box));
  });
});

describe("quality report", () => {
  test("matches its schema and adds up", () => {
    const src = `# One\n\nSee @fig:nowhere and [here](https://example.com).\n\n$$ \\begin{pmatrix} ${Array.from({ length: 40 }, () => "123").join(" & ")} \\end{pmatrix} $$\n`;
    const r = quality({ source: src });
    assert.deepEqual(validate(JSON.parse(JSON.stringify(r)), qualityJsonSchema() as never), []);
    assert.equal(r.version, 1);
    assert.equal(r.score, Math.max(0, 100 - r.scoring.deductions.reduce((a, d) => a + d.points, 0)));
    assert.equal(r.pass, false);
    const wide = r.findings.find((f) => f.code === "LAY006")!;
    assert.equal(wide.section, "layout");
    assert.equal(wide.status, "manual");
    assert.equal(wide.where.page, 1);
    assert.ok(wide.where.box![2] > 468 && Number(wide.measured!.over) > 6);
    assert.ok(r.pages[0]!.findings.includes(wide.id));
    assert.equal(r.findings.filter((f) => f.code === "VIS001").length, 0, "one problem, one deduction");
    assert.match(formatReport(r), /fail \(standard\), score \d+\/100/);
  });
  test("the arithmetic: first, further, cap; repairs are free", () => {
    const w = (n: number): Finding[] => Array.from({ length: n }, () => ({ code: "LAY001", severity: "warning" as const, where: {} }));
    assert.equal(scoreOf([]), 100);
    assert.equal(scoreOf(w(1)), 95);
    assert.equal(scoreOf(w(3)), 93);
    assert.equal(scoreOf(w(50)), 88);
    assert.equal(scoreOf([{ code: "REF001", severity: "error", where: {} }]), 85);
    assert.deepEqual(deductions([{ code: "LAY007", severity: "info", where: {} }]), []);
  });
  test("strictness decides what passes; findings of others count", () => {
    const src = `${FM}See [here](https://example.com).\n`;
    assert.deepEqual((["draft", "standard", "strict"] as const).map((strictness) => quality({ source: src, strictness }).pass), [true, true, false]);
    const r = quality({ source: `${FM}Text.\n`, findings: [{ code: "SLD001", severity: "error", where: { page: 1, box: [1, 2, 3, 4] }, measured: { over: 9 } }] });
    assert.equal(r.pass, false);
    assert.deepEqual(r.pages[0]!.findings, [1]);
  });
  test("a table running off the paper fails, though it costs few points; a draft may pass", () => {
    const row = Array.from({ length: 10 }, (_, k) => `Configuration${k}`).join(" | ");
    const src = `${FM}| ${row} |\n|${"---|".repeat(10)}\n| ${row} |\n`;
    const r = quality({ source: src, layoutRepair: false });
    assert.ok(r.score >= 80 && !r.pass);
    assert.ok(Number(r.findings.find((f) => f.code === "LAY006")!.measured!.cutOff) > 100);
    assert.equal(quality({ source: src, layoutRepair: false, strictness: "draft" }).pass, true);
  });
  test("a repaired table is reported as repaired, with its place", () => {
    const row = Array.from({ length: 10 }, (_, k) => `Configuration${k}`).join(" | ");
    const f = quality({ source: `${FM}| ${row} |\n|${"---|".repeat(10)}\n| ${row} |\n` }).findings.find((x) => x.code === "LAY007")!;
    assert.deepEqual([f.status, f.section, f.where.page, f.where.line], ["repaired", "tables", 1, 6]);
    assert.ok(f.where.box);
  });
  test("over MCP, as lines and as JSON", async () => {
    const server = createMcpServer({ root: tmpdir() });
    const call = async (args: object) => ((await server.handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "quality_report", arguments: args } })) as { result: { content: { text: string }[] } }).result.content[0]!.text;
    assert.match(await call({ source: `${FM}Text.\n` }), /^document: pass \(standard\), score 100\/100, 1 page/);
    assert.equal(JSON.parse(await call({ source: `${FM}Text.\n`, compact: false })).score, 100);
  });
});

describe("repair loop", () => {
  const run = async (req: { op: string; options: never }) => {
    if (req.op === "quality") return { ok: true, diagnostics: [], quality: quality(req.options) };
    if (req.op === "fix") return { ok: true, diagnostics: check(req.options).diagnostics, applied: [], skipped: [] };
    const r = await convert(req.options);
    return { ok: r.ok, diagnostics: r.diagnostics, output: r.output, stats: r.stats };
  };
  const matrix = (n: number) => `$$ \\begin{pmatrix} ${Array.from({ length: n }, () => "1234").join(" & ")} \\end{pmatrix} $$\n`;
  const loop = async (source: string) => {
    const dir = mkdtempSync(join(tmpdir(), "tw-quality-"));
    try {
      const input = join(dir, "d.md");
      writeFileSync(input, source);
      const r = await repairDocument(run as never, { input }, "pdf", join(dir, "d.pdf"));
      assert.equal(readFileSync(input, "utf8"), source, "the text is not changed for the layout's sake");
      return r;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  test("wider text area kept only when the report improves; never past the document's own margins", async () => {
    let improved = false;
    for (const n of [16, 17, 18, 19]) {
      const q = (await loop(FM + matrix(n))).quality!;
      assert.ok(q.after.score >= q.before.score);
      if (q.rounds.some((x) => x.kept)) {
        improved = true;
        assert.ok(q.after.score > q.before.score);
      }
    }
    assert.ok(improved);
    const hopeless = (await loop(FM + matrix(60))).quality!;
    assert.ok(hopeless.rounds.length <= 3 && hopeless.rounds.every((x) => !x.kept));
    const own = (await loop(FM.replace("lang: en", "lang: en\nmargin: 1in\nfontsize: 10pt") + matrix(18))).quality!;
    assert.ok(own.rounds.length <= 1 && own.rounds.every((x) => !x.kept));
  });
});

describe("tagged PDF", () => {
  interface Node {
    role?: string;
    type?: string;
    alt?: string;
    id?: string;
    children?: Node[];
  }
  /** The structure of each page as pdf.js reads it: roles with the text marked for each. */
  const read = async (source: string, extra: object = {}, untagged = false) => {
    const res = await convert({ source, to: "pdf", ...extra });
    const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const doc = await getDocument({ data: new Uint8Array(res.data as Uint8Array), verbosity: 0 }).promise;
    const pages: { lines: string[]; artifacts: string }[] = [];
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      const tree = (await page.getStructTree()) as Node | null;
      const text = new Map<string, string>();
      const open: string[] = [];
      for (const it of (await page.getTextContent({ includeMarkedContent: true })).items as { type?: string; id?: string; str?: string }[]) {
        if (it.type?.startsWith("beginMarked")) open.push(it.id ?? "artifact");
        else if (it.type === "endMarkedContent") open.pop();
        else text.set(open.at(-1) ?? "none", (text.get(open.at(-1) ?? "none") ?? "") + it.str);
      }
      if (!untagged) assert.equal((text.get("none") ?? "").trim(), "", "all text is marked");
      const lines: string[] = [];
      const walk = (x: Node, path: string) => {
        if (!x.role) return;
        const here = path ? `${path}/${x.role}` : x.role;
        const own = (x.children ?? []).filter((c) => c.type === "content").map((c) => text.get(c.id!) ?? "").join("");
        if (own || x.alt) lines.push(`${here}${x.alt ? `{${x.alt}}` : ""} ${own.trim()}`);
        for (const c of x.children ?? []) walk(c, here);
      };
      for (const c of tree?.children ?? []) for (const d of c.children ?? []) walk(d, "");
      pages.push({ lines, artifacts: (text.get("artifact") ?? "").replace(/\s+/g, " ") });
    }
    return { pages, marked: !!((await doc.getMarkInfo()) as { Marked?: boolean } | null)?.Marked, data: pdfText(res.data as Uint8Array) };
  };
  test("headings, lists, tables, formulas, links and notes, in reading order", async () => {
    const src = `${FM.replace("lang: en", "lang: en\nheader: Running head")}# One\n\nSee [the guide](https://example.com/g) now.[^n]\n\n1. First\n   - Inner\n\n| Name | Value |\n|---|---|\n| a | b |\n\n: Things {#tbl:t}\n\n$$ x^2 $$\n\n## Two\n\n> Quoted.\n\n[^n]: A note.\n`;
    const { pages, marked, data } = await read(src);
    assert.ok(marked);
    assert.deepEqual(
      pages[0]!.lines.map((l) => l.replace(/\s+/g, " ")),
      [
        "P T",
        "H1 One",
        "P See now.1",
        "P/Link the guide",
        "L/LI/Lbl 1.",
        "L/LI/LBody/P First",
        "L/LI/LBody/L/LI/Lbl \u2219",
        "L/LI/LBody/L/LI/LBody/P Inner",
        "Table/Caption Table 1: Things",
        "Table/TR/TH Name",
        "Table/TR/TH Value",
        "Table/TR/TD a",
        "Table/TR/TD b",
        "Formula{x^2} x2",
        "H2 Two",
        "BlockQuote/P Quoted.",
        "Note/P 1 A note.",
      ],
    );
    assert.match(pages[0]!.artifacts, /Running head.*1/);
    assert.match(data, /\/Lang/);
    assert.doesNotMatch(data, /pdfuaid/, "no claim nobody has checked");
  });
  test("a title that is not printed names the file", async () => {
    const letter = '---\npagetitle: "Letter to Acme"\nlang: en\n---\n\nDear Ann,\n';
    const { pages, data } = await read(letter);
    assert.deepEqual(pages[0]!.lines, ["P Dear Ann,"]);
    assert.match(data, /\/Title \(Letter to Acme\)/);
    assert.deepEqual(a11y(letter), []);
    const html = String((await convert({ source: letter, to: "html" })).data);
    assert.match(html, /<title>Letter to Acme<\/title>/);
    assert.doesNotMatch(html.slice(html.indexOf("<body")), /Letter to Acme/);
  });
  test("names down the side of a table head their rows", async () => {
    const memo = `${FM}| | |\n|:--|:--|\n| **To** | Ann |\n| **From** | Ben |\n`;
    const { pages, data } = await read(memo);
    assert.deepEqual(pages[0]!.lines.slice(1).map((l) => l.replace(/\s+/g, " ")), ["Table/TR/TH To", "Table/TR/TD Ann", "Table/TR/TH From", "Table/TR/TD Ben"]);
    assert.equal(data.match(/\/Scope \/Row/g)?.length, 2);
    assert.deepEqual(a11y(memo), []);
    assert.equal(a11y(memo.replace("**From**", "From")).length, 1, "one plain name and it is a table without headers");
  });
  test("the header a long table repeats is read once", async () => {
    const rows = Array.from({ length: 90 }, (_, k) => `| r${k}x | value |`).join("\n");
    const { pages } = await read(`${FM}| Name | Value |\n|---|---|\n${rows}\n`);
    assert.ok(pages.length >= 2);
    assert.equal(pages.flatMap((p) => p.lines).filter((l) => l.includes("/TH ")).length, 2);
    assert.match(pages[1]!.artifacts, /Name Value/);
  });
  test("a picture is a figure with its description, and its place", async () => {
    const dir = mkdtempSync(join(tmpdir(), "tw-tag-"));
    try {
      writeFileSync(join(dir, "p.png"), encodePng(2, 2, new Uint8Array(12)));
      const { pages, data } = await read(`${FM}![A dark square](p.png){width=100}\n`, { baseDir: dir });
      assert.ok(pages[0]!.lines.some((l) => /Figure\{A dark square\}/.test(l)), JSON.stringify(pages));
      assert.match(data, /\/S \/Figure[^\n]*\/BBox \[/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  test("tagged: false writes none of it, and the pages look the same", async () => {
    const src = `${FM}# One\n\nText.\n`;
    for (const off of [await read(src, { tagged: false }, true), await read(src.replace("lang: en", "lang: en\ntagged: false"), {}, true)]) {
      assert.equal(off.marked, false);
      assert.doesNotMatch(off.data, /StructTreeRoot|MarkInfo|StructParents/);
    }
  });
});

describe("quality: decks and brands", () => {
  test("a slide's problems stand under that slide, with the box they concern", () => {
    const r = quality({ source: `---\nlang: en\nslides: true\n---\n\n## Fine\n\nShort.\n\n## Not fine\n\n${"W".repeat(600)}\n` });
    const f = r.findings.find((x) => x.code === "SLD001");
    assert.equal(f?.where.slide, 2);
    assert.equal(f?.where.box?.length, 4);
    assert.deepEqual(r.pages.find((x) => x.page === 2)?.findings.includes(f!.id), true);
    assert.match(formatReport(r, "deck.md"), /slide 2\n(.*\n)*? {2}warning SLD001/);
    assert.deepEqual(validate(r, qualityJsonSchema()), []);
  });

  test("a brand's logo in the running head is not a mistake", () => {
    const r = quality({ input: "examples/brand/report.md" });
    assert.deepEqual(r.findings.filter((f) => f.code.startsWith("VIS")), []);
  });
});
