/**
 * Document content as slide material: inlines become runs, blocks become items (text, code, tables,
 * formulas, pictures, panels, columns) that still have no size or place.
 *
 * Every block and inline type of src/ast.ts lands in one of the items here. flow.ts gives them
 * sizes; build.ts decides which slide they go on.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import { type Block, type CiteNode, type Inline, type Pos, type TableCell, hasQedHere, plainText, sizeOf, walkInlines } from "../ast.js";
import type { BrandColors } from "../brand.js";
import { MATH_SYMBOLS } from "../math/symbols.js";
import { typesetMath } from "../math/index.js";
import { type CardLook, cardsOf } from "../transform/cards.js";
import { displaySource, liftMacros } from "../transform/math.js";
import { refText } from "../transform/numbering.js";
import { tokenize } from "../util/highlight.js";
import type { ImagePolicy } from "../write/assets.js";
import type { WriteContext } from "../write/html.js";
import { mix, readable } from "./color.js";
import { type Picture, loadPicture } from "./picture.js";
import type { Bullet, Run } from "./types.js";

/** A run before its size is known. */
export interface Span extends Run {
  /** Size as a share of the paragraph's. */
  rel?: number;
  /** A footnote mark: the note's number. */
  note?: number;
}

export interface ParaSpec {
  runs: Span[];
  /** Outline level, 0 first. */
  level: number;
  /** Size as a share of the body size. */
  rel: number;
  /** Indent steps of the text and of its first line or bullet. */
  indent: number;
  hanging: number;
  bullet?: Bullet;
  /** The widest label in its list, so all items line up. */
  label?: string;
  kind?: "text" | "code" | "heading";
  align?: "left" | "center" | "right";
  /** Space above, in ems of the body size. */
  before: number;
  /** Stays on the slide of what follows it. */
  keep?: boolean;
  anchors?: string[];
  pos?: Pos;
}

export interface PictureSpec extends Picture {
  /** Asked-for width: a share of the column (0..1) or points. */
  width?: { share: number } | { points: number };
  caption?: ParaSpec;
  pos?: Pos;
}

export interface CellSpec {
  runs: Span[];
  colspan: number;
  rowspan: number;
  align: "left" | "center" | "right";
}

export interface ColumnSpec {
  /** Share of the width, when given. */
  share?: number;
  title?: ParaSpec;
  items: Item[];
}

interface ItemBase {
  /** Indent steps from the left edge (inside a list item). */
  indent: number;
  anchors: string[];
  pos?: Pos;
  /** Stays on the slide of what follows it. */
  keep?: boolean;
}

export type TextItem = ItemBase & { k: "text"; paras: ParaSpec[] };
export type CodeItem = ItemBase & { k: "code"; lines: Span[][]; caption?: ParaSpec };
export type MathItem = ItemBase & { k: "math"; tex: string; env?: string; number?: string; tags?: (string | null)[] };
export type PictureItem = ItemBase & { k: "picture"; pictures: PictureSpec[]; caption?: ParaSpec };
export type TableItem = ItemBase & { k: "table"; columns: number; /** Text size as a share of the body's. */ rel: number; shares?: number[]; head: CellSpec[][]; body: CellSpec[][]; caption?: ParaSpec };
export type PanelItem = ItemBase & { k: "panel"; title?: ParaSpec; items: Item[]; fill: string };
export type ColumnsItem = ItemBase & { k: "columns"; columns: ColumnSpec[] };
/** Cards in rows: figures, points or steps. Only text; a card with anything else in it is a panel in a column. */
export type CardsItem = ItemBase & { k: "cards"; look: CardLook; start: number; cards: { head?: ParaSpec; paras: ParaSpec[] }[]; fill: string };
export type Item = TextItem | CodeItem | MathItem | PictureItem | TableItem | PanelItem | ColumnsItem | CardsItem;

export interface Palette extends BrandColors {
  bullet: string;
  code: Record<string, string>;
}

/** The brand's colours for a slide on its main colour (`{.dark}`): text light, and what was coloured told apart by shade. */
export function darkOf(c: BrandColors): BrandColors {
  const ground = c.primary;
  const ink = readable(c.onPrimary, ground);
  const on = (color: string, least: number) => readable(color, ground, least);
  return { ...c, background: ground, text: ink, primary: ink, onPrimary: ground, secondary: on(c.secondary, 3), accent: on(c.accent, 3), muted: on(mix(ink, ground, 0.78), 4.5), surface: mix(ink, ground, 0.1), rule: mix(ink, ground, 0.35), link: ink, chart: c.chart.map((x) => on(x, 3)) };
}

/** The brand's colours, with the ones used for small text made readable on the slide's background. */
export function paletteOf(c: BrandColors): Palette {
  const on = (color: string) => readable(color, c.surface);
  const purple = on("#7a1f6b");
  const green = on("#1d6b38");
  const orange = on("#9a4300");
  const blue = on("#1a3f8b");
  const gray = on("#5c6670");
  const olive = on("#5a4a00");
  return {
    ...c,
    muted: readable(c.muted, c.background),
    link: readable(c.link, c.background),
    primary: readable(c.primary, c.background),
    bullet: readable(c.accent, c.background, 3),
    code: {
      comment: gray, quote: gray, meta: gray, keyword: purple, built_in: purple, type: purple, "selector-tag": purple, string: green, regexp: green, addition: green,
      number: orange, literal: orange, symbol: orange, title: blue, "title.function": blue, "title.class": blue, section: blue, attr: olive, attribute: olive, variable: olive, deletion: on("#b32222"),
    },
  };
}

