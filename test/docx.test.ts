/**
 * Word output: what each part of a document becomes, checked against the package rules and against
 * the numbers Word would count itself. test/docx-corpus.test.ts runs the same checks over whole
 * documents.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { inflateSync } from "node:zlib";
import { CHART_ATTR, type ChartSpec } from "../src/chart.js";
import { type ConvertOptions, convert } from "../src/index.js";
import { ZipReader } from "../src/ooxml/unzip.js";
import { ZipWriter } from "../src/ooxml/zip.js";
import { svgToPng } from "../src/ooxml/picture.js";
import { externalUrl } from "../src/ooxml/docx/inline.js";
import { bookmarkName, labelOfBookmark } from "../src/ooxml/docx/styles.js";
import { checkChart } from "./pptx-validate.js";
import { parse as readXml } from "./pptx-read.js";
import { type Checked, type Xml, checkDocx, checkFieldResults, child, childrenOf, textOfXml, walk } from "./docx-validator.js";

const made: string[] = [];
after(() => made.forEach((d) => rmSync(d, { recursive: true, force: true })));

function folder(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "tw-docx-"));
  made.push(dir);
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  return dir;
}

interface Word extends Checked {
  data: Uint8Array;
  doc: Xml;
  codes: string[];
  text: string;
  /** Paragraphs as "Style: text", tabs as |. */
  lines: string[];
  part(name: string): string;
}

async function word(source: string, opts: Partial<ConvertOptions> = {}): Promise<Word> {
  const r = await convert({ source, to: "docx", ...(source.startsWith("\\documentclass") ? { from: "latex" } : {}), ...opts });
  assert.ok(r.data instanceof Uint8Array, JSON.stringify(r.diagnostics));
  const c = checkDocx(r.data);
  assert.deepEqual(c.problems, []);
  assert.deepEqual(checkFieldResults(c).problems, []);
  const doc = c.xml.get("word/document.xml")!;
  const shown = (n: Xml): string => (n.name === "w:t" || n.name === "m:t" ? textOfXml(n) : n.name === "w:tab" ? "|" : n.name === "w:br" ? "/" : /^w:(pPr|rPr|instrText)$/.test(n.name) ? "" : childrenOf(n).map(shown).join("")).replace(/\u00a0/g, " ");
  const lines = [...walk(doc)].filter((n) => n.name === "w:p").map((p) => `${child(child(p, "w:pPr"), "w:pStyle")?.attrs["w:val"] ?? "Normal"}: ${shown(p)}`).filter((l) => !l.startsWith("TableSpacer"));
  return { ...c, data: r.data, doc, codes: r.diagnostics.map((d) => d.code), text: lines.join("\n"), lines, part: (name) => c.files.get(name.toLowerCase())?.toString("utf8") ?? "" };
}

const fields = (w: Word): string[] => [...walk(w.doc)].filter((n) => n.name === "w:instrText").map((n) => textOfXml(n).trim());
const latex = (body: string, pre = "") => `\\documentclass{article}\n${pre}\n\\begin{document}\n${body}\n\\end{document}\n`;

