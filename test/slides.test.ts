/**
 * Documents as decks: which content starts which slide, the layout each slide gets, and what
 * happens to content that does not fit. Measured with the bundled fonts.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { type Inline, walkInlines } from "../src/ast.js";
import { DEFAULT_BRAND } from "../src/brand.js";
import { check, convert, preview } from "../src/index.js";
import { buildDeck } from "../src/slides/index.js";
import type { ImageBox, SlideScene, TableBox, TextBox } from "../src/slides/types.js";
import { boxes, build, fontless, slideText, textOf } from "./slides-kit.js";
import { pdfText } from "./pdftext.js";

const layouts = (list: readonly SlideScene[]): string[] => list.map((s) => s.layout);
const titles = (list: readonly SlideScene[]): string[] => list.map((s) => s.title);

const dir = mkdtempSync(join(tmpdir(), "tw-slides-"));
after(() => rmSync(dir, { recursive: true, force: true }));
/** A plain picture of a size, in the test's folder. */
function svg(w: number, h: number): string {
  const name = `p${w}x${h}.svg`;
  writeFileSync(join(dir, name), `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><rect width="${w}" height="${h}" fill="#336699"/></svg>`);
  return name;
}

describe("slides: where slides start", () => {
  it("front matter makes the title slide, level 1 a section, level 2 a slide", () => {
    const { slides, codes, scene } = build("---\ntitle: Plan\nsubtitle: Winter\nauthor: Ada Marsh\ndate: 1 May\n---\n\n# Part\n\n## One\n\nText.\n\n## Two\n\n- a\n- b\n");
    assert.deepEqual(layouts(slides), ["title", "section", "content", "content"]);
    assert.deepEqual(titles(slides), ["Plan", "Part", "One", "Two"]);
    assert.equal(textOf(boxes(slides[0]!, "subtitle")[0]), "Winter");
    assert.match(slideText(slides[0]!), /Ada Marsh\n1 May/);
    assert.deepEqual([scene.title, scene.author], ["Plan", "Ada Marsh"]);
    assert.deepEqual(codes, []);
  });

  it("with one heading level in use, that level starts slides", () => {
    assert.deepEqual(layouts(build("# One\n\nText.\n\n# Two\n\nMore.\n").slides), ["content", "content"]);
    assert.deepEqual(titles(build("### One\n\nText.\n\n### Two\n\nMore.\n").slides), ["One", "Two"]);
  });

  it("slide-level moves the boundary, and a bad one is reported", () => {
    const src = (v: string) => `---\ntitle: T\nslide-level: ${v}\n---\n\n# A\n\n## B\n\n### C\n\nText.\n`;
    assert.deepEqual(layouts(build(src("3")).slides), ["title", "section", "section", "content"]);
    assert.deepEqual(build(src("nine")).codes, ["OPT001"]);
  });

  it("a first level 1 heading that stands alone is the deck's title", () => {
    const { slides } = build("# The deck\n\nIn one line.\n\n## One\n\nText.\n\n## Two\n\nText.\n");
    assert.deepEqual(layouts(slides), ["title", "content", "content"]);
    assert.equal(textOf(boxes(slides[0]!, "subtitle")[0]), "In one line.");
  });

  it("--- starts a slide without a title, and never an empty one", () => {
    const { slides } = build("## One\n\nText.\n\n---\n\n- a\n- b\n\n---\n\n## Two\n\nText.\n");
    assert.deepEqual(titles(slides), ["One", "", "Two"]);
  });

  it("deeper headings stay on the slide as run-in headings", () => {
    const { slides } = build("## One\n\n### Inner\n\nText.\n");
    assert.equal(slides.length, 1);
    assert.equal((boxes(slides[0]!, "body")[0] as TextBox).paras[0]!.kind, "heading");
  });

  it("notes blocks become speaker notes, wherever they stand, and are not drawn", () => {
    const { slides } = build("## One\n\n:::: columns\n::: column\nLeft\n\n::: notes\nDeep.\n:::\n:::\n::: column\nRight\n:::\n::::\n\n::: notes\nSay hello.\n:::\n");
    assert.equal(slides[0]!.notes?.length, 2);
    assert.doesNotMatch(slideText(slides[0]!), /hello|Deep/);
  });

  it("an empty document is one blank slide", () => {
    assert.deepEqual(layouts(build("").slides), ["blank"]);
  });
});

