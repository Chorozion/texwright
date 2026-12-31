/**
 * What the paragraphs of a Word file make together. Word has no list, figure
 * or quotation, only paragraphs that look like parts of one; this puts them
 * together: numbered paragraphs into nested lists, a picture and its caption
 * into a figure, a run of "Quote" paragraphs into a quotation.
 *
 * It reads the items of reader.ts and gives blocks; references are settled at
 * the end, when every caption and heading is known. The styles and tags
 * texwright's own Word writer uses are listed in src/ooxml/docx/styles.ts.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import { type Block, type Inline, type Meta, blockInlines, plainText, slugify, walkBlocks } from "../../ast.js";
import { labelOfBookmark } from "../../ooxml/docx/styles.js";
import { attr, kid } from "../../ooxml/package.js";
import { cardList } from "../../transform/cards.js";
import { listLook } from "./cites.js";
import { type Piece, inlinesOf, rawText } from "./pieces.js";
import type { DocxReader, Item, ParaItem, Pending } from "./reader.js";

type Of<T extends Block["t"]> = Extract<Block, { t: T }>;

interface Env {
  /** The body itself, not something in it. */
  top?: boolean;
  /** Inside a quotation, where its style says nothing new. */
  quote?: boolean;
  /** Inside a tight list: paragraphs without space. */
  plain?: boolean;
  note?: boolean;
  depth: number;
}

/** A caption taken apart. */
interface Caption {
  item: ParaItem;
  kind: "figure" | "table" | "listing" | "algorithm" | "equation" | undefined;
  numbered: boolean;
  /** Its number is typed, not counted. */
  typed: boolean;
  within: boolean;
  content: Inline[];
}

export const FIGURE = /^(figures?|fig|abbildung|abb|bild|figura|afbeelding|figur|illustration|chart|diagram|diagramm|graph|graphic|image|photo|picture|scheme|plate|exhibit|kuva|рисунок|рис|图|圖|図|그림)$/i;
export const TABLE = /^(tables?|tab|tabelle|tableau|tabla|tabella|tabela|tabel|tabell|taulukko|таблица|табл|表|표)$/i;
const LISTING = /^(listing|code|quelltext|snippet)$/i;
const TYPED = /^\s*(?:supplementary\s+)?(\p{L}+)\.?\s*\u00a0?\s*((?:[A-Z]?\d+(?:[.-]\d+)*)|[IVX]+)\s*(?:[:.)|\u2013\u2014-]\s*|\s+|$)/u;

const PREFIX: Partial<Record<Block["t"], string>> = { Heading: "sec", Figure: "fig", Table: "tbl", MathBlock: "eq", Theorem: "thm", CodeBlock: "lst" };

/** Italic for upright, upright for italic. */
const turned = (list: Piece[]): Piece[] =>
  list.map((q) => (q.k === "group" ? { ...q, pieces: turned(q.pieces) } : q.k === "text" ? { ...q, marks: q.marks.includes("italic") ? q.marks.filter((x) => x !== "italic") : [...q.marks, "italic"] } : q));

/** A chart that stands alone in a frame is only a chart. */
const lone = (f: Of<"Figure">): Block => {
  const only = f.content.length === 1 && !f.caption && f.content[0]!.t === "CodeBlock" ? f.content[0]! : undefined;
  if (only && f.label !== undefined) only.attr = { id: f.label, ...only.attr };
  return only ?? f;
};

const capital = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/** The name behind a generated anchor ("_hintroduction"), the way labelOfBookmark reads a label's. */
const anchorOf = (name: string): string | undefined => labelOfBookmark(`X${name.slice(2)}`)?.slice(1);

export class BlockBuilder {
  /** What each bookmark is in. */
  private readonly targets = new Map<string, Block | Extract<Inline, { t: "Span" }>>();
  private readonly headings: { block: Of<"Heading">; number: boolean }[] = [];
  /** Text to unwrap at the end: links that point nowhere. */
  private readonly loose = new Set<Inline>();
  private readonly ids = new Set<string>();
  private appendix = false;
  private within = false;
  /** The figure each labeled subfigure is in. */
  private readonly partOf = new Map<string, string>();
  readonly meta: Meta = {};

  constructor(private readonly r: DocxReader) {}

  // ------------------------------------------------------------ paragraphs

  private empty(x: Item): boolean {
    // A tab to a stop with a leader is a line to write on.
    const line = x.t === "para" && (x.p.tabs ?? []).some((t) => t.leader === "underscore" || t.leader === "dot");
    return x.t === "para" && x.pieces.every((p) => p.k === "bookmark" || p.k === "break" || (p.k === "tab" && !line) || (p.k === "text" && !p.text.trim() && !p.marks.includes("underline")));
  }

  /** The room an empty line of ours stands for. It is set on the paragraph; the lines between our tables have theirs from a style. */
  space(x: ParaItem): number | "fill" | undefined {
    return this.r.own && x.p.space !== x.style.p.space ? x.p.space : undefined;
  }

  /** Pictures and nothing else. */
  private pictures(x: Item | undefined): boolean {
    if (x?.t !== "para" || x.style.role === "heading") return false;
    let any = false;
    for (const p of x.pieces) {
      if (p.k === "node" && p.node.t === "Image") any = true;
      else if (p.k === "group") {
        if (!p.pieces.some((q) => q.k === "node" && q.node.t === "Image") || rawText(p.pieces).trim()) return false;
        any = true;
      } else if (p.k === "blocks") {
        if (!p.blocks.every((b) => b.t === "CodeBlock" && b.lang === "chart")) return false;
        any = true;
      } else if (!(p.k === "bookmark" || p.k === "break" || p.k === "tab" || (p.k === "text" && !p.text.trim()))) return false;
    }
    return any;
  }

  /** Alt text that only repeats the caption is the caption: Markdown has one text for both. */
  private sameAlt(f: Of<"Figure">): Of<"Figure"> {
    const bare = (s: string) => s.replace(/\\[A-Za-z]+|[^\p{L}\p{N}]/gu, "");
    const words = bare(plainText(f.caption));
    if (words)
      for (const b of f.content)
        if (b.t === "Plain") for (const i of b.content) if (i.t === "Image" && bare(plainText(i.alt)) === words) i.alt = f.caption!;
    return f;
  }

  private charts(x: ParaItem): Of<"CodeBlock">[] {
    return x.pieces.flatMap((p) => (p.k === "blocks" ? p.blocks.filter((b): b is Of<"CodeBlock"> => b.t === "CodeBlock") : []));
  }

  private tab(x: ParaItem): (n: number) => Inline | undefined {
    const stops = (x.p.tabs ?? []).filter((t) => t.kind !== "clear" && t.kind !== "bar").sort((a, b) => a.at - b.at);
    return (n) => {
      const s = stops[n];
      if (!s || !/^(right|end|center)$/.test(s.kind)) return undefined;
      return { t: "Span", attr: { classes: [s.leader === "underscore" ? "hrulefill" : s.leader === "dot" ? "dotfill" : "hfill"] }, content: [] };
    };
  }