describe("Word output", () => {
  it("writes the title block, abstract and properties", async () => {
    const w = await word("---\ntitle: Tides & Waves\nsubtitle: A study\nauthor: [Ada Lee, Bo Chen]\ndate: 2026-03-04\nkeywords: [sea, moon]\nlang: de\nabstract: Short.\n---\n\nText.\n");
    assert.deepEqual(w.lines.slice(0, 7), ["Title: Tides & Waves", "Subtitle: A study", "Author: Ada Lee, Bo Chen", "Date: 2026-03-04", "AbstractTitle: Abstract", "Abstract: Short.", "Keywords: Keywords: sea, moon"]);
    const core = w.part("docProps/core.xml");
    assert.match(core, /<dc:title>Tides &amp; Waves<\/dc:title>/);
    assert.match(core, /<dc:creator>Ada Lee; Bo Chen<\/dc:creator>/);
    assert.match(core, /<dcterms:created xsi:type="dcterms:W3CDTF">2026-03-04T00:00:00Z</);
    assert.match(w.part("word/styles.xml"), /<w:lang w:val="de-DE"\/>/);
  });

  it("gives the same bytes for the same document, and takes its date from SOURCE_DATE_EPOCH", async () => {
    const source = "# A\n\n$x^2$ and `code`.\n\n```mermaid\ngraph TD; A --> B\n```\n";
    assert.deepEqual((await word(source)).data, (await word(source)).data);
    const old = process.env.SOURCE_DATE_EPOCH;
    process.env.SOURCE_DATE_EPOCH = "86400";
    try {
      assert.match((await word(source)).part("docProps/core.xml"), /1970-01-02T00:00:00Z/);
    } finally {
      if (old === undefined) delete process.env.SOURCE_DATE_EPOCH;
      else process.env.SOURCE_DATE_EPOCH = old;
    }
  });

  it("never asks Word to update fields on opening", async () => {
    const w = await word("---\ntoc: true\nnumber-sections: true\n---\n\n# A\n\n# B\n");
    for (const [name, data] of w.files) if (name.endsWith(".xml")) assert.doesNotMatch(data.toString("utf8"), /updateFields|w:dirty/, name);
  });

  it("numbers headings with Word's own list, and refers to them by field", async () => {
    const w = await word("---\nnumber-sections: true\n---\n\n# One {#sec:one}\n\n## Sub {#sec:sub}\n\n# Loose {.unnumbered}\n\n# Two\n\nSee @sec:sub and [there](#sec:one).\n");
    assert.deepEqual(checkFieldResults(w).headings, [{ number: "1", text: "One" }, { number: "1.1", text: "Sub" }, { number: "", text: "Loose" }, { number: "2", text: "Two" }]);
    assert.deepEqual(fields(w), ["REF sec_3asub \\n \\h \\* MERGEFORMAT"]);
    assert.match(w.text, /See Section 1\.1 and there\./);
    assert.ok([...walk(w.doc)].some((n) => n.name === "w:hyperlink" && n.attrs["w:anchor"] === "sec_3aone"));
  });

  it("letters appendices, and turns to plain numbers when Word would count differently", async () => {
    const w = await word(latex("\\section{One}\\label{a}\\appendix\\section{Extra}\\label{b}\\subsection{More}\\label{c} \\ref{a} \\ref{b} \\ref{c}"));
    assert.deepEqual(checkFieldResults(w).headings.map((h) => h.number), ["1", "A", "A.1"]);
    // A subsection before any section is 0.1 here and would be 1.1 in Word.
    const skip = await word(latex("\\subsection{Early}\\label{e}\\section{One} Section \\ref{e}."));
    assert.deepEqual(checkFieldResults(skip).headings, [{ number: "", text: "0.1 Early" }, { number: "", text: "1 One" }]);
    assert.match(skip.text, /Section 0\.1\./);
  });

  it("writes a contents field with its entries", async () => {
    const w = await word("---\ntoc: true\ntoc-depth: 2\nnumber-sections: true\n---\n\n# One\n\n## Sub\n\n### Deep\n\n# Two $x$\n");
    assert.deepEqual(w.lines.slice(0, 4), ["TOCHeading: Contents", "TOC1: 1|One", "TOC2: 1.1|Sub", "TOC1: 2|Two x"]);
    assert.ok(fields(w).includes('TOC \\o "1-2" \\h \\z'));
    assert.match(w.part("word/document.xml"), /<w:docPartGallery w:val="Table of Contents"\/>/);
    assert.ok(w.codes.includes("OFF002"), "says how page numbers appear");
  });

  it("numbers captions by SEQ, within sections too, and refers to them", async () => {
    const body = "\\section{A}\\begin{table}\\caption{T}\\label{tab:t}\\begin{tabular}{l}x\\end{tabular}\\end{table}\\begin{equation}\\label{eq:e}a=b\\end{equation}\\section{B}\\begin{equation}\\label{eq:f}c=d\\end{equation} Table \\ref{tab:t}, \\eqref{eq:f}, \\autoref{eq:e}.";
    const w = await word(latex(body, "\\usepackage{amsmath}\\numberwithin{equation}{section}"));
    const f = fields(w);
    assert.ok(f.includes("SEQ Equation \\* ARABIC \\s 1") && f.includes("STYLEREF 1 \\s"), f.join("; "));
    assert.match(w.text, /Table 1\.1, \(2\.1\), Equation \(1\.1\)\./);
    assert.match(w.text, /Caption: Table 1\.1: T/);
  });

  it("numbers rows of a display one by one, in columns that line up", async () => {
    const w = await word(latex("\\begin{align}a&=b\\label{x}\\\\c&=d\\nonumber\\\\e&=f\\label{y}\\end{align} \\eqref{x} \\eqref{y}", "\\usepackage{amsmath}"));
    const rows = childrenOf([...walk(w.doc)].find((n) => n.name === "w:tbl"), "w:tr");
    assert.deepEqual(rows.map((r) => childrenOf(r, "w:tc").length), [4, 4, 4]);
    assert.match(w.text, /\(1\) \(2\)$/m);
  });

  it("keeps lists native: nesting, starts, delimiters and tasks", async () => {
    const w = await word("3. three\n4. four\n   - in\n     - deeper\n\n<!-- -->\n\n- [x] done\n- [ ] open\n");
    const nums = [...walk(w.doc)].filter((n) => n.name === "w:numPr").map((n) => childrenOf(n).map((k) => k.attrs["w:val"]).join(":"));
    assert.equal(new Set(nums.slice(0, 2)).size, 1);
    assert.deepEqual(nums.slice(2, 4).map((n) => n[0]), ["1", "2"]);
    const numbering = w.part("word/numbering.xml");
    assert.match(numbering, /<w:startOverride w:val="3"\/>/);
    assert.equal([...walk(w.doc)].filter((n) => n.name === "w14:checkbox").length, 2);
    assert.match(w.text, /ListParagraph: \u2611\|done/);
    const tex = await word(latex("\\begin{enumerate}[label=(\\alph*)]\\item x\\item y\\end{enumerate}", "\\usepackage{enumitem}"));
    assert.deepEqual(checkFieldResults(tex).labels, ["(a)", "(b)"]);
  });

  it("writes real footnotes, with their links in their own part", async () => {
    const w = await word("Text[^1] and more.^[See [site](https://example.com/a?b=c&d).]\n\n[^1]: First.\n\n    Second paragraph.\n");
    const notes = childrenOf(w.xml.get("word/footnotes.xml"));
    assert.equal(notes.length, 4);
    assert.match(textOfXml(notes[2]!), /First\.Second paragraph\./);
    assert.match(w.part("word/_rels/footnotes.xml.rels"), /https:\/\/example\.com\/a\?b=c&amp;d/);
  });

  it("writes tables with repeated heads, spans and rules", async () => {
    const w = await word(latex("\\begin{tabular}{lr}\\hline a & b\\\\\\hline \\multicolumn{2}{c}{wide}\\\\ \\multirow{2}{*}{tall} & 1\\\\ & 2\\\\\\hline\\end{tabular}", "\\usepackage{multirow}"));
    const xml = w.part("word/document.xml");
    assert.match(xml, /<w:gridSpan w:val="2"\/>/);
    assert.match(xml, /<w:vMerge w:val="restart"\/>.*<w:vMerge\/>/);
    const md = await word("| A | B |\n|:--|--:|\n| 1 | `x` |\n\n: Numbers {#tbl:n}\n\n@tbl:n\n");
    assert.match(md.part("word/document.xml"), /<w:tblHeader\/>/);
    assert.match(md.part("word/document.xml"), /<w:tblCaption w:val="Numbers"\/>/);
    assert.match(md.text, /Caption: Table 1: Numbers\nTableText: A\nTableText: B\nTableText: 1\nTableText: x\n\w+: Table 1/);
  });

  it("writes a table wider than Word allows as text", async () => {
    const cells = Array.from({ length: 70 }, (_, k) => `c${k}`);
    const w = await word(`| ${cells.join(" | ")} |\n|${"--|".repeat(70)}\n| ${cells.join(" | ")} |\n`);
    assert.ok(w.codes.includes("OFF002"));
    assert.match(w.text, /c0\|c1\|.*\|c69/);
  });

  it("maps theorems, proofs, callouts, quotes and code to styles that name them", async () => {
    const w = await word(latex("\\begin{lemma}[Zorn]\\label{l} Every \\emph{chain}.\\end{lemma}\\begin{proof}Clear.\\end{proof} By Lemma~\\ref{l}.", "\\usepackage{amsthm}\\newtheorem{lemma}{Lemma}"));
    assert.match(w.text, /TheoremLemma: Lemma 1 \(Zorn\)\. Every chain\.\nTheoremProof: Proof\. Clear\.\|\u25a1/);
    const xml = w.part("word/document.xml");
    assert.match(xml, /<w:tag w:val="theorem:lemma"\/>/);
    assert.match(xml, /<w:i w:val="0"\/><w:iCs w:val="0"\/><\/w:rPr><w:t>chain/, "emphasis in italic text is upright");
    const md = await word("::: warning\nCareful.\n:::\n\n> Quoted.\n\n```python\nif x:\n    return 1  # one\n```\n");
    assert.match(md.part("word/document.xml"), /<w:tblStyle w:val="CalloutWarning"\/>/);
    assert.match(md.text, /CalloutTitle: Warning\nNormal: Careful\.\nQuote: Quoted\.\nSourceCodePython: if x:\/ {4}return 1 {2}# one/);
    assert.match(md.part("word/document.xml"), /<w:rStyle w:val="CodeKeyword"\/><\/w:rPr><w:t>if</);
    assert.match(md.part("word/styles.xml"), /<w:name w:val="Source Code \(python\)"\/>/);
  });

  it("names its styles as a reader of the file expects them", async () => {
    // The Word reader finds the document's structure by these ids: see the table in src/ooxml/docx/styles.ts.
    const w = await word("Text.\n");
    const ids = childrenOf(w.xml.get("word/styles.xml"), "w:style").map((s) => s.attrs["w:styleId"]!);
    const levels = (name: string) => [1, 2, 3, 4, 5, 6].map((k) => name.replace("#", String(k)));
    const wanted = [
      ...levels("Heading#"), ...levels("Heading#Unlisted"), ...levels("TOC#"),
      ..."Normal FirstParagraph Title Subtitle Author Affiliation Date AbstractTitle Abstract Keywords TOCHeading ListParagraph ListContinue DefinitionTerm Definition Quote SourceCode RawLatex Algorithm Equation Figure Caption Subcaption TableText TableSpacer CalloutTitle Theorem HorizontalRule Bibliography FootnoteText Header Footer".split(" "),
      ..."Hyperlink InlineCode FootnoteReference CaptionLabel SectionNumber TheoremHead PlaceholderText".split(" "),
      ..."DocumentTable DocumentTablePlain LayoutGrid".split(" "),
    ];
    assert.deepEqual(wanted.filter((id) => !ids.includes(id)), []);
  });

  it("keeps citation keys in the file", async () => {
    const w = await word("---\nbibliography: r.bib\n---\n\nAs shown [@doe2020, p. 4], and @doe2020.\n", { files: { "r.bib": "@article{doe2020, author={Doe, Jane}, title={On Things}, journal={J}, year={2020}}" } });
    const cite = fields(w).filter((f) => f.startsWith("ADDIN TEXWRIGHT CITE"));
    assert.equal(cite.length, 2);
    assert.deepEqual(JSON.parse(cite[0]!.replace("ADDIN TEXWRIGHT CITE ", "")), { mode: "paren", items: [{ key: "doe2020", locator: "p. 4" }] });
    assert.match(w.text, /Heading1Unlisted: References\nBibliography: \[1\]\|.*On Things/);
    assert.ok([...walk(w.doc)].some((n) => n.name === "w:bookmarkStart" && n.attrs["w:name"] === "_kdoe2020"));
  });

  it("puts pictures in: SVG with a PNG beside it, alt text, one copy of each", async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="96" height="48"><rect width="96" height="48" fill="red"/></svg>';
    const baseDir = folder({ "red.svg": svg, "bad.svg": svg.replace("<rect", '<script>alert(1)</script><rect onclick="a()"') });
    const w = await word("![A red box](red.svg)\n\n![Again](red.svg){width=50%}\n\n![Same](red.svg)\n", { baseDir });
    const xml = w.part("word/document.xml");
    assert.match(xml, /<asvg:svgBlip [^>]*r:embed="rId\d+"/);
    assert.match(xml, /descr="A red box"/);
    assert.match(xml, /<wp:extent cx="914400" cy="457200"\/>/);
    assert.deepEqual([...w.files.keys()].filter((f) => f.includes("media")).map((f) => f.split(".").pop()), ["png", "svg", "png"]);
    const hostile = await word("![x](bad.svg)\n", { baseDir });
    assert.deepEqual([...hostile.files.keys()].filter((f) => f.includes("media")), ["word/media/image1.png"], "an SVG with a script goes in as PNG only");
  });

  it("makes a chart with its numbers of what carries them, in the brand's colours", async () => {
    const baseDir = folder({ "c.svg": '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="200"><rect width="9" height="9"/></svg>' });
    const specs: ChartSpec[] = [
      { kind: "column", title: "Sales", categories: ["Jan", "Feb"], series: [{ name: "Units", values: [5, 12] }, { name: "Trend", values: [6, 11], as: "line" }], yLabel: "Units" },
      { kind: "pie", categories: ["A", "B"], series: [{ name: "Share", values: [3, 1] }] },
    ];
    const json = JSON.parse((await convert({ source: `![One](c.svg){.tw-diagram}\n\n![Two](c.svg){.tw-diagram}\n`, to: "json", baseDir })).data as string);
    let k = 0;
    const carry = (n: unknown): void => {
      if (!n || typeof n !== "object") return;
      const image = n as { t?: string; attr?: { attrs?: Record<string, string> } };
      if (image.t === "Image") image.attr!.attrs = { ...image.attr!.attrs, [CHART_ATTR]: JSON.stringify(specs[k++]) };
      Object.values(n).forEach(carry);
    };
    carry(json);
    const w = await word(JSON.stringify(json), { from: "json", baseDir, brand: "slate" });
    assert.equal([...walk(w.doc)].filter((n) => n.name === "c:chart").length, 2);
    assert.ok(![...w.files.keys()].some((f) => f.startsWith("word/media/")), "no picture beside the charts");
    for (const n of [1, 2]) {
      const chart = readXml(w.part(`word/charts/chart${n}.xml`));
      assert.deepEqual(checkChart(chart, w.files.get(`word/embeddings/microsoft_excel_worksheet${n}.xlsx`)!), []);
    }
    assert.match(w.part("word/charts/chart1.xml"), /<a:schemeClr val="accent1"\/>/);
  });

  it("says when a picture cannot be shown, and keeps its name", async () => {
    const w = await word("![Old photo](data:image/webp;base64,UklGRg==)\n\n![Gone](missing.png)\n");
    assert.ok(w.codes.includes("OFF002") && w.codes.includes("IMG001"));
    assert.match(w.text, /\[image: Old photo\]\n[^]*\[image: missing\.png \(Gone\)\]/);
  });

  it("reads raw HTML into Word's own content, without what is unsafe", async () => {
    const w = await word("Press <kbd>Ctrl</kbd> <b>now</b><script>evil()</script>.\n\n<table><tr><th>H</th></tr><tr><td>c</td></tr></table>\n\n<details><summary>More</summary>\n\nHidden *text*.\n\n</details>\n");
    assert.doesNotMatch(w.text, /evil|</);
    assert.match(w.text, /Press Ctrl now\.\nTableText: H\nTableText: c\nNormal: More\nNormal: Hidden text\./);
    assert.ok(w.codes.includes("HTML001") && w.codes.includes("OFF002"));
  });

  it("takes page, header, footer, logo and colours from the layout and the brand", async () => {
    const w = await word("---\nbrand: larkfield\npapersize: a4\nlandscape: true\nheader: Draft\n---\n\n# A\n", { baseDir: "examples/brand" });
    const xml = w.part("word/document.xml");
    assert.match(xml, /<w:pgSz w:w="16838" w:h="11906" w:orient="landscape"\/>/);
    assert.match(w.part("word/header1.xml"), /Draft.*svgBlip/);
    assert.match(w.part("word/footer1.xml"), /Larkfield Instruments, internal.* PAGE /);
    assert.match(w.part("word/theme/theme1.xml"), /<a:accent1><a:srgbClr val="123B63"\/>/);
  });

  it("survives hostile text", async () => {
    const w = await word("a\u0001b\ufffe ]]> &amp; <!-- --> \ud800 \u0001" + "0\u0001 [x](javascript:alert(1)) [y](\\\\\\\\host\\\\share) [z](http://a b/%zz\"<>) \n\n# \u202e weird\n");
    assert.doesNotMatch(w.part("word/_rels/document.xml.rels"), /javascript|host/);
  });
});