const ADMONITIONS = new Set(["note", "tip", "hint", "important", "warning", "caution", "danger", "info", "box"]);
const ITALIC_THEOREMS = new Set(["theorem", "lemma", "corollary", "proposition", "conjecture", "claim", "thm", "lem", "cor", "prop"]);
/** The size slide text usually has, in points: what a size in points is measured against. */
const USUAL_BODY = 20;
const SIZES: Record<string, number> = { tiny: 0.6, scriptsize: 0.7, footnotesize: 0.8, small: 0.9, large: 1.15, Large: 1.3, LARGE: 1.5, huge: 1.75, Huge: 2 };
/** Panels around panels, lists in lists: past this depth content is set flat. */
const MAX_DEPTH = 12;
/** Notes on one deck; past it their text is dropped (the marks stay). */
const MAX_NOTES = 2000;

/** Percent or a length, as a share of the width or in points. */
export function widthOf(spec: string | undefined): PictureSpec["width"] {
  const m = /^\s*(\d+(?:\.\d+)?)\s*(%|px|pt|cm|mm|in|em)?\s*$/.exec(spec ?? "");
  if (!m) return undefined;
  const v = Number(m[1]);
  if (!(v > 0)) return undefined;
  switch (m[2]) {
    case "%":
      return { share: Math.min(1, v / 100) };
    case "pt":
      return { points: v };
    case "cm":
      return { points: (v * 72) / 2.54 };
    case "mm":
      return { points: (v * 72) / 25.4 };
    case "in":
      return { points: v * 72 };
    case "em":
      return { points: v * 20 };
    default:
      return { points: v * 0.75 };
  }
}