  /** The text of a paragraph. A bookmark that nothing else has claimed becomes an anchor in it. */
  inlines(x: ParaItem, pieces: Piece[] = x.pieces, claimed = false): Inline[] {
    const list = claimed
      ? pieces
      : pieces.map((p): Piece => {
          if (p.k !== "bookmark" || !p.start || this.targets.has(p.name) || p.name.startsWith("_k")) return p;
          const id = p.name.startsWith("_h") ? anchorOf(p.name) : this.r.own ? labelOfBookmark(p.name) : undefined;
          const span: Extract<Inline, { t: "Span" }> = { t: "Span", attr: { id: this.unique(id ?? slugify(p.name)) }, content: [] };
          this.targets.set(p.name, span);
          return { k: "node", node: span, marks: [] };
        });
    return inlinesOf(this.blanks(list), { tab: this.tab(x) });
  }

  private unique(id: string): string {
    let s = id;
    for (let k = 2; this.ids.has(s); k++) s = `${id}-${k}`;
    this.ids.add(s);
    return s;
  }

  /** Underlined blanks are a line to write on. */
  private blanks(pieces: Piece[]): Piece[] {
    const nbsp = this.r.styles.size * 0.25;
    return pieces.map((p) => {
      if (p.k !== "text" || !p.marks.includes("underline") || !(/^\u00a0+$/.test(p.text) || /^[ \u00a0]{5,}$/.test(p.text))) return p;
      return { k: "node", node: { t: "Span", attr: { classes: ["rule"], attrs: { width: `${Math.round(p.text.length * nbsp)}pt` } }, content: [] }, marks: [] };
    });
  }

  /** Says that a paragraph's bookmarks mean this block, and gives it the label they carry. */
  private bind(names: string[], b: Block): void {
    for (const name of names) {
      this.targets.set(name, b);
      if (!this.r.own || name.startsWith("_")) continue;
      const label = labelOfBookmark(name);
      if (label !== undefined) this.label(b, label);
    }
  }

  private label(b: Block, label: string): void {
    switch (b.t) {
      case "CodeBlock":
        b.attr = { id: label, ...b.attr };
        break;
      case "Div":
        b.attr.id ??= label;
        break;
      case "Heading":
      case "Figure":
      case "Table":
      case "MathBlock":
      case "Theorem":
        b.label ??= label;
        b.id = slugify(b.label);
        break;
      default:
        break;
    }
  }

  /** One paragraph as blocks: formulas on their own lines and page breaks part it. */
  private paragraph(x: ParaItem, env: Env): Block[] {
    const out: Block[] = [];
    const after: Block[] = [];
    const formula = this.numberedFormula(x);
    if (formula) return [formula];
    let run: Piece[] = [];
    let first = true;
    const flush = () => {
      const content = this.inlines(x, run);
      run = [];
      if (!content.length) return;
      out.push({ t: env.plain ? "Plain" : "Para", content });
      first = false;
    };
    for (const p of x.pieces) {
      if (p.k === "display") {
        flush();
        const b: Of<"MathBlock"> = { t: "MathBlock", tex: p.tex, ...(p.env ? { env: p.env } : {}), numbered: false };
        if (p.number) {
          if (/^[\d.]+$/.test(p.number)) b.numbered = true;
          else b.tex += ` \\tag{${p.number}}`;
        }
        if (first) this.bind(x.anchors, b);
        first = false;
        out.push(b);
      } else if (p.k === "page") {
        flush();
        out.push({ t: "PageBreak" });
      } else if (p.k === "blocks") after.push(...p.blocks);
      else run.push(p);
    }
    flush();
    out.push(...after);
    return out;
  }

  /** "formula (3)" on a line: a numbered equation. */
  private numberedFormula(x: ParaItem): Block | undefined {
    const math = x.pieces.filter((p) => p.k === "display" || (p.k === "node" && p.node.t === "Math"));
    if (!math.length || math.length > 8) return undefined;
    const last = x.pieces.map((p) => p.k === "display" || (p.k === "node" && p.node.t === "Math")).lastIndexOf(true);
    if (x.pieces.slice(0, last).some((p) => !(p === math.find((m) => m === p) || p.k === "tab" || p.k === "bookmark" || (p.k === "text" && !p.text.trim())))) return undefined;
    const tail = x.pieces.slice(last + 1);
    if (tail.some((p) => p.k === "node" || p.k === "group" || p.k === "blocks" || p.k === "page")) return undefined;
    const m = /^\s*\(([^()\s]{1,20})\)\s*$/.exec(rawText(tail));
    const counted = tail.some((p) => p.k === "count");
    if (!m || !(counted || (tail.some((p) => p.k === "tab") && /^[\d.]+[a-z]?$/.test(m[1]!)) || (math[0]!.k === "display" && /^[\d.]+$/.test(m[1]!)) || (this.r.own && x.style.name === "equation"))) return undefined;
    const tex = math.map((p) => (p.k === "display" ? p.tex : p.k === "node" && p.node.t === "Math" ? p.node.tex : "")).join(" ");
    const numbered = counted || /^[\d.]+[a-z]?$/.test(m[1]!);
    const env = math.find((p) => p.k === "display" && p.env) as Extract<Piece, { k: "display" }> | undefined;
    const b: Block = { t: "MathBlock", tex: numbered ? tex : `${tex} \\tag{${m[1]}}`, ...(env?.env ? { env: env.env } : {}), numbered };
    this.bind(x.bookmarks, b);
    return b;
  }

  // ------------------------------------------------------------ building

