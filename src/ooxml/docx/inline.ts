/**
 * Inline content of a Word document: runs, links, notes, formulas, pictures, citations, and the
 * numbers and references that Word keeps up to date itself. The block writer (writer.ts) builds on
 * it. It decides nothing about paragraphs.
 *
 * A number is a field only when Word, counting on its own, comes to the number printed here;
 * otherwise the field is told where to start, or the number is text. References point at
 * bookmarks and are written last, when every bookmark is known.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import { type Block, type Inline, plainText } from "../../ast.js";
import { chartOf } from "../../chart.js";
import { type OmmlRun, omml } from "../../math/omml.js";
import { liftMacros } from "../../transform/math.js";
import { type LabelInfo, refText } from "../../transform/numbering.js";
import { HtmlSanitizer } from "../../util/sanitize.js";
import type { WriteContext } from "../../write/html.js";
import { el, xmlAttr } from "../xml.js";
import { type ImageBounds, Images, type Picture } from "./images.js";
import { textWidth } from "./measure.js";
import { Media, Rels } from "./parts.js";
import { type RunProps, field, hex6, rPr, runText } from "./props.js";
import { HtmlTree } from "./rawhtml.js";
import { type Styles, bookmarkName } from "./styles.js";

export const PAGE_NUMBERS = "Page numbers in references and in the contents appear once Word has laid out the pages: press Ctrl+A, then F9";

/** How text looks at a point of the document, and what its paragraph style already gives it. */
export interface Fmt {
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  smallCaps?: boolean;
  vert?: "superscript" | "subscript";
  color?: string;
  /** Factor of the body size. */
  size?: number;
  style?: string;
  mark?: boolean;
  lang?: string;
  /** From the paragraph style: direct formatting is written only where it differs. */
  baseBold?: boolean;
  baseItalic?: boolean;
  /** Inside a link or a contents entry: no further links, notes or fields. */
  flat?: boolean;
  /** In a footnote: Word numbers captions of the main text only. */
  note?: boolean;
  bounds: ImageBounds;
}

/** Where a label or anchor ended up. */
interface Target {
  bookmark: string;
  /** The bookmark holds the number itself, or a heading Word numbers; else only a place. */
  how: "number" | "heading" | "place";
  number?: string;
  /** "3a" is the figure's number with the subfigure's letter: the id of the figure. */
  parent?: string;
}

const SIZE_FACTORS: Record<string, number> = { tiny: 0.5, scriptsize: 0.7, footnotesize: 0.8, small: 0.9, large: 1.2, Large: 1.44, LARGE: 1.728, huge: 2.074, Huge: 2.488 };
const RTL = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc]/;
/** Right-to-left letters with the spaces and marks between them. */
const RTL_RUN = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc](?:[^A-Za-z\u00c0-\u058f]*[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc])?/g;

export const startsRtl = (s: string): boolean => {
  const m = /[A-Za-z\u00c0-\u058f\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc]/.exec(s);
  return !!m && RTL.test(m[0]);
};

/** Runs of one paragraph; text that looks the same as what came before joins its run. */
class Runs {
  private readonly parts: string[] = [];
  private props = "";
  private text = "";

  add(text: string, props: string): void {
    if (!text) return;
    if (this.text && props !== this.props) this.flush();
    this.props = props;
    this.text += text;
  }

  xml(s: string): void {
    this.flush();
    if (s) this.parts.push(s);
  }

  private flush(): void {
    const body = this.text && runText(this.text);
    if (body) this.parts.push(`<w:r>${this.props}${body}</w:r>`);
    this.text = "";
  }

  done(): string {
    this.flush();
    return this.parts.join("");
  }
}