/** A formula read as plain text: "x^2 + \alpha" to "x² + α", for places that show no math. */
export function mathText(tex: string): string {
  const sup: Record<string, string> = { "0": "⁰", "1": "¹", "2": "²", "3": "³", "4": "⁴", "5": "⁵", "6": "⁶", "7": "⁷", "8": "⁸", "9": "⁹", n: "ⁿ", "+": "⁺", "-": "⁻" };
  return tex
    .slice(0, 2000)
    .replace(/\\(?:left|right|big|Big|bigl|bigr|displaystyle|textstyle|limits)(?![A-Za-z])/g, "")
    .replace(/\\(?:text|mathrm|operatorname|mathbf|mathit|mathsf|mathcal|mathbb|boldsymbol)\*?\s*\{([^{}]*)\}/g, "$1")
    .replace(/\\[dt]?frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, "($1)/($2)")
    .replace(/\\sqrt\s*\{([^{}]*)\}/g, "√($1)")
    .replace(/\\[,;:! ]|\\quad|\\qquad|~/g, " ")
    .replace(/\\[A-Za-z]+|\\[^A-Za-z]/g, (m) => MATH_SYMBOLS.get(m)?.text ?? m.slice(1))
    .replace(/\^\{?([0-9n+-])\}?/g, (_, c: string) => sup[c]!)
    .replace(/[{}]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** What surrounding blocks and inlines give the text inside them. */
type Look = Omit<Span, "text"> & { align?: "left" | "center" | "right" };

export class Converter {
  private noteCount = 0;
  /** Footnotes by number, as one paragraph each. */
  readonly notes = new Map<number, Span[]>();
  /** Images met inside running text, waiting to be placed after it. */
  private pending: PictureSpec[] = [];
  /** Labels something refers to: their captions say "Figure 3". */
  private readonly referenced = new Set<string>();
  /** What a contents block lists; set by build.ts before conversion. */
  contents: () => ParaSpec[] = () => [];
  bibliographyPlaced = false;

  constructor(
    private readonly ctx: WriteContext,
    private readonly images: ImagePolicy,
    readonly colors: Palette,
  ) {
    const see = (run: Inline[]) => walkInlines(run, (i) => i.t === "Ref" && this.referenced.add(i.label));
    const visit = (blocks: Block[], depth: number): void => {
      if (depth > 200) return;
      for (const b of blocks) {
        if ("content" in b && Array.isArray(b.content) && b.t !== "Figure") see(b.content as Inline[]);
        if (b.t === "Table") for (const row of [...b.head, ...b.body]) for (const c of row) see(c.content);
        if ("caption" in b && b.caption) see(b.caption);
        if ("blocks" in b && b.blocks) visit(b.blocks, depth + 1);
        if (b.t === "Figure") visit(b.content, depth + 1);
        if (b.t === "List") for (const it of b.items) visit(it, depth + 1);
      }
    };
    visit(ctx.doc.blocks, 0);
  }

  // ---------------------------------------------------------------- inlines

  runs(inlines: Inline[], look: Look = {}): Span[] {
    const out: Span[] = [];
    this.inlines(inlines, look, out, 0);
    // Runs that look the same are one run.
    const merged: Span[] = [];
    for (const r of out) {
      const last = merged[merged.length - 1];
      if (last && !last.lineBreak && !r.lineBreak && last.math === undefined && r.math === undefined && last.note === undefined && r.note === undefined && sameLook(last, r)) last.text += r.text;
      else merged.push(r);
    }
    while (merged.length && merged[merged.length - 1]!.lineBreak) merged.pop();
    const first = merged[0];
    if (first && !first.mono) first.text = first.text.replace(/^[ \n]+/, "");
    const tail = merged[merged.length - 1];
    if (tail && !tail.mono) tail.text = tail.text.replace(/[ \n]+$/, "");
    return merged.filter((r) => r.text !== "" || r.lineBreak || r.math !== undefined);
  }

  private inlines(inlines: Inline[], look: Look, out: Span[], depth: number): void {
    if (depth > 60) {
      out.push({ ...look, text: plainText(inlines) });
      return;
    }
    let skip: RegExp | null = null;
    for (const i of inlines) {
      if (skip) {
        if (i.t === "RawInline" && skip.test(i.text)) skip = null;
        continue;
      }
      if (i.t === "RawInline" && i.format === "html") {
        // What is inside a script or style element is never shown.
        const open = /^<(script|style|iframe|object|embed|noscript|template|textarea|title)\b/i.exec(i.text);
        if (open && !new RegExp(`</${open[1]}\\s*>`, "i").test(i.text)) {
          skip = new RegExp(`</${open[1]}\\s*>`, "i");
          continue;
        }
      }
      this.inline(i, look, out, depth);
    }
  }

  private inline(i: Inline, look: Look, out: Span[], depth: number): void {
    const inner = (content: Inline[], extra: Look) => this.inlines(content, { ...look, ...extra }, out, depth + 1);
    switch (i.t) {
      case "Text":
        if (i.text) out.push({ ...look, text: i.text });
        return;
      case "SoftBreak":
        out.push({ ...look, text: " " });
        return;
      case "LineBreak":
        out.push({ text: "", lineBreak: true });
        return;
      case "Emph":
        inner(i.content, { italic: !look.italic });
        return;
      case "Strong":
        inner(i.content, { bold: true });
        return;
      case "Underline":
        inner(i.content, { underline: true });
        return;
      case "Strike":
        inner(i.content, { strike: true });
        return;
      case "SmallCaps":
        inner(i.content, { smallCaps: true });
        return;
      case "Superscript":
        inner(i.content, { script: "super" });
        return;
      case "Subscript":
        inner(i.content, { script: "sub" });
        return;
      case "Code":
        out.push({ ...look, text: i.text, mono: true, ...(look.color ? {} : { highlight: this.colors.surface }) });
        return;
      case "Math": {
        const tex = liftMacros(i.tex, this.ctx.macros, this.ctx.diagnostics, i.pos);
        // Set once here so that a formula that does not parse is reported at its place in the source.
        typesetMath(tex, { display: false, fontSize: 20, macros: this.ctx.macros, diagnostics: this.ctx.diagnostics, pos: i.pos });
        const { highlight: _, ...rest } = look;
        out.push({ ...rest, text: mathText(tex) || tex, math: tex });
        return;
      }
      case "Link":
        inner(i.content, { link: { url: i.url }, color: look.color ?? this.colors.link });
        return;
      case "Image": {
        const p = this.picture(i);
        if (p) this.pending.push(p);
        else out.push({ ...look, text: `[image: ${plainText(i.alt).trim() || (i.src.startsWith("data:") ? "not readable" : i.src)}]`, italic: true, color: this.colors.muted });
        return;
      }
      case "Ref": {
        const info = this.ctx.numbering.labels.get(i.label);
        // A page reference names a slide: filled in when the slides are numbered (build.ts).
        const text = refText(info, i.style) ?? "\u0000";
        out.push({ ...look, text, ...(info ? { link: { url: `#${info.id}` }, color: look.color ?? this.colors.link } : {}) });
        return;
      }
      case "Cite": {
        const rendered = this.ctx.citations.rendered.get(i as CiteNode);
        if (rendered && i.mode !== "nocite") this.inlines(rendered, look, out, depth + 1);
        return;
      }
      case "Note": {
        const n = ++this.noteCount;
        if (n <= MAX_NOTES) this.notes.set(n, this.flat(i.blocks));
        out.push({ text: String(n), script: "super", note: n, color: look.color ?? this.colors.link });
        return;
      }
      case "Span":
        this.span(i, look, out, depth);
        return;
      case "RawInline":
        if (i.format === "html") {
          if (/^<br\s*\/?>$/i.test(i.text)) out.push({ text: "", lineBreak: true });
        } else if (i.text.trim()) out.push({ ...look, text: i.text, mono: true });
        return;
    }
  }

  private span(i: Extract<Inline, { t: "Span" }>, look: Look, out: Span[], depth: number): void {
    const classes = i.attr.classes ?? [];
    const color = i.attr.attrs?.color;
    const extra: Look = {};
    if (classes.includes("color") && /^#[0-9a-f]{6}$/i.test(color ?? "")) extra.color = color!.toLowerCase();
    const size = sizeOf(classes, USUAL_BODY, SIZES);
    if (size) extra.rel = Math.min(5, size);
    if (classes.includes("smallcaps")) extra.smallCaps = true;
    if (classes.includes("underline")) extra.underline = true;
    if (classes.includes("mark")) extra.highlight = mix(this.colors.accent, this.colors.background, 0.18);
    if (classes.includes("hfill")) out.push({ ...look, text: "\u2003" });
    else if (classes.includes("hrulefill") || classes.includes("dotfill")) out.push({ ...look, text: classes.includes("dotfill") ? " ........ " : " ________ " });
    this.inlines(i.content, { ...look, ...extra }, out, depth + 1);
  }

  /** Blocks as one paragraph of runs: footnotes, captions inside captions. */
  private flat(blocks: Block[]): Span[] {
    const out: Span[] = [];
    for (const it of this.items(blocks, 0)) {
      const paras = it.k === "text" ? it.paras.map((p) => p.runs) : it.k === "code" ? it.lines : it.k === "math" ? [[{ text: mathText(it.tex), math: it.env ? undefined : it.tex }]] : [];
      for (const runs of paras) {
        if (out.length) out.push({ text: " " });
        out.push(...runs);
      }
    }
    return out;
  }

  private picture(i: Extract<Inline, { t: "Image" }>): PictureSpec | undefined {
    const p = loadPicture(i, this.images, this.ctx.diagnostics);
    if (!p) return undefined;
    const width = widthOf(i.width);
    return { ...p, ...(width ? { width } : {}), ...(i.pos ? { pos: i.pos } : {}) };
  }

  private takePictures(): PictureSpec[] {
    const p = this.pending;
    this.pending = [];
    return p;
  }

  // ---------------------------------------------------------------- blocks

  caption(kind: string, b: { label?: string; number?: string; caption?: Inline[]; pos?: Pos }, align: "left" | "center" = "center"): ParaSpec | undefined {
    if (!b.caption?.length) return undefined;
    // sx: "Figure 3:" only when something on a slide refers to figure 3; elsewhere it is noise on a slide.
    const name = b.number && b.label && this.referenced.has(b.label) ? `${this.ctx.numbering.labels.get(b.label)?.name ?? kind} ${b.number}: ` : "";
    const runs = this.runs([...(name ? [{ t: "Text", text: name } as Inline] : []), ...b.caption], { color: this.colors.muted });
    return runs.length ? { runs, level: 0, rel: 0.75, indent: 0, hanging: 0, align, before: 0.3, ...(b.pos ? { pos: b.pos } : {}) } : undefined;
  }

  /** Blocks as items. `indent` is the list depth they sit at. */
  items(blocks: Block[], indent: number, depth = 0, look: Look = {}): Item[] {
    const out: Item[] = [];
    this.blocks(blocks, indent, depth, look, out);
    return out;
  }

  /** Adds a paragraph to the text item at the end, or starts one. */
  private push(out: Item[], p: ParaSpec): void {
    const last = out[out.length - 1];
    if (last?.k === "text") last.paras.push(p);
    else out.push({ k: "text", paras: [p], indent: 0, anchors: [], ...(p.pos ? { pos: p.pos } : {}) });
  }

  private pictures(pictures: PictureSpec[], out: Item[], indent: number, pos?: Pos): void {
    if (pictures.length) out.push({ k: "picture", pictures, indent, anchors: [], ...(pos ? { pos } : {}) });
  }

  private blocks(blocks: Block[], indent: number, depth: number, look: Look, out: Item[]): void {
    for (let k = 0; k < blocks.length; k++) this.block(blocks[k]!, blocks[k + 1], indent, depth, look, out);
  }

  private para(b: Extract<Block, { t: "Para" | "Plain" }>, next: Block | undefined, indent: number, look: Look, out: Item[]): void {
    // pandoc's pause between parts of a slide: everything is shown at once.
    if (/^\s*\.\s\.\s\.\s*$/.test(plainText(b.content)) && b.content.every((i) => i.t === "Text")) return;
    const runs = this.runs(b.content, look);
    const ids: string[] = [];
    walkInlines(b.content, (i) => i.t === "Span" && i.attr.id && ids.push(i.attr.id));
    if (runs.length || ids.length) {
      const leads = /:\s*$/.test(plainText(b.content)) && (next?.t === "List" || next?.t === "CodeBlock" || next?.t === "MathBlock" || next?.t === "Table");
      this.push(out, { runs, level: indent, rel: 1, indent, hanging: indent, before: b.t === "Plain" ? 0.25 : 0.55, ...(leads ? { keep: true } : {}), ...(ids.length ? { anchors: ids } : {}), ...(look.align ? { align: look.align } : {}), ...(b.pos ? { pos: b.pos } : {}) });
    }
    this.pictures(this.takePictures(), out, indent, b.pos);
  }

  private block(b: Block, next: Block | undefined, indent: number, depth: number, look: Look, out: Item[]): void {
    if (depth > MAX_DEPTH) {
      const text = JSON.stringify(b).length > 20000 ? "" : plainText("content" in b && Array.isArray(b.content) ? (b.content as Inline[]) : []);
      if (text) this.push(out, { runs: [{ text }], level: indent, rel: 1, indent, hanging: indent, before: 0.25 });
      else if ("blocks" in b && depth < 200) this.blocks(b.blocks, indent, depth + 1, look, out);
      else if (b.t === "List" && depth < 200) for (const it of b.items) this.blocks(it, indent, depth + 1, look, out);
      return;
    }
    switch (b.t) {
      case "Para":
      case "Plain":
        this.para(b, next, indent, look, out);
        return;
      case "Heading": {
        const runs = this.runs(b.content, { ...look, color: this.colors.primary });
        this.push(out, { runs, level: indent, rel: b.level <= 3 ? 1.05 : 1, indent, hanging: indent, kind: "heading", before: 0.8, keep: true, ...(b.id ? { anchors: [b.id] } : {}), ...(b.pos ? { pos: b.pos } : {}) });
        return;
      }
      case "List":
        this.list(b, indent, depth, look, out);
        return;
      case "DefList":
        for (const it of b.items) {
          this.push(out, { runs: this.runs(it.term, { ...look, bold: true }), level: indent, rel: 1, indent, hanging: indent, before: 0.55, keep: true, ...(b.pos ? { pos: b.pos } : {}) });
          for (const d of it.defs) this.blocks(d, indent + 1, depth + 1, look, out);
        }
        return;
      case "CodeBlock":
        out.push(this.code(b, indent));
        return;
      case "MathBlock":
        out.push(this.math(b, indent));
        return;
      case "BlockQuote": {
        // GitHub's alerts: > [!NOTE] and the like.
        const first = b.blocks[0];
        const lead = first?.t === "Para" && first.content[0]?.t === "Text" ? first.content[0].text : "";
        const alert = /^\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*/i.exec(lead);
        if (alert && first?.t === "Para") {
          const rest = lead.slice(alert[0].length);
          const content = [...(rest ? [{ t: "Text", text: rest } as Inline] : []), ...first.content.slice(first.content[1]?.t === "SoftBreak" && !rest ? 2 : 1)];
          const inside: Block[] = [...(content.length ? [{ ...first, content }] : []), ...b.blocks.slice(1)];
          this.div({ t: "Div", attr: { classes: [alert[1]!.toLowerCase()] }, blocks: inside, ...(b.pos ? { pos: b.pos } : {}) }, indent, depth, look, out);
          return;
        }
        this.blocks(b.blocks, indent + 1, depth + 1, { ...look, italic: true, color: look.color ?? this.colors.muted }, out);
        return;
      }
      case "Table":
        out.push(this.table(b, indent));
        return;
      case "Figure":
        this.figure(b, indent, depth, look, out);
        return;
      case "Theorem":
        this.theorem(b, indent, depth, look, out);
        return;
      case "Div":
        this.div(b, indent, depth, look, out);
        return;
      case "RawBlock":
        if (b.format === "latex") {
          if (b.text.trim()) out.push(this.code({ t: "CodeBlock", text: b.text, pos: b.pos }, indent));
        } else {
          const text = b.text.replace(/<(script|style)\b[\s\S]*?(<\/\1\s*>|$)/gi, " ").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
          if (text) this.push(out, { runs: [{ ...look, text }], level: indent, rel: 1, indent, hanging: indent, before: 0.55, ...(b.pos ? { pos: b.pos } : {}) });
        }
        return;
      case "TOC":
        for (const p of this.contents()) this.push(out, p);
        return;
      case "Bibliography":
        for (const p of this.bibliography()) this.push(out, p);
        return;
      case "HorizontalRule":
      case "PageBreak":
        // Slide breaks at the top level (build.ts); nothing to show inside a column or a list.
        return;
    }
  }

  private list(b: Extract<Block, { t: "List" }>, indent: number, depth: number, look: Look, out: Item[]): void {
    const start = b.start ?? 1;
    const label = b.ordered ? "0".repeat(String(start + b.items.length - 1).length) + "." : undefined;
    b.items.forEach((item, k) => {
      const task = b.task?.[k];
      const bullet: Bullet =
        task !== null && task !== undefined
          ? { kind: "char", char: task ? "\u2611" : "\u2610", color: this.colors.bullet }
          : b.ordered
            ? { kind: "number", value: start + k, ...(b.style ? { style: b.style } : {}), ...(b.delim ? { delim: b.delim } : {}), color: this.colors.bullet }
            : { kind: "char", char: indent % 2 ? "\u2013" : "\u2022", color: this.colors.bullet };
      const before = b.tight ? (indent ? 0.15 : 0.35) : indent ? 0.25 : 0.5;
      const from = out.length;
      const at = out[from - 1]?.k === "text" ? (out[from - 1] as TextItem).paras.length : 0;
      this.blocks(item, indent + 1, depth + 1, look, out);
      // The item's first paragraph carries the bullet; an item that starts with something else gets a line for it.
      const holder = at ? (out[from - 1] as TextItem) : out[from];
      let first = holder?.k === "text" ? holder.paras[at] : undefined;
      if (!first || (first.bullet && first.indent > indent + 1) || first.bullet) {
        first = { runs: [], level: indent, rel: 1, indent: indent + 1, hanging: indent, before };
        if (holder?.k === "text") holder.paras.splice(at, 0, first);
        else out.splice(from, 0, { k: "text", paras: [first], indent: 0, anchors: [], ...(b.pos ? { pos: b.pos } : {}) });
      }
      first.bullet = bullet;
      first.level = indent;
      first.hanging = indent;
      first.before = before;
      if (label) first.label = label;
      else if (bullet.char === "\u2611" || bullet.char === "\u2610") first.label = "\u2611";
      // Never a break between an item and its first child.
      const paras = holder?.k === "text" ? holder.paras : [];
      if (paras.length > at + 1) first.keep = true;
      else if (out.length > from + 1 || (at && out.length > from)) (at ? (out[from - 1] as TextItem) : (out[from] as TextItem)).keep = true;
    });
  }

  private code(b: Extract<Block, { t: "CodeBlock" }>, indent: number): CodeItem {
    const text = b.text.replace(/\n+$/, "").replace(/\t/g, "    ");
    const tokens = b.lang ? tokenize(text, b.lang) : [{ text, kind: "" as string }];
    const lines: Span[][] = [[]];
    for (const tok of tokens) {
      tok.text.split("\n").forEach((part, k) => {
        if (k) lines.push([]);
        const color = this.colors.code[tok.kind];
        const line = lines[lines.length - 1]!;
        const last = line[line.length - 1];
        if (!part) return;
        if (last && last.color === color) last.text += part;
        else line.push({ text: part, ...(color ? { color } : {}) });
      });
    }
    const caption = b.attr?.attrs?.caption;
    const cap = caption ? this.caption("Listing", { caption: [{ t: "Text", text: caption }], number: b.attr?.attrs?.number, label: b.attr?.attrs?.label }, "left") : undefined;
    return { k: "code", lines, indent, anchors: b.attr?.id ? [b.attr.id] : [], ...(cap ? { caption: cap } : {}), ...(b.pos ? { pos: b.pos } : {}) };
  }

  private math(b: Extract<Block, { t: "MathBlock" }>, indent: number): MathItem {
    const tex = liftMacros(b.tex, this.ctx.macros, this.ctx.diagnostics, b.pos);
    const { tex: source, tags } = displaySource(b, tex);
    typesetMath(source, { display: true, fontSize: 20, macros: this.ctx.macros, diagnostics: this.ctx.diagnostics, pos: b.pos, tags });
    const anchors = b.id ? [b.id] : [];
    for (const l of b.lineLabels ?? []) {
      const id = l ? this.ctx.numbering.labels.get(l)?.id : undefined;
      if (id && !anchors.includes(id)) anchors.push(id);
    }
    return { k: "math", tex, indent, anchors, ...(b.env ? { env: b.env } : {}), ...(b.number ? { number: b.number } : {}), ...(b.lineNumbers ? { tags: b.lineNumbers } : {}), ...(b.pos ? { pos: b.pos } : {}) };
  }

  private table(b: Extract<Block, { t: "Table" }>, indent: number): TableItem {
    const rows = [...b.head, ...b.body, ...(b.foot ?? [])];
    const columns = Math.min(1000, Math.max(1, b.align.length, ...rows.map((r) => r.reduce((n, c) => n + Math.max(1, c.colspan ?? 1), 0))));
    // sx: a column of figures without an alignment of its own is set to the right, so digits line up.
    const numeric = Array.from({ length: columns }, (_, k) => {
      if (b.align[k]) return false;
      const cells = b.body.map((r) => (r.some((c) => (c.colspan ?? 1) > 1 || (c.rowspan ?? 1) > 1) ? "" : plainText(r[k]?.content).trim())).filter(Boolean);
      return cells.length > 1 && cells.every((c) => /^[-+\u2212~<>≤≥$€£]?\s*[$€£]?\d[\d,. ]*\s*(%|[kKMBGTx×]|pp|ms|s|pt)?$/.test(c));
    });
    const cell = (c: TableCell, col: number, head: boolean): CellSpec => ({
      runs: this.runs(c.content, head ? { bold: true, color: this.colors.onPrimary } : {}),
      colspan: Math.max(1, c.colspan ?? 1),
      rowspan: Math.max(1, c.rowspan ?? 1),
      align: c.align ?? b.align[col] ?? (numeric[col] ? "right" : "left"),
    });
    const starts = (list: TableCell[][], head: boolean): CellSpec[][] => {
      const open = new Map<number, number>();
      return list.map((r) => {
        let col = 0;
        const added: [number, number][] = [];
        const out = r.map((c) => {
          while ((open.get(col) ?? 0) > 0) col++;
          const s = cell(c, col, head);
          if (s.rowspan > 1) for (let k = 0; k < s.colspan; k++) added.push([col + k, s.rowspan - 1]);
          col += s.colspan;
          return s;
        });
        for (const [k, n] of open) if (n > 0) open.set(k, n - 1);
        for (const [k, n] of added) open.set(k, n);
        return out;
      });
    };
    // Images in cells have no place of their own in the scene.
    const head = starts(b.head, true);
    const body = starts([...b.body, ...(b.foot ?? [])], false);
    this.takePictures();
    const given = b.widths?.some((w) => w) ? b.widths.slice(0, columns).map((w) => w ?? 0) : undefined;
    const caption = this.caption("Table", b, "left");
    // A small table has room for larger text.
    const rel = head.length + body.length <= 8 && columns <= 5 ? 0.9 : 0.8;
    return { k: "table", columns, rel, head, body, indent, anchors: b.id ? [b.id] : [], ...(given ? { shares: given } : {}), ...(caption ? { caption } : {}), ...(b.pos ? { pos: b.pos } : {}) };
  }

  private figure(b: Extract<Block, { t: "Figure" }>, indent: number, depth: number, look: Look, out: Item[]): void {
    const anchors = b.id ? [b.id] : [];
    const algorithm = b.attr?.classes?.includes("algorithm") ?? false;
    const inner = this.items(b.content, indent, depth + 1, look);
    const pictures = inner.flatMap((x) => (x.k === "picture" ? x.pictures : []));
    const caption = this.caption(algorithm ? "Algorithm" : "Figure", b, algorithm ? "left" : "center");
    if (pictures.length && inner.every((x) => x.k === "picture" || (x.k === "text" && x.paras.every((p) => !p.runs.length)))) {
      for (const x of inner) anchors.push(...x.anchors, ...(x.k === "text" ? x.paras.flatMap((p) => p.anchors ?? []) : []));
      // Subfigures keep their own captions; a figure of one picture gives it the caption.
      const subs = b.content.filter((c) => c.t === "Figure").length;
      if (caption && pictures.length === 1 && !subs) pictures[0]!.caption = caption;
      out.push({ k: "picture", pictures, indent, anchors, ...(caption && (pictures.length > 1 || subs) ? { caption } : {}), ...(b.pos ? { pos: b.pos } : {}) });
      return;
    }
    // A figure around something else (a table, code, pseudocode): its caption goes on top.
    if (caption) this.push(out, { ...caption, align: "left", keep: true, before: 0.6 });
    const first = inner[0];
    if (first) first.anchors.push(...anchors);
    else if (caption) caption.anchors = anchors;
    for (const x of inner) out.push(x);
  }

  private panel(title: Span[], blocks: Block[], color: string, depth: number, look: Look, background?: string): PanelItem {
    const fill = background ?? mix(color, this.colors.background, 0.08);
    const shade = readable(color, fill);
    const items = this.items(blocks, 0, depth + 1, look);
    return {
      k: "panel",
      items,
      fill,
      indent: 0,
      anchors: [],
      ...(title.length ? { title: { runs: title.map((r) => ({ ...r, bold: true, color: r.color ?? shade })), level: 0, rel: 1, indent: 0, hanging: 0, before: 0, keep: true } } : {}),
    };
  }

  private theorem(b: Extract<Block, { t: "Theorem" }>, indent: number, depth: number, look: Look, out: Item[]): void {
    const name = `${b.name ?? b.kind.charAt(0).toUpperCase() + b.kind.slice(1)}${b.number ? ` ${b.number}` : ""}`;
    const anchors = b.id ? [b.id] : [];
    const pos = b.pos ? { pos: b.pos } : {};
    if (b.kind === "proof") {
      const items = this.items(b.blocks, indent, depth + 1, look);
      const lead: Span[] = [{ text: `${name}. `, italic: true }];
      const first = items[0];
      if (first?.k === "text") first.paras[0]!.runs.unshift(...lead);
      else items.unshift({ k: "text", paras: [{ runs: lead, level: indent, rel: 1, indent, hanging: indent, before: 0.55, keep: true }], indent: 0, anchors: [], keep: true });
      if (!hasQedHere(b.blocks)) {
        const last = items[items.length - 1]!;
        if (last.k === "text") last.paras[last.paras.length - 1]!.runs.push({ text: " \u25a1" });
        else items.push({ k: "text", paras: [{ runs: [{ text: "\u25a1" }], level: indent, rel: 1, indent, hanging: indent, before: 0, align: "right" }], indent: 0, anchors: [] });
      }
      items[0]!.anchors.push(...anchors);
      out.push(...items);
      return;
    }
    const title: Span[] = [{ text: name }];
    if (b.title?.length) title.push({ text: " (" }, ...this.runs(b.title), { text: ")" });
    const italic = ITALIC_THEOREMS.has(b.kind) || ITALIC_THEOREMS.has(b.counter ?? "");
    out.push({ ...this.panel(title, b.blocks, this.colors.primary, depth, italic ? { ...look, italic: true } : look), indent, anchors, ...pos });
  }

  private div(b: Extract<Block, { t: "Div" }>, indent: number, depth: number, look: Look, out: Item[]): void {
    const classes = b.attr.classes ?? [];
    const attrs = b.attr.attrs ?? {};
    const from = out.length;
    if (classes.includes("notes") || classes.includes("hrule")) return;
    const kind = classes.find((c) => ADMONITIONS.has(c));
    if (kind) {
      const hexed = (v: string | undefined) => (v && /^#[0-9a-f]{6}$/i.test(v) ? v.toLowerCase() : undefined);
      const c = this.colors;
      const frame = hexed(attrs.frame);
      // beamer's plain block takes the brand's main colour; a colour the author chose is kept.
      const color = frame && frame !== "#2f4b9a" ? frame : kind === "warning" || kind === "caution" || kind === "danger" ? "#b3412e" : kind === "tip" || kind === "hint" ? "#2e7d52" : kind === "important" ? c.accent : c.primary;
      const title = attrs.title ?? (kind === "box" ? "" : kind.charAt(0).toUpperCase() + kind.slice(1));
      out.push({ ...this.panel(title ? [{ text: title }] : [], b.blocks, color, depth, look, hexed(attrs.background)), indent, anchors: b.attr.id ? [b.attr.id] : [], ...(b.pos ? { pos: b.pos } : {}) });
      return;
    }
    const cards = this.cards(b, indent, depth, look);
    if (cards) {
      out.push(cards);
      return;
    }
    if (classes.includes("columns")) {
      const parts = b.blocks.filter((x): x is Extract<Block, { t: "Div" }> => x.t === "Div" && !!x.attr.classes?.includes("column"));
      if (parts.length > 1 && parts.length <= 6) {
        const columns = parts.map((x): ColumnSpec => {
          const w = widthOf(x.attr.attrs?.width);
          const items = this.items(x.blocks, 0, depth + 1, look);
          return { items, ...(w && "share" in w ? { share: w.share } : {}) };
        });
        out.push({ k: "columns", columns, indent, anchors: b.attr.id ? [b.attr.id] : [], ...(b.pos ? { pos: b.pos } : {}) });
        for (const x of b.blocks) if (!parts.includes(x as (typeof parts)[number])) this.block(x, undefined, indent, depth + 1, look, out);
        return;
      }
    }
    if (classes.includes("algorithmic")) {
      this.algorithmic(b, indent, look, out);
      return;
    }
    const align = classes.includes("center") ? "center" : classes.includes("flushright") ? "right" : undefined;
    this.blocks(b.blocks, indent, depth + 1, align ? { ...look, align } : look, out);
    if (b.attr.id && out[from]) out[from]!.anchors.push(b.attr.id);
  }

  /** `::: stats`, `::: cards` and `::: steps`; undefined for anything else, and for what is better left as it was written. */
  private cards(b: Extract<Block, { t: "Div" }>, indent: number, depth: number, look: Look): CardsItem | ColumnsItem | undefined {
    const c = cardsOf(b);
    if (!c) return undefined;
    const colors = this.colors;
    const fill = mix(colors.primary, colors.background, 0.07);
    const made = c.cards.map((card) => ({
      runs: this.runs(card.head, { ...look, bold: true, color: c.look === "stats" ? readable(colors.accent, fill, 3) : readable(colors.primary, fill) }),
      items: this.items(card.blocks, 0, depth + 1, look),
    }));
    const head = (runs: Span[]): ParaSpec => ({ runs, level: 0, rel: 1.05, indent: 0, hanging: 0, before: 0, kind: "heading", keep: true });
    const base = { indent, anchors: b.attr.id ? [b.attr.id] : [], ...(b.pos ? { pos: b.pos } : {}) };
    if (made.every((m) => m.items.every((i) => i.k === "text"))) {
      return { k: "cards", look: c.look, start: c.start, fill, ...base, cards: made.map((m) => ({ ...(m.runs.length ? { head: head(m.runs) } : {}), paras: m.items.flatMap((i) => (i.k === "text" ? i.paras.map((p, k) => (k ? p : { ...p, anchors: [...(p.anchors ?? []), ...i.anchors] })) : [])) })) };
    }
    if (made.length < 2 || made.length > 4) return undefined;
    return { k: "columns", ...base, columns: made.map((m) => ({ items: [{ k: "panel", indent: 0, anchors: [], fill, items: m.items, ...(m.runs.length ? { title: head(m.runs) } : {}) } as PanelItem] })) };
  }

  /** Pseudocode: a line per Div, indented by its level, numbered when asked. */
  private algorithmic(b: Extract<Block, { t: "Div" }>, indent: number, look: Look, out: Item[]): void {
    const every = Number(b.attr.attrs?.numbered ?? 0);
    const last = b.blocks.length;
    let n = 0;
    const paras = b.blocks.flatMap((line): ParaSpec[] => {
      if (line.t !== "Div") return [];
      const content = line.blocks.flatMap((x) => (x.t === "Plain" || x.t === "Para" ? x.content : []));
      const level = Math.min(12, Number(line.attr.attrs?.level ?? 0) || 0);
      const numbered = every > 0 && !line.attr.classes?.includes("alg-nonum");
      if (numbered) n++;
      const lead = every ? 1.6 : 0;
      return [{ runs: this.runs(content, look), level: 0, rel: 0.85, indent: indent + lead + level, hanging: numbered ? indent : indent + lead + level, before: 0.05, ...(numbered && n % every === 0 ? { bullet: { kind: "number" as const, value: n, color: this.colors.muted }, label: `${last}.` } : {}), ...(line.pos ? { pos: line.pos } : {}) }];
    });
    for (const p of paras) this.push(out, p);
  }

  bibliography(): ParaSpec[] {
    this.bibliographyPlaced = true;
    const items = this.ctx.citations.bibliography;
    const label = items.reduce((w, it) => ((it.label?.length ?? 0) > w.length ? it.label! : w), "");
    return items.map((it) => ({
      runs: [...(it.label ? [{ text: `${it.label}\u00a0` }] : []), ...this.runs(it.content)],
      level: 0,
      rel: 0.8,
      indent: 1.6,
      hanging: 0,
      before: 0.4,
      anchors: [it.id],
      ...(label ? { label } : {}),
    }));
  }
}

const LOOKS: (keyof Span)[] = ["bold", "italic", "underline", "strike", "mono", "smallCaps", "script", "size", "color", "highlight", "rel"];

function sameLook(a: Span, b: Span): boolean {
  for (const k of LOOKS) if ((a[k] || undefined) !== (b[k] || undefined)) return false;
  return JSON.stringify(a.link) === JSON.stringify(b.link);
}
