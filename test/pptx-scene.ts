/**
 * Decks built by hand for the PowerPoint tests: one slide of every layout, every kind of box, and
 * the awkward cases (spans, crops, links, numbers that start again, text without a title).
 *
 * The places are what a slide engine would choose; nothing here measures text.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import type { Block } from "../src/ast.js";
import { type Brand, DEFAULT_BRAND } from "../src/brand.js";
import type { ChartSpec } from "../src/chart.js";
import { Diagnostics } from "../src/diagnostics.js";
import { encodePng } from "../src/raster/png.js";
import type { Bullet, DeckScene, ImageBox, Run, ShapeBox, SlideBox, SlideLayoutName, SlidePara, SlideScene, TableBox, TextBox } from "../src/slides/types.js";
import type { WriteContext } from "../src/write/html.js";

export function context(): WriteContext {
  return {
    doc: { texwright: 1, meta: { keywords: ["slides", "tests & more"] }, blocks: [] },
    numbering: { labels: new Map([["fig:a", { label: "fig:a", kind: "fig", id: "fig-a", number: "3", name: "Figure" }]]), ids: new Set() },
    citations: { rendered: new WeakMap(), bibliography: [] },
    macros: {},
    diagnostics: new Diagnostics(),
    mathCache: new WeakMap(),
  };
}

export const PNG = encodePng(40, 20, new Uint8Array(40 * 20 * 3).map((_, i) => (i * 7) % 256));
/** The smallest JPEG and GIF that say what they are; nothing in the tests decodes them. */
export const GIF = Uint8Array.from(Buffer.from("R0lGODlhAQABAIAAAP///wAAACwAAAAAAQABAAACAkQBADs=", "base64"));
export const SVG = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100"><rect width="200" height="100" fill="#e8eef5"/><circle cx="60" cy="50" r="35" fill="#c2571a"/><path d="M110 80 L150 20 L190 80 Z" fill="#1f3a5f"/></svg>');
export const LOGO = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 40"><path d="M0 40 L20 0 L40 40 Z" fill="#c2571a"/><rect x="50" y="12" width="70" height="16" fill="#1f3a5f"/></svg>');

export function run(text: string, o: Partial<Run> = {}): Run {
  return { text, ...o };
}

export function para(runs: string | Run[], o: Partial<SlidePara> = {}): SlidePara {
  return { runs: typeof runs === "string" ? [{ text: runs }] : runs, level: 0, size: 20, indent: 0, hanging: 0, align: "left", lineSpacing: 1.3, spaceBefore: 0, spaceAfter: 0, ...o };
}

const DOT: Bullet = { kind: "char", char: "•", color: "#c2571a" };

export function item(runs: string | Run[], level = 0, o: Partial<SlidePara> = {}): SlidePara {
  return para(runs, { level, size: level ? 18 : 20, indent: 20 + 20 * level, hanging: 20 * level, spaceBefore: 6, bullet: DOT, ...o });
}

export function numbered(text: string, value: number, level = 0, style?: Bullet["style"], delim?: Bullet["delim"]): SlidePara {
  return item(text, level, { bullet: { kind: "number", value, ...(style ? { style } : {}), ...(delim ? { delim } : {}) } });
}

export function text(id: string, role: TextBox["role"], at: [number, number, number, number], paras: SlidePara[], o: Partial<TextBox> = {}): TextBox {
  const [x, y, w, h] = at;
  return { kind: "text", id, role, x, y, w, h, paras, insets: [0, 0, 0, 0], valign: "top", font: "body", color: "#1d232a", ...o };
}