describe("slides: layouts", () => {
  const layoutOf = (md: string): string => build(md, { dir }).slides[0]!.layout;
  const picture = `![A block](${svg(400, 300)})`;

  it("are chosen from the content", () => {
    assert.equal(layoutOf("## T\n\n| a | b |\n|---|---|\n| 1 | 2 |\n"), "table");
    assert.equal(layoutOf(`## T\n\n${picture}\n`), "image");
    assert.equal(layoutOf(`## T\n\n${picture}\n\nText beside it.\n`), "image-text");
    assert.equal(layoutOf("## T\n\n```mermaid\nflowchart LR\n A --> B\n```\n"), "chart");
    assert.equal(layoutOf("## T\n\n> Well said.\n>\n> -- Ann\n"), "quote");
    assert.equal(layoutOf("## Only a sentence\n"), "statement");
    assert.equal(layoutOf("## T\n\n:::: columns\n::: column\na\n:::\n::: column\nb\n:::\n::::\n"), "two-column");
    assert.equal(layoutOf("## T\n\n:::: columns\n::: column\n### A\na\n:::\n::: column\n### B\nb\n:::\n::::\n"), "comparison");
  });

  it("can be asked for by class or attribute", () => {
    assert.equal(layoutOf("## T {.statement}\n\nMore about it.\n"), "statement");
    assert.equal(layoutOf("## T {layout=quote}\n\nWell said.\n"), "quote");
    assert.equal(layoutOf("## T {.section}\n\nA new part.\n"), "section");
    const { slides } = build("## T {.two-column}\n\n- one\n- two\n- three\n- four\n");
    assert.equal(slides[0]!.layout, "two-column");
    assert.equal(textOf(boxes(slides[0]!, "left")[0]), "one\ntwo");
    assert.equal(textOf(boxes(slides[0]!, "right")[0]), "three\nfour");
  });

  it("an unknown layout is reported with the one that was meant", () => {
    const { diagnostics, slides } = build("## T {layout=two-colum}\n\n- one\n");
    assert.equal(diagnostics[0]!.code, "OPT001");
    assert.deepEqual([diagnostics[0]!.fix?.old, diagnostics[0]!.fix?.new], ["two-colum", "two-column"]);
    assert.equal(slides[0]!.layout, "content");
  });

  it("column widths are shares of the slide", () => {
    const { slides } = build("## T\n\n:::: columns\n::: {.column width=25%}\na\n:::\n::: {.column width=75%}\nb\n:::\n::::\n");
    const [l, r] = [boxes(slides[0]!, "left")[0]!, boxes(slides[0]!, "right")[0]!];
    assert.ok(Math.abs(r.w / l.w - 3) < 0.01, `${l.w} and ${r.w}`);
    assert.equal(Math.round(r.x + r.w), 960 - 48);
  });

  it("titles stand in the same place on every content slide", () => {
    const { slides } = build(`## Short\n\nText.\n\n## ${"A title that takes two lines on the slide because it goes on ".repeat(2)}\n\nText.\n\n## T\n\n| a |\n|---|\n| 1 |\n`);
    const places = new Set(slides.map((s) => `${boxes(s, "title")[0]!.x},${boxes(s, "title")[0]!.y}`));
    assert.equal(places.size, 1);
  });

  it("4:3 comes from the brand or the document", () => {
    assert.equal(build("## T\n\nx\n", { brand: { size: "4:3" } }).scene.width, 720);
    assert.equal(build("---\naspectratio: \"4:3\"\n---\n\n## T\n\nx\n").scene.width, 720);
    assert.equal(build("## T\n\nx\n").scene.width, 960);
  });
});

