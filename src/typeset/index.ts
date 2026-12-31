/**
 * The native PDF writer: typesets the document, breaks it into pages until
 * page references settle, and serializes the result. No browser involved.
 */

import { buildDate } from "../util/clock.js";
import { documentTitle, type Document, type Inline, type Pos, plainText } from "../ast.js";
import { Diagnostics } from "../diagnostics.js";
import { type AnchorInfo, type HNode, type Page, type PageMarks, buildPages, glue, hpack, kern, layoutUntilStable, shapeText, shipout } from "../layout/index.js";
import type { ShipOptions } from "../layout/shipout.js";
import type { HBox } from "../layout/types.js";
import type { PdfDocumentWriter } from "../pdf/api.js";
import { createPdfWriter } from "../pdf/writer.js";
import type { Numbering } from "../transform/numbering.js";
import type { ImagePolicy } from "../write/assets.js";
import type { CitationOutput } from "../write/html.js";
import { withDocumentFonts } from "./brandfonts.js";
import { type Brand, brandRgb } from "../brand.js";
import { type InlineState, type Theme, brandedTheme, geometry, lengthPt, sideways, textStyle, theme as loadTheme } from "./style.js";
import type { Dress } from "../layoutopts.js";
import { parseMicrotype } from "../layout/microtype.js";
import { type LayoutNote, Typesetter } from "./typesetter.js";
import { contrast, lintFloats, lintLayout } from "../lint.js";
import { tagBox, tagOf } from "../layout/tags.js";
import type { VNode } from "../layout/types.js";
import { place } from "../quality/findings.js";
import { type Inspection, type PageGeometry, inspectPages } from "../quality/inspect.js";

export { PAPER, geometry, lengthPt, theme } from "./style.js";
export { Typesetter } from "./typesetter.js";

export interface PdfLayoutOptions {
  theme: string;
  paper: string;
  landscape: boolean;
  margin: string;
  pageNumbers?: "center" | "right" | "none";
  /** Text at the top right of every page (running head). */
  header?: string;
  /** Text at the bottom left of every page. */
  footer?: string;
  images: ImagePolicy;
  /** Upper bound on layout passes while page references settle. */
  maxPasses?: number;
  /** Body size in points; the theme scales to it. */
  fontSize?: number;
  /** Colors, faces and logo over the theme's; none when absent. */
  brand?: Brand;
  /** Alignment, rules and page border over the theme's. */
  dress?: Dress;
  /** Fit what does not fit without changing the text (default on). */
  layoutRepair?: boolean;
  /** Write the structure tree that assistive technology reads (default on). */
  tagged?: boolean;
}

export interface PdfInput {
  doc: Document;
  numbering: Numbering;
  citations: CitationOutput;
  macros: Record<string, string>;
  diagnostics: Diagnostics;
}

export interface PdfResult {
  bytes: Uint8Array;
  pageCount: number;
  passes: number;
  /** Where every anchor (heading, figure, table, equation id) landed. */
  anchors: ReadonlyMap<string, AnchorInfo>;
}

/** The document's own paragraph indent and spacing (\setlength{\parindent}{0pt}, front matter `parindent`), over the theme's. */
function paragraphShape(t: Theme, extra: Record<string, unknown> | undefined): Theme {
  const len = (v: unknown): number => {
    if (typeof v !== "string" && typeof v !== "number") return Number.NaN;
    const s = String(v).trim();
    const em = /^(-?\d*\.?\d+)\s*(em|ex)$/.exec(s);
    if (em) return Number(em[1]) * t.size * (em[2] === "ex" ? 0.43 : 1);
    return /^-?\d*\.?\d+$/.test(s) && Number(s) === 0 ? 0 : lengthPt(s, Number.NaN);
  };
  const indent = len(extra?.parindent);
  const skip = len(extra?.parskip);
  let out = t;
  if (Number.isFinite(indent) && indent >= 0 && indent < 200) out = { ...out, parIndent: indent };
  if (Number.isFinite(skip) && skip >= 0 && skip < 100) out = { ...out, parSkip: { ...out.parSkip, width: skip } };
  return out;
}

/** The document's microtype setting (front matter `microtype`, LaTeX's microtype options) over the theme's; unusable values are OPT001 in layoutopts.ts. */
function withMicrotype(t: Theme, extra: Record<string, unknown> | undefined): Theme {
  if (extra?.microtype === undefined) return t;
  const m = parseMicrotype(extra.microtype, t.microtype);
  return m === undefined ? t : { ...t, microtype: m };
}