  build(items: Item[], env: Env): Block[] {
    const out: Block[] = [];
    /** Bookmarks of paragraphs that were only there to hold them. */
    let anchors: string[] = [];
    /** The caption of a figure or table still to come. */
    const push = (b: Block) => {
      if (anchors.length) {
        this.bind(anchors, b);
        anchors = [];
      }
      out.push(b);
    };
    const breakPage = () => {
      if (out.length ? out[out.length - 1]!.t !== "PageBreak" : !env.top) out.push({ t: "PageBreak" });
    };
    if (env.depth > 60) return out;

    for (let i = 0; i < items.length; ) {
      const x = items[i]!;
      if (x.t === "toc") {
        i++;
        if (x.depth !== undefined && x.depth !== 3) this.meta.tocDepth = x.depth;
        if (x.page) breakPage();
        if (env.top && !out.length) this.meta.toc = true;
        else push({ t: "TOC" });
        continue;
      }
      if (x.t === "block") {
        i++;
        this.bind(x.bookmarks ?? [], x.block);
        push(x.block);
        // Where people put a table's caption below it.
        const next = this.skip(items, i);
        const cap = x.block.t === "Table" && !x.block.caption ? this.caption(items[next]) : undefined;
        if (cap && cap.kind === "table" && this.next(items, next + 1)?.t !== "block") {
          this.captionTable(x.block as Of<"Table">, cap);
          i = next + 1;
        }
        continue;
      }
      if (x.t === "box") {
        i++;
        if (x.tag === "row") {
          const at = this.skip(items, i);
          const cap = this.caption(items[at]);
          if (cap?.kind === "figure") {
            push(this.figureBox([x, items[at]!], { ...env, top: false, plain: false, depth: env.depth + 1 }, []));
            i = at + 1;
            continue;
          }
        }
        for (const b of this.box(x, env)) push(b);
        continue;
      }

      const from = i;
      const blocks = this.group(items, i, env);
      i = Math.max(blocks.next, from + 1);
      if (x.p.pageBreak && (env.top || this.r.own) && !(x.style.role === "spacer" && !x.p.pageBreak)) breakPage();
      if (!blocks.out.length && x.anchors.length) anchors.push(...x.anchors.filter((n) => !this.targets.has(n)));
      for (const b of blocks.out) {
        if (b.t === "PageBreak") breakPage();
        else push(b);
      }
      for (let k = from; k < i; k++) {
        const y = items[k]!;
        if (y.t !== "para" || y.section === undefined) continue;
        const next = this.r.sections[y.section + 1];
        const type = attr(kid(next, "type"), "val") ?? "nextPage";
        if (next && type !== "continuous") breakPage();
      }
    }
    if (env.top) while (out[out.length - 1]?.t === "PageBreak") out.pop();
    if (anchors.length) for (const n of anchors) if (!this.targets.has(n) && out.length) this.targets.set(n, out[out.length - 1]!);
    return out;
  }

  /** The next item with something in it. */
  private skip(items: Item[], i: number): number {
    let k = i;
    while (k < items.length && this.empty(items[k]!) && k - i < 6) k++;
    return k;
  }
  private next(items: Item[], i: number): Item | undefined {
    return items[this.skip(items, i)];
  }

  /** The paragraph at `i`, with the ones after it that belong to it. */
  private group(items: Item[], i: number, env: Env): { out: Block[]; next: number } {
    const x = items[i] as ParaItem;
    const role = x.style.role;
    const one = (b: Block | undefined) => ({ out: b ? [b] : [], next: i + 1 });

    if (role === "rule" || (!this.r.own && this.empty(x) && x.p.border === "bottom" && x.pieces.every((p) => p.k === "bookmark"))) return one({ t: "HorizontalRule" });
    if (this.listed(x)) return this.list(items, i, env);
    if (this.empty(x)) {
      const space = this.space(x);
      return one(space ? { t: "Div", attr: space === "fill" ? { classes: ["vfill"] } : { classes: ["vspace"], attrs: { height: `${space}pt` } }, blocks: [] } : undefined);
    }
    if (role === "spacer" && !x.pieces.some((p) => p.k !== "bookmark")) return one(undefined);

    if (role === "heading" || (role === "title" && env.top)) return { out: this.heading(x, env), next: i + 1 };

    const cap = role === "caption" || role === "subcaption" ? this.caption(x) : undefined;
    if (cap) {
      const at = this.skip(items, i + 1);
      const after = items[at];
      if (after?.t === "block" && after.block.t === "Table" && !after.block.caption && cap.kind !== "figure") {
        this.captionTable(after.block, cap);
        this.bind(after.bookmarks ?? [], after.block);
        return { out: [after.block], next: at + 1 };
      }
      if (after?.t === "para" && after.style.role === "code" && (cap.kind === "listing" || this.r.own)) {
        const b = this.code(items, at);
        const code = b.out[0] as Of<"CodeBlock">;
        code.attr = { ...code.attr, attrs: { ...code.attr?.attrs, caption: plainText(cap.content) } };
        this.bind(x.bookmarks, code);
        return b;
      }
      if (this.pictures(after)) {
        const f = this.figure(items, at, env, cap);
        if (f) return f;
      }
      return { out: this.paragraph({ ...x, style: { ...x.style, role: "body" } }, env), next: i + 1 };
    }

    if (role === "figure" || this.pictures(x)) {
      const f = this.figure(items, i, env);
      if (f) return f;
      return { out: this.paragraph(x, env), next: i + 1 };
    }
    if (role === "quote" && !env.quote) {
      let k = i;
      const inner: Item[] = [];
      while (k < items.length) {
        const y = items[k]!;
        if (y.t === "para" && ((y.style.role === "quote" && !(k > i && y.p.pageBreak)) || (this.empty(y) && !this.r.own && (this.next(items, k) as ParaItem | undefined)?.style?.role === "quote"))) inner.push(k === i ? { ...y, p: { ...y.p, pageBreak: false } } : y);
        else break;
        k++;
      }
      return { out: [{ t: "BlockQuote", blocks: this.build(inner, { ...env, top: false, quote: true, plain: false, depth: env.depth + 1 }) }], next: k };
    }
    if (role === "rawLatex") return one({ t: "RawBlock", format: "latex", text: rawText(x.pieces) });
    if (role === "code" || this.typewriter(x)) return this.code(items, i);
    if (role === "term") return this.definitions(items, i, env);
    if (role === "bibliography" && x.pieces.some((p) => p.k === "bookmark" && p.name.startsWith("_k"))) return this.bibliography(items, i);

    const align = !this.r.own && role !== "calloutTitle" && !env.note && (x.p.align === "center" || x.p.align === "right") ? x.p.align : undefined;
    if (align && !x.pieces.some((p) => p.k === "display")) {
      const same: Block[] = [];
      let k = i;
      for (; k < items.length; k++) {
        const y = items[k]!;
        if (y.t !== "para" || this.empty(y) || y.p.align !== align || (k > i && (y.p.pageBreak || y.section !== undefined)) || !/^(body|list|author|affiliation|date|subtitle)$/.test(y.style.role) || this.listed(y) || this.pictures(y) || this.typewriter(y)) break;
        same.push(...this.paragraph(y, { ...env, plain: false }));
        if (y.section !== undefined) {
          k++;
          break;
        }
      }
      if (k > i && same.length) return { out: same.every((b) => b.t === "Para") ? [{ t: "Div", attr: { classes: [align === "center" ? "center" : "flushright"] }, blocks: same }] : same, next: k };
    }
    return { out: this.paragraph(x, env), next: i + 1 };
  }

  // ------------------------------------------------------------ headings