describe("slides: content", () => {
  it("lists keep their levels, numbers and boxes to tick", () => {
    const { slides } = build("## T\n\n3. three\n   - inner\n4. four\n\n<!-- -->\n\n- [x] done\n- [ ] open\n");
    const paras = (boxes(slides[0]!, "body")[0] as TextBox).paras;
    assert.deepEqual(paras.map((p) => [p.level, p.bullet?.kind, p.bullet?.value ?? p.bullet?.char]), [[0, "number", 3], [1, "char", "\u2013"], [0, "number", 4], [0, "char", "\u2611"], [0, "char", "\u2610"]]);
    assert.ok(paras[1]!.indent > paras[0]!.indent);
    assert.equal(paras[0]!.hanging, 0);
  });

  it("tables keep spans and set figures to the right", () => {
    const { slides } = build("\\begin{frame}{T}\\begin{tabular}{lll}\\multicolumn{2}{l}{Wide} & x\\\\ \\multirow{2}{*}{Tall} & a & b\\\\ & c & d\\end{tabular}\\end{frame}", { from: "latex" });
    const t = slides.flatMap((s) => s.boxes).find((b): b is TableBox => b.kind === "table")!;
    assert.equal(t.rows[0]!.cells[0]!.colspan, 2);
    assert.equal(t.rows[1]!.cells[0]!.rowspan, 2);
    assert.equal(t.rows[2]!.cells.length, 2);
    const md = build("## T\n\n| Name | Count |\n|---|---|\n| a | 1,200 |\n| b | 35 |\n");
    const n = md.slides[0]!.boxes.find((b): b is TableBox => b.kind === "table")!;
    assert.deepEqual(n.rows[1]!.cells.map((c) => c.paras[0]!.align), ["left", "right"]);
  });

  it("links to a heading go to its slide; links to nothing are dropped", () => {
    const { slides } = build("## One\n\nSee [two](#two), [the web](https://example.org) and [nowhere](#nope).\n\n## Two\n\nText.\n");
    const links = (boxes(slides[0]!, "body")[0] as TextBox).paras[0]!.runs.flatMap((r) => (r.link ? [r.link] : []));
    assert.deepEqual(links, [{ slide: 2 }, { url: "https://example.org" }]);
  });

  it("page references name the slide", () => {
    const { slides } = build("\\begin{frame}{A}See page~\\pageref{s:b}.\\end{frame}\\section{B}\\label{s:b}\\begin{frame}{C}x\\end{frame}", { from: "latex" });
    const at = slides.find((s) => s.title === "B")!.number;
    assert.match(slideText(slides.find((s) => s.title === "A")!), new RegExp(`See page.${at}\\.`));
  });

  it("a chart's picture carries its numbers and gets the chart layout", () => {
    const spec = { kind: "column", categories: ["a", "b"], series: [{ name: "n", values: [1, 2] }] };
    const { ctx } = build("## T\n\n```mermaid\nflowchart LR\n A --> B\n```\n");
    // As the chart blocks will leave it: the SVG with the numbers in an attribute.
    walkInlines(ctx.doc.blocks.flatMap((b) => (b.t === "Figure" ? b.content : [b])).flatMap((b) => ("content" in b ? (b.content as Inline[]) : [])), (i) => {
      if (i.t === "Image") i.attr = { ...i.attr, attrs: { ...i.attr?.attrs, chart: JSON.stringify(spec) } };
    });
    const scene = buildDeck(ctx, { brand: fontless(DEFAULT_BRAND), images: { baseDir: dir, allowPaths: [], allowNet: false, embed: false } });
    const image = scene.slides[0]!.boxes.find((b): b is ImageBox => b.kind === "image")!;
    assert.deepEqual(image.chart, spec);
    assert.equal(scene.slides[0]!.layout, "chart");
  });

  it("charts are drawn for their place, and stand beside a list", () => {
    const chart = "```chart\ntype: column\nx: [A, B]\ndata: [3, 5]\n```\n";
    const { slides, codes } = build(`## Alone\n\n${chart}\n## Listed\n\n${chart}\n- one\n- two\n`);
    const [alone, listed] = slides.map((s) => s.boxes.find((b): b is ImageBox => b.kind === "image")!);
    assert.equal(slides[0]!.layout, "chart");
    assert.equal(slides[1]!.layout, "image-text");
    assert.ok(alone!.w > 800, "fills the slide");
    // Labels are 12 units high in the picture.
    for (const b of [alone!, listed!]) assert.ok((12 * b.w) / b.natural![0] >= 12, `labels of ${((12 * b.w) / b.natural![0]).toFixed(1)} pt`);
    assert.deepEqual(alone!.chart?.series[0]?.values, [3, 5]);
    assert.deepEqual(codes, []);
  });

  it("a list of contents alone on a slide is titled", () => {
    const { slides } = build("---\ntitle: T\n---\n\n[[toc]]\n\n# A\n\n## B\n\nx\n\n# C\n\n## D\n\ny\n");
    assert.equal(slides[1]!.title, "Agenda");
  });

  it("toc makes an agenda of the sections, linked", () => {
    const { slides } = build("---\ntitle: T\ntoc: true\n---\n\n# A\n\n## a\n\nx\n\n# B\n\n## b\n\ny\n");
    const agenda = boxes(slides[1]!, "body")[0] as TextBox;
    assert.equal(slides[1]!.title, "Agenda");
    assert.equal(textOf(agenda), "A\nB");
    assert.deepEqual(agenda.paras.map((p) => p.runs[0]!.link), [{ slide: 3 }, { slide: 5 }]);
  });

  it("footnotes stand at the foot of their own slide", () => {
    const { slides } = build("## One\n\nA claim.[^a]\n\n[^a]: Its source.\n\n## Two\n\nText.\n");
    assert.match(textOf(boxes(slides[0]!, "caption")[0]), /^1 Its source\.$/);
    assert.equal(boxes(slides[1]!, "caption").length, 0);
  });

  it("citations are written out and the references get a slide", () => {
    const { slides } = build("---\nbibliography: r.bib\n---\n\n## One\n\nAs shown [@k].\n", { files: { "r.bib": "@article{k, author={Marsh, Ada}, title={Gates}, year={2020}, journal={Ports}}" } });
    assert.match(slideText(slides[0]!), /As shown \[1\]/);
    assert.equal(slides[1]!.title, "References");
    assert.match(slideText(slides[1]!), /Marsh.*Gates/s);
  });

  it("callouts become panels; formulas keep their source", () => {
    const { slides } = build("## T\n\n> [!WARNING]\n> Hot.\n\n$$a = b$$ {#eq:x}\n\nInline $\\alpha^2$.\n");
    const panel = slides[0]!.boxes.find((b): b is TextBox => b.kind === "text" && !!b.fill)!;
    assert.equal(textOf(panel), "Warning\nHot.");
    const m = slides[0]!.boxes.find((b) => b.kind === "math")!;
    assert.deepEqual([m.kind === "math" && m.tex.trim(), m.kind === "math" && m.number], ["a = b", "1"]);
    const runs = slides[0]!.boxes.flatMap((b) => (b.kind === "text" ? b.paras.flatMap((p) => p.runs) : []));
    assert.deepEqual(runs.filter((r) => r.math).map((r) => [r.math, r.text]), [["\\alpha^2", "\u03b1\u00b2"]]);
  });

  it("raw HTML scripts never reach a slide", () => {
    assert.doesNotMatch(slideText(build("## T\n\nHello <script>alert(1)</script> there\n\n<script>alert(2)</script>\n").slides[0]!), /alert/);
  });
});