describe("Word addresses and bookmark names", () => {
  it("gives only addresses Word can open", () => {
    assert.equal(externalUrl("http://a.org/x y?q=[1]&r=%zz"), "http://a.org/x%20y?q=%5B1%5D&r=%25zz");
    assert.equal(externalUrl("//cdn.org/a"), "https://cdn.org/a");
    assert.equal(externalUrl("docs/plan b.docx"), "docs/plan%20b.docx");
    for (const bad of ["javascript:x", "file:///c:/a", "\\\\host\\x", "%5C%5chost%5Cx", "http://", `http://a.org/${"x".repeat(3000)}`]) assert.equal(externalUrl(bad), undefined, bad);
  });

  it("turns labels into bookmark names and back", () => {
    for (const label of ["fig:plot", "eq:a_b-c", "2x", "größe", "Section", "thm:Ω"]) {
      const name = bookmarkName(label);
      assert.match(name, /^[A-Za-z_]\w{0,39}$/, label);
      assert.equal(labelOfBookmark(name), label);
    }
    const long = "fig:a-very-long-label-that-does-not-fit-in-a-bookmark";
    assert.match(bookmarkName(long), /^\w{1,40}$/);
    assert.notEqual(bookmarkName(long), bookmarkName(`${long}2`));
    for (const anchor of [bookmarkName("x", "_h"), bookmarkName("x", "_k"), "_Toc00000001", bookmarkName(long)]) assert.equal(labelOfBookmark(anchor), undefined, anchor);
  });
});