/** A URL Word can hold in a relationship, or undefined. An address that is not a valid URI makes Word refuse the whole file. */
export function externalUrl(url: string): string | undefined {
  let u = url.trim().replace(/[\u0000-\u0020]+/g, (m) => (/^ +$/.test(m) ? "%20" : ""));
  if (u.startsWith("//")) u = `https:${u}`;
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(u)?.[1]?.toLowerCase();
  if (scheme && !/^(https?|mailto)$/.test(scheme)) return undefined;
  // sx! A backslash path could name another machine; "\\host" must never reach a relationship.
  u = u.replace(/\\|%5c/gi, "/").replace(/%(?![0-9a-f]{2})/gi, "%25");
  if (!scheme && u.startsWith("//")) return undefined;
  try {
    u = encodeURI(u).replace(/%25([0-9a-f]{2})/gi, "%$1").replace(/[[\]]/g, (c) => (c === "[" ? "%5B" : "%5D"));
    if (scheme) {
      const parsed = new URL(u);
      if (scheme !== "mailto" && !parsed.hostname) return undefined;
      if (scheme !== "mailto") u = parsed.href;
    } else new URL(u, "http://localhost/");
  } catch {
    return undefined;
  }
  // A colon in the first segment of a relative address would read as a scheme.
  return u && u.length <= 2000 ? u : undefined;
}

export abstract class InlineWriter {
  readonly media = new Media();
  protected readonly images: Images;
  /** Relationships of the part being written: the document, or the footnotes while in one. */
  protected rels: Rels;
  readonly documentRels = new Rels();
  readonly noteRels = new Rels();
  protected readonly notes: string[] = [];

  private readonly targets = new Map<string, Target>();
  private readonly bookmarkNames = new Set<string>();
  private bookmarks = 0;
  private drawings = 0;
  private controls = 0;
  /** References, written once all bookmarks are known; their places hold \u0001n\u0001. */
  private readonly later: (() => string)[] = [];
  /** Anchors links point at that carry no label. */
  protected readonly linked = new Set<string>();
  /** Bookmarks waiting for the next paragraph. */
  protected waiting = "";
  /** SEQ identifiers by counter, and what Word has counted so far. */
  private readonly sequences = new Map<string, { id: string; n: number; section: number }>();
  /** The last "heading 1" (or first numbered level): how many there were, and the number Word shows. */
  protected section = { count: 0, number: undefined as string | undefined };
  /** Style number of the first numbered heading level; 0 when Word does not number the headings. */
  protected sectionLevel = 0;
  private readonly told = new Set<string>();

  constructor(
    protected readonly ctx: WriteContext,
    images: ConstructorParameters<typeof Images>[0],
    protected readonly styles: Styles,
  ) {
    this.images = new Images(images, ctx.diagnostics, this.media, styles.chartStyle());
    this.rels = this.documentRels;
  }

  protected abstract noteBody(blocks: Block[]): string;

  /** OFF002, once for each kind of thing. */
  protected tell(what: string, pos?: Inline["pos"], hint?: string, severity: "warning" | "info" = "warning"): void {
    if (this.told.has(what)) return;
    this.told.add(what);
    this.ctx.diagnostics.add("OFF002", what, pos, { hint, severity });
  }

  // ------------------------------------------------------------ runs

  protected props(f: Fmt): string {
    const k = this.styles.look;
    const p: RunProps = {
      style: f.style,
      bold: !!f.bold !== !!f.baseBold ? !!f.bold : undefined,
      italic: !!f.italic !== !!f.baseItalic ? !!f.italic : undefined,
      smallCaps: f.smallCaps || undefined,
      strike: f.strike || undefined,
      color: f.color ? { hex: hex6(f.color) } : undefined,
      size: f.size ? f.size * k.size : undefined,
      underline: f.underline || undefined,
      shade: f.mark ? { hex: "FFF2A8" } : undefined,
      vert: f.vert,
      lang: f.lang,
    };
    return rPr(p);
  }

  private words(s: string, f: Fmt, out: Runs): void {
    const text = s.replace(/[\t\n\r\f]+/g, " ");
    const props = this.props(f);
    if (!RTL.test(text)) {
      out.add(text, props);
      return;
    }
    // Word orders a run by its w:rtl mark, so each direction gets runs of its own.
    const rtl = props ? props.replace(/(<w:lang |<\/w:rPr>)/, "<w:rtl/>$1") : "<w:rPr><w:rtl/></w:rPr>";
    let at = 0;
    for (const m of text.matchAll(RTL_RUN)) {
      out.add(text.slice(at, m.index), props);
      out.add(m[0], rtl);
      at = m.index! + m[0].length;
    }
    out.add(text.slice(at), props);
  }