  private heading(x: ParaItem, env: Env): Block[] {
    const literal = x.pieces.some((p) => "role" in p && p.role === "sectionNumber");
    const pieces = x.pieces.filter((p) => !("role" in p && p.role === "sectionNumber"));
    let content = this.inlines(x, pieces, true).map((i): Inline => (i.t === "LineBreak" ? { t: "Text", text: " " } : i));
    const only = content[0];
    // Bold by hand in a heading says nothing a heading does not.
    if (content.length === 1 && only?.t === "Strong" && !this.r.own) content = only.content;
    if (!content.length) return x.pieces.some((p) => p.k === "page") ? [{ t: "PageBreak" }] : [];
    const n = x.num;
    const number = literal || (!!n && n.format !== "none" && n.format !== "bullet");
    const classes: string[] = [];
    if (n && n.format === "upperLetter" && !this.appendix && x.style.level === Math.min(x.style.level, ...this.headings.filter((h) => h.number).map((h) => h.block.level)) && this.headings.some((h) => h.number)) {
      this.appendix = true;
      classes.push("appendix");
    }
    if (x.style.unlisted && env.top) classes.push("unlisted");
    const b: Of<"Heading"> = { t: "Heading", level: (x.style.role === "title" ? 1 : x.style.level) as 1, content, numbered: true, ...(classes.length ? { attr: { classes } } : {}) };
    this.headings.push({ block: b, number });
    this.bind(x.bookmarks, b);
    const after = x.pieces.flatMap((p): Block[] => (p.k === "blocks" ? p.blocks : p.k === "page" ? [{ t: "PageBreak" }] : []));
    const pageFirst = x.pieces.findIndex((p) => p.k === "page");
    const early = pageFirst >= 0 && !rawText(x.pieces.slice(0, pageFirst)).trim();
    return early ? [{ t: "PageBreak" }, b, ...after.filter((a) => a.t !== "PageBreak")] : [b, ...after];
  }

  // ------------------------------------------------------------ captions, figures, tables

  private caption(x: Item | undefined): Caption | undefined {
    if (x?.t !== "para" || (x.style.role !== "caption" && x.style.role !== "subcaption")) return undefined;
    const kindOf = (word: string): Caption["kind"] => {
      const w = word.replace(/[^\p{L}]/gu, "");
      return FIGURE.test(w) ? "figure" : TABLE.test(w) ? "table" : LISTING.test(w) ? "listing" : /^algorith?m(us)?$/i.test(w) ? "algorithm" : /^(equation|gleichung|formula)$/i.test(w) ? "equation" : undefined;
    };
    const at = x.pieces.findIndex((p) => p.k === "count");
    const before = at >= 0 ? rawText(x.pieces.slice(0, at)) : "";
    if (at >= 0 && before.length <= 60) {
      const count = x.pieces[at] as Extract<Piece, { k: "count" }>;
      const rest = this.after(x.pieces.slice(at + 1), /^\s*[:.\u2013\u2014-]?\s*/);
      if (/\d\.\s*$/.test(before) || count.within) this.within = true;
      return { item: x, kind: kindOf(before) ?? kindOf(count.id), numbered: true, typed: false, within: count.within, content: this.inlines(x, rest, true) };
    }
    if (this.r.own) {
      // texwright sets the words "Listing:" in a style of their own; the rest is the caption.
      const label = x.pieces.filter((p) => p.k === "text" && p.role === "captionLabel");
      const text = rawText(label);
      if (text) return { item: x, kind: kindOf(text), numbered: /\d/.test(text), typed: false, within: false, content: this.inlines(x, x.pieces.filter((p) => !label.includes(p)), true) };
      return { item: x, kind: undefined, numbered: false, typed: false, within: false, content: this.inlines(x, x.pieces, true) };
    }
    const m = TYPED.exec(rawText(x.pieces).slice(0, 200));
    const kind = m ? kindOf(m[1]!) : undefined;
    if (m && kind) return { item: x, kind, numbered: true, typed: true, within: false, content: this.inlines(x, this.cut(x.pieces, m[0].length), true) };
    return { item: x, kind: undefined, numbered: false, typed: false, within: false, content: this.inlines(x, x.pieces, true) };
  }

  /** Pieces without what the pattern matches at their start. */
  private after(pieces: Piece[], re: RegExp): Piece[] {
    return this.cut(pieces, re.exec(rawText(pieces).slice(0, 20))?.[0].length ?? 0);
  }

  private cut(pieces: Piece[], n: number): Piece[] {
    let left = n;
    const out: Piece[] = [];
    for (const p of pieces) {
      if (left <= 0 || p.k === "bookmark") out.push(p);
      else if (p.k === "text") {
        if (p.text.length > left) out.push({ ...p, text: p.text.slice(left) });
        left -= p.text.length;
      } else if (p.k === "group") {
        out.push({ ...p, pieces: this.cut(p.pieces, left) });
        left -= rawText(p.pieces).length;
      } else left -= rawText([p]).length;
    }
    return out;
  }

  private captionTable(b: Of<"Table">, cap: Caption): void {
    if (cap.content.length) b.caption = cap.content;
    if (!cap.numbered) b.attr = { ...b.attr, classes: [...(b.attr?.classes ?? []), "unnumbered"] };
    if (cap.typed) this.r.losses.add("typedNumber");
    this.bind(cap.item.bookmarks, b);
  }

  /** The pictures from `i` on, with a caption below them (or `above`, given). */
  private figure(items: Item[], i: number, env: Env, above?: Caption): { out: Block[]; next: number } | undefined {
    const parts: ParaItem[] = [];
    let k = i;
    const own = this.r.own;
    for (; k < items.length; k++) {
      const y = items[k]!;
      if (y.t !== "para" || (k > i && y.p.pageBreak)) break;
      if (own ? y.style.role === "figure" : this.pictures(y)) parts.push(y);
      else break;
      if (above && !own) {
        k++;
        break;
      }
    }
    if (!parts.length) return undefined;
    const at = own ? k : this.skip(items, k);
    const found = above ?? this.caption(items[at]);
    // A caption that says "Table" and has a table after it belongs there.
    const cap = found && (above || (found.kind !== "table" && !(found.kind === undefined && this.next(items, at + 1)?.t === "block"))) ? found : undefined;
    const next = cap && !above ? at + 1 : k;
    const charts = parts.flatMap((y) => this.charts(y));
    const images: Block[] = [];
    for (const y of parts) {
      const content = this.inlines(y);
      if (content.length) images.push(content.every((c) => c.t === "Image" || c.t === "Link" || (c.t === "Text" && !c.text.trim()) || c.t === "LineBreak") ? { t: "Plain", content } : { t: "Para", content });
    }
    if (cap?.typed) this.r.losses.add("typedNumber");
    if (charts.length && !images.length) {
      const one = charts[0]!;
      if (cap) {
        one.attr = { ...one.attr, ...(cap.content.length ? { attrs: { ...one.attr?.attrs, caption: plainText(cap.content) } } : {}) };
        this.bind(cap.item.bookmarks, one);
      }
      return { out: charts, next };
    }
    if (!cap && own) return parts[0]!.style.role === "figure" ? { out: images, next } : undefined;
    if (!cap && (!env.top || parts.some((y) => this.inlines(y).length > 1 && y.p.align !== "center"))) return undefined;
    const f: Of<"Figure"> = { t: "Figure", content: [...images, ...charts], ...(cap?.content.length ? { caption: cap.content } : {}), numbered: !!cap?.numbered };
    if (cap && !cap.numbered) f.attr = { classes: ["unnumbered"] };
    if (cap) this.bind(cap.item.bookmarks, f);
    return { out: [this.sameAlt(f)], next };
  }

