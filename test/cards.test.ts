/**
 * Figures, cards and steps (`::: stats`, `::: cards`, `::: steps`), dark slides, the footer from
 * the front matter, and slides that use the room they have.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { type Block, plainText } from "../src/ast.js";
import { check, convert } from "../src/index.js";
import { contrastOf } from "../src/slides/color.js";
import type { ShapeBox, SlideScene, TextBox } from "../src/slides/types.js";
import { memoryContext } from "../src/parse/context.js";
import { parseMarkdown } from "../src/parse/markdown.js";
import { template } from "../src/templates.js";
import { cardColumns, cardsOf, perRow } from "../src/transform/cards.js";
import { checkDocx } from "./docx-validator.js";
import { validatePptx } from "./pptx-validate.js";
import { unzip } from "./pptx-read.js";
import { boxes, build, slideText, textOf } from "./slides-kit.js";

type DivBlock = Extract<Block, { t: "Div" }>;
const div = (source: string): DivBlock => parseMarkdown(source, memoryContext()).blocks[0] as DivBlock;
/** Headline and text of each card. */
const read = (source: string): string[][] | undefined => cardsOf(div(source))?.cards.map((c) => [plainText(c.head), c.blocks.map((b) => plainText("content" in b && Array.isArray(b.content) ? (b.content as never) : [])).join("|")]);
const cards = (s: SlideScene): TextBox[] => boxes(s, "card") as TextBox[];
const slide = (body: string): ReturnType<typeof build> => build(`---\nslides: true\n---\n\n## One\n\n${body}\n`);

describe("cards: taking a list apart", () => {
  it("the bold words an item starts with are its headline", () => {
    assert.deepEqual(read("::: cards\n- **Demand falls:** we sell ahead\n- **Oven breaks** a contract covers it\n- **Costs rise**\n  \n  We check prices\n:::\n"), [["Demand falls", "we sell ahead"], ["Oven breaks", "a contract covers it"], ["Costs rise", "We check prices"]]);
  });

  it("a stop that is part of a word stays", () => {
    assert.deepEqual(read("::: stats\n- **11 a.m.** sold out\n- **Done.** All of it\n:::\n"), [["11 a.m.", "sold out"], ["Done", "All of it"]]);
  });

  it("a figure is found when the label comes first, and when nothing is bold", () => {
    assert.deepEqual(read("::: stats\n- Revenue: **$310k**\n- 62% gross margin\n- 210 customers\n:::\n"), [["$310k", "Revenue"], ["62%", "gross margin"], ["210", "customers"]]);
  });

  it("headings with text under them are cards too", () => {
    assert.deepEqual(read("::: steps\n### First\n\nOrder it.\n\n### Then\n\nUse it.\n:::\n"), [["First", "Order it."], ["Then", "Use it."]]);
  });

  it("anything else stays what it was", () => {
    for (const s of ["::: stats\nJust text.\n:::\n", "::: cards\n:::\n", "::: columns\n- a\n- b\n:::\n", "::: cards\n- [ ] a\n- [x] b\n:::\n", `::: cards\n${"- **a** b\n".repeat(13)}:::\n`]) assert.equal(read(s), undefined, s);
  });

  it("rows are even where they can be", () => {
    assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 12].map((n) => perRow(n, "cards")), [1, 2, 3, 4, 3, 3, 4, 4, 3, 4]);
    assert.equal(perRow(4, "stats", 2), 2);
    const rows = cardColumns(div(`::: cards\n${"- **a** b\n".repeat(4)}:::\n`))!;
    assert.deepEqual(rows.map((r) => (r as DivBlock).blocks.length), [3, 3]);
  });
});

describe("cards: on slides", () => {
  it("figures share a size, a height and a baseline, inside the slide", () => {
    const { slides, codes } = slide("::: stats\n- **$310,000** revenue\n- **62%** gross margin, before rent and pay and everything else that comes off it\n- **4** years\n:::");
    const list = cards(slides[0]!);
    assert.equal(list.length, 3);
    assert.equal(new Set(list.map((b) => b.y)).size, 1);
    assert.equal(new Set(list.map((b) => b.h)).size, 1);
    assert.equal(new Set(list.map((b) => b.insets[0])).size, 1);
    assert.equal(new Set(list.map((b) => b.paras[0]!.size)).size, 1);
    assert.ok(list[0]!.paras[0]!.size > 1.5 * list[0]!.paras[1]!.size);
    assert.ok(list.every((b) => b.contentHeight! <= b.h + 0.01));
    assert.deepEqual(codes, []);
  });

  it("a long figure makes all of them smaller, not two lines", () => {
    const { slides } = slide("::: stats\n- **about $1,310,000,000** revenue\n- **62%** margin\n- **4** years\n- **9** shops\n:::");
    const [a, b] = cards(slides[0]!);
    assert.equal(a!.paras[0]!.size, b!.paras[0]!.size);
    assert.ok(a!.paras[0]!.size < 40);
  });

  it("steps are numbered from the list's start and joined within a row", () => {
    const { slides } = slide(`::: steps\n3. **Order** it\n4. **Install** it\n5. **Use** it\n:::`);
    const s = slides[0]!;
    assert.deepEqual(cards(s).filter((b) => b.fill).map(textOf), ["3", "4", "5"]);
    const lines = s.boxes.filter((b): b is ShapeBox => b.kind === "shape" && b.shape === "line");
    assert.equal(lines.length, 2);
  });

  it("too many words for one slide go on as text, with nothing lost", () => {
    const long = "word ".repeat(120).trim();
    const { slides, codes } = slide(`::: cards\n- **First** ${long} one\n- **Second** ${long} two\n- **Third** ${long} three\n:::`);
    const text = slides.map(slideText).join("\n");
    assert.ok(slides.length > 1);
    for (const w of ["First", "Second", "Third", "one", "two", "three"]) assert.match(text, new RegExp(`\\b${w}\\b`));
    assert.ok(codes.includes("SLD004"));
  });

  it("a picture or a table in a card is a panel in a column", () => {
    const { slides } = slide("::: cards\n- **A**\n\n  | x | y |\n  |---|---|\n  | 1 | 2 |\n- **B**\n\n  Text\n:::");
    assert.ok(slides[0]!.boxes.some((b) => b.kind === "table"));
    assert.match(slideText(slides[0]!), /B/);
  });

  it("in a narrow column they stand under each other", () => {
    const { slides, codes } = slide("::: columns\n::: {.column width=70%}\nText\n:::\n::: {.column width=30%}\n::: stats\n- **1** a\n- **2** b\n- **3** c\n:::\n:::\n:::");
    const list = cards(slides[0]!);
    assert.equal(list.length, 3);
    assert.ok(new Set(list.map((b) => b.y)).size > 1);
    assert.ok(!codes.some((c) => c === "SLD001" || c === "SLD002"));
  });
});