describe("slides: content that does not fit", () => {
  const items = (n: number, text = "A point that needs a good part of the line to be made") => Array.from({ length: n }, (_, k) => `- ${text} ${k + 1}`).join("\n");
  /** Nothing may be lost, doubled or out of order. */
  const order = (list: readonly SlideScene[]) => list.flatMap((s) => [...slideText(s).matchAll(/made (\d+)$/gm)].map((m) => Number(m[1])));

  it("is shrunk a little first, and says so", () => {
    const { slides, codes, diagnostics } = build(`## T\n\n${items(14)}\n`);
    assert.equal(slides.length, 1);
    assert.deepEqual(codes.filter((c) => c !== "SLD006"), ["SLD005"]);
    assert.match(diagnostics[0]!.message, /Slide 1 "T": text set at [\d.]+ pt instead of 20 pt/);
    const sizes = (boxes(slides[0]!, "body")[0] as TextBox).paras.map((p) => p.size);
    assert.ok(Math.min(...sizes) >= 14 && Math.max(...sizes) < 20);
  });

  it("goes on over more slides with nothing lost and no text under the minimum", () => {
    const { slides, codes, diagnostics } = build(`## T\n\n${items(40)}\n`);
    assert.ok(slides.length > 2 && slides.length < 7, `${slides.length} slides`);
    assert.deepEqual(order(slides), Array.from({ length: 40 }, (_, k) => k + 1));
    assert.deepEqual(slides.map((s) => s.continued), [undefined, ...slides.slice(1).map((_, k) => k + 2)]);
    assert.equal(slides[1]!.title, "T (continued)");
    assert.equal(codes.filter((c) => c === "SLD004").length, 1);
    assert.match(diagnostics.find((d) => d.code === "SLD004")!.message, /it continues on \d more slides \(2 to \d\)/);
    assert.ok(!codes.includes("SLD001") && !codes.includes("SLD002") && !codes.includes("SLD003"));
  });

  it("puts a long list of short items in two columns", () => {
    const { slides } = build(`## T\n\n${Array.from({ length: 20 }, (_, k) => `- item ${k + 1}`).join("\n")}\n`);
    assert.deepEqual(layouts(slides), ["two-column"]);
    assert.match(textOf(boxes(slides[0]!, "right")[0]), /^item 11\n/);
  });

  it("never parts a list item from its first child, nor a heading from its text", () => {
    const md = Array.from({ length: 24 }, (_, k) => `- Parent ${k}\n  - Child ${k}\n  - Second ${k}`).join("\n");
    for (const s of build(`## T\n\n${md}\n`).slides) assert.doesNotMatch(slideText(s), /Parent \d+$/);
    const headed = Array.from({ length: 14 }, (_, k) => `### Head ${k}\n\nA line of text under it, number ${k}.`).join("\n\n");
    for (const s of build(`## T\n\n${headed}\n`).slides) assert.doesNotMatch(slideText(s), /Head \d+$/);
  });

  it("repeats a table's header, and keeps rows of a spanning cell together", () => {
    const rows = Array.from({ length: 60 }, (_, k) => `| made ${k + 1} | x |`).join("\n");
    const { slides, codes } = build(`## T\n\n| Name | Note |\n|---|---|\n${rows}\n`);
    assert.ok(slides.length > 3);
    for (const s of slides) {
      const t = s.boxes.find((b): b is TableBox => b.kind === "table")!;
      assert.equal(t.rows[0]!.header, true);
      assert.ok(t.rows.length > 3);
    }
    assert.equal(slides.flatMap((s) => [...slideText(s).matchAll(/made \d+/g)]).length, 60);
    assert.ok(!codes.includes("SLD001"));

    const groups = Array.from({ length: 16 }, (_, k) => `\\multirow{3}{*}{G${k}} & a\\\\ & b\\\\ & c\\\\`).join("");
    const spanned = build(`\\begin{frame}{T}\\begin{tabular}{ll}${groups}\\end{tabular}\\end{frame}`, { from: "latex" }).slides;
    assert.ok(spanned.length > 1);
    for (const s of spanned) {
      const t = s.boxes.find((b): b is TableBox => b.kind === "table")!;
      assert.equal(t.rows.length % 3, 0, "a group was cut");
    }
  });

  it("cuts code at blank lines", () => {
    const fn = (k: number) => `function f${k}() {\n  const a = ${k};\n  return a;\n}`;
    const { slides } = build(`## T\n\n\`\`\`js\n${Array.from({ length: 20 }, (_, k) => fn(k)).join("\n\n")}\n\`\`\`\n`);
    assert.ok(slides.length > 3);
    for (const s of slides) {
      const text = textOf(s.boxes.find((b) => b.kind === "text" && b.font === "mono"));
      assert.match(text, /^function f\d+\(\) \{/);
      assert.match(text, /\}$/);
    }
  });

  it("cuts a very long paragraph between lines, keeping every word", () => {
    const words = Array.from({ length: 900 }, (_, k) => `w${k}`);
    const { slides } = build(`## T\n\n${words.join(" ")}\n`);
    assert.ok(slides.length > 1);
    assert.deepEqual(slides.flatMap((s) => slideText(s).match(/\bw\d+/g) ?? []), words);
  });

  it("opens columns and panels too tall for one slide", () => {
    const { slides, codes } = build(`## T\n\n:::: columns\n::: column\n${items(20)}\n:::\n::: column\nShort.\n:::\n::::\n\n::: note\n${items(20)}\n:::\n`);
    assert.equal(order(slides).length, 40);
    assert.ok(!codes.includes("SLD001"));
  });

  it("keeps columns side by side while two have something left, then goes on across the slide", () => {
    const { slides, codes } = build(`## T\n\n:::: columns\n::: column\n### Short\n\nleft side\n:::\n::: column\n### Long\n\n${items(40)}\n:::\n::::\n`);
    assert.ok(slides.length > 1);
    assert.equal(slides[0]!.layout, "comparison");
    assert.ok(boxes(slides[0]!, "left").length && boxes(slides[0]!, "right").length);
    assert.equal(slides[1]!.layout, "content");
    assert.match(slideText(slides[1]!), /Long/);
    assert.deepEqual(codes.filter((c) => c === "SLD001" || c === "SLD002"), []);
  });

  it("gives a table the whole width when half a slide is too narrow for its words", () => {
    const wide = "| antidisestablishment | counterrevolutionary | internationalization |\n|---|---|---|\n| a | b | c |";
    const { slides, codes } = build(`## T\n\n:::: columns\n::: column\nSome text\n:::\n::: column\n${wide}\n:::\n::::\n`, { brand: { size: "4:3" } });
    assert.deepEqual(codes.filter((c) => c === "SLD001"), []);
    assert.ok(slides[0]!.boxes.find((b) => b.kind === "table")!.w > 600);
  });

  it("keeps a picture beside the start of a text that is too long", () => {
    for (const size of ["16:9", "4:3"] as const) {
      const { slides, codes } = build(`## T\n\n![A](${svg(400, 300)})\n\n${items(30)}\n`, { dir, brand: { size } });
      assert.ok(slides.length > 1, size);
      const [image] = boxes(slides[0]!, "media");
      const text = slides[0]!.boxes.find((b) => b.role === "right" || b.role === "left")!;
      assert.ok(image && (image.x + image.w <= text.x || text.x + text.w <= image.x), `${size}: beside`);
      assert.equal(boxes(slides[1]!, "media").length, 0);
      assert.deepEqual(codes.filter((c) => c === "SLD001" || c === "SLD002"), [], size);
    }
  });

  it("shrinks pictures to the room there is", () => {
    const { slides, codes } = build(`## T\n\nA line.\n\n![x](${svg(900, 300)})\n\nAnother line.\n\n![y](${svg(900, 300)})\n`, { dir });
    assert.equal(slides.length, 1);
    assert.deepEqual(codes, []);
    for (const b of boxes(slides[0]!, "media")) assert.ok(Math.abs((b as ImageBox).w / b.h - 3) < 0.01, "the picture was squeezed");
  });

  it("leaves what cannot be cut, and reports it", () => {
    const cell = "word ".repeat(700).trim();
    const { slides, diagnostics } = build(`## T\n\n| a | b |\n|---|---|\n| x | ${cell} |\n`);
    assert.equal(slides.length, 1);
    const d = diagnostics.find((x) => x.code === "SLD001")!;
    assert.match(d.message, /table.*too tall.*row 2, column 2|table.*off the bottom/);
  });

  it("breaks a word longer than the line rather than run off the slide", () => {
    const { slides, codes } = build(`## T\n\n${"x".repeat(300)}\n`);
    assert.equal(slideText(slides[0]!).replace(/\s/g, "").length, 301);
    assert.deepEqual(codes, ["SLD001"]);
  });
});