/** No pages known yet (the first layout pass), noting whether anything asked for one. */
class PageProbe extends Map<string, AnchorInfo> {
  constructor(private readonly onRead: () => void) {
    super();
  }

  override get(key: string): AnchorInfo | undefined {
    this.onRead();
    return super.get(key);
  }
}

/** From the running head to the text. */
const HEADER_SEP = 25;

/** The logo as an image the typesetter can load, at the brand's width or as large as the top margin leaves room for. */
function logoBox(brand: Brand, top: number): { src: string; width: number; height: number } | undefined {
  const onDark = contrast(brandRgb(brand.colors.background), [1, 1, 1]) > 4.5;
  const l = (onDark && brand.logoOnDark) || brand.logo;
  if (!l?.natural) return undefined;
  const height = Math.min(Math.max(10, Math.min(40, top - HEADER_SEP - 14)), (l.width * l.natural[1]) / l.natural[0]);
  return { src: `data:${l.mime};base64,${Buffer.from(l.bytes).toString("base64")}`, width: (height * l.natural[0]) / l.natural[1], height };
}

/** Pages laid out until their page references settle, ready to ship to a writer. */
export interface LaidOutPages {
  /** A sideways page carries its own size, for shipout(). */
  pages: (Page & Partial<PageGeometry>)[];
  /** Layout passes it took. */
  passes: number;
  /** Page size and margins for shipout(). */
  ship: PageGeometry & Pick<ShipOptions, "ink" | "background" | "frame">;
  /** Where every anchor landed. */
  anchors: ReadonlyMap<string, AnchorInfo>;
  /** What was drawn where (elements only when asked for). */
  inspection: Inspection;
}

/** What a repair round changes in the page builder's settings. */
interface Tweak {
  /** Factor on the space between paragraphs, headings and displays (not between lines). */
  skips?: number;
  /** Extra height of the text area, taken from the bottom margin (LaTeX's \enlargethispage). */
  extra?: number;
  /** Headings (by source place) that start a page. */
  breakBefore?: ReadonlySet<string>;
  /** Largest share of a page floats may take at its top. */
  topFraction?: number;
}

/** A page this empty at the end of a document, or before a page break in it, in lines, is pulled back when a small tightening does it. */
const SHORT_LAST_PAGE = 2;

const placeKey = (pos: Pos | undefined): string => (pos ? `${pos.file ?? ""}:${pos.line}:${pos.col}` : "");

/** The number of lines on each page that holds only the line or two left over from the page before. */
function shortPages(pages: readonly Page[]): number[] {
  return pages.flatMap((p, k) => {
    if (k === 0 || pages[k - 1]!.ended || !(p.ended || k === pages.length - 1)) return [];
    const lines = linesOn(p);
    return lines > 0 && lines <= SHORT_LAST_PAGE ? [lines] : [];
  });
}

/** Lines of text on a page when that is all it holds, else Infinity. */
function linesOn(last: Page): number {
  if (!last.text || last.floats || last.footnotes) return Infinity;
  let lines = 0;
  for (const c of last.text.children) {
    if (c.t !== "hbox" && c.t !== "vbox" && c.t !== "image" && c.t !== "drawing" && c.t !== "rule") continue;
    const kind = tagOf(c)?.kind;
    if (kind !== "text" && kind !== "bibliography") return Infinity;
    lines++;
  }
  return lines;
}

/** Headings left at the foot of a page with nothing after them there. */
function strandedHeadings(pages: readonly Page[]): Set<string> {
  const out = new Set<string>();
  pages.forEach((p, k) => {
    if (k === pages.length - 1 || !p.text) return;
    const boxes = p.text.children.filter((c) => c.t === "hbox" || c.t === "vbox" || c.t === "image" || c.t === "drawing");
    let first = boxes.length;
    while (first > 0 && tagOf(boxes[first - 1]!)?.kind === "heading") first--;
    // A page that is nothing but headings stays: moving them would only repeat it.
    if (first === 0 || first === boxes.length) return;
    const pos = tagOf(boxes[first]!)?.pos;
    if (pos) out.add(placeKey(pos));
  });
  return out;
}

/**
 * Typesets the document and breaks it into pages, repeating until page
 * references settle; layout problems go to the diagnostics. Images are
 * registered with `writer`, which the pages must then be shipped to.
 */