export const CHARTS: Record<string, ChartSpec> = {
  column: { kind: "column", title: "Revenue", categories: ["Q1", "Q2", "Q3", "Q4"], series: [{ name: "North", values: [12, 15.5, 14, 19] }, { name: "South", values: [8, 9.25, null, 13] }], yLabel: "Million $", xLabel: "Quarter", labels: true, format: "0.0" },
  bar: { kind: "bar", categories: ["A & B", "C", "D"], series: [{ name: "Share", values: [40, 35, 25] }] },
  percent: { kind: "column", stacked: "percent", categories: ["2024", "2025"], series: [{ name: "x", values: [1, 2] }, { name: "y", values: [3, 1] }], labels: true },
  combined: { kind: "column", categories: ["a", "b", "c"], series: [{ name: "Sales", values: [3, 4, 5] }, { name: "Target", values: [4, 4, 4], as: "line" }], legend: "right" },
  line: { kind: "line", categories: ["1", "2", "3"], series: [{ name: "s", values: [1, 3, 2] }], yMin: 0, yMax: 5 },
  area: { kind: "area", stacked: true, categories: ["1", "2", "3"], series: [{ name: "s", values: [1, 3, 2] }, { name: "t", values: [2, 2, 2] }] },
  pie: { kind: "pie", categories: ["One", "Two", "Three"], series: [{ name: "Part", values: [50, 30, 20] }], labels: true, format: "0%" },
  doughnut: { kind: "doughnut", categories: ["One", "Two"], series: [{ name: "Part", values: [70, 30] }] },
  scatter: { kind: "scatter", categories: [], series: [{ name: "Run 1", x: [0.5, 1.5, 3], values: [2, 4, 3] }, { name: "Run 2", x: [1, 2, 4], values: [1, 5, 2] }], xLabel: "Time", yLabel: "Load" },
};

export interface DeckOptions {
  size?: "16:9" | "4:3";
  brand?: Partial<Omit<Brand, "colors" | "slides">> & { colors?: Partial<Brand["colors"]>; slides?: Partial<Brand["slides"]> };
  logo?: boolean;
  /** A whole brand, in place of all of these. */
  full?: Brand;
}

export function brandOf(o: DeckOptions = {}): Brand {
  if (o.full) return o.full;
  const b = o.brand ?? {};
  const logo = { src: "logo.svg", bytes: LOGO, mime: "image/svg+xml", natural: [120, 40] as [number, number], alt: "Acme", width: 90 };
  return {
    ...DEFAULT_BRAND,
    ...b,
    colors: { ...DEFAULT_BRAND.colors, ...b.colors },
    slides: { ...DEFAULT_BRAND.slides, size: o.size ?? "16:9", footer: "Acme Corp, internal", ...b.slides },
    ...(o.logo === false ? {} : { logo }),
  } as Brand;
}