  // ------------------------------------------------------------ code

  /** All of the paragraph is in a typewriter face. */
  private typewriter(x: ParaItem): boolean {
    let any = false;
    for (const p of x.pieces) {
      if (p.k === "text") {
        if (!p.text.trim()) continue;
        if (p.role !== "mono") return false;
        any = true;
      } else if (p.k !== "tab" && p.k !== "break" && p.k !== "bookmark") return false;
    }
    return any;
  }

  private code(items: Item[], i: number): { out: Block[]; next: number } {
    const x = items[i] as ParaItem;
    const lines = [rawText(x.pieces)];
    let k = i + 1;
    if (!this.r.own && x.style.name !== "source code") {
      for (;;) {
        // Blank lines belong to it when code goes on after them.
        const n = this.skip(items, k);
        const y = items[n];
        if (y?.t !== "para" || y.p.pageBreak || !((y.style.role === "code" && x.style.role === "code") || (this.typewriter(y) && this.typewriter(x)))) break;
        for (; k < n; k++) lines.push("");
        lines.push(rawText(y.pieces));
        k++;
      }
    }
    const text = lines.join("\n").replace(/\u00a0/g, " ");
    const b: Of<"CodeBlock"> = { t: "CodeBlock", text, ...(x.style.kind ? { lang: x.style.kind } : {}) };
    this.bind(x.bookmarks, b);
    return { out: [b], next: k };
  }

  // ------------------------------------------------------------ lists

  private check(x: ParaItem): Extract<Piece, { k: "check" }> | undefined {
    const first = x.pieces.find((p) => p.k !== "bookmark" && !(p.k === "text" && !p.text.trim()));
    return first?.k === "check" ? first : undefined;
  }

  private listed(x: Item): boolean {
    if (x.t !== "para" || /^(heading|title|caption|subcaption|bibliography|tocTitle)$/.test(x.style.role)) return false;
    if (x.num && x.num.format !== "none") return x.pieces.some((p) => p.k !== "bookmark") || this.r.own;
    return !!this.check(x);
  }

  private itemLeft(x: ParaItem): number {
    return x.num ? x.num.left : (x.p.left ?? 0);
  }

  /** How much deeper `b` stands than `a`: above 0 is inside it, 0 beside it. */
  private deeper(a: ParaItem, b: ParaItem): number {
    const d = this.itemLeft(b) - this.itemLeft(a);
    if (a.num && b.num) {
      if (a.num.id === b.num.id || this.r.own || Math.abs(d) <= 100) return b.num.level - a.num.level || (a.num.id === b.num.id || this.r.own || Math.abs(d) <= 20 ? 0 : 0);
      return d;
    }
    return Math.abs(d) <= 60 ? 0 : d;
  }

  /** Where something that is not a list item starts, from the left. */
  private leftOf(x: Item): number {
    if (x.t === "para") return this.listed(x) ? this.itemLeft(x) : (x.p.left ?? 0);
    if (x.t === "block") return x.left;
    if (x.t === "toc") return 0;
    if (x.left !== undefined) return x.left;
    if (/^div:.*\bletter-(from|closing)\b/.test(x.tag)) return 0;
    const inner = x.items.filter((y) => !(y.t === "para" && (y.style.role === "spacer" || y.style.role === "rule")));
    return inner.length ? Math.min(...inner.slice(0, 1000).map((y) => this.leftOf(y))) : 0;
  }