describe("slides: hostile input stays bounded", () => {
  const timed = (md: string, ms: number) => {
    const t = performance.now();
    const r = build(md);
    const took = performance.now() - t;
    assert.ok(took < ms, `${Math.round(took)} ms`);
    return r;
  };

  it("in the number of slides", () => {
    const { slides, diagnostics } = timed(Array.from({ length: 3000 }, (_, k) => `## S${k}\n\nx\n`).join("\n"), 20_000);
    assert.equal(slides.length, 1000);
    assert.equal(diagnostics.filter((d) => d.code === "SLD004" && d.severity === "error").length, 1);
  });

  it("in one endless paragraph, one endless word and one endless list", () => {
    timed(`## T\n\n${"lorem ipsum ".repeat(20_000)}\n`, 20_000);
    timed(`## T\n\n${"x".repeat(100_000)}\n`, 20_000);
    timed(`## T\n\n${"- a\n".repeat(20_000)}`, 20_000);
  });

  it("in one endless table cell and one endless table", () => {
    const t = performance.now();
    const cell = build(`## T\n\n| a | b |\n|---|---|\n| ${"text ".repeat(20000)} | d |\n`);
    assert.ok(cell.codes.includes("SLD001"));
    assert.ok(build(`## T\n\n| a | b |\n|---|---|\n${"| c | d |\n".repeat(20000)}`).slides.length <= 1000);
    assert.ok(performance.now() - t < 30000);
  });

  it("in nesting", () => {
    timed(`## T\n\n${Array.from({ length: 60 }, (_, k) => `${"  ".repeat(k)}- level ${k}`).join("\n")}\n`, 10_000);
    timed(`## T\n\n${"> ".repeat(80)}deep\n`, 10_000);
  });
});

