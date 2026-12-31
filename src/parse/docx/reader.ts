/**
 * Reads the text of a Word file: runs, fields, links, notes, pictures, and
 * the paragraphs and tables they stand in, in the order of the file. What the
 * paragraphs make together (lists, figures, quotations) is worked out from
 * its result by blocks.ts.
 *
 * Tracked changes are read as accepted. Everything that has no place in the
 * tree is counted in `losses`.
 *
 * sx! A stranger's file: nothing outside the package is ever read or fetched,
 * and no loop here runs on a number the file gives without a limit.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import type { Block, CiteItem, Inline } from "../../ast.js";
import { citationText } from "./cites.js";
import { labelOfBookmark } from "../../ooxml/docx/styles.js";
import { type OfficePackage, attr, deep, kid, kids, local } from "../../ooxml/package.js";
import type { XmlElement } from "../../svg/xml.js";
import { chartBlock } from "./charts.js";
import type { Losses } from "./losses.js";
import { ommlToTex, symbolChar } from "./math.js";
import { dataUri, pictureKind } from "./media.js";
import type { Numbering } from "./numbering.js";
import { type Mark, type Piece, inlinesOf, rawText } from "./pieces.js";
import { type ParaProps, type ParaStyle, type RunProps, type StyleSheet, colorful, layer, onOff, readParaProps, readRunProps, twips } from "./styles.js";

/** A paragraph as read, before its place in a list, a figure or a quotation is known. */
export interface ParaItem {
  t: "para";
  /** Its number in the file, from 1, and the heading above it. */
  n: number;
  style: ParaStyle;
  p: ParaProps;
  pieces: Piece[];
  /** Its number in a list or among the headings. */
  num?: { id: string; level: number; format: string; text: string; value: number; left: number };
  /** Numbering switched off by hand (numId 0). */
  unnumbered?: boolean;
  /** Bookmarks in it that something refers to, and those that stand before its text and hold nothing. */
  bookmarks: string[];
  anchors: string[];
  /** A section ends with it: the index of the section. */
  section?: number;
  /** The largest type in it, in points, where a run says so itself. */
  size?: number;
}

/** A content control or a table that is a container: its tag says what it is. */
export interface BoxItem {
  t: "box";
  tag: string;
  items: Item[];
  attrs?: Record<string, string>;
  /** Its indent, when it is a table's. */
  left?: number;
}

/** A block finished while reading, a table say. */
export interface BlockItem {
  t: "block";
  block: Block;
  left: number;
  bookmarks?: string[];
}

export interface TocItem {
  t: "toc";
  depth?: number;
  /** It starts a page. */
  page?: boolean;
}

export type Item = ParaItem | BoxItem | BlockItem | TocItem;

/** Something that points at a bookmark; decided when every bookmark's place is known. */
export interface Pending {
  node: Inline;
  bookmark: string;
  /** "link": an address in the document. "ref": what kind of reference follows from the text it shows. */
  how: "link" | "ref" | "number" | "auto" | "eq" | "page";
  content: Inline[];
}

interface Field {
  code: string;
  result: boolean;
  pieces: Piece[];
  /** Part of its result went out with an earlier paragraph. */
  open?: boolean;
  check?: boolean;
}

/** What the reader needs from the modules that read the blocks inside a note, a cell or a text box. */
export interface BlockHooks {
  blocks(items: Item[], note: boolean): Block[];
  table(e: XmlElement, r: DocxReader): Item[];
  /** A paragraph's text, with its anchors. */
  inlines(item: ParaItem): Inline[];
}

export const SIZES: Record<string, number> = { tiny: 0.5, scriptsize: 0.7, footnotesize: 0.8, small: 0.9, large: 1.2, Large: 1.44, LARGE: 1.728, huge: 2.074, Huge: 2.488 };
/** All pictures of a document together, as they stand in the tree. */
const MAX_PICTURES = 200 * 2 ** 20;

/** The understood half of an mc:AlternateContent: the new form when it is one this reads, else the old one. */
function choice(e: XmlElement): XmlElement | undefined {
  const known = kids(e, "Choice").find((c) => /^(wps|wpg|wpc|wpi|w14|w15|w16\w*|a14|c14|cx14|asvg|pic|wp14|m|v2)(\s|$)/.test(attr(c, "Requires") ?? ""));
  return known ?? kid(e, "Fallback") ?? kids(e, "Choice")[0];
}

/** "HYPERLINK "http://x" \o "tip"": the arguments, quotes off. */
function fieldArgs(code: string): string[] {
  return [...code.matchAll(/"((?:[^"\\]|\\.)*)"|(\S+)/g)].map((m) => (m[1] !== undefined ? m[1].replace(/\\(["\\])/g, "$1") : m[2]!));
}

export class DocxReader {
  /** Bookmarks that a field or a link names. */
  readonly used = new Set<string>();
  readonly pending: Pending[] = [];
  /** The section properties, in order; the last is the document's own. */
  readonly sections: XmlElement[] = [];
  readonly own: boolean;
  hooks!: BlockHooks;
  private part: string;
  private readonly notes = new Map<string, { e: XmlElement; part: string }>();
  private inNote = false;
  private fields: Field[] = [];
  private readonly unended = new Set<XmlElement>();
  private paragraphs = 0;
  private largest = 0;
  private carried: Piece[] = [];
  private waiting: string[] = [];
  private readonly open = new Map<string, string>();
  private readonly pictures = new Map<string, { src?: string; bytes: number; width?: number; height?: number }>();
  private pictureBytes = 0;
  /** Width of the text, in points: what a picture's share of the line is measured by. */
  textWidth = 468;
  /** Inside a table cell a share of the line would mean the cell's. */
  inCell = false;

