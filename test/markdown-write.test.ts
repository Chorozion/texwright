/**
 * The Markdown writer: reading what it writes gives the same tree, over the
 * repository's own documents and made-up trees, and the text is escaped where
 * it has to be and nowhere else.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { type Block, type Document, type Inline, emptyDocument } from "../src/ast.js";
import { Diagnostics } from "../src/diagnostics.js";
import { memoryContext } from "../src/parse/context.js";
import { parseLatex } from "../src/parse/latex.js";
import { parseMarkdown } from "../src/parse/markdown.js";
import { writeMarkdown } from "../src/write/markdown.js";
import { differences, loose, normal, settled } from "./tree.js";

const parse = (text: string): Document => parseMarkdown(text, memoryContext());

/** What changes when a tree is written and read again. */
function drift(doc: Document): { text: string; diff: string[] } {
  const text = writeMarkdown(doc);
  return { text, diff: differences(normal(settled(doc)), normal(settled(parse(text)))) };
}

function files(dir: string, ext: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (e.name === "node_modules" || e.name === "dist" || e.name.startsWith(".")) return [];
    const path = join(dir, e.name);
    return e.isDirectory() ? files(path, ext) : e.name.endsWith(ext) ? [path] : [];
  });
}

const t = (text: string): Inline => ({ t: "Text", text });
const doc = (...blocks: Block[]): Document => ({ ...emptyDocument(), blocks });
const para = (...content: Inline[]): Block => ({ t: "Para", content });

test("every Markdown file of the repository comes back as the same tree", () => {
  const all = files(".", ".md");
  assert.ok(all.length > 80, `${all.length} files`);
  const bad: string[] = [];
  for (const f of all) {
    const { diff } = drift(parse(readFileSync(f, "utf8")));
    if (diff.length) bad.push(`${f}\n    ${diff.join("\n    ")}`);
  }
  assert.equal(bad.length, 0, `${bad.length} of ${all.length} differ:\n${bad.join("\n")}`);
});

test("writing twice gives the same text", () => {
  for (const f of files("bench/corpus", ".md")) {
    const once = writeMarkdown(parse(readFileSync(f, "utf8")));
    assert.equal(writeMarkdown(parse(once)), once, f);
  }
});

test("corpus paragraphs with stray marks in them come back as the same tree", () => {
  let seed = 20261229;
  const rnd = (n: number): number => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return Math.floor((seed / 2147483648) * n);
  };
  const paras = files("bench/corpus", ".md").flatMap((f) => readFileSync(f, "utf8").replace(/^---[\s\S]*?\n---\n/, "").split(/\n\n+/));
  const marks = ["*", "_", "`", "$", "[", "]", "(", ")", "~", "^", "<", ">", "&", "@", "#", "\\", "|", "!", "{", "}", "\n", " ", "- ", "1. ", ": ", "--", '"', "'", "http://a.b/c", "<b>", "Table: ", "::: x\n", "\n\n", "    ", "=", "$$"];
  let read = 0;
  for (let k = 0; k < 2500; k++) {
    const at = rnd(paras.length);
    let s = paras.slice(at, at + 1 + rnd(3)).join("\n\n");
    if (s.length > 900) continue;
    for (let j = 0; j < 1 + rnd(5); j++) {
      const p = rnd(s.length);
      s = s.slice(0, p) + marks[rnd(marks.length)] + s.slice(p + (rnd(3) ? 0 : rnd(4)));
    }
    // What the reader itself complains about (a formula never closed) has no text of its own to go back to.
    const diagnostics = new Diagnostics();
    const tree = parseMarkdown(s, memoryContext({}, undefined, diagnostics));
    settled(tree);
    if (diagnostics.items.some((d) => d.severity !== "info") || /\\begin|@\S*\{/.test(s)) continue;
    read++;
    const { text, diff } = drift(tree);
    assert.deepEqual(diff, [], `${JSON.stringify(s)}\nwritten as ${JSON.stringify(text)}`);
  }
  assert.ok(read > 1000, `${read} read`);
});

test("LaTeX documents keep their content on the way to Markdown", () => {
  // Pictures drawn at reading time are inside the tree as SVG, which Markdown refuses as an address (src/convert writes them to files);
  // the others: \mbox lines of a letterhead, and theorem names that are abbreviations.
  const known = /lecture\.tex|08-cv-mech|12-math-quiz|11-calculus|09-exam|07-cv-article|08-letter|26-memoir|20-classic-proofs/;
  const bad: string[] = [];
  for (const f of ["examples", "bench/corpus", "templates", "test/latex-stress"].flatMap((d) => files(d, ".tex"))) {
    if (known.test(f)) continue;
    const tree = parseLatex(readFileSync(f, "utf8"), memoryContext());
    const diff = differences(loose(normal(settled(tree))), loose(normal(settled(parse(writeMarkdown(tree))))));
    if (diff.length) bad.push(`${f}\n    ${diff.join("\n    ")}`);
  }
  assert.equal(bad.length, 0, bad.join("\n"));
});

test("plain writing is not escaped", () => {
  for (const s of [
    "Costs rose 5% to $12 in Q3 (from $9), up 3 * 4 = 12 units.",
    "snake_case_name, a_b and file_name.txt",
    "He said: wait [sic] - no.",
    "Tom & Jerry, AT&T, a < b, x > y",
    "Issue #12, C#, 50+ people; see section 3.",
    "In 1984. A year. 3) is not at the start",
    "2 ~ 3 days, x^2 as text",
    "A | B outside a table",
  ]) assert.equal(writeMarkdown(doc(para(t(s))), { quotes: "plain" }), `${s}\n`);
});

