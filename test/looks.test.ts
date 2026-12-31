/**
 * The designed look: columns, page frames, alignment, dotted lines, table widths, front matter
 * colors, callouts, and charts from a CSV file, in every output that has them. Positions come from
 * the PDF's own text through pdf.js, not from a stored picture.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import type { Block } from "../src/ast.js";
import { type CsvQuestion, askCsv, columnTitle, csvRows } from "../src/charts/csvfile.js";
import { renderChart } from "../src/charts/index.js";
import { parseChart, readNumber } from "../src/charts/parse.js";
import { type ConvertOptions, check, convert, quality } from "../src/index.js";
import { memoryContext } from "../src/parse/context.js";
import { parseMarkdown } from "../src/parse/markdown.js";
import { TEMPLATES, template } from "../src/templates.js";
import { cssColor } from "../src/util/color.js";
import { checkDocx } from "./docx-validator.js";

const folders: string[] = [];
after(() => folders.forEach((d) => rmSync(d, { recursive: true, force: true })));

function folder(files: Record<string, string>): string {
  const d = mkdtempSync(join(tmpdir(), "tw-looks-"));
  folders.push(d);
  for (const [n, t] of Object.entries(files)) writeFileSync(join(d, n), t);
  return d;
}

interface Word {
  s: string;
  x: number;
  y: number;
  right: number;
  page: number;
}

async function words(source: string, extra: Partial<ConvertOptions> = {}): Promise<{ all: Word[]; pages: number; codes: string[]; at(s: string): Word }> {
  const r = await convert({ source, to: "pdf", ...extra });
  assert.ok(r.data instanceof Uint8Array, JSON.stringify(r.diagnostics));
  const pdf = await (pdfjs as unknown as { getDocument(o: object): { promise: Promise<any> } }).getDocument({ data: new Uint8Array(r.data), verbosity: 0 }).promise;
  const all: Word[] = [];
  for (let p = 1; p <= pdf.numPages; p++) {
    const { items } = await (await pdf.getPage(p)).getTextContent();
    for (const i of items) if (i.str?.trim()) all.push({ s: i.str, x: i.transform[4], y: i.transform[5], right: i.transform[4] + i.width, page: p });
  }
  return {
    all,
    pages: pdf.numPages,
    codes: r.diagnostics.map((d) => d.code),
    at(s) {
      const w = all.find((v) => v.s.includes(s));
      assert.ok(w, `"${s}" is not on the pages: ${all.map((v) => v.s).join(" | ").slice(0, 400)}`);
      return w;
    },
  };
}

const blocks = (md: string): Block[] => parseMarkdown(md, memoryContext()).blocks;
const text = async (source: string, to: "html" | "md"): Promise<string> => {
  const r = await convert({ source, to });
  return typeof r.data === "string" ? r.data : Buffer.from(r.data!).toString("utf8");
};
const docx = async (source: string, extra: Partial<ConvertOptions> = {}): Promise<{ xml: string; styles: string; bytes: Uint8Array }> => {
  const r = await convert({ source, to: "docx", ...extra });
  assert.ok(r.data instanceof Uint8Array, JSON.stringify(r.diagnostics));
  const c = checkDocx(r.data);
  assert.deepEqual(c.problems, []);
  const part = (n: string) => c.files.get(n)!.toString("utf8");
  return { xml: part("word/document.xml"), styles: part("word/styles.xml"), bytes: r.data };
};
const columns = (a: string, b: string) => `::: columns\n::: {.column width=60%}\n${a}\n:::\n::: {.column width=40%}\n${b}\n:::\n:::\n`;

describe("columns", () => {
  test("stand side by side, on one line, at their shares of the width", async () => {
    const p = await words(columns("Leftword", "Rightword") + "\nAfterword\n");
    const [l, r, a] = [p.at("Leftword"), p.at("Rightword"), p.at("Afterword")];
    assert.ok(Math.abs(l.y - r.y) < 0.5, "same line");
    assert.ok(r.x > l.x + 0.5 * 468 && r.x < l.x + 0.7 * 468, `second column at ${r.x}`);
    assert.ok(a.y < l.y - 8);
  });

  test("have their first lines on one baseline, tall letters or not", async () => {
    const p = await words(columns("sauce", "Bill to") + columns("# nose", "# Right"));
    assert.ok(Math.abs(p.at("sauce").y - p.at("Bill").y) < 0.05, `${p.at("sauce").y} and ${p.at("Bill").y}`);
    assert.ok(Math.abs(p.at("nose").y - p.at("Right").y) < 0.05);
  });

  test("continue over the page, each in its own column", async () => {
    const many = (w: string, n: number) => Array.from({ length: n }, (_, k) => `${w}${k} text.`).join("\n\n");
    const p = await words(columns(many("aa", 90), many("bb", 60)) + "\nAfterword\n");
    assert.ok(p.pages >= 2);
    for (let k = 0; k < 90; k++) p.at(`aa${k} `);
    for (let k = 0; k < 60; k++) p.at(`bb${k} `);
    const b = p.all.filter((w) => w.s.startsWith("bb"));
    const a = p.all.filter((w) => w.s.startsWith("aa"));
    assert.ok(Math.min(...b.map((w) => w.x)) > Math.max(...a.map((w) => w.right)), "the columns do not mix");
    assert.ok(b.some((w) => w.page === 2));
    const last = p.at("Afterword");
    assert.ok(a.filter((w) => w.page === last.page).every((w) => w.y > last.y), "what follows comes after the longer one");
  });

  test("keep their figures and captioned tables", async () => {
    const p = await words(columns("Intro.\n\n| a | b |\n|---|---|\n| cellone | 2 |\n\nTable: Capleft {#tbl:x}", "| c | d |\n|---|---|\n| celltwo | 2 |\n\nTable: Capright {#tbl:y}") + "\nAfterword\n");
    assert.ok(p.at("Capright").x > p.at("Capleft").x + 150);
    assert.ok(p.at("celltwo").x > p.at("cellone").x + 150);
    assert.ok(p.at("Afterword").y < p.at("cellone").y);
  });

  test("are a row in HTML and a table in Word that comes back as columns", async () => {
    const src = columns("Leftword", "Rightword");
    assert.match(await text(src, "html"), /class="columns"><div class="column" style="flex:0\.6 1 0"><p>Leftword/);
    const w = await docx(src);
    assert.match(w.xml, /LayoutGrid/);
    const dir = folder({});
    writeFileSync(join(dir, "a.docx"), w.bytes);
    const back = await convert({ input: join(dir, "a.docx"), to: "md" });
    assert.match(String(back.data), /::: columns\n::: \{\.column width=60%\}\nLeftword\n:::\n\n?::: \{\.column width=40%\}\nRightword/);
  });

  test("odd ones do no harm", () => {
    for (const s of [columns("", ""), "::: columns\n:::\n", "::: columns\n::: column\nx\n:::\n:::\n", "::: columns\n::: {.column width=0%}\na\n:::\n::: {.column width=900%}\nb\n:::\n:::\n", `::: columns\n${"::: column\nw\n:::\n".repeat(30)}:::\n`, columns(columns("a", "b"), columns("c", "d"))]) {
      const codes = check({ source: s }).diagnostics.map((d) => d.code);
      assert.ok(!codes.some((c) => /INT001|PDF001/.test(c)), `${codes} for ${JSON.stringify(s.slice(0, 60))}`);
    }
  });
});

describe("the page's look", () => {
  test("\\dotfill reaches the right margin, and dates stand there", async () => {
    const p = await words("**Soup** \\dotfill 9\n\nRole \\hfill 2021\n\nBefore \\hfill middle \\hfill after\n");
    const edge = 72 + 468;
    assert.ok(Math.abs(p.at("9").right - edge) < 1, `the price ends at ${p.at("9").right}`);
    assert.ok(Math.abs(p.at("2021").right - edge) < 1);
    const m = p.at("middle");
    assert.ok(Math.abs(m.x - p.at("Before").right - (p.at("after").x - m.right)) < 1, "the space is shared evenly");
    const html = await text("**Soup** \\dotfill 9\\\n*small*\n", "html");
    assert.match(html, /<span class="tw-row"><span><strong>Soup<\/strong> ?<\/span><span class="tw-dotfill"><\/span><span> ?9<\/span><\/span><span class="tw-row"><span><em>small/);
  });

  test("title and headings go where front matter says", async () => {
    const body = "\n# Headword\n\nText.\n";
    const mid = 306;
    const center = (w: Word) => (w.x + w.right) / 2;
    const left = await words(`---\ntitle: Titleword\ntheme: modern\n---\n${body}`);
    assert.ok(Math.abs(left.at("Titleword").x - 72) < 2 && Math.abs(left.at("Headword").x - 72) < 2);
    const c = await words(`---\ntitle: Titleword\ntheme: modern\ntitle-align: center\nheading-align: center\nheading-rule: true\n---\n${body}`);
    assert.ok(Math.abs(center(c.at("Titleword")) - mid) < 1 && Math.abs(center(c.at("Headword")) - mid) < 1);
    const w = await docx(`---\ntitle: T\ntheme: modern\nheading-align: center\nheading-rule: true\nframe: double\n---\n${body}`);
    const h1 = /<w:style [^>]*w:styleId="Heading1".*?<\/w:style>/s.exec(w.styles)![0];
    assert.match(h1, /<w:pBdr><w:bottom/);
    assert.match(h1, /<w:jc w:val="center"\/>/);
    assert.match(w.xml, /<w:pgBorders w:offsetFrom="page"><w:top w:val="double"/);
    const html = await text(`---\ntitle: T\nheading-align: center\nframe: "#7a2318"\n---\n${body}`, "html");
    assert.match(html, /\.tw-heading\{text-align:center\}/);
    assert.match(html, /\.tw-doc\{border:1\.2pt solid #7a2318/);
  });

  test("a value that is none of the choices is reported, and the page is still made", async () => {
    const p = await words("---\ntitle: Titleword\ntitle-align: middle\nframe: wavy\ncolors: {primary: notacolor}\n---\nText.\n");
    assert.ok(p.codes.length >= 3, p.codes.join());
    assert.ok(p.at("Titleword"));
  });

  test("front matter colors reach PDF, HTML and Word", async () => {
    const src = '---\ntitle: T\ntheme: modern\ncolors: {primary: "#7a2318"}\n---\n# Head\n\nText.\n';
    assert.match(await text(src, "html"), /#7a2318/i);
    assert.match((await docx(src)).styles + "", /themeColor|7A2318/i);
    const theme = checkDocx((await docx(src)).bytes).files.get("word/theme/theme1.xml")!.toString("utf8");
    assert.match(theme, /7A2318/i);
  });

  test("the elegant theme sets headings in capitals without changing the text", async () => {
    const src = "---\ntitle: Dinner\ntheme: elegant\n---\n# Starters\n\nText.\n";
    const p = await words(src);
    assert.ok(p.all.map((w) => w.s).join("").replace(/\s/g, "").includes("STARTERS"));
    assert.match(await text(src, "html"), />Starters</);
    assert.match((await docx(src)).xml, /Starters/);
    assert.deepEqual(p.codes, []);
  });
});

describe("tables", () => {
  const rows = "| One | 1 |\n| Two | 2 |\n";
  test("without header cells have no header, and stay that way", async () => {
    const src = `| | |\n|:--|--:|\n${rows}`;
    const t = blocks(src)[0] as Extract<Block, { t: "Table" }>;
    assert.equal(t.head.length, 0);
    assert.equal(t.body.length, 2);
    const again = (blocks(await text(src, "md"))[0] as typeof t);
    assert.deepEqual([again.t, again.head.length, again.body.length], ["Table", 0, 2]);
    assert.doesNotMatch(await text(src, "html"), /<thead>/);
  });

  test("take the width and side they ask for, in every output", async () => {
    const src = (o: string) => `| Item | Cost |\n|:--|--:|\n${rows}\n: ${o}\n`;
    const full = await words(src("{width=100%}"));
    assert.ok(Math.abs(full.at("Cost").right - 540) < 10 && Math.abs(full.at("Item").x - 72) < 10);
    const right = await words(src("{.right width=50%}"));
    assert.ok(right.at("Item").x > 300 && Math.abs(right.at("Cost").right - 540) < 10);
    assert.match(await text(src("{.right width=50%}"), "html"), /<table style="width:50%;margin-right:0"/);
    const w = await docx(src("{.right width=50%}"));
    assert.match(w.xml, /<w:tblW w:w="2500" w:type="pct"\/>/);
    assert.match(w.xml, /<w:jc w:val="right"\/>/);
    const dir = folder({});
    writeFileSync(join(dir, "t.docx"), w.bytes);
    assert.match(String((await convert({ input: join(dir, "t.docx"), to: "md" })).data), /\| Item \| Cost \|[\s\S]*\{\.right width=50%\}/);
  });
});

describe("callouts and colors", () => {
  test("> [!note] is a callout, with its title when it has one", () => {
    const div = (s: string) => blocks(s)[0] as Extract<Block, { t: "Div" }>;
    assert.deepEqual([div("> [!note]\n> Body.").t, div("> [!note]\n> Body.").attr.classes], ["Div", ["note"]]);
    assert.deepEqual(div("> [!WARNING] Hot *plate*\n> Body.").attr, { classes: ["warning"], attrs: { title: "Hot plate" } });
    assert.equal(div("> [!tip] All on one line.").blocks.length, 1);
    assert.equal(div("> [!note]\n>\n> - a\n> - b").blocks[0]!.t, "List");
    for (const s of ["> [!other]\n> Body.", "> [note]\n> Body.", "> text [!note]"]) assert.equal(blocks(s)[0]!.t, "BlockQuote", s);
  });

  test("colored words are read by name or number and written back as Markdown", async () => {
    assert.equal(cssColor("darkred"), "#8b0000");
    assert.equal(cssColor("notacolor"), undefined);
    const md = await text('A [red **word**]{color=darkred} here.\n', "md");
    assert.match(md, /A \[red \*\*word\*\*\]\{color="#8b0000"\} here\./);
    assert.deepEqual(blocks(md)[0]!.t, "Para");
  });
});

describe("charts from a CSV file", () => {
  const csv = "region,month,units,revenue\nNorth,Jan,10,$100\nSouth,Jan,20,$50\nNorth,Feb,5,$300\nSouth,Feb,7,$70\n";
  const chart = (body: string, file: string | undefined = csv) => parseChart(body, {}, [], (n) => (n === "sales.csv" ? file : undefined));
  const ask = (q: CsvQuestion, t = csv) => askCsv(t, "f.csv", q, readNumber);

  test("columns become the axis, the values and the series", () => {
    const r = chart("type: line\ndata: sales.csv\nx: month\ny: revenue\nseries: region");
    assert.deepEqual(r.errors, []);
    assert.deepEqual(r.spec!.categories, ["Jan", "Feb"]);
    assert.deepEqual(r.spec!.series.map((s) => [s.name, s.values]), [["North", [100, 300]], ["South", [50, 70]]]);
    assert.equal(r.spec!.yLabel, "Revenue");
  });

  test("the fence alone can say it all", () => {
    const r = parseChart("", { data: "sales.csv", type: "column", x: "region", y: "units, revenue", aggregate: "sum" }, [], () => csv);
    assert.deepEqual(r.errors, []);
    assert.deepEqual(r.spec!.series.map((s) => [s.name, s.values]), [["Units", [15, 27]], ["Revenue", [400, 120]]]);
  });

  test("rows that share a place are put together as asked, and adding them up unasked is said", () => {
    const by = (how: string) => chart(`type: column\ndata: sales.csv\nx: region\ny: units\naggregate: ${how}`);
    const want: [string, number[]][] = [["sum", [15, 27]], ["average", [7.5, 13.5]], ["min", [5, 7]], ["max", [10, 20]], ["median", [7.5, 13.5]], ["count", [2, 2]]];
    for (const [how, v] of want) {
      const r = by(how);
      assert.deepEqual([r.errors, r.spec!.series[0]!.values], [[], v], how);
    }
    const r = chart("type: column\ndata: sales.csv\nx: region\ny: units");
    assert.deepEqual(r.errors.map((e) => [e.severe, /added up/.test(e.message)]), [[false, true]]);
    assert.match(by("plus").errors[0]!.message, /not a way/);
  });

  test("a misspelled column is marked where it stands, with a fix", () => {
    const e = chart("type: bar\ndata: sales.csv\nx: mnth\ny: units").errors[0]!;
    assert.deepEqual([e.line, e.col, e.severe, e.fix], [2, 3, true, { old: "mnth", new: "month" }]);
  });

  test("scatter keeps every row", () => {
    const s = chart("type: scatter\ndata: sales.csv\nx: units\ny: revenue\nseries: region").spec!;
    assert.deepEqual(s.series.map((v) => [v.name, v.x, v.values]), [["North", [10, 5], [100, 300]], ["South", [20, 7], [50, 70]]]);
  });

  test("CSV as spreadsheets write it", () => {
    assert.deepEqual(csvRows('\ufeffa;b\r\n"x;1";"say ""hi"""\r\n\r\n"two\nlines";2').rows, [["a", "b"], ["x;1", 'say "hi"'], ["two lines", "2"]]);
    assert.deepEqual(csvRows("a\tb\n1\t2\n").rows, [["a", "b"], ["1", "2"]]);
    assert.deepEqual(csvRows('"a,b",c\n1,2').rows, [["a,b", "c"], ["1", "2"]]);
    assert.deepEqual(csvRows("").rows, []);
    assert.equal(columnTitle("unit_price"), "Unit price");
    assert.equal(columnTitle("GDP (USD)"), "GDP (USD)");
  });

  test("gaps stay gaps, and a bad cell is reported once with its row", () => {
    const r = ask({ x: "d", y: ["v"] }, "d,v\na,1\nb,\nc,lots\nd,many\n");
    assert.deepEqual(r.series[0]!.values, ["1", "", "", ""]);
    assert.equal(r.problems.length, 1);
    assert.match(r.problems[0]!.message, /"lots" in row 4 of f\.csv .*and 1 more/);
  });

  test("files that are not there, outside the folder, or not CSV are errors, not crashes", async () => {
    assert.match(chart("data: gone.csv").errors[0]!.message, /Cannot read gone\.csv/);
    assert.match(chart("data: book.xlsx").errors[0]!.message, /spreadsheet/);
    assert.match(renderChart("data: a.csv").errors[0]!.hint!, /No files can be read here/);
    for (const t of ["", "a,b", "\n\n", "a\n1", '"', '"a', ",,,\n,,,", "\u0000\u0001,\n1"]) assert.ok(chart("type: line\ndata: sales.csv", t).errors, JSON.stringify(t));
    const dir = folder({ "in.csv": "a,b\nx,1\ny,2\n", "doc.md": "" });
    const sub = await convert({ source: "```chart\ntype: column\ndata: in.csv\n```\n", from: "markdown", baseDir: dir, to: "html" });
    assert.deepEqual(sub.diagnostics, []);
    const out = await convert({ source: `\`\`\`chart\ndata: ../${dir.split(/[\\/]/).pop()}x/../secret.csv\n\`\`\`\n`, from: "markdown", baseDir: dir, to: "html" });
    assert.ok(out.diagnostics.some((d) => d.code === "IO002") && out.diagnostics.some((d) => d.code === "CHART001"));
  });

  test("random files and questions never throw", () => {
    let seed = 7;
    const next = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    const bits = ["a", "b", ",", ";", "\t", "\n", "\r\n", '"', '""', "1", "2.5", "-", "$3", "4%", "", " ", "é", "\u0000", "1e999", "__proto__", "constructor"];
    const names = ["a", "b", "1", "", "__proto__", "constructor", "zz"];
    const hows = [undefined, "sum", "mean", "count", "min", "max", "median"] as const;
    for (let k = 0; k < 3000; k++) {
      const t = Array.from({ length: next(40) }, () => bits[next(bits.length)]).join("");
      const pick = () => (next(2) ? names[next(names.length)] : undefined);
      const [x, y, by, aggregate] = [pick(), pick(), pick(), hows[next(hows.length)]];
      const r = ask({ ...(x ? { x } : {}), ...(y ? { y: [y] } : {}), ...(by ? { by } : {}), ...(aggregate ? { aggregate } : {}), scatter: !next(4) }, t);
      assert.ok(r.series.every((s) => s.x || s.values.length === r.categories.length));
      const body = `type: ${next(2) ? "line" : "pie"}\ndata: sales.csv\nx: ${x ?? ""}\ny: ${y ?? ""}\nseries: ${by ?? ""}`;
      chart(body, t);
    }
  });
});

describe("sizes and space", () => {
  const html = async (source: string) => String((await convert({ source, to: "html" })).data);
  const height = async (source: string, word: string) => {
    const r = await convert({ source, to: "pdf" });
    const pdf = await (pdfjs as unknown as { getDocument(o: object): { promise: Promise<any> } }).getDocument({ data: new Uint8Array(r.data as Uint8Array), verbosity: 0 }).promise;
    const { items } = await (await pdf.getPage(1)).getTextContent();
    return items.find((i: { str: string }) => i.str.includes(word))?.height as number;
  };

  test("text takes a size in points, pixels, ems and percent, in every output", async () => {
    assert.ok(Math.abs((await height("[Large]{size=28pt} x", "Large")) - 28) < 0.01);
    assert.ok(Math.abs((await height("[Large]{size=40px} x", "Large")) - 30) < 0.01);
    assert.ok(Math.abs((await height("---\nfontsize: 12pt\n---\n[Large]{size=150%} x", "Large")) - 18) < 0.01);
    assert.ok(Math.abs((await height("---\nfontsize: 10pt\n---\n{\\Large Larger **bold**} x", "Larger")) - 14.4) < 0.1);
    const page = await html('[Both]{size=28pt color="#7a2318"} [One]{size=1.5em}');
    assert.match(page, /<span style="color:#7a2318;font-size:28pt[^"]*">Both<\/span>/);
    assert.match(page, /<span style="font-size:1\.5em[^"]*">One<\/span>/);
    const docx = (await convert({ source: "[Both]{size=28pt} x", to: "docx" })).data as Uint8Array;
    assert.deepEqual(checkDocx(docx).problems, []);
    assert.ok(Buffer.from(docx).length > 0);
    const md = await convert({ source: '[Both]{size=28pt color="#7a2318"}', to: "md" });
    assert.equal(String(md.data).trim(), '[Both]{size=28pt color="#7a2318"}');
  });

  test("a size or a color that is none is reported, not dropped", () => {
    assert.match(check({ source: "[x]{size=9000pt}" }).diagnostics[0]?.message ?? "", /size "9000pt"/);
    assert.match(check({ source: "[x]{color=accnt}" }).diagnostics[0]?.message ?? "", /"accnt" is not a color/);
  });

  test("a palette color goes by its name", async () => {
    assert.match(await html('---\ncolors: {accent: "#7a2318"}\n---\n[x]{color=accent}'), /color:#7a2318/);
  });

  test("large text needs less contrast", () => {
    const codes = (s: string) => check({ source: s }).diagnostics.map((d) => d.code);
    assert.deepEqual(codes('[x]{color="#888888"}'), ["A11Y002"]);
    assert.deepEqual(codes('[x]{size=26pt color="#888888"}'), []);
    assert.deepEqual(codes('[x]{size=26pt color="#dddddd"}'), ["A11Y002"]);
  });

  test("\\vspace and \\vfill take their room, and negative space none", async () => {
    const gap = async (between: string) => {
      const p = await words(`Above\n\n${between}\n\nBelow\n`);
      return p.at("Above").y - p.at("Below").y;
    };
    const plain = await gap("");
    assert.ok(Math.abs((await gap("\\vspace{2cm}")) - plain - 56.69) < 1.5);
    assert.ok(Math.abs((await gap("\\bigskip")) - plain - 12) < 1.5);
    assert.ok(Math.abs((await gap("\\vspace{-2cm}")) - plain) < 0.1);
    const foot = await words("Above\n\n\\vfill\n\nBelow\n");
    assert.equal(foot.pages, 1);
    assert.ok(foot.at("Below").y < 130, `at ${foot.at("Below").y}`);
    const middle = await words("First\n\n\\newpage\n\n\\vfill\n\nMiddle\n\n\\vfill\n");
    assert.equal(middle.pages, 2);
    assert.ok(Math.abs(middle.at("Middle").y - 396) < 15, `at ${middle.at("Middle").y}`);
    assert.match(await html("A\n\n\\vspace{1cm}\n\nB"), /height:28\.35pt/);
    const back = String((await convert({ source: "\\documentclass{article}\\begin{document}A\n\n\\vspace{1cm}\n\nB\n\n\\vfill C\\end{document}", from: "latex", to: "md" })).data);
    assert.match(back, /\\vspace\{28\.35pt\}[\s\S]*\\vfill/);
    const word = await convert({ source: "A\n\n\\vspace{1cm}\n\nB\n\n\\vfill\n\nC", to: "docx" });
    assert.deepEqual(checkDocx(word.data as Uint8Array).problems, []);
  });

  test("a line to sign is drawn, centered or not", async () => {
    const paths = async (source: string) => {
      const r = await convert({ source: `---\npage-numbers: none\n---\n${source}`, to: "pdf" });
      const pdf = await (pdfjs as unknown as { getDocument(o: object): { promise: Promise<any> } }).getDocument({ data: new Uint8Array(r.data as Uint8Array), verbosity: 0 }).promise;
      const { fnArray } = await (await pdf.getPage(1)).getOperatorList();
      return (fnArray as number[]).filter((f) => f === pdfjs.OPS.constructPath).length;
    };
    for (const s of ["\\hrulefill\n", "::: center\n\\hrulefill\n:::\n", "Name: \\hrulefill\n"]) assert.equal(await paths(s), 1, s);
    assert.equal(await paths("Name:\n"), 0);
    assert.ok((await words("A \\dotfill\n")).all.some((w) => w.s.includes(".")));
  });
});

describe("centering, however it is asked for", () => {
  const middle = async (source: string) => {
    const w = (await words(source)).at("Middle");
    return (w.x + w.right) / 2;
  };
  const ways = [
    "::: center\nMiddle\n:::",
    "::: {align=center}\nMiddle\n:::",
    '::: {style="text-align: center"}\nMiddle\n:::',
    "::: {.text-center}\nMiddle\n:::",
    "\\begin{center}\nMiddle\n\\end{center}",
    "\\begin{center}\n**Middle**\n\\end{center}",
    '<div align="center">\n\nMiddle\n\n</div>',
    '<p align="center">Middle</p>',
    "<center>Middle</center>",
    '<div style="text-align:center">\n\n<div>\n\nMiddle\n\n</div>\n\n</div>',
  ];
  for (const w of ways) test(JSON.stringify(w), async () => assert.ok(Math.abs((await middle(w)) - 306) < 1, String(await middle(w))));

  test("Markdown inside a LaTeX center keeps its meaning and its line numbers", () => {
    const r = check({ source: "\\begin{center}\n**Bold** and *it* \\\\\n[a](#nowhere)\n\\end{center}\n" });
    const div = r.document!.blocks[0] as Extract<Block, { t: "Div" }>;
    assert.equal(div.t, "Div");
    const kinds = (div.blocks[0] as Extract<Block, { t: "Para" }>).content.map((i) => i.t);
    assert.ok(kinds.includes("Strong") && kinds.includes("Emph") && kinds.includes("LineBreak"), kinds.join());
    assert.equal((div.blocks[0] as { pos?: { line: number } }).pos?.line, 2);
  });

  test("an environment inside it is still LaTeX's", async () => {
    const r = await convert({ source: "\\begin{center}\n\\begin{tabular}{ll}\n**a** & b\n\\end{tabular}\n\\end{center}\n", to: "html" });
    assert.match(String(r.data), /<table/);
  });
});

test("text under a ruled heading starts level in neighboring columns, letters with tails or not", async () => {
  const p = await words("---\ntheme: compact\nheading-rule: true\n---\n::: columns\n::: column\n# No tails here\n\nLeft text.\n:::\n::: column\n# Jumpy gauge\n\nRight text.\n:::\n:::\n");
  assert.ok(Math.abs(p.at("Left").y - p.at("Right").y) < 0.05, `${p.at("Left").y} and ${p.at("Right").y}`);
});

test("Word gives back sizes, colors, blank space and empty columns", async () => {
  const src = `# Space\n\n\\vspace{10pt}\n\n1. One\n\n   \\vspace{20pt}\n\n2. Two\n\n\\vfill\n\n[Big]{size=28pt color="#1f3a5f"} and [wide [red]{color="#a00000"} words]{size=17pt}\n\n::: columns\n::: {.column width=40%}\nLeft\n:::\n\n::: {.column width=20%}\n:::\n\n::: {.column width=40%}\nRight\n:::\n:::\n`;
  const { bytes } = await docx(src);
  const dir = folder({});
  writeFileSync(join(dir, "a.docx"), bytes);
  const back = String((await convert({ input: join(dir, "a.docx"), to: "md" })).data);
  for (const s of ["\\vspace{10pt}", "   \\vspace{20pt}", "\\vfill", '[Big]{size=28pt color="#1f3a5f"}', "::: {.column width=20%}\n:::"]) assert.ok(back.includes(s), `${s} in\n${back}`);
  // The same words at the same sizes when it is made again.
  const again = await docx(back);
  assert.deepEqual(again.xml.match(/<w:sz w:val="\d+"\/>/g), (await docx(src)).xml.match(/<w:sz w:val="\d+"\/>/g));
});

describe("rows whose text wraps", () => {
  test("stand further apart than the lines inside them", async () => {
    const p = await words(`| A | B |\n|---|---|\n| one | ${"many words in this cell ".repeat(8)} |\n| two | short |\n| three | short too |\n`);
    const lines = [...new Set(p.all.filter((w) => w.s.startsWith("many") || /^(words|in|this|cell)/.test(w.s)).map((w) => Math.round(w.y * 10) / 10))].sort((a, b) => b - a);
    const inside = lines[0]! - lines[1]!;
    const between = p.at("two").y - p.at("three").y;
    assert.ok(lines.length > 1 && between > inside + 2, `${inside} in a row, ${between} between rows`);
    const flat = await words("| A | B |\n|---|---|\n| one | short |\n| two | short |\n| three | short too |\n");
    assert.ok(flat.at("two").y - flat.at("three").y < inside + 1, "and tables that do not wrap stay as they were");
  });
});

describe("the quality report", () => {
  test("knows a page border from a stray mark", async () => {
    const report = async (body: string) => (await quality({ source: `---\ntitle: T\nlang: en\nframe: double\ncolors: {primary: "#7a2318"}\n---\n${body}` })).findings.map((f) => f.code);
    assert.deepEqual(await report("Text.\n"), []);
    assert.ok((await report("$$ " + "a + b + ".repeat(60) + "c $$\n\n\\rule{600pt}{5pt}\n")).some((c) => /VIS001|LAY001/.test(c)), "a line through the border is still found");
    const page = (await quality({ source: "---\nframe: single\nlang: en\npagetitle: T\n---\nOne line.\n" })).pages[0]!;
    assert.ok(page.filled! < 0.1, `the border does not fill the page (${page.filled})`);
  });
});

describe("starting points", () => {
  test("invoice, menu, résumé and certificate fill one page and pass the quality report", async () => {
    for (const kind of ["invoice", "menu", "cv", "certificate"]) {
      assert.ok(TEMPLATES.some((t) => t.kind === kind));
      const dir = folder({ "doc.md": template(kind)!.text });
      const r = await quality({ input: join(dir, "doc.md") });
      assert.deepEqual([kind, r.pass, r.pages.length, r.score, r.findings.filter((f) => f.severity !== "info").map((f) => f.code)], [kind, true, 1, 100, []]);
    }
  });
});