/** A deck that has it all. */
export function richDeck(o: DeckOptions = {}): DeckScene {
  const brand = brandOf(o);
  const { colors, slides: sizes } = brand;
  const W = sizes.size === "4:3" ? 720 : 960;
  const H = 540;
  const M = 48;
  const w = W - 2 * M;
  const half = (w - 32) / 2;
  const right = M + half + 32;
  const slides: SlideScene[] = [];
  const c = { color: colors.text };

  const title = (t: string | Run[], at: [number, number, number, number] = [M, 32, w - 110, 56]): TextBox => text("title", "title", at, [para(t, { size: sizes.titleSize, lineSpacing: 1.15 })].map((p) => ({ ...p, runs: p.runs.map((r) => ({ bold: true, ...r })) })), { font: "heading", color: colors.primary, valign: "middle" });
  const foot = (n: number, dark = false): SlideBox[] => [
    text("footer", "footer", [M, 504, w / 2, 20], [para(sizes.footer ?? "", { size: 11 })], { color: dark ? colors.onPrimary : colors.muted, valign: "middle" }),
    text("slide-number", "slide-number", [W - M - 60, 504, 60, 20], [para(String(n), { size: 11, align: "right" })], { color: dark ? colors.onPrimary : colors.muted, valign: "middle" }),
  ];
  const logo = (): SlideBox[] => {
    const l = brand.logo;
    if (!l) return [];
    const [nw, nh] = l.natural ?? [3, 1];
    return [{ kind: "image", id: "logo", role: "logo", x: W - M - l.width, y: 20, w: l.width, h: (l.width * nh) / nw, bytes: l.bytes, mime: l.mime, natural: [nw, nh], alt: l.alt, overlapOk: true }];
  };
  const bar = (): ShapeBox => ({ kind: "shape", id: "bar", role: "decoration", shape: "rect", x: M, y: 92, w: 60, h: 3, fill: colors.accent, overlapOk: true });
  const image = (id: string, role: ImageBox["role"], at: [number, number, number, number], extra: Partial<ImageBox> = {}): ImageBox => ({ kind: "image", id, role, x: at[0], y: at[1], w: at[2], h: at[3], bytes: PNG, mime: "image/png", natural: [40, 20], alt: 'A "test" picture', ...extra });
  const add = (layout: SlideLayoutName, name: string, boxes: SlideBox[], extra: Partial<SlideScene> = {}): void => {
    slides.push({ number: slides.length + 1, layout, title: name, background: colors.background, boxes, anchors: [], ...extra });
  };
  const n = (): number => slides.length + 1;
  const body: [number, number, number, number] = [M, 112, w, 376];

  add(
    "title",
    "Quarterly review",
    [
      { kind: "shape", id: "band", role: "decoration", shape: "rect", x: 0, y: 500, w: W, h: 40, fill: colors.accent, overlapOk: true },
      text("title", "title", [M, 150, w, 120], [para([run("Quarterly review", { bold: true })], { size: 44, lineSpacing: 1.1 })], { font: "heading", color: colors.onPrimary, valign: "bottom" }),
      text("subtitle", "subtitle", [M, 284, w, 80], [para("Results & outlook", { size: 22 }), para([run("Ann Author", { italic: true })], { size: 18, spaceBefore: 8 })], { color: colors.onPrimary }),
    ],
    { background: colors.primary },
  );
  add("section", "Where we are", [text("title", "title", [M, 180, w, 100], [para([run("Where we are", { bold: true })], { size: 40 })], { font: "heading", color: colors.onPrimary, valign: "bottom" }), text("subtitle", "subtitle", [M, 290, w, 60], [para("Part one", { size: 20 })], { color: colors.onPrimary })], { background: colors.primary });

  const notes: Block[] = [
    { t: "Para", content: [{ t: "Text", text: "Start with the " }, { t: "Strong", content: [{ t: "Text", text: "main" }] }, { t: "Text", text: " point, " }, { t: "Emph", content: [{ t: "Text", text: "slowly" }] }, { t: "Text", text: ". See " }, { t: "Link", url: "https://example.com/a?b=1&c=2", content: [{ t: "Text", text: "the source" }] }, { t: "Text", text: " and " }, { t: "Ref", label: "fig:a", style: "auto" }, { t: "Text", text: ": " }, { t: "Math", tex: "\\frac{a+1}{2}" }] },
    { t: "List", ordered: true, tight: true, items: [[{ t: "Plain", content: [{ t: "Text", text: "First" }] }, { t: "List", ordered: false, tight: true, items: [[{ t: "Plain", content: [{ t: "Text", text: "Nested" }] }]] }], [{ t: "Plain", content: [{ t: "Text", text: "Second" }] }]] },
    { t: "CodeBlock", text: "a < b\n  c" },
  ];
  add(
    "content",
    "All kinds of text",
    [
      title("All kinds of text"),
      bar(),
      ...logo(),
      text("body", "body", body, [
        item([run("Plain, "), run("bold", { bold: true }), run(", "), run("italic", { italic: true }), run(", "), run("underlined", { underline: true }), run(", "), run("struck", { strike: true }), run(", "), run("code()", { mono: true, highlight: colors.surface }), run(", H"), run("2", { script: "sub", size: 13 }), run("O and x"), run("2", { script: "super", size: 13 })]),
        item([run("A "), run("web link", { link: { url: "https://example.com/päth?q=a b&r=<1>" }, color: colors.link }), run(", a "), run("link to slide 5", { link: { slide: 5 }, color: colors.link }), run(", "), run("Small Caps", { smallCaps: true })], 1),
        item([run("Two lines"), run("", { lineBreak: true }), run("in one item, in "), run("colour", { color: colors.accent })], 1),
        numbered("One", 1),
        numbered("Two", 2),
        item("Between", 1),
        numbered("Three", 3),
        para("A paragraph without a bullet, justified.", { align: "justify", spaceBefore: 10 }),
        numbered("Eight", 8, 0, "lower-alpha", ")"),
        numbered("Nine", 9, 0, "lower-alpha", ")"),
        para([], { size: 12 }),
        para([run("Einstein: "), run("E = mc^2", { math: "E = mc^2" })]),
      ], c),
      ...foot(n()),
    ],
    { notes },
  );
  add("content", "Shrunken text", [title("Shrunken text"), bar(), ...logo(), text("body", "body", body, [item("Twenty points become sixteen", 0, { size: 16, indent: 16, hanging: 0 }), item("And eighteen", 1, { size: 14.4, indent: 32, hanging: 16 }), para("let x = 1;\nreturn x;", { kind: "code", size: 12.8, spaceBefore: 8 })], { ...c, scale: 0.8 }), ...foot(n())], { notes: [{ t: "Para", content: [{ t: "Text", text: "Only one note." }] }] });
  add("two-column", "Two columns", [title("Two columns"), bar(), ...logo(), text("left", "left", [M, 112, half, 376], [item("Left one"), item("Left two")], c), text("right", "right", [right, 112, half, 376], [item("Right one"), item("Deeper", 1), item("Deepest", 2, { size: 16 })], c), ...foot(n())]);
  const side = (id: string, role: TextBox["role"], x: number, t: string): TextBox => text(id, role, [x, 112, half, 32], [para([run(t, { bold: true })], { size: 20 })], { font: "heading", color: colors.primary, valign: "bottom" });
  add("comparison", "Before and after", [title("Before and after"), ...logo(), side("left-title", "left-title", M, "Before"), text("left", "left", [M, 152, half, 336], [item("Slow")], c), side("right-title", "right-title", right, "After"), text("right", "right", [right, 152, half, 336], [item("Fast")], c), { kind: "shape", id: "divider", role: "decoration", shape: "line", x: M + half + 16, y: 116, w: 0, h: 360, stroke: { color: colors.rule, width: 1 }, overlapOk: true }, ...foot(n())]);
  add("image", "One picture", [title("One picture"), ...logo(), image("media", "media", [M + 100, 112, w - 200, 330], { crop: [0.1, 0, 0.05, 0.25] }), text("caption", "caption", [M, 450, w, 26], [para("Figure 1: a caption", { size: 16, align: "center" })], { color: colors.muted }), ...foot(n())]);
  add("image-text", "Picture and text", [title("Picture and text"), ...logo(), text("body", "body", [M, 112, half, 376], [item("Text beside a drawing")], c), image("media", "media", [right, 160, half, half / 2], { bytes: SVG, mime: "image/svg+xml", natural: [200, 100], alt: "A drawing" }), ...foot(n())]);

  const cell = (t: string, extra: Partial<TableBox["rows"][number]["cells"][number]> = {}, align: SlidePara["align"] = "left", more: Partial<Run> = {}): TableBox["rows"][number]["cells"][number] => ({ paras: [para([run(t, more)], { size: 16, align })], valign: "middle", ...extra });
  const head = (t: string, extra = {}): TableBox["rows"][number]["cells"][number] => cell(t, { fill: colors.primary, color: colors.onPrimary, ...extra }, "left", { bold: true });
  const fourth = w / 4;
  add("table", "A table", [
    title("A table"),
    ...logo(),
    {
      kind: "table",
      id: "table",
      role: "media",
      x: M,
      y: 120,
      w,
      h: 176,
      columns: [fourth, fourth, fourth, fourth],
      padding: [5, 9],
      rule: { color: colors.rule, width: 0.75 },
      rows: [
        { height: 32, header: true, cells: [head("Region", { rowspan: 2 }), head("Sales", { colspan: 2 }), head("Note")] },
        { height: 32, header: true, cells: [head("2024"), head("2025"), head("")] },
        { height: 56, header: false, cells: [cell("North", { rowspan: 2, fill: colors.surface }), cell("12.5", {}, "right"), cell("14.0", {}, "right"), cell("All of it & more")] },
        { height: 56, header: false, cells: [cell("Both years: none", { colspan: 3 }, "center", { italic: true })] },
      ],
    },
    text("caption", "caption", [M, 310, w, 24], [para("Table 1: sales by region", { size: 16, align: "center" })], { color: colors.muted }),
    ...foot(n()),
  ]);
  for (const [name, chart] of Object.entries(CHARTS)) {
    add("chart", `Chart: ${name}`, [title(`Chart: ${name}`), ...logo(), image("media", "media", [M, 112, w, 376], { bytes: SVG, mime: "image/svg+xml", natural: [200, 100], alt: `The ${name} chart`, chart }), ...foot(n())]);
  }
  add("quote", "", [text("quote", "quote", [M + 60, 140, w - 120, 180], [para([run("Simple things should be simple, complex things should be possible.", { italic: true })], { size: 30, lineSpacing: 1.25 })], { font: "heading", color: colors.primary, valign: "bottom" }), text("attribution", "attribution", [M + 60, 336, w - 120, 28], [para("Alan Kay", { size: 18 })], { color: colors.muted }), ...foot(n())]);
  add("statement", "Seven in ten decks are never opened again", [text("title", "title", [M, 170, w, 160], [para([run("Seven in ten decks are never opened again", { bold: true })], { size: 40, align: "center", lineSpacing: 1.15 })], { font: "heading", color: colors.primary, valign: "middle" }), ...foot(n())]);
  add("section", "Appendix", [text("title", "title", [M, 180, w, 100], [para([run("Appendix", { bold: true })], { size: 40 })], { font: "heading", color: colors.onPrimary, valign: "bottom" })], { background: colors.primary });
  add("content", "Formulas and shapes", [
    title("Formulas and shapes"),
    bar(),
    ...logo(),
    { kind: "shape", id: "panel", role: "decoration", shape: "round-rect", x: M, y: 120, w: half, h: 120, fill: colors.surface, stroke: { color: colors.rule, width: 1 }, radius: 8, overlapOk: true },
    text("body", "body", [M + 12, 128, half - 24, 104], [para("Text on a panel", { size: 18 })], c),
    { kind: "math", id: "math", role: "body", x: right, y: 120, w: half, h: 90, tex: "\\sum_{i=1}^{n} x_i^2 = \\frac{\\sqrt{a}}{b}", size: 24, color: colors.text, number: "1" },
    { kind: "shape", id: "circle", role: "body", shape: "ellipse", x: right, y: 250, w: 100, h: 100, fill: colors.accent },
    { kind: "shape", id: "line", role: "decoration", shape: "line", x: M, y: 380, w, h: 0, stroke: { color: colors.primary, width: 2 }, overlapOk: true },
    text("body-2", "body", [M, 400, w, 60], [para([run("A callout with an edge")], { size: 16 })], { ...c, fill: colors.surface, stroke: { color: colors.accent, width: 1 }, radius: 6, insets: [8, 12, 8, 12], valign: "middle" }),
    ...foot(n()),
  ]);
  add("blank", "", [image("media", "media", [0, 0, W, H], { bytes: GIF, mime: "image/gif", natural: [1, 1], alt: "A full-slide photograph" })]);
  add("content", "Off the usual places", [title("Off the usual places", [M, 60, w - 110, 56]), ...logo(), text("body", "body", [M, 150, w, 300], [item("Moved down")], c), ...foot(n())], { continued: 2 });
  return { width: W, height: H, brand, title: "Quarterly review", author: "Ann Author", lang: "en", macros: {}, slides };
}