describe("SVG to PNG", () => {
  const svg = (s: string) => new TextEncoder().encode(s);
  it("draws at the size and resolution asked for, on a transparent ground", () => {
    const png = Buffer.from(svgToPng(svg('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect x="5" width="5" height="10" fill="#00f"/></svg>'), 36, 36, 144)!);
    assert.equal(png.readUInt32BE(16), 72);
    assert.equal(png.readUInt32BE(20), 72);
    assert.equal(png[25], 6, "RGBA");
    assert.ok(inflateSync(png.subarray(png.indexOf("IDAT") + 4)).length >= 72 * (1 + 72 * 4));
  });
  it("gives nothing for what it cannot draw, and never a huge picture", () => {
    assert.equal(svgToPng(svg("not svg"), 10, 10), undefined);
    assert.equal(svgToPng(svg("<svg/>"), 0, 10), undefined);
    const big = Buffer.from(svgToPng(svg('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><rect width="1" height="1"/></svg>'), 1500, 1500, 600)!);
    assert.ok(big.readUInt32BE(16) * big.readUInt32BE(20) <= 8_100_000);
  });
});

describe("the package checker", () => {
  /** A valid file with one part changed. */
  const broken = async (part: string, change: (s: string) => string, drop = false): Promise<string[]> => {
    const good = await word("---\ntoc: true\n---\n\n# A {#sec:a}\n\nText^[Note.] and @tbl:t, [l](https://example.com).\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\n: T {#tbl:t}\n");
    const zip = new ZipReader(good.data);
    const out = new ZipWriter();
    let done = false;
    for (const name of zip.names()) {
      const real = name === "[content_types].xml" ? "[Content_Types].xml" : name;
      const text = zip.text(name)!;
      if (name !== part) out.add(real, text);
      else if (!drop) {
        const changed = change(text);
        assert.notEqual(changed, text, "the change took hold");
        out.add(real, changed);
      }
      done ||= name === part;
    }
    assert.ok(done, part);
    return checkDocx(out.finish()).problems;
  };
  const D = "word/document.xml";
  const cases: [string, string, (s: string) => string, RegExp][] = [
    ["ill-formed XML", D, (s) => s.replace("</w:p>", ""), /closes/],
    ["a stray ampersand", D, (s) => s.replace("Text<", "Te&xt<"), /entity/],
    ["children out of order", D, (s) => s.replace(/<w:tblStyle [^>]*\/>(<w:tblW [^>]*\/>)/, '$1<w:tblStyle w:val="DocumentTable"/>'), /too late/],
    ["an unknown element", D, (s) => s.replace("<w:r>", "<w:rx/><w:r>"), /not allowed/],
    ["a bad value", D, (s) => s.replace('w:val="center"', 'w:val="middle"'), /middle/],
    ["a relationship that is not there", D, (s) => s.replace(/r:id="rId\d+"/, 'r:id="rId99"'), /not declared/],
    ["a relationship to nothing", "word/_rels/document.xml.rels", (s) => s.replace("styles.xml", "stiles.xml"), /not in the package/],
    ["a missing content type", "[content_types].xml", (s) => s.replace(/<Override PartName="\/word\/styles.xml"[^>]*>/, ""), /styles/],
    ["a duplicate bookmark", D, (s) => s.replace(/w:name="_Toc\d+"/, 'w:name="tbl_3at"'), /twice/],
    ["a bookmark that never ends", D, (s) => s.replace(/<w:bookmarkEnd [^>]*>/, ""), /does not end/],
    ["a field that never ends", D, (s) => s.replace('<w:r><w:fldChar w:fldCharType="end"/></w:r>', ""), /do(es)? not end|crosses|ends without/],
    ["a cell without a paragraph", D, (s) => s.replace(/(<w:tc><w:tcPr>.*?<\/w:tcPr>)<w:p>.*?<\/w:p>/, "$1"), /does not end in a paragraph/],
    ["a row short of a cell", D, (s) => s.replace(/<w:tc>.*?<\/w:tc>/, ""), /columns/],
    ["a style that does not exist", D, (s) => s.replace('w:val="Heading1"', 'w:val="Heading7"'), /Heading7/],
    ["a list that does not exist", "word/styles.xml", (s) => s.replace(/<w:numId w:val="\d+"/, '<w:numId w:val="77"'), /77/],
    ["a note without its text", "word/footnotes.xml", (s) => s.replace(/<w:footnote w:id="1">.*?<\/w:footnote>/, ""), /match/],
    ["no separator notes", "word/footnotes.xml", (s) => s.replace(/<w:footnote w:type="separator".*?<\/w:footnote>/, ""), /separators/],
    ["a reference to no bookmark", D, (s) => s.replace("REF tbl_3at", "REF tbl_3ax"), /no bookmark/],
  ];
  for (const [what, part, change, expected] of cases) {
    it(`catches ${what}`, async () => {
      const problems = await broken(part, change);
      assert.ok(problems.some((p) => expected.test(p)), `${what}: ${problems.join("; ") || "nothing found"}`);
    });
  }
  it("catches a missing part, and a wrong number", async () => {
    assert.ok((await broken("word/numbering.xml", (s) => s, true)).some((p) => p.includes("numbering")));
    const good = await word("| A |\n|---|\n| 1 |\n\n: T {#tbl:t}\n\n@tbl:t\n");
    const table = [...walk(good.doc)].find((n) => n.name === "w:instrText" && textOfXml(n).includes("SEQ"))!;
    table.children = [" SEQ Table \\* ARABIC \\r 5 "];
    assert.equal(checkFieldResults(good).problems.length, 1);
  });
});