  constructor(
    readonly pkg: OfficePackage,
    main: string,
    readonly styles: StyleSheet,
    readonly numbering: Numbering,
    readonly losses: Losses,
  ) {
    this.part = main;
    this.own = styles.own;
    const root = this.safe(main);
    this.scan(root);
    for (const kind of ["footnotes", "endnotes"] as const) {
      const part = this.pkg.target(main, { type: kind });
      const notes = part && this.safe(part);
      if (!notes) continue;
      this.scan(notes);
      for (const e of kids(notes, kind.slice(0, -1))) if (!/separator|notice/i.test(attr(e, "type") ?? "")) this.notes.set(`${kind}:${attr(e, "id")}`, { e, part });
    }
  }

  /** A part's root; a damaged one counts as lost, not as an error. */
  safe(part: string): XmlElement | undefined {
    try {
      return this.pkg.xml(part);
    } catch {
      this.losses.add("damaged");
      return undefined;
    }
  }

  private target(id: string | undefined): { target: string; external: boolean; type: string } | undefined {
    if (id === undefined) return undefined;
    try {
      return this.pkg.rels(this.part).find((r) => r.id === id);
    } catch {
      return undefined;
    }
  }

  /** Collects the names that fields and links use. */
  private scan(root: XmlElement | undefined): void {
    let code = "";
    const flush = () => {
      for (const word of code.split(/[\s"]+/)) if (word) this.used.add(word);
      code = "";
    };
    // Fields begun and not ended, by the story (a cell, a text box, the body) they stand in.
    const begun: { story: XmlElement | undefined; e: XmlElement }[] = [];
    const stack = kids(root).reverse();
    const stories: (XmlElement | undefined)[] = stack.map(() => undefined);
    for (let e = stack.pop(); e; e = stack.pop()) {
      const name = local(e);
      const above = stories.pop();
      const story = /^(tc|txbxContent|footnote|endnote)$/.test(name) ? e : above;
      if (name === "fldChar") {
        const type = attr(e, "fldCharType");
        if (type === "begin") begun.push({ story, e });
        else if (type === "end") {
          while (begun.length && begun[begun.length - 1]!.story !== story) this.unended.add(begun.pop()!.e);
          begun.pop();
        }
      }
      if (name === "instrText") code += textOf(e);
      else if (name === "fldChar") flush();
      else if (name === "fldSimple") {
        flush();
        code = attr(e, "instr") ?? "";
        flush();
      } else if (name === "hyperlink" && attr(e, "anchor")) this.used.add(attr(e, "anchor")!);
      for (let k = e.children.length - 1; k >= 0; k--) {
        const c = e.children[k]!;
        if (c.type === "element") {
          stack.push(c);
          stories.push(story);
        }
      }
    }
    for (const x of begun) this.unended.add(x.e);
    flush();
  }

  // ------------------------------------------------------------ blocks

  /** Takes the width of the lines from the document's own page setup. */
  measure(body: XmlElement): void {
    const s = kids(body, "sectPr").pop();
    const side = (name: string) => Math.abs(twips(attr(kid(s, "pgMar"), name)) ?? 1440);
    const w = twips(attr(kid(s, "pgSz"), "w"));
    if (w) this.textWidth = Math.max(72, (w - side("left") - side("right")) / 20);
  }

  /** The items of a header or footer; undefined when the part is missing. */
  furniture(id: string | undefined): Item[] | undefined {
    const t = this.target(id);
    const root = t && !t.external ? this.safe(t.target) : undefined;
    if (!t || !root) return undefined;
    const part = this.part;
    this.part = t.target;
    const items = this.inside(() => this.items(kids(root)));
    this.part = part;
    return items;
  }

  /** Reads what stands inside something else, a note or a cell, whose fields are its own. */
  inside<T>(fn: () => T): T {
    const saved = [this.fields, this.carried, this.waiting] as const;
    this.fields = [];
    this.carried = [];
    this.waiting = [];
    const out = fn();
    [this.fields, this.carried, this.waiting] = saved;
    return out;
  }

  items(children: XmlElement[]): Item[] {
    const out: Item[] = [];
    for (const e of children) this.item(e, out);
    return out;
  }

  private item(e: XmlElement, out: Item[]): void {
    switch (local(e)) {
      case "p":
        this.para(e, out);
        return;
      case "tbl": {
        const anchors = this.waiting;
        this.waiting = [];
        if (anchors.length) out.push(this.anchorItem(anchors));
        out.push(...this.hooks.table(e, this));
        return;
      }
      case "sdt": {
        const pr = kid(e, "sdtPr");
        const content = kids(kid(e, "sdtContent"));
        const gallery = attr(kid(pr, "docPartObj", "docPartGallery"), "val");
        if (gallery && /table of contents/i.test(gallery)) {
          const code = deep(e, "instrText").map(textOf).join("");
          const page = onOff(kid(content[0], "pPr", "pageBreakBefore")) ?? false;
          out.push({ t: "toc", ...depthOf(code), ...(page ? { page } : {}) });
          return;
        }
        const tag = attr(kid(pr, "tag"), "val") ?? "";
        if (this.own && /^(quote|figure|algorithm|div:.+|theorem:.+)$/.test(tag)) out.push({ t: "box", tag, items: this.items(content) });
        else for (const c of content) this.item(c, out);
        return;
      }
      case "AlternateContent":
        for (const c of kids(choice(e))) this.item(c, out);
        return;
      case "ins":
      case "moveTo":
        this.losses.add("tracked");
        for (const c of kids(e)) this.item(c, out);
        return;
      case "customXml":
      case "smartTag":
      case "sdtContent":
        for (const c of kids(e)) this.item(c, out);
        return;
      case "del":
      case "moveFrom":
        this.losses.add("tracked");
        return;
      case "bookmarkStart": {
        const name = attr(e, "name");
        if (name !== undefined && this.wanted(name)) this.waiting.push(name);
        return;
      }
      case "oMath":
      case "oMathPara": {
        const item = this.anchorItem([]);
        item.pieces.push(...this.formula(e, true));
        out.push(item);
        return;
      }
      case "altChunk":
        this.losses.add("unknown", "an imported document (altChunk)");
        return;
      case "sectPr":
        this.sections.push(e);
        return;
      default:
        return;
    }
  }

  /** A paragraph of nothing, to hold what needs a place. */
  private anchorItem(anchors: string[]): ParaItem {
    return { t: "para", n: this.paragraphs, style: this.styles.para(undefined), p: {}, pieces: [], bookmarks: anchors, anchors };
  }

  /** Whether a bookmark matters: something uses it, or its name is a label written by texwright. */
  private wanted(name: string): boolean {
    return this.used.has(name) || (this.own && (name.startsWith("_k") || (!name.startsWith("_") && labelOfBookmark(name) !== undefined)));
  }

  private para(e: XmlElement, out: Item[]): void {
    this.losses.paragraph = ++this.paragraphs;
    const pPr = kid(e, "pPr");
    const style = this.styles.para(attr(kid(pPr, "pStyle"), "val"));
    const direct = readParaProps(pPr);
    const p = layer(style.p, direct);
    const pieces: Piece[] = this.carried;
    this.carried = [];
    const item: ParaItem = { t: "para", n: this.paragraphs, style, p, pieces, bookmarks: this.waiting, anchors: [...this.waiting] };
    this.waiting = [];

    const id = p.numId;
    if (id === "0") item.unnumbered = true;
    else if (id !== undefined) {
      const level = p.level ?? 0;
      const def = this.numbering.level(id, level);
      if (def) {
        const value = this.numbering.next(id, level);
        const left = direct.left ?? def.left ?? style.p.left ?? 0;
        if (direct.left === undefined && def.left !== undefined && direct.numId !== undefined) p.left = def.left;
        item.num = { id, level, format: def.format, text: def.text, value, left };
      }
    }

    // What an unfinished field holds of the paragraphs before went out with them.
    for (const f of this.fields) f.open = true;
    const contents = this.fields.find((f) => f.result && /^\s*TOC\b/i.test(f.code));
    this.largest = 0;
    this.walk(kids(e), style, pieces);
    if (this.largest) item.size = this.largest;
    const now = this.fields.find((f) => f.result && /^\s*TOC\b/i.test(f.code));
    if (contents || now || /^\s*TOC\b/i.test(this.closed ?? "")) {
      // The entries of a table of contents are made again.
      const code = now?.code ?? this.closed ?? "";
      if (!contents) {
        if (/\\[ct]\b/i.test(code) && !/\\o\b/i.test(code)) this.losses.add("lists");
        else out.push({ t: "toc", ...depthOf(code) });
      }
      if (now) now.pieces.length = 0;
      item.pieces = pieces.filter((x) => x.k === "page");
      this.closed = undefined;
      if (contents && !item.pieces.length) return;
    } else {
      for (const f of this.fields) if (f.result) pieces.push(...f.pieces.splice(0));
    }
    this.closed = undefined;

    const mark = kid(pPr, "rPr");
    if (kid(mark, "ins") || kid(mark, "moveTo")) this.losses.add("tracked");
    const joined = kid(mark, "del") ?? kid(mark, "moveFrom");
    const initial = /^(drop|margin)$/.test(attr(kid(pPr, "framePr"), "dropCap") ?? "");
    if (joined) this.losses.add("tracked");
    if (joined || initial) {
      this.carried = item.pieces;
      this.waiting.push(...item.bookmarks);
      return;
    }

    let start = true;
    for (let k = 0; k < item.pieces.length && item.bookmarks.length < 200; k++) {
      const x = item.pieces[k]!;
      if (x.k === "bookmark") {
        if (!x.start) continue;
        item.bookmarks.push(x.name);
        const next = item.pieces[k + 1];
        if (start && next?.k === "bookmark" && !next.start && next.id === x.id) item.anchors.push(x.name);
      } else if (x.k !== "text" || x.text.trim()) start = false;
    }
    const sect = kid(pPr, "sectPr");
    if (sect) item.section = this.sections.push(sect) - 1;
    if (style.role === "heading") {
      const t = rawText(item.pieces).trim();
      if (t) this.losses.heading = t.slice(0, 80);
    }
    out.push(item);
  }

  /** The code of a TOC field that began and ended within one paragraph. */
  private closed: string | undefined;

  // ------------------------------------------------------------ runs

  private walk(children: XmlElement[], style: ParaStyle, out: Piece[], link = false): void {
    /** Where pieces go: the innermost field that shows its result, or the paragraph. */
    const put = (...p: Piece[]) => this.put(out, p);
    for (const e of children) {
      switch (local(e)) {
        case "r":
          this.run(e, style, out, link);
          break;
        case "hyperlink": {
          const inner: Piece[] = [];
          const open = this.fields;
          this.fields = [];
          this.walk(kids(e), style, inner, true);
          this.fields = open;
          put(...this.link(inner, this.target(attr(e, "id")), attr(e, "anchor"), attr(e, "tooltip")));
          break;
        }
        case "fldSimple": {
          const inner: Piece[] = [];
          this.walk(kids(e), style, inner, link);
          put(...this.field({ code: attr(e, "instr") ?? "", result: true, pieces: inner }));
          break;
        }
        case "ins":
        case "moveTo":
          this.losses.add("tracked");
          this.walk(kids(e), style, out, link);
          break;
        case "del":
        case "moveFrom":
          if (kids(e).length) this.losses.add("tracked");
          break;
        case "sdt": {
          const pr = kid(e, "sdtPr");
          const box = kid(pr, "checkbox");
          if (box) {
            put({ k: "check", on: onOff(kid(box, "checked")) ?? false });
            break;
          }
          const tag = /^ref:(auto|eq|number)$/.exec(attr(kid(pr, "tag"), "val") ?? "");
          if (tag && this.own) {
            const from = this.pending.length;
            const inner: Piece[] = [];
            const open = this.fields;
            this.fields = [];
            this.walk(kids(kid(e, "sdtContent")), style, inner, link);
            this.fields = open;
            const last = this.pending[this.pending.length - 1];
            if (this.pending.length > from && last) {
              this.pending.length = from;
              put(this.refer(last.bookmark, tag[1] as Pending["how"], inner, last));
            } else put(...inner);
            break;
          }
          this.walk(kids(kid(e, "sdtContent")), style, out, link);
          break;
        }
        case "AlternateContent":
          this.walk(kids(choice(e)), style, out, link);
          break;
        case "smartTag":
        case "customXml":
        case "bdo":
        case "dir":
          this.walk(kids(e), style, out, link);
          break;
        case "bookmarkStart": {
          const name = attr(e, "name");
          const id = attr(e, "id") ?? "";
          if (name !== undefined && this.wanted(name)) {
            this.open.set(id, name);
            put({ k: "bookmark", name, id, start: true });
          }
          break;
        }
        case "bookmarkEnd": {
          const id = attr(e, "id") ?? "";
          const name = this.open.get(id);
          if (name !== undefined) {
            this.open.delete(id);
            put({ k: "bookmark", name, id, start: false });
          }
          break;
        }
        case "oMath":
          put(...this.formula(e, false));
          break;
        case "oMathPara":
          put(...this.formula(e, true));
          break;
        case "subDoc":
          this.losses.add("unknown", "a linked subdocument");
          break;
        default:
          break;
      }
    }
  }

  private put(out: Piece[], pieces: Piece[]): void {
    const f = this.fields[this.fields.length - 1];
    if (!f) out.push(...pieces);
    else if (f.result) f.pieces.push(...pieces);
    else f.code += rawText(pieces);
  }

  private formula(e: XmlElement, display: boolean): Piece[] {
    const r = ommlToTex(e, display, { lost: (what) => this.losses.add("math", what) });
    if (!r.tex.trim()) return [];
    if (display) return [{ k: "display", tex: r.tex, ...(r.env ? { env: r.env } : {}), ...(r.number ? { number: r.number } : {}) }];
    return [{ k: "node", node: { t: "Math", tex: r.tex }, marks: [] }];
  }

  /** The marks of a run, against what its paragraph's style gives anyway. */
  private marks(r: RunProps, style: ParaStyle, char: ReturnType<StyleSheet["char"]>, link: boolean): { marks: Mark[]; mono: boolean } {
    const out: Mark[] = [];
    const role = char?.role;
    const s = style.r;
    const c = role && role !== "code" ? {} : (char?.r ?? {});
    // Bold in a style on top of bold in another is not bold: that is how Word reads its toggles.
    const toggle = (key: "bold" | "italic" | "smallCaps" | "strike") => r[key] ?? (!!s[key] !== !!c[key]);
    if (toggle("bold") && !s.bold) out.push("bold");
    if (toggle("italic") !== !!s.italic) out.push("italic");
    if (toggle("smallCaps") && !s.smallCaps) out.push("smallCaps");
    if (toggle("strike") && !s.strike) out.push("strike");
    const isLink = link || role === "link";
    if ((r.underline ?? c.underline ?? false) && !s.underline && !isLink) out.push("underline");
    const vert = r.vert ?? c.vert;
    if (role !== "note" && (vert === "superscript" || vert === "subscript")) out.push(vert);
    if (r.mark ?? c.mark) out.push("mark");
    const color = r.color ?? c.color;
    if (color && color !== s.color && !isLink && role !== "code" && (this.own || colorful(color))) out.push(`color:#${color}`);
    if (this.own && r.size && (!role || role === "link" || role === "code")) {
      const factor = r.size / this.styles.size;
      const name = Object.keys(SIZES).find((k) => Math.abs(SIZES[k]! - factor) < 0.03);
      if (Math.abs(r.size - (s.size ?? this.styles.size)) > 0.3) out.push(`size:${name ?? `${r.size}pt`}`);
    }
    if (this.own && r.lang && primary(r.lang) !== primary(this.styles.lang ?? "en")) out.push(`lang:${shortLang(r.lang)}`);
    // In a document that is all in a typewriter face the face says nothing.
    const mono = !!r.mono && !s.mono && role !== "code" && !this.own;
    if (role === "code" || mono) out.push("code");
    return { marks: out, mono };
  }

  private run(e: XmlElement, style: ParaStyle, out: Piece[], link: boolean): void {
    const rPr = kid(e, "rPr");
    const direct = readRunProps(rPr);
    const char = this.styles.char(attr(kid(rPr, "rStyle"), "val"));
    if (kid(rPr, "ins")) this.losses.add("tracked");
    if (direct.hidden ?? char?.r.hidden ?? style.r.hidden) {
      if (kids(e, "t").length) this.losses.add("hidden");
      // A hidden field still has to begin and end.
      if (!kids(e, "fldChar").length && !kids(e, "instrText").length) return;
    }
    if (direct.size && direct.size > this.largest) this.largest = direct.size;
    const { marks, mono } = this.marks(direct, style, char, link);
    const role = mono ? "mono" : char?.role;
    let counted = false;
    const put = (...p: Piece[]) => this.put(out, p);
    const text = (s: string) => {
      if (!s) return;
      if (mono && !counted && s.trim() && style.role !== "code") {
        counted = true;
        this.losses.add("mono");
      }
      put({ k: "text", text: s, marks, ...(role ? { role } : {}) });
    };
    const each = (list: XmlElement[]) => {
      for (const k of list) {
        const top = this.fields[this.fields.length - 1];
        switch (local(k)) {
          case "t":
            // Between the code and the result of a field nothing shows.
            if (!top || top.result) text(textOf(k).replace(/[\t\n\r]+/g, " "));
            break;
          case "tab":
          case "ptab":
            put({ k: "tab", marks });
            break;
          case "br": {
            const type = attr(k, "type");
            if (type === "page") put({ k: "page" });
            else if (type !== "column") put({ k: "break", marks });
            break;
          }
          case "cr":
            put({ k: "break", marks });
            break;
          case "noBreakHyphen":
            text("\u2011");
            break;
          case "softHyphen":
            text("\u00ad");
            break;
          case "sym":
            text(symbolChar(k) || "\ufffd");
            break;
          case "footnoteReference":
            this.note("footnotes", attr(k, "id"), out);
            break;
          case "endnoteReference":
            this.note("endnotes", attr(k, "id"), out);
            break;
          case "commentReference":
            this.losses.add("comment");
            break;
          case "drawing":
            for (const f of kids(k)) put(...this.drawing(f, marks));
            break;
          case "pict":
            put(...this.vml(k, marks));
            break;
          case "object": {
            const ole = deep(k, "OLEObject")[0];
            const what = attr(ole, "ProgID");
            this.losses.add("object", what && /^[\w.]{1,40}$/.test(what) ? what : undefined);
            put(...this.vml(k, marks, true));
            break;
          }
          case "AlternateContent":
            each(kids(choice(k)));
            break;
          case "ruby":
            this.losses.add("ruby");
            for (const r of kids(kid(k, "rubyBase"), "r")) this.run(r, style, out, link);
            break;
          case "instrText":
            if (top && !top.result) top.code += textOf(k);
            break;
          case "fldChar":
            this.fieldChar(k, out);
            break;
          default:
            break;
        }
      }
    };
    each(kids(e));
  }

  // ------------------------------------------------------------ fields

  private fieldChar(e: XmlElement, out: Piece[]): void {
    const type = attr(e, "fldCharType");
    if (type === "begin") {
      // sx! What follows a field that never ends is text; as its instruction the rest of the document would be gone.
      if (this.fields.length >= 64 || this.unended.has(e)) return;
      const box = kid(e, "ffData", "checkBox");
      this.fields.push({ code: "", result: false, pieces: [], ...(box ? { check: onOff(kid(box, "checked") ?? kid(box, "default")) ?? false } : {}) });
    } else if (type === "separate") {
      const f = this.fields[this.fields.length - 1];
      if (f) f.result = true;
    } else if (type === "end") {
      const f = this.fields.pop();
      if (!f) return;
      if (/^\s*TOC\b/i.test(f.code)) {
        this.closed = f.code;
        return;
      }
      this.put(out, f.open ? f.pieces : this.field(f));
    }
  }

  private field(f: Field): Piece[] {
    const args = fieldArgs(f.code.trim().slice(0, 100_000));
    const name = (args.shift() ?? "").toUpperCase();
    const first = f.pieces.find((p): p is Extract<Piece, { k: "text" }> => p.k === "text");
    const marks = first?.marks ?? [];
    if (f.check !== undefined && name === "FORMCHECKBOX") return [{ k: "check", on: f.check }];
    switch (name) {
      case "HYPERLINK": {
        let url: string | undefined;
        let anchor: string | undefined;
        let tip: string | undefined;
        for (let k = 0; k < args.length; k++) {
          const a = args[k]!;
          if (/^\\l$/i.test(a)) anchor = args[++k];
          else if (/^\\o$/i.test(a)) tip = args[++k];
          else if (/^\\t$/i.test(a)) k++;
          else if (!a.startsWith("\\")) url ??= a;
        }
        return this.link(f.pieces, url ? { target: url, external: true } : undefined, anchor, tip);
      }
      case "REF":
        return args[0] ? [this.refer(args[0], this.own ? "number" : "ref", f.pieces)] : f.pieces;
      case "PAGEREF":
        return args[0] ? [this.refer(args[0], "page", f.pieces)] : f.pieces;
      case "SEQ": {
        if (args.some((a) => /^\\h$/i.test(a))) return [];
        const number = rawText(f.pieces).trim();
        return [{ k: "count", id: (args[0] ?? "").slice(0, 60), number, within: args.some((a) => /^\\s$/i.test(a)), marks, ...(first?.role ? { role: first.role } : {}) }];
      }
      case "PAGE":
        return [{ k: "count", id: "PAGE", number: rawText(f.pieces).trim(), within: false, marks }];
      case "NUMPAGES":
        return [{ k: "node", node: { t: "Span", attr: { classes: ["numpages"] }, content: [] }, marks }];
      case "ADDIN": {
        const own = /^\s*ADDIN\s+TEXWRIGHT\s+CITE\s+(\{.*\})\s*$/s.exec(f.code);
        const node = own && citation(own[1]!);
        if (node) {
          citationText.set(node, rawText(f.pieces).replace(/\s+/g, " ").trim());
          return [{ k: "node", node, marks }];
        }
        if (/ZOTERO_ITEM|EN\.CITE|CSL_CITATION|Mendeley Citation/i.test(f.code)) this.losses.add("citation");
        return f.pieces;
      }
      case "CITATION":
        this.losses.add("citation");
        return f.pieces;
      case "XE":
        this.losses.add("index");
        return [];
      case "TC":
      case "TA":
      case "RD":
      case "SET":
      case "ASK":
        return [];
      case "INDEX":
        this.losses.add("unknown", "an index");
        return [];
      case "EQ":
        if (!rawText(f.pieces).trim()) this.losses.add("math", "EQ field");
        return f.pieces;
      default:
        // A bookmark's bare name is a reference, too.
        return name && this.used.has(fieldArgs(f.code)[0] ?? "") && /^_ref/i.test(name) ? [this.refer(fieldArgs(f.code)[0]!, "ref", f.pieces)] : f.pieces;
    }
  }

  /** A reference, settled at the end: until then it holds a place no text can melt into. */
  private refer(bookmark: string, how: Pending["how"], shown: Piece[], inner?: Pending): Piece {
    const content = inlinesOf(shown).flatMap((i) => (inner && i === inner.node ? inner.content : [i]));
    const node: Inline = { t: "Ref", label: bookmark, style: "auto" };
    this.pending.push({ node, bookmark, how, content });
    return { k: "node", node, marks: [] };
  }

  private link(pieces: Piece[], to: { target: string; external: boolean } | undefined, anchor: string | undefined, tip: string | undefined): Piece[] {
    if (!pieces.some((p) => p.k !== "bookmark")) return pieces;
    const title = tip ? { title: tip } : {};
    if (to?.external && to.target) {
      const url = to.target + (anchor && !to.target.includes("#") ? `#${anchor}` : "");
      return [{ k: "group", node: { t: "Link", url: url.slice(0, 8000), ...title, content: [] }, pieces }];
    }
    if (!anchor) return pieces;
    const node: Extract<Inline, { t: "Link" }> = { t: "Link", url: "#", ...title, content: [] };
    this.pending.push({ node, bookmark: anchor, how: "link", content: [] });
    return [{ k: "group", node, pieces }];
  }

  // ------------------------------------------------------------ notes

  private note(kind: "footnotes" | "endnotes", id: string | undefined, out: Piece[]): void {
    const n = this.notes.get(`${kind}:${id}`);
    if (!n) return;
    const nested = this.inNote;
    const part = this.part;
    this.part = n.part;
    this.inNote = true;
    // sx! A note that refers to itself would never end: inside a note no other is opened.
    const at = this.paragraphs;
    const blocks = nested ? [] : this.inside(() => this.hooks.blocks(this.items(kids(n.e)), true));
    this.losses.paragraph = this.paragraphs = at;
    this.part = part;
    this.inNote = nested;
    if (nested) {
      this.losses.add("note");
      const text = deep(n.e, "t").map(textOf).join("").trim().slice(0, 2000);
      if (text) this.put(out, [{ k: "text", text: ` (${text})`, marks: [] }]);
      return;
    }
    if (kind === "endnotes") this.losses.add("endnote");
    if (blocks.length) this.put(out, [{ k: "node", node: { t: "Note", blocks }, marks: [] }]);
  }

  // ------------------------------------------------------------ pictures

  /** The picture behind a relationship, once for all its uses. */
  private load(id: string | undefined): { src?: string; bytes: number; width?: number; height?: number; mime?: string } | undefined {
    const t = this.target(id);
    if (!t) return undefined;
    if (t.external) {
      this.losses.add("linked");
      return undefined;
    }
    const key = t.target.toLowerCase();
    let p = this.pictures.get(key);
    if (!p) {
      let bytes: Uint8Array | undefined;
      try {
        bytes = this.pkg.zip.read(t.target);
      } catch {
        this.losses.add("damaged");
      }
      const kind = bytes && pictureKind(bytes);
      if (!bytes) this.losses.add("missing");
      else if (!kind) this.losses.add("picture");
      p = bytes && kind ? { src: dataUri(kind.mime, bytes), bytes: bytes.length, ...(kind.width ? { width: kind.width, height: kind.height } : {}) } : { bytes: 0 };
      this.pictures.set(key, p);
    } else if (!p.src) this.losses.add("picture");
    return p;
  }

  private picture(id: string | undefined, alt: string, title: string | undefined, size: { w?: number; h?: number }, marks: Mark[]): Piece[] {
    const p = this.load(id);
    const words = alt.replace(/\s+/g, " ").trim();
    if (!p?.src || this.pictureBytes + p.bytes > MAX_PICTURES) {
      if (p?.src) this.losses.add("heavy");
      return [{ k: "text", text: `[picture${words ? `: ${words}` : ""}]`, marks }];
    }
    this.pictureBytes += p.bytes;
    return [{ k: "node", node: { t: "Image", src: p.src, alt: words ? [{ t: "Text", text: words }] : [], ...(title?.trim() ? { title: title.trim() } : {}), ...this.dimensions(size, p) }, marks: [] }];
  }

  /** Width and height as the tree says them; nothing for a picture at its natural size. */
  private dimensions(s: { w?: number; h?: number }, natural: { width?: number; height?: number }): { width?: string; height?: string } {
    if (!s.w || !s.h) return {};
    const nw = natural.width;
    const nh = natural.height;
    const kept = !nw || !nh || Math.abs(s.w / s.h / (nw / nh) - 1) < 0.03;
    // Every writer shrinks a picture wider than the line, so that needs no saying.
    if (nw && nh && kept && (Math.abs(s.w - nw) < Math.max(1, nw * 0.01) || (nw > this.textWidth && Math.abs(s.w - this.textWidth) < 2))) return {};
    const length = (pt: number) => `${Number((pt / 72).toFixed(2))}in`;
    const share = (s.w / this.textWidth) * 100;
    const width = !this.inCell && share >= 5 && share <= 100.5 && Math.abs(share - Math.round(share)) < 0.15 ? `${Math.round(share)}%` : length(s.w);
    return kept ? { width } : { width: length(s.w), height: length(s.h) };
  }

  private drawing(frame: XmlElement, marks: Mark[]): Piece[] {
    const doc = kid(frame, "docPr");
    const alt = attr(doc, "descr") ?? "";
    const title = attr(doc, "title");
    const ext = kid(frame, "extent");
    const emu = (v: string | undefined) => {
      const n = Number(v) / 12700;
      return n > 0 && n < 20000 ? n : undefined;
    };
    const out: Piece[] = [];
    const data = kid(frame, "graphic", "graphicData");
    const only = deep(data, "pic").length === 1;
    const visit = (e: XmlElement | undefined, depth: number): void => {
      for (const k of kids(e)) {
        switch (local(k)) {
          case "pic": {
            const own = kid(k, "nvPicPr", "cNvPr");
            const blip = kid(k, "blipFill", "blip");
            const svg = deep(blip, "svgBlip")[0];
            const xfrm = kid(k, "spPr", "xfrm", "ext");
            const size = only ? { w: emu(attr(ext, "cx")), h: emu(attr(ext, "cy")) } : { w: emu(attr(xfrm, "cx")), h: emu(attr(xfrm, "cy")) };
            const crop = kid(k, "blipFill", "srcRect");
            if (crop && ["l", "t", "r", "b"].some((s) => Math.abs(parseFloat(attr(crop, s) ?? "0")) > (/%/.test(attr(crop, s) ?? "") ? 1 : 1000))) this.losses.add("cropped");
            const embedded = attr(svg, "embed") ?? attr(blip, "embed");
            if (embedded === undefined && attr(blip, "link") !== undefined) this.losses.add("linked");
            out.push(...(embedded === undefined ? [{ k: "text", text: `[picture${alt.trim() ? `: ${alt.trim()}` : ""}]`, marks } as Piece] : this.picture(embedded, alt || (attr(own, "descr") ?? ""), title, size, marks)));
            break;
          }
          case "chart": {
            const part = this.target(attr(k, "id"));
            const root = part && !part.external ? this.safe(part.target) : undefined;
            const block = root && chartBlock(root, alt, this.losses);
            if (block) out.push({ k: "blocks", blocks: [block] });
            else this.losses.add("noChart");
            break;
          }
          case "relIds":
            this.losses.add("smartArt");
            out.push(...this.smartArt(this.target(attr(k, "dm"))));
            break;
          case "wsp":
          case "sp": {
            const box = kid(k, "txbx", "txbxContent");
            if (box) out.push(...this.textBox(box));
            else if (kid(k, "spPr", "blipFill")) out.push(...this.picture(attr(kid(k, "spPr", "blipFill", "blip"), "embed"), alt, title, {}, marks));
            else this.losses.add("shape");
            break;
          }
          case "wgp":
          case "grpSp":
          case "wpc":
          case "graphicFrame":
          case "graphic":
          case "graphicData":
          case "lockedCanvas":
            if (depth < 32) visit(k, depth + 1);
            break;
          case "contentPart":
            this.losses.add("unknown", "a drawing in ink");
            break;
          case "AlternateContent":
            if (depth < 32) visit(choice(k), depth + 1);
            break;
          default:
            break;
        }
      }
    };
    visit(data, 0);
    return out;
  }

  private textBox(content: XmlElement): Piece[] {
    const blocks = this.inside(() => this.hooks.blocks(this.items(kids(content)), false));
    if (!blocks.length) return [];
    this.losses.add("textBox");
    return [{ k: "blocks", blocks }];
  }

  /** The words of a SmartArt graphic, as a list. */
  private smartArt(t: { target: string; external: boolean } | undefined): Piece[] {
    const root = t && !t.external ? this.safe(t.target) : undefined;
    const items: Block[][] = [];
    for (const pt of kids(kid(root, "ptLst"), "pt").slice(0, 2000)) {
      const words = kids(kid(pt, "t"), "p")
        .map((p) => deep(p, "t").map(textOf).join(""))
        .join(" ")
        .trim();
      if (words && !/^(pres|sibTrans|parTrans)$/.test(attr(pt, "type") ?? "node")) items.push([{ t: "Plain", content: [{ t: "Text", text: words }] }]);
    }
    return items.length ? [{ k: "blocks", blocks: [{ t: "List", ordered: false, tight: true, items }] }] : [];
  }

  /** The old drawing format: pictures, text boxes, horizontal lines. */
  private vml(e: XmlElement, marks: Mark[], object = false): Piece[] {
    const out: Piece[] = [];
    let shapes = 0;
    const visit = (at: XmlElement, depth: number): void => {
      for (const k of kids(at)) {
        const name = local(k);
        if (name === "shapetype") continue;
        if (name === "imagedata") {
          const shape = k.parent;
          const css = attr(shape, "style") ?? "";
          const pt = (side: string) => {
            const m = new RegExp(`(?:^|;)\\s*${side}\\s*:\\s*([\\d.]+)(pt|in|cm|mm|px)`).exec(css.slice(0, 2000));
            return m ? Number(m[1]) * { pt: 1, in: 72, cm: 72 / 2.54, mm: 7.2 / 2.54, px: 0.75 }[m[2] as "pt"]! : undefined;
          };
          out.push(...this.picture(attr(k, "id"), attr(shape, "alt") ?? "", undefined, { w: pt("width"), h: pt("height") }, marks));
          shapes++;
        } else if (name === "txbxContent") {
          out.push(...this.textBox(k));
          shapes++;
        } else if (attr(k, "hr") !== undefined && /^(t|true|1)$/.test(attr(k, "hr")!)) {
          out.push({ k: "blocks", blocks: [{ t: "HorizontalRule" }] });
          shapes++;
        } else if (depth < 64) visit(k, depth + 1);
      }
    };
    visit(e, 0);
    if (!shapes && !object && kids(e).length) this.losses.add("shape");
    return out;
  }
}

/** The text of a w:t or w:instrText. */
export function textOf(e: XmlElement): string {
  let s = "";
  for (const c of e.children) if (c.type === "text") s += c.value;
  return s;
}

/** How deep a contents field goes: \o "1-3". */
function depthOf(code: string): { depth?: number } {
  const m = /\\o\s*"?\s*\d\s*-\s*(\d)/i.exec(code);
  return m ? { depth: Math.max(1, Math.min(6, Number(m[1]))) } : {};
}

export const primary = (lang: string): string => lang.split(/[-_]/)[0]!.toLowerCase();

/** "de-DE" to "de": the region is said only when it is not the usual one. */
export function shortLang(lang: string): string {
  try {
    const l = new Intl.Locale(lang.replace(/_/g, "-"));
    return l.region && new Intl.Locale(l.language).maximize().region === l.region ? l.language : l.toString();
  } catch {
    return "en";
  }
}

/** A citation as texwright keeps it in a field; undefined for anything else. */
function citation(json: string): Extract<Inline, { t: "Cite" }> | undefined {
  try {
    const c = JSON.parse(json) as { mode?: unknown; items?: unknown };
    if (!["paren", "text", "author", "year"].includes(String(c.mode)) || !Array.isArray(c.items) || !c.items.length || c.items.length > 500) return undefined;
    const items: CiteItem[] = [];
    for (const x of c.items as Record<string, unknown>[]) {
      if (!x || typeof x.key !== "string" || !x.key) return undefined;
      const item: CiteItem = { key: x.key };
      for (const k of ["prefix", "locator", "suffix"] as const) if (typeof x[k] === "string") item[k] = x[k];
      items.push(item);
    }
    return { t: "Cite", items, mode: c.mode as "paren" };
  } catch {
    return undefined;
  }
}