export function layoutPages(input: PdfInput, o: PdfLayoutOptions, writer: PdfDocumentWriter, opts: { elements?: boolean } = {}): LaidOutPages {
  const { doc, diagnostics } = input;
  const { frame, ...aligned } = o.dress ?? {};
  const base = { ...loadTheme(o.theme, o.fontSize), ...aligned };
  const t = withMicrotype(paragraphShape(withDocumentFonts(o.brand ? brandedTheme(base, o.brand) : base, doc.meta.extra, o.images, diagnostics), doc.meta.extra), doc.meta.extra);
  const g = geometry(o.paper, o.landscape, o.margin);
  const imageCache = new Map<string, HNode | null>();
  const small: InlineState = { bold: false, italic: false, mono: false, sans: false, size: t.smallSize, smallCaps: false };
  const muted: InlineState = { ...small, color: t.mutedColor ?? [0.4, 0.4, 0.4] };
  const pageNumbers = o.pageNumbers ?? t.pageNumbers;

  const line = (text: string, state: InlineState): HNode[] => shapeText(text, textStyle(t, state));
  const repair = o.layoutRepair !== false;
  const turned = sideways(g);

  // The logo sits at the right of the running head, no taller than the head margin allows; the text then goes left.
  const mark = o.brand?.logo && logoBox(o.brand, g.top);
  let logo: HNode | undefined;
  const running = (): HNode[] => (o.header ? [tagBox(hpack(line(o.header, muted)).box, { kind: "header" })] : []);
  const header = mark
    ? (_n: number, _marks: PageMarks, width: number): HBox => hpack([...running(), glue(0, 1, 0, 1), ...(logo ? [tagBox(hpack([logo]).box, { kind: "header" })] : [])], { width }).box
    : o.header
      ? (_n: number, _marks: PageMarks, width: number): HBox => hpack([glue(0, 1, 0, 1), ...running()], { width }).box
      : undefined;
  const footer = (n: number, _marks: PageMarks, width: number): HBox | undefined => {
    const full = (children: HNode[]): HBox => hpack(children, { width }).box;
    const left = o.footer ? tagBox(hpack(line(o.footer, muted)).box, { kind: "footer" }) : undefined;
    if (pageNumbers === "none" && !left) return undefined;
    const num = pageNumbers === "none" ? [] : [tagBox(hpack(line(String(n), { ...small, size: t.size })).box, { kind: "footer", id: "page number" })];
    const children: HNode[] = [];
    if (left) children.push(left, kern(-left.width));
    if (pageNumbers === "center") children.push(glue(0, 1, 0, 1), ...num, glue(0, 1, 0, 1));
    else children.push(glue(0, 1, 0, 1), ...num);
    return full(children);
  };

  interface Built extends ReturnType<typeof buildPages> {
    repairs: LayoutNote[];
    problems: LayoutNote[];
  }
  // A first pass that never looked up a page number (no \pageref, contents or page count) would be
  // typeset the same again: later passes, and repair rounds, reuse its list.
  let once: { list: VNode[]; repairs: LayoutNote[]; problems: LayoutNote[] } | undefined;
  let pagesRead = false;
  const typeset = (known: ReadonlyMap<string, AnchorInfo> | undefined) => {
    if (once && !pagesRead) return once;
    const repairs: LayoutNote[] = [];
    const problems: LayoutNote[] = [];
    const ts = new Typesetter({
      doc,
      numbering: input.numbering,
      citations: input.citations,
      macros: input.macros,
      diagnostics,
      theme: t,
      geometry: g,
      images: o.images,
      writer,
      pages: known ?? new PageProbe(() => (pagesRead = true)),
      imageCache,
      repair,
      repairs,
      problems,
    });
    if (mark) logo ??= ts.logo(mark.src, mark.width, mark.height);
    return (once = { list: ts.document(), repairs, problems });
  };
  const attempt = (w: Tweak, start?: ReadonlyMap<string, AnchorInfo>) => {
    let first: Built | undefined;
    const build = (known: ReadonlyMap<string, AnchorInfo> | undefined, pass: number): Built => {
      if (pass === 2 && first && !pagesRead) return first;
      const { list, repairs, problems } = typeset(known ?? start);
      const skips = w.skips ?? 1;
      const items = skips === 1 ? list : list.map((n): VNode => (n.t === "glue" && n.width > 0 && (n.stretch || n.shrink) ? { ...n, width: n.width * skips } : n));
      const noted = repairs.length;
      const result = buildPages(items, {
        textHeight: g.textHeight + (w.extra ?? 0),
        textWidth: g.textWidth,
        topSkip: t.size,
        maxDepth: t.size * 0.45,
        raggedBottom: true,
        floats: w.topFraction ? { topFraction: w.topFraction } : undefined,
        footnotes: { ruleColor: t.ruleColor, baselineSkip: t.footnoteSize * 1.22, lineSkip: 1, lineSkipLimit: 0 },
        header,
        footer,
        headerSep: HEADER_SEP,
        footerSep: 30 - (w.extra ?? 0),
        sideways: { textHeight: turned.textHeight, textWidth: turned.textWidth },
        split: repair,
        breakBefore: w.breakBefore?.size ? (n) => tagOf(n)?.kind === "heading" && w.breakBefore!.has(placeKey(tagOf(n)!.pos)) : undefined,
      });
      for (const d of result.divided) d.used?.();
      // Notes made while pages were built belong to this build alone.
      const mine = { ...result, repairs: repairs.slice(), problems };
      repairs.length = noted;
      if (pass === 1) first = mine;
      return mine;
    };
    return layoutUntilStable(build, o.maxPasses ?? 4);
  };

  let best = attempt({});
  const extra: LayoutNote[] = [];
  if (repair) {
    // Each round is judged by the lint that would report on it, and kept only when nothing gets worse.
    const trouble = (b: typeof best): number => {
      const scratch = new Diagnostics();
      lintLayout(b.result.pages, b.result.anchors, doc, g.textWidth, scratch);
      return scratch.items.length + b.result.overfull.filter((p) => p.amount > 1).length + b.result.warnings.length + strandedHeadings(b.result.pages).size;
    };
    let tweak: Tweak = {};
    const take = (w: Tweak, better: (b: typeof best) => boolean): boolean => {
      const next = attempt(w, best.result.anchors);
      if (!next.stable || !better(next)) return false;
      best = next;
      tweak = w;
      return true;
    };
    const stranded = strandedHeadings(best.result.pages);
    if (stranded.size) {
      const before = trouble(best);
      if (take({ ...tweak, breakBefore: stranded }, (b) => trouble(b) < before)) extra.push({ message: `${stranded.size === 1 ? "A heading" : `${stranded.size} headings`} moved to the next page from the foot of one` });
    }
    const drifted = (b: typeof best): number => {
      const scratch = new Diagnostics();
      lintFloats(b.result.pages, b.result.anchors, doc, scratch);
      return scratch.items.length;
    };
    const drift = drifted(best);
    if (drift) {
      const before = trouble(best);
      const pagesBefore = best.result.pages.length;
      if (take({ ...tweak, topFraction: 0.92 }, (b) => drifted(b) < drift && trouble(b) <= before && b.result.pages.length <= pagesBefore + 1)) extra.push({ message: "More of each page given to figures and tables, to keep them near their references" });
    }
    const short = shortPages(best.result.pages);
    if (short.length) {
      const before = trouble(best);
      let left = short.length;
      let used: { skips: number; extra?: number } | undefined;
      for (const w of [{ skips: 0.9 }, { skips: 0.8 }, { skips: 0.8, extra: t.baselineSkip }]) {
        const count = best.result.pages.length;
        if (!take({ ...tweak, ...w }, (b) => b.result.pages.length < count && shortPages(b.result.pages).length < left && trouble(b) <= before)) continue;
        used = w;
        left = shortPages(best.result.pages).length;
        if (!left) break;
      }
      if (used) {
        const held = short.length - left > 1 ? `${short.length - left} pages held one or two lines each` : `A page held ${Math.max(...short) === 1 ? "one line" : "one or two lines"}`;
        extra.push({ message: `${held}: pulled back by ${used.extra ? "one more line a page and " : ""}${Math.round((1 - used.skips) * 100)}% less space between paragraphs` });
      }
    }
  }

  const { result, passes, stable } = best;
  if (!stable) diagnostics.add("PDF002", `Page numbers still changed after ${passes} layout passes`, undefined, { hint: "References near page breaks can flip between two pages; rewording nearby text usually settles them" });
  for (const p of result.overfull) {
    if (p.amount > 1) place(diagnostics.add("LAY001", `Page ${p.page} is ${p.amount.toFixed(1)}pt taller than the text area`, undefined, { hint: "Something that cannot be split (a table, figure or formula) is taller than a page" }), { page: p.page, measured: { over: Math.round(p.amount * 10) / 10, side: "bottom", ...(p.amount > g.bottom ? { cutOff: Math.round((p.amount - g.bottom) * 10) / 10 } : {}) } });
  }
  for (const w of result.warnings) diagnostics.add("LAY001", w);
  lintLayout(result.pages, result.anchors, input.doc, g.textWidth, diagnostics);

  const margins = { top: g.top, left: g.left, right: g.right, bottom: g.bottom };
  const head = mark ? HEADER_SEP + mark.height : undefined;
  const upright: PageGeometry = { pageWidth: g.pageWidth, pageHeight: g.pageHeight, margins, ...(head ? { head } : {}) };
  const landscape: PageGeometry = { pageWidth: turned.pageWidth, pageHeight: turned.pageHeight, margins, ...(head ? { head } : {}) };
  const inspection = inspectPages(result.pages, (p) => (p.sideways ? landscape : upright), opts);
  for (const p of inspection.problems) {
    place(diagnostics.add(p.code, p.message, p.pos, { hint: p.hint }), { page: p.page, box: p.box, element: p.element, measured: p.measured });
  }
  const seen = (n: LayoutNote) => {
    const at = n.tag && inspection.where.get(n.tag);
    return { at, text: at ? `${n.message} (page ${at.page})` : n.message };
  };
  for (const n of result.problems) {
    const { at, text } = seen(n);
    place(diagnostics.add("LAY006", text, n.pos, { hint: "Use fewer columns, split the table, or shorten its longest words" }), { page: at?.page, box: at?.box, element: n.tag?.kind, measured: n.measured !== undefined ? { over: Math.round(n.measured * 10) / 10 } : undefined });
  }
  for (const n of [...result.repairs, ...extra]) {
    const { at, text } = seen(n);
    place(diagnostics.add("LAY007", text, n.pos), { page: at?.page, box: at?.box, element: n.tag?.kind, repaired: true });
  }
  return {
    pages: result.pages.map((p) => (p.sideways ? Object.assign(p, landscape) : p)),
    passes,
    ship: { ...upright, ink: t.ink, background: t.background, ...(frame ? { frame: { double: frame.double, color: frame.color ? brandRgb(frame.color) : t.headingColor } } : {}) },
    anchors: result.anchors,
    inspection,
  };
}