test("text that looks like markup is escaped", () => {
  const cases: [string, string][] = [
    ["*not bold*", "\\*not bold\\*"],
    ["# not a heading", "\\# not a heading"],
    ["1. not a list", "1\\. not a list"],
    ["- not an item", "\\- not an item"],
    ["> not a quote", "\\> not a quote"],
    ["a `tick`", "a \\`tick\\`"],
    ["<b>", "\\<b>"],
    ["[link](url)", "\\[link](url)"],
    ["see @smith", "see \\@smith"],
    ["$x$ and $y$", "\\$x\\$ and \\$y\\$"],
    ["$\\ce{A}$, so $\\ce{B}$.", "\\$\\\\ce{A}\\$, so \\$\\\\ce{B}\\$."],
    ["From $5 to $10, in $", "From $5 to $10, in \\$"],
    ["&amp;", "\\&amp;"],
    ["C:\\temp", "C:\\\\temp"],
    ["pages 1--3", "pages 1\\--3"],
    ["a\u00a0b", "a&nbsp;b"],
  ];
  for (const [text, want] of cases) {
    const d = doc(para(t(text)));
    assert.equal(writeMarkdown(d), `${want}\n`);
    assert.deepEqual(drift(d).diff, [], text);
  }
});

test("emphasis is written so that it reads back, whatever stands around it", () => {
  const em = (s: string): Inline => ({ t: "Emph", content: [t(s)] });
  const st = (...c: Inline[]): Inline => ({ t: "Strong", content: c });
  for (const run of [
    [t("un"), em("frigging"), t("believable")],
    [st(t("a")), em("b"), st(t("c"))],
    [st(em("both"))],
    [em("(x)"), t("y")],
    [t("a"), st(t(".b")), t("c")],
    [em("a"), em("b")],
    [st(t("x "), em("y")), t("z")],
    [{ t: "Strike", content: [t("gone")] }, t("~")],
    [t("H"), { t: "Subscript", content: [t("2")] }, t("O and x"), { t: "Superscript", content: [t("a b")] }],
    [{ t: "Underline", content: [t("u")] }, t("[v]")],
  ] as Inline[][]) assert.deepEqual(drift(doc(para(...run))).diff, [], writeMarkdown(doc(para(...run))));
  assert.equal(writeMarkdown(doc(para(t("a"), st(t(" b ")), t("c")))), "a **b** c\n");
});

test("each kind of block, in the plainest form there is", () => {
  const cell = (s: string): { content: Inline[] } => ({ content: [t(s)] });
  const cases: [Block[], string][] = [
    [[{ t: "Heading", level: 2, content: [t("Data")], numbered: true, label: "sec:data" }], "## Data {#sec:data}\n"],
    [[{ t: "Heading", level: 1, content: [t("Notes")], numbered: false }], "# Notes {-}\n"],
    [[{ t: "CodeBlock", text: "```\nx\n```", lang: "md" }], "````md\n```\nx\n```\n````\n"],
    [[{ t: "MathBlock", tex: "a=b", numbered: true, label: "eq:a" }], "$$a=b$$ {#eq:a}\n"],
    [[{ t: "BlockQuote", blocks: [para(t("a")), para(t("b"))] }], "> a\n>\n> b\n"],
    [[{ t: "List", ordered: false, tight: true, items: [[{ t: "Plain", content: [t("a")] }], [{ t: "Plain", content: [t("b")] }]], task: [true, false] }], "- [x] a\n- [ ] b\n"],
    [[{ t: "List", ordered: true, start: 9, tight: true, items: [[{ t: "Plain", content: [t("a")] }], [{ t: "Plain", content: [t("b")] }]] }], "9. a\n10. b\n"],
    [[{ t: "Table", align: ["left", "right"], head: [[cell("Item"), cell("Cost")]], body: [[cell("Pen"), cell("a|b")]], caption: [t("Prices")], label: "tbl:p" }], "| Item | Cost |\n|:-----|-----:|\n| Pen  | a\\|b |\n\nTable: Prices {#tbl:p}\n"],
    [[{ t: "Div", attr: { classes: ["warning"] }, blocks: [para(t("Hot."))] }], "::: warning\nHot.\n:::\n"],
    [[{ t: "Theorem", kind: "lemma", name: "Lemma", numbered: true, label: "lem:x", title: [t("Small")], blocks: [para(t("So."))] }], "::: {#lem:x .lemma title=Small}\nSo.\n:::\n"],
    [[para(t("a"), { t: "Note", blocks: [para(t("n"))] }), para(t("b"))], "a[^1]\n\n[^1]: n\n\nb\n"],
    [[{ t: "PageBreak" }], "\\newpage\n"],
    [[{ t: "TOC" }], "[[toc]]\n"],
  ];
  for (const [blocks, want] of cases) assert.equal(writeMarkdown(doc(...blocks)), want);
});

test("front matter: values that YAML would take for something else are quoted", () => {
  const d = doc(para(t("x")));
  d.meta = { title: [t("Plan: 2026")], author: [[t("Ada")], [t("Bo")]], affiliation: [[t("Lab")], [t("Mill")]], date: [t("2026")], keywords: ["a, b", "yes"], numberSections: true, abstract: [para(t("One.")), para(t("Two."))], extra: { "margin": "2cm", "columns": 2 } };
  const text = writeMarkdown(d);
  assert.match(text, /^---\ntitle: 'Plan: 2026'\n/);
  const back = parse(text).meta;
  assert.deepEqual(normal(back.title), normal(d.meta.title));
  assert.deepEqual(normal(back.author), normal(d.meta.author));
  assert.deepEqual(normal(back.affiliation), normal(d.meta.affiliation));
  assert.deepEqual(normal(back.abstract), normal(d.meta.abstract));
  assert.deepEqual(back.keywords, d.meta.keywords);
  assert.deepEqual(back.extra, d.meta.extra);
});