describe("slides: dark, footer, room", () => {
  it(".dark sets one slide on the main color, everything on it readable, and the next as before", () => {
    const { slides, codes } = build(`---\nslides: true\n---\n\n## Ask {.dark}\n\n::: stats\n- **1** a\n- **2** b\n:::\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\n[link](https://example.com) and \`code\`\n\n## After\n\nText\n`);
    assert.equal(slides[0]!.background, "#1f3a5f");
    assert.equal(slides[1]!.background, "#ffffff");
    for (const s of slides) for (const b of s.boxes) if (b.kind === "text") assert.ok(contrastOf(b.color, b.fill ?? s.background) >= 4.5, `${b.id} ${b.color}`);
    assert.ok(!codes.includes("A11Y002"), codes.join());
  });

  it("the front matter's footer stands on the slides", async () => {
    const r = await convert({ source: "---\nslides: true\nfooter: All figures are estimates\n---\n\n## One\n\nText\n", to: "pptx" });
    assert.ok(r.ok && r.data);
    assert.ok(Buffer.from(r.data as Uint8Array).length > 0);
    const d = check({ source: "---\nslides: true\nfooter: All figures are estimates\n---\n\n## One\n\nText\n" });
    assert.deepEqual(d.diagnostics, []);
  });

  it("a few short points are set larger, a full slide is not, and a brand's body size is kept", () => {
    const size = (body: string, brand = {}): number => (boxes(build(`---\nslides: true\n---\n\n## One\n\n${body}\n`, { brand }).slides[0]!, "body")[0] as TextBox).paras[0]!.size;
    assert.ok(size("- a\n- b\n- c") > 20);
    assert.ok(size("- a line that says something\n".repeat(11)) <= 20);
    assert.equal(size("- a\n- b\n- c", { bodyGiven: true }), 20);
  });
});

describe("cards: other outputs", () => {
  const source = "::: stats\n- **$310,000** revenue\n- **62%** margin\n:::\n\n::: steps\n1. **Order** the oven\n2. **Install** it\n:::\n";

  it("Word stands them in columns, and the file is valid", async () => {
    const r = await convert({ source, to: "docx" });
    assert.ok(r.ok, JSON.stringify(r.diagnostics));
    assert.deepEqual(checkDocx(r.data as Uint8Array).problems, []);
  });

  it("the web page draws a grid with the numbers in it", async () => {
    const r = await convert({ source, to: "html" });
    const html = String(r.data);
    assert.match(html, /class="tw-cards tw-stats" style="--n:2"/);
    assert.match(html, /<ol class="tw-cards tw-steps"/);
    assert.match(html, /<p class="tw-card-head">\$310,000<\/p>/);
  });

  it("Markdown keeps them as they were written", async () => {
    const r = await convert({ source, to: "md" });
    assert.match(String(r.data), /::: stats\n- \*\*\$310,000\*\* revenue/);
    assert.match(String(r.data), /::: steps\n1\. \*\*Order\*\* the oven/);
  });

  it("PowerPoint gets shapes with text in them, on dark slides too", async () => {
    const dark = "\n## Ask {.dark}\n\n::: stats\n- **1** a\n- **2** b\n:::\n\n```chart\ntype: column\nx: [Q1, Q2]\nseries: {North: [1, 2]}\n```\n";
    const r = await convert({ source: `## One\n\n${source}${dark}`, to: "pptx" });
    assert.deepEqual(validatePptx(r.data as Uint8Array), []);
    const files = unzip(r.data as Uint8Array);
    const xml = (n: number): string => Buffer.from(files.get(`ppt/slides/slide${n}.xml`)!).toString("utf8");
    assert.match(xml(1), /<a:t>\$310,000<\/a:t>/);
    assert.ok(![...files.keys()].some((f) => /ppt\/media\//.test(f)));
    const chart = Buffer.from([...files].find(([f]) => /charts\/chart\d+\.xml$/.test(f))![1]).toString("utf8");
    assert.ok(!/<c:txPr>(?:(?!<\/c:txPr>)[\s\S])*<a:schemeClr val="tx1"/.test(chart) || /<p:clrMapOvr><a:overrideClrMapping/.test(xml(2)), "the chart's labels are light on the dark slide");
  });

  it("the pitch template has nothing to report", () => {
    const t = template("pitch")!;
    const r = check({ source: t.text });
    assert.deepEqual(r.diagnostics.map((d) => `${d.code} ${d.message}`), []);
  });
});