describe("slides: beamer", () => {
  const doc = (body: string, cls = "\\documentclass{beamer}\\title{Paths}\\author{Ilse}") => `${cls}\\begin{document}${body}\\end{document}`;

  it("frames are slides, sections are section slides, subsections only divide", () => {
    const { slides, scene } = build(doc("\\frame{\\titlepage}\\section{One}\\subsection{Sub}\\begin{frame}{First}{Under it}\\begin{itemize}\\item<1-> a \\pause\\item<2-> b\\end{itemize}\\note{Slowly.}\\end{frame}\\begin{frame}\\frametitle{Second}x\\end{frame}\\begin{frame}no title\\end{frame}"), { from: "latex" });
    assert.deepEqual(layouts(slides), ["title", "section", "content", "content", "statement"]);
    assert.deepEqual(titles(slides), ["Paths", "One", "First", "Second", ""]);
    assert.equal(textOf(boxes(slides[2]!, "subtitle")[0]), "Under it");
    assert.equal(textOf(boxes(slides[2]!, "body")[0]), "a\nb");
    assert.equal(slides[2]!.notes?.length, 1);
    assert.equal(scene.width, 960);
  });

  it("columns, blocks and the aspect ratio", () => {
    const { slides, scene } = build(doc("\\begin{frame}{T}\\begin{columns}\\begin{column}{0.3\\textwidth}l\\end{column}\\begin{column}{0.7\\textwidth}r\\end{column}\\end{columns}\\end{frame}\\begin{frame}{B}\\begin{alertblock}{Careful}Hot.\\end{alertblock}\\end{frame}", "\\documentclass[aspectratio=43]{beamer}"), { from: "latex" });
    assert.equal(scene.width, 720);
    assert.equal(slides[0]!.layout, "two-column");
    assert.ok(Math.abs(boxes(slides[0]!, "right")[0]!.w / boxes(slides[0]!, "left")[0]!.w - 7 / 3) < 0.05);
    assert.match(textOf(slides[1]!.boxes.find((b) => b.kind === "text" && !!b.fill)), /^Careful\nHot\.$/);
  });

  it("\\column commands start columns too", () => {
    const { slides } = build(doc("\\begin{frame}{T}\\begin{columns}\\column{0.5\\textwidth} left \\column{0.5\\textwidth} right\\end{columns}\\end{frame}"), { from: "latex" });
    assert.deepEqual([textOf(boxes(slides[1]!, "left")[0]), textOf(boxes(slides[1]!, "right")[0])], ["left", "right"]);
  });

  it("the class makes the PDF a deck, and slides: false gives the running document", async () => {
    const source = doc("\\begin{frame}{A}x\\end{frame}\\begin{frame}{B}y\\end{frame}");
    const deck = await convert({ source, from: "latex", to: "pdf" });
    assert.equal(deck.stats.pages, 3);
    assert.ok(deck.diagnostics.some((d) => d.code === "LTX007" && /become slides in PDF/.test(d.message)));
    assert.equal((await convert({ source, from: "latex", to: "pdf", slides: false })).stats.pages, 1);
    // A paper that borrows a frame stays a paper.
    assert.equal((await convert({ source: "\\documentclass{article}\\begin{document}\\begin{frame}{A}x\\end{frame}\\begin{frame}{B}y\\end{frame}\\end{document}", from: "latex", to: "pdf" })).stats.pages, 1);
  });
});