/** What the PDF writer left out. A link to nothing was reported at its line already (REF001). */
function reportWriter(warnings: readonly string[], diagnostics: Diagnostics): void {
  const said = new Set(diagnostics.items.flatMap((d) => (d.code === "REF001" ? (/^Link to "#(.*)" goes nowhere/.exec(d.message)?.[1] ?? []) : [])));
  for (const w of warnings) if (!said.has(/link to undefined destination "(.*)" dropped/.exec(w)?.[1] ?? "")) diagnostics.add("PDF003", w);
}

export function typesetPdf(input: PdfInput, o: PdfLayoutOptions): PdfResult {
  const { writer, ...drawn } = drawPdf(input, o);
  const bytes = writer.finish();
  reportWriter(writer.warnings, input.diagnostics);
  return { bytes, ...drawn };
}

/** typesetPdf, with the pages and fonts compressed several at a time. The same bytes. */
export async function typesetPdfAside(input: PdfInput, o: PdfLayoutOptions): Promise<PdfResult> {
  const { writer, ...drawn } = drawPdf(input, o);
  const bytes = await (writer.finishAside?.() ?? writer.finish());
  reportWriter(writer.warnings, input.diagnostics);
  return { bytes, ...drawn };
}

function drawPdf(input: PdfInput, o: PdfLayoutOptions): Omit<PdfResult, "bytes"> & { writer: ReturnType<typeof createPdfWriter> } {
  const { doc } = input;
  const writer = createPdfWriter();
  const { pages, passes, ship, anchors } = layoutPages(input, o, writer);
  shipout(writer, pages, { ...ship, tagged: o.tagged !== false });
  const m = doc.meta;
  writer.setInfo({
    title: documentTitle(m) || undefined,
    author: m.author?.length ? m.author.map((a: Inline[]) => plainText(a)).join(", ") : undefined,
    keywords: m.keywords?.join(", "),
    subject: m.subtitle ? plainText(m.subtitle) : undefined,
    lang: m.lang,
    creator: "texwright",
    date: buildDate(),
  });
  return { writer, pageCount: pages.length, passes, anchors };
}