  /** Plain text as a run. */
  protected run(s: string, f: Fmt): string {
    const out = new Runs();
    this.words(s, f, out);
    return out.done();
  }

  inlines(list: readonly Inline[], f: Fmt): string {
    const out = new Runs();
    this.into(this.html(list), f, out);
    return out.done();
  }

  /** Raw HTML among inlines, tag by tag as Markdown leaves it, read into the inlines it stands for. */
  protected html(list: readonly Inline[]): readonly Inline[] {
    if (!list.some((i) => i.t === "RawInline" && i.format === "html")) return list;
    const tree = new HtmlTree();
    const session = this.sanitizer();
    let pos: Inline["pos"];
    for (const i of list) {
      if (i.t === "RawInline" && i.format === "html") {
        pos ??= i.pos;
        tree.feed(this.sanitize(session, i.text, i.pos));
      } else if (!session.dropping) tree.inline(i);
    }
    tree.feed(session.close());
    this.reduced(tree, pos);
    return tree.inlines();
  }

  protected sanitizer(): HtmlSanitizer {
    // Images keep their address here; they are checked when they are read, like any other.
    return new HtmlSanitizer({ imageSrc: (src) => src });
  }

  protected sanitize(session: HtmlSanitizer, text: string, pos: Inline["pos"]): string {
    const res = session.feed(text);
    if (res.removed) this.ctx.diagnostics.add("HTML001", `Raw HTML was sanitized: removed ${res.removals.join(", ")}`, pos, { hint: "Word output never keeps scripts, styles, frames or forms" });
    return res.html;
  }

  protected reduced(tree: HtmlTree, pos: Inline["pos"]): void {
    for (const r of tree.reduced) this.tell(`Raw HTML in Word: ${r}`, pos);
  }

  private into(list: readonly Inline[], f: Fmt, out: Runs): void {
    for (const i of list) this.inline(i, f, out);
  }

  private inline(i: Inline, f: Fmt, out: Runs): void {
    switch (i.t) {
      case "Text":
        this.words(i.text, f, out);
        return;
      case "SoftBreak":
        out.add(" ", this.props(f));
        return;
      case "LineBreak":
        out.add("\n", this.props(f));
        return;
      case "Emph":
        // Emphasis inside italic text is upright, as in print.
        this.into(this.html(i.content), { ...f, italic: !f.italic }, out);
        return;
      case "Strong":
        this.into(this.html(i.content), { ...f, bold: true }, out);
        return;
      case "Underline":
        this.into(this.html(i.content), { ...f, underline: true }, out);
        return;
      case "Strike":
        this.into(this.html(i.content), { ...f, strike: true }, out);
        return;
      case "SmallCaps":
        this.into(this.html(i.content), { ...f, smallCaps: true }, out);
        return;
      case "Superscript":
        this.into(this.html(i.content), { ...f, vert: "superscript" }, out);
        return;
      case "Subscript":
        this.into(this.html(i.content), { ...f, vert: "subscript" }, out);
        return;
      case "Code":
        out.add(i.text.replace(/[\n\r]+/g, " "), this.props({ ...f, style: "InlineCode" }));
        return;
      case "Math":
        out.xml(this.math(i, f));
        return;
      case "Link":
        this.link(i, f, out);
        return;
      case "Image":
        out.xml(this.image(i, f));
        return;
      case "Ref":
        out.xml(this.ref(i, f));
        return;
      case "Cite":
        this.cite(i, f, out);
        return;
      case "Note":
        if (!f.flat) out.xml(this.note(i, f));
        return;
      case "Span":
        this.span(i, f, out);
        return;
      case "RawInline":
        // HTML is gone by now; LaTeX that no converter took is shown as it is.
        if (i.format === "latex") out.add(i.text, this.props({ ...f, style: "InlineCode" }));
        return;
    }
  }