describe("slides: PDF and previews", () => {
  const source = "---\ntitle: Plan\nslides: true\n---\n\n# Part\n\n## One\n\nSee [two](#two) on [the web](https://example.org).\n\n## Two\n\n```js\nlet a = 1\n```\n";

  it("one page per slide, with bookmarks, links and document info", async () => {
    const r = await convert({ source, to: "pdf" });
    assert.ok(r.ok, JSON.stringify(r.diagnostics));
    assert.equal(r.stats.pages, 4);
    const raw = pdfText(r.data as Uint8Array);
    assert.match(raw, /\/MediaBox\s*\[0 0 960 540\]/);
    assert.match(raw, /\/Outlines/);
    assert.match(raw, /\/Title\s*\(Plan\)/);
    assert.match(raw, /https:\/\/example\.org/);
    assert.deepEqual(r.placement?.map((p) => p.page), [2, 3, 4]);
  });

  it("previews draw the same slides at the size asked for", () => {
    const r = preview({ source, dpi: 36, pages: [2, 9] });
    assert.equal(r.pageCount, 4);
    assert.deepEqual(r.pages.map((p) => [p.page, p.width, p.height]), [[2, 480, 270]]);
    assert.ok(r.diagnostics.some((d) => /no page 9: the deck has 4 slides/.test(d.message)));
  });

  it("the same deck gives the same bytes", async () => {
    const epoch = process.env.SOURCE_DATE_EPOCH;
    process.env.SOURCE_DATE_EPOCH = "1700000000";
    try {
      assert.deepEqual((await convert({ source, to: "pdf" })).data, (await convert({ source, to: "pdf" })).data);
    } finally {
      if (epoch === undefined) delete process.env.SOURCE_DATE_EPOCH;
      else process.env.SOURCE_DATE_EPOCH = epoch;
    }
  });
});