  private list(items: Item[], i: number, env: Env): { out: Block[]; next: number } {
    const first = items[i] as ParaItem;
    const own = this.r.own;
    const ordered = !!first.num && first.num.format !== "bullet";
    const left = this.itemLeft(first);
    const entries: { x: ParaItem; children: Item[] }[] = [{ x: first, children: [] }];
    let last = first.num?.value ?? 0;
    let k = i + 1;
    const inside = (y: Item): boolean => {
      if (y.t === "para" && this.listed(y)) return this.deeper(first, y) > 0;
      if (y.t === "toc" || (y.t === "para" && /^(heading|title)$/.test(y.style.role))) return false;
      const at = this.leftOf(y);
      if (own) return at >= left - 20;
      if (y.t === "para" && (y.style.role === "listContinue" || (y.style.role === "list" && !y.num))) return at >= left - 20 || at > 0;
      return left > 0 && at >= left - 20 && !(y.t === "para" && y.p.align === "center");
    };
    while (k < items.length) {
      const at = own ? k : this.skip(items, k);
      const y = items[at];
      if (!y) break;
      const entry = entries[entries.length - 1]!;
      const spacer = y.t === "para" && y.style.role === "spacer";
      if (spacer && !y.anchors.length && !y.p.pageBreak) {
        // Only space: it goes where the next one goes.
        k = at + 1;
        continue;
      }
      if (spacer ? items[at + 1] && inside(items[at + 1]!) : inside(y)) {
        entry.children.push(y);
        k = at + 1;
        continue;
      }
      if (y.t !== "para" || !this.listed(y) || this.deeper(first, y) < 0 || (y.p.pageBreak && !own)) break;
      const orderedToo = !!y.num && y.num.format !== "bullet";
      if (orderedToo !== ordered) break;
      if (ordered && y.num!.id !== first.num!.id && (own || y.num!.value !== last + 1)) break;
      last = y.num?.value ?? 0;
      entries.push({ x: y, children: [] });
      k = at + 1;
    }

    const bodies = entries.map((e) => {
      const task = this.check(e.x);
      let pieces = e.x.pieces;
      if (task) {
        const at = pieces.indexOf(task);
        pieces = pieces.filter((_, n) => n !== at);
        const n = pieces.findIndex((p) => p.k === "tab");
        if (n >= 0 && !rawText(pieces.slice(0, n)).trim()) pieces = pieces.filter((_, m) => m !== n);
      }
      return { task, x: { ...e.x, pieces }, children: e.children };
    });
    // Between the items of a loose list there is space; so there is where an item has several paragraphs.
    const several = (list: Item[]) => list.some((y) => y.t === "para" && !this.listed(y) && !this.empty(y) && /^(body|list|listContinue)$/.test(y.style.role));
    const tight = own ? first.p.contextual !== false : !bodies.some((b) => several(b.children));
    const inner: Env = { ...env, top: false, plain: tight, quote: env.quote, depth: env.depth + 1 };
    const made = bodies.map((b) => [...this.paragraph(b.x, inner), ...this.build(b.children, inner)]);
    const list: Of<"List"> = { t: "List", ordered, tight, items: made };
    if (ordered) {
      const n = first.num!;
      if (n.value !== 1) list.start = n.value;
      const style = { lowerLetter: "lower-alpha", upperLetter: "upper-alpha", lowerRoman: "lower-roman", upperRoman: "upper-roman" }[n.format as "lowerLetter"] as Of<"List">["style"] | undefined;
      if (style) list.style = style;
      if (/^\(%\d\)$/.test(n.text)) list.delim = "()";
      else if (/%\d\)$/.test(n.text)) list.delim = ")";
    }
    if (bodies.some((b) => b.task)) list.task = bodies.map((b) => (b.task ? b.task.on : null));
    return { out: [list], next: k };
  }

  private definitions(items: Item[], i: number, env: Env): { out: Block[]; next: number } {
    const out: Of<"DefList"> = { t: "DefList", items: [] };
    let k = i;
    while (k < items.length) {
      const term = items[k]!;
      if (term.t !== "para" || term.style.role !== "term") break;
      k++;
      const least = (term.p.left ?? 0) + 40;
      const defs: Item[][] = [];
      while (k < items.length) {
        const y = items[k]!;
        const spacer = y.t === "para" && y.style.role === "spacer";
        if (y.t === "para" && y.style.role === "definition") defs.push([y]);
        else if (defs.length && (spacer || (this.r.own && y.t !== "toc" && !(y.t === "para" && y.style.role === "term") && this.leftOf(y) >= least))) defs[defs.length - 1]!.push(y);
        else if (this.r.own && !defs.length && this.leftOf(y) >= least) defs.push([y]);
        else break;
        k++;
      }
      out.items.push({ term: this.inlines(term), defs: defs.map((d) => this.build(d, { ...env, top: false, plain: false, depth: env.depth + 1 })) });
    }
    return { out: [out], next: k };
  }

  private bibliography(items: Item[], i: number): { out: Block[]; next: number } {
    const entries: { key: string; content: Inline[] }[] = [];
    let k = i;
    let labels = 0;
    for (; k < items.length; k++) {
      const y = items[k]!;
      const mark = y.t === "para" && y.style.role === "bibliography" ? y.pieces.find((p) => p.k === "bookmark" && p.name.startsWith("_k")) : undefined;
      if (y.t !== "para" || !mark || mark.k !== "bookmark") break;
      const tab = y.pieces.findIndex((p) => p.k === "tab");
      const labelled = tab >= 0 && rawText(y.pieces.slice(0, tab)).length < 60;
      if (labelled) labels++;
      entries.push({ key: anchorOf(mark.name) ?? mark.name.slice(2), content: this.inlines(y, labelled ? y.pieces.slice(tab + 1) : y.pieces, true) });
    }
    const list: Of<"Bibliography"> = { t: "Bibliography", items: entries };
    listLook.set(list, { labelled: labels > 0 });
    return { out: [list], next: k };
  }

  // ------------------------------------------------------------ containers

  private box(x: Extract<Item, { t: "box" }>, env: Env): Block[] {
    const inner: Env = { ...env, top: false, plain: false, depth: env.depth + 1 };
    const [name, rest = ""] = x.tag.split(/:(.*)/s) as [string, string?];
    const head = x.items.find((y): y is ParaItem => y.t === "para");
    const lead = head?.anchors.filter((n) => !this.targets.has(n)) ?? [];
    const claim = (b: Block): Block => {
      this.bind(lead, b);
      return b;
    };
    const page: Block[] = head?.p.pageBreak ? [{ t: "PageBreak" }] : [];
    if (head?.p.pageBreak) head.p = { ...head.p, pageBreak: false };
    switch (name) {
      case "quote":
        return [...page, { t: "BlockQuote", blocks: this.build(x.items, { ...inner, quote: true }) }];
      case "figure":
        return [...page, lone(this.figureBox(x.items, inner, lead))];
      case "algorithm": {
        const cap = this.caption(x.items.find((y) => y.t === "para" && y.style.role === "caption"));
        const f: Of<"Figure"> = {
          t: "Figure",
          content: this.build(x.items.filter((y) => !(y.t === "para" && y.style.role === "caption")), inner),
          ...(cap?.content.length ? { caption: cap.content } : {}),
          numbered: !!cap?.numbered,
          attr: { classes: ["algorithm"] },
        };
        this.bind(cap?.item.bookmarks ?? lead, f);
        return [...page, f];
      }
      case "theorem":
        return [...page, this.theorem(rest, x.items, inner)];
      case "callout": {
        const title = head?.style.role === "calloutTitle" ? rawText(head.pieces).trim() : undefined;
        const { plain, ...attrs } = x.attrs ?? {};
        if (title !== undefined && title !== capital(rest)) attrs.title = title;
        // sx: a box without a title of its own must not grow one.
        if (title === undefined) attrs.title = "";
        const b: Block = { t: "Div", attr: { classes: [rest], ...(Object.keys(attrs).length ? { attrs } : {}) }, blocks: [] };
        if (!plain) claim(b);
        b.blocks = this.build(title === undefined ? x.items : x.items.filter((y) => y !== head), inner);
        return [...page, b];
      }
      case "div": {
        const classes = rest.split(" ").filter(Boolean);
        const b: Block = { t: "Div", attr: { classes }, blocks: [] };
        claim(b);
        const row = classes.includes("columns") ? x.items.find((y): y is Extract<Item, { t: "box" }> => y.t === "box" && y.tag === "row") : undefined;
        if (classes.includes("algorithmic")) this.pseudocode(b, x.items);
        // Our own columns: a cell holds one, its own div inside.
        else if (row) b.blocks = row.items.flatMap((c) => {
          const made = c.t === "box" ? this.build(c.items, inner) : [];
          let col = made.find((y): y is Of<"Div"> => y.t === "Div" && !!y.attr.classes?.includes("column"));
          // One left empty for its room, or one whose text was typed in Word, is a column all the same.
          const bare = !col && c.t === "box";
          if (bare) col = { t: "Div", attr: { classes: ["column"] }, blocks: made };
          const width = c.t === "box" ? c.attrs?.width : undefined;
          if (col && width) col.attr = { ...col.attr, attrs: { ...col.attr.attrs, width } };
          return bare ? [col!] : made;
        });
        else b.blocks = classes.reduce((made, c) => cardList(c, made), this.build(x.items, inner));
        return [...page, b];
      }
      default:
        return this.build(x.items, inner);
    }
  }

  private figureBox(items: Item[], env: Env, lead: string[]): Of<"Figure"> {
    const at = items.findIndex((y, k) => y.t === "para" && y.style.role === "caption" && k >= items.length - 2);
    const cap = this.caption(items[at]);
    const f: Of<"Figure"> = { t: "Figure", content: [], ...(cap?.content.length ? { caption: cap.content } : {}), numbered: !!cap?.numbered };
    this.bind(cap?.item.bookmarks ?? lead, f);
    if (cap && !cap.numbered) f.attr = { classes: ["unnumbered"] };
    for (const y of cap ? items.filter((_, k) => k !== at) : items) {
      if (y.t !== "box" || y.tag !== "row") {
        f.content.push(...this.build([y], env));
        continue;
      }
      for (const c of y.items) {
        if (c.t !== "box" || !c.items.some((z) => !this.empty(z))) continue;
        const sub = c.items.findIndex((z) => z.t === "para" && z.style.role === "subcaption");
        const s = this.subcaption(c.items[sub] as ParaItem | undefined);
        const body = c.items.filter((_, k) => k !== sub);
        const g: Of<"Figure"> = { t: "Figure", content: this.build(body, env), ...(s?.content.length ? { caption: s.content } : {}), numbered: !!s?.numbered };
        this.bind(s?.names ?? (body[0]?.t === "para" ? body[0].anchors : []), g);
        if (g.label !== undefined && f.label !== undefined) this.partOf.set(g.label, f.label);
        f.content.push(this.sameAlt(g));
      }
    }
    f.content = f.content.map((b) => (b.t === "Para" && b.content.every((i) => i.t === "Image") ? { t: "Plain", content: b.content } : b));
    return this.sameAlt(f);
  }

  private subcaption(x: ParaItem | undefined): { content: Inline[]; numbered: boolean; names: string[] } | undefined {
    if (!x) return undefined;
    const label = x.pieces.filter((p) => p.k === "text" && p.role === "captionLabel");
    return { content: this.inlines(x, x.pieces.filter((p) => !label.includes(p)), true), numbered: label.length > 0, names: x.bookmarks };
  }

  private theorem(kind: string, items: Item[], env: Env): Block {
    const head = items.find((y): y is ParaItem => y.t === "para");
    const b: Of<"Theorem"> = { t: "Theorem", kind, name: capital(kind), blocks: [], numbered: false };
    let rest = items;
    if (head) {
      const isHead = (p: Piece) => "role" in p && p.role === "theoremHead";
      const p = head.pieces;
      let k = 0;
      let name = "";
      let end = -1;
      for (; k < p.length; k++) {
        const q = p[k]!;
        if (q.k === "bookmark") continue;
        if (!isHead(q)) break;
        if (q.k === "count") {
          b.numbered = true;
          const base = kind.replace(/[^A-Za-z0-9]+/g, "");
          if (q.id.toLowerCase() !== base.toLowerCase()) b.counter = q.id.toLowerCase();
          if (q.within || /\d\.\s*$/.test(name)) b.withinSection = true;
        } else if (q.k === "text") {
          // "1." before the count is the section's part of the number.
          if (/^\.\s*$/.test(q.text) && !p.slice(k + 1).some((y) => y.k === "count" && isHead(y))) {
            end = k;
            break;
          }
          name += q.text;
          if (/[^\d.]\.\s*$/.test(name) && !b.numbered) {
            end = k;
            name = name.replace(/\.\s*$/, "");
            break;
          }
        }
      }
      if (end < 0) {
        // Up to the dot after the note in parentheses.
        const dot = p.findIndex((q, n) => n >= k && isHead(q) && q.k === "text" && /^\.\s*$/.test(q.text));
        if (dot >= 0) {
          // The note stands upright in an italic style, so upright is what it is and italic is emphasis.
          const note = head.style.r.italic ? turned(p.slice(k, dot)) : p.slice(k, dot);
          const l = note.map((q) => q.k === "text" && !!q.text.trim()).lastIndexOf(true);
          const end_ = note[l];
          if (end_?.k === "text") note[l] = { ...end_, text: end_.text.replace(/\)\s*$/, "") };
          b.title = this.inlines(head, this.after(note, /^\s*\(/), true);
          end = dot;
        }
      }
      if (end >= 0) {
        name = name.replace(/\s*[\d.]*\s*$/, "").trim();
        if (name) b.name = name;
        this.bind(head.bookmarks, b);
        rest = items.map((y) => (y === head ? { ...head, pieces: p.slice(end + 1), bookmarks: [], anchors: [] } : y));
      }
    }
    if (head?.style.r.italic && this.r.own) {
      // Paragraphs in other styles (lists) are set italic by hand to go with the rest; there too upright is emphasis.
      const all = (list: Item[]): Item[] =>
        list.map((y) => (y.t === "box" && !y.tag.startsWith("theorem") && !y.tag.startsWith("callout") ? { ...y, items: all(y.items) } : y.t === "para" && !y.style.r.italic ? { ...y, pieces: turned(y.pieces) } : y));
      rest = all(rest);
    }
    const last = rest[rest.length - 1];
    if (kind === "proof" && last?.t === "para") {
      const n = last.pieces.map((q) => q.k === "text" && q.text.trim() !== "").lastIndexOf(true);
      const q = last.pieces[n];
      if (q?.k === "text" && /\u25a1\s*$/.test(q.text)) {
        const pieces = last.pieces.slice(0, n);
        if (q.text.trim() !== "\u25a1") pieces.push({ ...q, text: q.text.replace(/\u25a1\s*$/, "") });
        while (pieces[pieces.length - 1]?.k === "tab") pieces.pop();
        rest = [...rest.slice(0, -1), { ...last, pieces }];
      }
    }
    b.blocks = this.build(rest, { ...env, quote: env.quote });
    return b;
  }

  private pseudocode(b: Of<"Div">, items: Item[]): void {
    const size = this.r.styles.size;
    const lines = items.filter((y): y is ParaItem => y.t === "para");
    const base = Math.min(...lines.map((y) => y.p.left ?? 0));
    let every = 0;
    const made: { nonum: boolean; block: Of<"Div"> }[] = [];
    let n = 0;
    for (const y of lines) {
      const at = y.pieces.findIndex((p) => p.k === "tab");
      const number = at >= 0 ? /^\s*(\d+):\s*$/.exec(rawText(y.pieces.slice(0, at))) : null;
      const gutter = at >= 0 && (number || !rawText(y.pieces.slice(0, at)).trim());
      if (number) every ||= Number(number[1]);
      const level = Math.max(0, Math.min(20, Math.round(((y.p.left ?? 0) - base) / (30 * size))));
      const content = this.inlines(y, gutter ? y.pieces.slice(at + 1) : y.pieces);
      n++;
      made.push({ nonum: !!gutter && !number, block: { t: "Div", attr: { classes: ["alg-line"], attrs: { level: String(level) } }, blocks: [{ t: "Plain", content }] } });
    }
    void n;
    if (every) b.attr.attrs = { ...b.attr.attrs, numbered: String(every) };
    if (every === 1) for (const m of made) if (m.nonum) m.block.attr.classes = ["alg-line", "alg-nonum"];
    b.blocks = made.map((m) => m.block);
  }

  // ------------------------------------------------------------ the end

  /** Settles numbering and references, once all blocks are made. */
  finish(blocks: Block[]): void {
    if (this.headings.some((h) => h.number)) {
      this.meta.numberSections = true;
      for (const { block: b, number } of this.headings) {
        if (number) continue;
        b.numbered = false;
        b.attr = { ...b.attr, classes: ["unnumbered", ...(b.attr?.classes ?? [])] };
      }
    }
    if (this.within) this.meta.numberWithin = 1;
    // The heading the writer sets over a bibliography comes again by itself.
    for (let k = blocks.length - 1; k > 0 && this.r.own; k--) {
      const h = blocks[k - 1]!;
      if (blocks[k]!.t === "Bibliography" && h.t === "Heading" && h.attr?.classes?.includes("unlisted")) {
        const look = listLook.get(blocks[k] as Of<"Bibliography">);
        if (look) look.heading = h;
        blocks.splice(--k, 1);
      }
    }
    for (const p of this.r.pending) this.settle(p);
    this.tidy([...blocks, ...(this.meta.abstract ?? [])]);
  }

  private settle(p: Pending): void {
    const node = p.node as unknown as Record<string, unknown>;
    const become = (n: Inline) => {
      for (const k of Object.keys(node)) delete node[k];
      Object.assign(node, n);
    };
    const target = this.targets.get(p.bookmark);
    const own = this.r.own && !p.bookmark.startsWith("_") ? labelOfBookmark(p.bookmark) : undefined;
    if (p.how === "link") {
      const id = target && this.idOf(target);
      if (id !== undefined) node.url = `#${id}`;
      else if (own !== undefined) node.url = `#${slugify(own)}`;
      else {
        become({ t: "Span", attr: {}, content: (node.content as Inline[] | undefined) ?? [] });
        this.loose.add(p.node);
      }
      return;
    }
    const plain = () => {
      become({ t: "Span", attr: {}, content: p.content });
      this.loose.add(p.node);
    };
    const ref = (label: string, style: "number" | "auto" | "eq" | "page") => become({ t: "Ref", label, style });
    if (own !== undefined && (p.how !== "ref" || target) && (target === undefined || !("attr" in target && target.t === "Span"))) return ref(own, p.how === "ref" ? "number" : p.how);
    if (!target) return own !== undefined && p.how !== "ref" ? ref(own, p.how) : plain();
    if (p.how !== "ref") {
      const label = this.labelOf(target, p.bookmark);
      return label === undefined ? plain() : ref(label, p.how);
    }
    // Word's own reference: what it is follows from what it shows.
    const shown = plainText(p.content).replace(/\s+/g, " ").trim();
    const counted = target.t === "Heading" ? target.numbered && this.meta.numberSections : target.t === "Table" ? !!target.caption && !target.attr?.classes?.includes("unnumbered") : target.t === "Figure" || target.t === "MathBlock" || target.t === "Theorem" ? target.numbered : target.t === "CodeBlock";
    const style = !counted ? undefined : /^\(\d+(\.\d+)*\)$/.test(shown) && target.t === "MathBlock" ? "eq" : /^\(?\d+(\.\d+)*\)?$/.test(shown) ? "number" : /^\p{L}+\.? ?\(?\d+(\.\d+)*\)?$/u.test(shown) ? "auto" : undefined;
    const label = style && this.labelOf(target, p.bookmark);
    if (style && label !== undefined) return ref(label, style);
    const id = this.idOf(target);
    if (id === undefined || !p.content.length) return plain();
    become({ t: "Link", url: `#${id}`, content: p.content });
  }

  /** The label of a target; one is made from its words when it has none. */
  private labelOf(b: Block | Extract<Inline, { t: "Span" }>, bookmark: string): string | undefined {
    if (b.t === "Span") return this.r.own ? b.attr.id : undefined;
    const prefix = PREFIX[b.t];
    if (!prefix) return undefined;
    const has = b.t === "CodeBlock" ? b.attr?.id : "label" in b ? b.label : undefined;
    if (has !== undefined) return has;
    const words = plainText(b.t === "Heading" ? b.content : "caption" in b ? b.caption : b.t === "Theorem" ? b.title : b.t === "CodeBlock" ? [{ t: "Text", text: b.attr?.attrs?.caption ?? "" }] : undefined);
    const base = words.trim() ? slugify(words.trim().split(/\s+/).slice(0, 5).join(" ")) : slugify(bookmark.replace(/^_+/, ""));
    const label = this.unique(`${prefix}:${base}`);
    this.label(b, label);
    return label;
  }

  private idOf(b: Block | Extract<Inline, { t: "Span" }>): string | undefined {
    if (b.t === "Span") return b.attr.id;
    if (b.t === "Heading") {
      // The id a heading gets by itself, as Markdown gives it.
      this.headingIds();
      return b.id;
    }
    if (b.t === "Div") return (b.attr.id ??= this.unique("box"));
    if (!PREFIX[b.t]) return undefined;
    this.labelOf(b, "");
    return b.t === "CodeBlock" ? slugify(b.attr!.id!) : "id" in b ? b.id : undefined;
  }

  /** Set by the reader's entry point: gives every heading its id. */
  headingIds: () => void = () => {};

  /** Joins neighboring text and lets go of the spans that only held a place. */
  private tidy(blocks: Block[]): void {
    const clean = (list: Inline[]): void => {
      const out: Inline[] = [];
      const add = (i: Inline) => {
        const last = out[out.length - 1];
        // texwright writes "2b" as a reference to the figure and one to its part.
        if (i.t === "Ref" && last?.t === "Ref" && this.partOf.get(i.label) === last.label) out[out.length - 1] = i;
        else if (i.t === "Text" && last?.t === "Text") out[out.length - 1] = { t: "Text", text: last.text + i.text };
        else out.push(i);
      };
      for (const i of list) {
        if ("content" in i && Array.isArray(i.content)) clean(i.content);
        if (this.loose.has(i) && i.t === "Span") i.content.forEach(add);
        else if (i.t !== "Text" || i.text) add(i);
      }
      list.length = 0;
      for (const i of out) list.push(i);
    };
    walkBlocks(blocks, (b) => {
      for (const l of blockInlines(b)) clean(l);
    });
    walkBlocks(blocks, (b) => {
      if (b.t === "Bibliography") for (const it of b.items ?? []) clean(it.content);
    });
    for (const l of [this.meta.title, this.meta.subtitle, this.meta.date, ...(this.meta.author ?? []), ...(this.meta.affiliation ?? [])]) if (l) clean(l);
  }
}