  private span(i: Extract<Inline, { t: "Span" }>, f: Fmt, out: Runs): void {
    const classes = i.attr.classes ?? [];
    const attrs = i.attr.attrs ?? {};
    const inner: Fmt = { ...f };
    for (const c of classes) {
      const props = this.props(f);
      switch (c) {
        case "rule": {
          // \rule{6cm}{0.4pt}: a line of its length, as underlined spaces.
          const w = widthOf(attrs.width, f.bounds);
          const n = Math.min(400, Math.round(w / textWidth("\u00a0", 1) / this.styles.look.size / (f.size ?? 1)));
          if (n > 0) out.add("\u00a0".repeat(n), this.props({ ...f, underline: true }));
          return;
        }
        case "numpages":
          out.xml(field("NUMPAGES", `<w:r>${props}<w:t>1</w:t></w:r>`, props));
          return;
        case "hfill":
        case "hrulefill":
        case "dotfill":
          // The paragraph sets the tab stops (and their leaders) these go to.
          out.add("\t", props);
          return;
        case "noindent":
          break;
        case "color":
          if (/^#[0-9a-f]{6}$/i.test(attrs.color ?? "")) inner.color = attrs.color;
          break;
        case "smallcaps":
          inner.smallCaps = true;
          break;
        case "mark":
          inner.mark = true;
          break;
        default:
          if (c.startsWith("size-")) inner.size = (f.size ?? 1) * (SIZE_FACTORS[c.slice(5)] ?? 1);
      }
    }
    if (attrs.lang) inner.lang = langTag(attrs.lang) ?? f.lang;
    const label = i.attr.id;
    if (label && !f.flat) {
      const info = [...this.ctx.numbering.labels.values()].find((l) => l.id === label && l.kind === "sec");
      out.xml(this.place(label, info?.label, info?.number));
    }
    this.into(this.html(i.content), inner, out);
  }

  // ------------------------------------------------------------ formulas and pictures

  /** The run properties of a formula: Cambria Math, or the paragraph's own face for words. */
  protected readonly mathRun = (r: OmmlRun): string => {
    return rPr({ font: r.text ? undefined : "Cambria Math", bold: r.bold || undefined, italic: r.italic || undefined, color: r.color ? { hex: r.color } : undefined });
  };

  private math(i: Extract<Inline, { t: "Math" }>, f: Fmt): string {
    const { macros, diagnostics } = this.ctx;
    const tex = liftMacros(i.tex, macros, diagnostics, i.pos);
    const color = f.color ? hex6(f.color) : undefined;
    const xml = omml(tex, { display: false, macros, diagnostics, pos: i.pos, run: (r) => this.mathRun({ ...r, color: r.color ?? color }) });
    return xml ?? `<w:r>${this.props({ ...f, style: "InlineCode" })}${runText(i.tex)}</w:r>`;
  }

  private image(i: Extract<Inline, { t: "Image" }>, f: Fmt): string {
    const alt = this.images.alt(i);
    const spec = chartOf(i);
    const frame = spec && this.images.load(i, f.bounds, true);
    const chart = frame && this.images.chart(i, spec, frame, this.drawings + 1, this.rels, alt);
    const pic = chart ? undefined : this.images.load(i, f.bounds);
    if (!chart && !pic) return `<w:r>${this.props({ ...f, style: "PlaceholderText" })}${runText(`[image: ${/^data:/i.test(i.src) ? alt || "data" : i.src}${alt && !/^data:/i.test(i.src) ? ` (${alt})` : ""}]`)}</w:r>`;
    const id = ++this.drawings;
    return `<w:r><w:rPr><w:noProof/></w:rPr>${chart ?? this.images.drawing(pic!, id, this.rels, alt, i.title)}</w:r>`;
  }

  /** The brand's logo, for a header. */
  protected logo(p: Picture, alt: string): string {
    return `<w:r>${this.images.drawing(p, ++this.drawings, this.rels, alt)}</w:r>`;
  }

  // ------------------------------------------------------------ links

  private link(i: Extract<Inline, { t: "Link" }>, f: Fmt, out: Runs): void {
    const inner: Fmt = { ...f, flat: true };
    if (f.flat) {
      this.into(this.html(i.content), inner, out);
      return;
    }
    const tip = i.title ? ` w:tooltip="${xmlAttr(i.title.slice(0, 255))}"` : "";
    if (i.url.startsWith("#")) {
      const content = this.inlines(i.content, { ...inner, style: "Hyperlink" });
      const plain = this.inlines(i.content, inner);
      out.xml(
        this.defer(() => {
          const t = this.targetOf(i.url.slice(1));
          return t ? `<w:hyperlink w:anchor="${t.bookmark}"${tip} w:history="1">${content}</w:hyperlink>` : plain;
        }),
      );
      return;
    }
    const url = externalUrl(i.url);
    if (!url) {
      if (i.url.trim()) this.tell(`A link Word cannot hold was left as text: ${i.url.slice(0, 80)}`, i.pos, "Word takes http, https and mailto addresses up to 2,000 characters, and relative paths");
      this.into(this.html(i.content), inner, out);
      return;
    }
    out.xml(`<w:hyperlink r:id="${this.rels.add("hyperlink", url, true)}"${tip} w:history="1">${this.inlines(i.content, { ...inner, style: "Hyperlink" })}</w:hyperlink>`);
  }

  private targetOf(id: string): Target | undefined {
    let key = id;
    try {
      key = decodeURIComponent(id);
    } catch {
      // Used as written.
    }
    return this.targets.get(key) ?? this.targets.get(this.ctx.numbering.labels.get(key)?.id ?? "");
  }

  /** A place for XML that depends on what comes later in the document. */
  protected defer(fn: () => string): string {
    this.later.push(fn);
    return `\u0001${this.later.length - 1}\u0001`;
  }

  /** Writes the deferred pieces in; they may hold others. */
  protected settle(xml: string): string {
    let out = xml;
    for (let depth = 0; depth < 8 && out.includes("\u0001"); depth++) out = out.replace(/\u0001(\d+)\u0001/g, (_, n: string) => this.later[Number(n)]!());
    return out;
  }

  // ------------------------------------------------------------ bookmarks

  /** Registers where a label or anchor is; the name is the label's when it has one. */
  protected target(id: string, label: string | undefined, how: Target["how"], number?: string, parent?: string): Target {
    let name = label !== undefined ? bookmarkName(label) : bookmarkName(id, "_h");
    if (this.bookmarkNames.has(name.toLowerCase())) name = `${name.slice(0, 28)}_z${(this.bookmarkNames.size + 1).toString(16).padStart(8, "0")}`;
    this.bookmarkNames.add(name.toLowerCase());
    const t: Target = { bookmark: name, how, ...(number ? { number } : {}), ...(parent ? { parent } : {}) };
    if (!this.targets.has(id)) this.targets.set(id, t);
    return t;
  }

  /** Encloses XML in a bookmark. */
  protected marked(name: string, xml: string): string {
    const id = this.bookmarks++;
    return `<w:bookmarkStart w:id="${id}" w:name="${name}"/>${xml}<w:bookmarkEnd w:id="${id}"/>`;
  }

  /** Registers a citation key's entry and encloses its text. */
  protected markedKey(id: string, key: string, xml: string): string {
    let name = bookmarkName(key, "_k");
    if (this.bookmarkNames.has(name.toLowerCase())) name = `_k${this.bookmarkNames.size}_z00000000`;
    this.bookmarkNames.add(name.toLowerCase());
    this.targets.set(id, { bookmark: name, how: "place" });
    return this.marked(name, xml);
  }

  /** An empty bookmark for an anchor that something may point at. */
  protected place(id: string, label: string | undefined, number?: string): string {
    if (this.targets.has(id)) return "";
    if (label === undefined && !this.linked.has(id)) return "";
    return this.marked(this.target(id, label, "place", number).bookmark, "");
  }

  // ------------------------------------------------------------ numbers

  /** The SEQ identifier of a counter: letters and digits, and no two counters the same. */
  private sequence(counter: string): { id: string; n: number; section: number } {
    let s = this.sequences.get(counter);
    if (!s) {
      const base = counter.replace(/^thm:/, "").replace(/[^A-Za-z0-9]+/g, "").replace(/^(\d)/, "N$1").replace(/^./, (c) => c.toUpperCase()).slice(0, 30) || "Counter";
      const taken = new Set([...this.sequences.values()].map((x) => x.id.toLowerCase()));
      if (counter.startsWith("thm:")) for (const x of ["figure", "table", "equation", "listing", "algorithm"]) taken.add(x);
      let id = base;
      for (let k = 2; taken.has(id.toLowerCase()); k++) id = `${base}${k}`;
      this.sequences.set(counter, (s = { id, n: 0, section: 0 }));
    }
    return s;
  }

  /** A caption, equation or theorem number: "3", or "2.3" within sections, counted by Word. */
  protected number(counter: string, number: string, within: boolean, f: Fmt): string {
    const props = this.props(f);
    const text = (s: string) => `<w:r>${props}${runText(s)}</w:r>`;
    const m = /^(?:(.+)\.)?(\d+)$/.exec(number);
    if (!m || f.note) return text(number);
    const n = Number(m[2]);
    const s = this.sequence(counter);
    let code = `SEQ ${s.id} \\* ARABIC`;
    // "\s 1" starts over at each heading 1, which only holds when that is the level sections are numbered from.
    const restarts = within && this.sectionLevel === 1;
    const next = (restarts && s.section !== this.section.count ? 0 : s.n) + 1;
    if (next === n) code += restarts ? " \\s 1" : "";
    else code += ` \\r ${n}`;
    s.n = n;
    s.section = this.section.count;
    let out = "";
    if (m[1]) out = this.sectionLevel && this.section.number === m[1] ? field(`STYLEREF ${this.sectionLevel} \\s`, text(m[1]), props) + text(".") : text(`${m[1]}.`);
    return out + field(code, text(m[2]!), props);
  }

  // ------------------------------------------------------------ references

  private ref(i: Extract<Inline, { t: "Ref" }>, f: Fmt): string {
    const info: LabelInfo | undefined = this.ctx.numbering.labels.get(i.label);
    const props = this.props(f);
    const text = (s: string) => (s ? `<w:r>${props}${runText(s)}</w:r>` : "");
    const shown = refText(info, i.style) ?? "??";
    if (!info || f.flat) return text(shown);
    return this.defer(() => {
      const t = this.targets.get(info.id);
      if (!t) return text(shown);
      if (i.style === "page") this.tell(PAGE_NUMBERS, i.pos, undefined, "info");
      if (i.style === "page") return field(`PAGEREF ${t.bookmark} \\h`, text(shown), props);
      const num = info.number;
      const at = num ? shown.lastIndexOf(num) : -1;
      let core: string;
      if (num && at >= 0 && t.number === num && t.how !== "place") {
        // sx: MERGEFORMAT keeps the look of the text around it; else the number would come out bold like the caption's.
        const one = (x: Target, s: string) => field(`REF ${x.bookmark} ${x.how === "heading" ? "\\n " : ""}\\h \\* MERGEFORMAT`, text(s), props);
        const whole = t.parent ? this.targets.get(t.parent) : undefined;
        if (whole?.number && num.startsWith(whole.number)) core = one(whole, whole.number) + one(t, num.slice(whole.number.length));
        else core = one(t, num);
        core = text(shown.slice(0, at)) + core + text(shown.slice(at + num.length));
      } else core = `<w:hyperlink w:anchor="${t.bookmark}" w:history="1">${text(shown)}</w:hyperlink>`;
      return i.style === "number" && core.startsWith("<w:r>") ? core : this.control(`ref:${i.style}`, core);
    });
  }

  /** A content control: an invisible container whose tag says what it holds. */
  protected control(tag: string, content: string): string {
    if (!content || tag.length > 64) return content;
    return `<w:sdt><w:sdtPr><w:tag w:val="${xmlAttr(tag)}"/><w:id w:val="${++this.controls}"/><w15:appearance w15:val="hidden"/></w:sdtPr><w:sdtContent>${content}</w:sdtContent></w:sdt>`;
  }

  protected checkbox(done: boolean): string {
    const state = (name: string, v: string) => `<w14:${name} w14:val="${v}" w14:font="Segoe UI Symbol"/>`;
    return (
      `<w:sdt><w:sdtPr><w:id w:val="${++this.controls}"/><w14:checkbox><w14:checked w14:val="${done ? 1 : 0}"/>${state("checkedState", "2611")}${state("uncheckedState", "2610")}</w14:checkbox></w:sdtPr>` +
      `<w:sdtContent><w:r>${rPr({ font: "Segoe UI Symbol" })}<w:t>${done ? "\u2611" : "\u2610"}</w:t></w:r></w:sdtContent></w:sdt>`
    );
  }

  protected tocControl(content: string): string {
    return `<w:sdt><w:sdtPr><w:id w:val="${++this.controls}"/><w:docPartObj><w:docPartGallery w:val="Table of Contents"/><w:docPartUnique/></w:docPartObj></w:sdtPr><w:sdtContent>${content}</w:sdtContent></w:sdt>`;
  }

  private cite(i: Extract<Inline, { t: "Cite" }>, f: Fmt, out: Runs): void {
    const rendered = this.ctx.citations.rendered.get(i);
    if (!rendered || i.mode === "nocite") return;
    if (f.flat) {
      this.into(this.html(rendered), f, out);
      return;
    }
    // An ADDIN field keeps the keys with the text, as reference managers do; Word never changes its result.
    const code = JSON.stringify({ mode: i.mode, items: i.items.map((x) => ({ key: x.key, prefix: x.prefix, locator: x.locator, suffix: x.suffix })) });
    out.xml(field(`ADDIN TEXWRIGHT CITE ${code}`, this.inlines(rendered, f), this.props(f)));
  }

  private note(i: Extract<Inline, { t: "Note" }>, f: Fmt): string {
    if (f.note) {
      this.tell("Word has no footnotes inside footnotes; the inner one is in parentheses", i.pos);
      const text = i.blocks.flatMap((b, k): Inline[] => [...(k ? [{ t: "Text", text: " " } as Inline] : []), ...(b.t === "Para" || b.t === "Plain" ? b.content : [])]);
      return this.run(" (", f) + this.inlines(text, f) + this.run(")", f);
    }
    const id = this.notes.length + 1;
    this.notes.push("");
    const rels = this.rels;
    this.rels = this.noteRels;
    const body = this.noteBody(i.blocks);
    this.rels = rels;
    this.notes[id - 1] = `<w:footnote w:id="${id}">${body}</w:footnote>`;
    return `<w:r><w:rPr><w:rStyle w:val="FootnoteReference"/></w:rPr>${el("w:footnoteReference", { "w:id": id })}</w:r>`;
  }

  /** What a run of inlines shows, for measuring. */
  protected shown(list: readonly Inline[]): string {
    let s = "";
    for (const i of this.html(list)) {
      if (i.t === "Ref") s += refText(this.ctx.numbering.labels.get(i.label), i.style) ?? "??";
      else if (i.t === "Cite") s += i.mode === "nocite" ? "" : this.shown(this.ctx.citations.rendered.get(i) ?? []);
      else if (i.t === "LineBreak") s += "\n";
      else if (i.t === "Math") s += "x".repeat(Math.ceil(i.tex.replace(/\\[A-Za-z]+/g, "x").replace(/[{}^_\s\\&]/g, "").length * 1.1));
      else if (i.t === "Image" || i.t === "Note" || i.t === "RawInline") s += "";
      else if ("content" in i) s += this.shown(i.content);
      else s += plainText([i]);
    }
    return s;
  }
}

/** A length attribute in points; percentages of the line. */
function widthOf(v: string | undefined, b: ImageBounds): number {
  const m = /^(\d+(?:\.\d+)?)(%|pt|cm|mm|in|em|ex|px|pc)$/.exec(v ?? "");
  if (!m) return 0;
  const n = Number(m[1]);
  const unit: Record<string, number> = { "%": b.width / 100, pt: 1, cm: 72 / 2.54, mm: 7.2 / 2.54, in: 72, em: b.em, ex: b.em * 0.45, px: 0.75, pc: 12 };
  return Math.min(n * unit[m[2]!]!, b.width);
}

/** "de" to "de-DE": Word names languages with their region. Undefined for what is no language tag. */
export function langTag(lang: string): string | undefined {
  try {
    const l = new Intl.Locale(lang.trim().replace(/_/g, "-")).maximize();
    return l.region && l.language !== "und" ? `${l.language}-${l.region}` : undefined;
  } catch {
    return undefined;
  }
}