describe("slides: the rest of the program", () => {
  it("check lays the slides out, so what overflows is found there too", () => {
    const wide = `---\nslides: true\n---\n\n## A\n\n${"W".repeat(600)}\n`;
    assert.ok(check({ source: wide }).diagnostics.some((d) => d.code === "SLD001"));
    assert.deepEqual(check({ source: wide.replace("slides: true", "slides: false") }).diagnostics.filter((d) => d.code.startsWith("SLD")), []);
  });

  it("check reports each problem once", () => {
    const r = check({ source: "---\nslides: true\n---\n\n## A\n\n$\\frac{1$ and ![x](missing.png) and @fig-none\n" });
    const seen = r.diagnostics.map((d) => `${d.code} ${d.line}:${d.col}`);
    assert.deepEqual(seen, [...new Set(seen)]);
    assert.ok(seen.length >= 2, seen.join());
  });

  it("speaker notes stay out of running pages, except where notes is only a name", async () => {
    const body = "\n\n## A\n\nShown.\n\n::: {.columns}\n::: {.column}\n::: notes\nWhispered inside.\n:::\n:::\n:::\n\n::: notes\nWhispered.\n:::\n";
    const html = async (source: string) => String((await convert({ source, to: "html" })).data);
    const deck = await html(`---\nslides: true\n---${body}`);
    assert.match(deck, /Shown/);
    assert.doesNotMatch(deck, /Whispered/);
    assert.match(await html(`Text${body}`), /Whispered\./);
  });

  it("knows its own front matter keys and catches a typo in them", () => {
    const codes = (y: string) => check({ source: `---\n${y}\n---\n\n## A\n\nText\n` }).diagnostics.map((d) => `${d.message} ${d.hint ?? ""}`);
    assert.deepEqual(codes("slides: true\nslide-level: 2\naspectratio: 43"), []);
    assert.match(codes("slides: true\nslide-levl: 2").join(), /slide-level/);
  });
});
