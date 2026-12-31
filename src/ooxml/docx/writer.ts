/**
 * Block content of a Word document: headings, paragraphs, lists, tables, figures, equations,
 * theorems, callouts and code, with Word's own numbering, captions and contents field. How each
 * node is written is set down in styles.ts. It lays nothing out: Word breaks lines and pages.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import { type Block, type Inline, type TableCell, columnShares, columnsOf, hasQedHere, plainText, tablePlace, tableShare, verticalSpace, walkBlocks } from "../../ast.js";
import { ommlDisplay } from "../../math/omml.js";
import { allInlines, numbersWithin } from "../../transform/numbering.js";
import { displaySource, liftMacros } from "../../transform/math.js";
import { languageName, tokenize } from "../../util/highlight.js";
import type { ImagePolicy } from "../../write/assets.js";
import type { WriteContext } from "../../write/html.js";
import { el } from "../xml.js";
import { type Fmt, InlineWriter, PAGE_NUMBERS, startsRtl } from "./inline.js";
import type { Picture } from "./images.js";
import { extent, shareWidths, textWidth } from "./measure.js";
import type { HeadingPlan, ListNumbering } from "./numbering.js";
import { cardColumns } from "../../transform/cards.js";
import { Rels } from "./parts.js";
import { type ParaProps, type Tab, field, hex6, pPr, rPr, runText, shdEl, side, tw } from "./props.js";
import { HtmlTree } from "./rawhtml.js";
import { CALLOUTS, ITALIC_THEOREMS, type Styles, tokenStyle } from "./styles.js";

type Of<T extends Block["t"]> = Extract<Block, { t: T }>;

/** Where blocks stand. Lengths in twentieths of a point. */
interface Env {
  left: number;
  right: number;
  /** From `left` to the right edge. */
  width: number;
  /** The style paragraphs take here; Normal when absent. */
  style?: string;
  align?: "center" | "right" | "left";
  /** Depth in lists. */
  list: number;
  italic?: boolean;
  /** Factor of the body size for text that is not in `style` (lists in a footnote). */
  size?: number;
  note?: boolean;
  /** Not directly in the document: its headings are not in the contents. */
  inner?: boolean;
}

const KINDS = new Set<string>(CALLOUTS);
/** Word's own limit. */
const MAX_COLUMNS = 63;

const isText = (b: Block | undefined): b is Of<"Para"> | Of<"Plain"> => b?.t === "Para" || b?.t === "Plain";
const capital = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/** What a template's own styles do, where the writer has to know. */
export interface Fitting {
  /** Whether the heading style of a level numbers itself. */
  numbered(level: number): boolean;
  /** Whether the table style makes the header row bold. */
  boldHead: boolean;
}

/** Headings of the document proper, and the ones Word lists in its contents. */
export function headingTop(ctx: WriteContext, template?: Fitting): number {
  // A template's styles are taken by the level the text says: its own text came from there.
  if (template) return 1;
  let top = 6;
  for (const b of ctx.doc.blocks) if (b.t === "Heading") top = Math.min(top, b.level);
  return top;
}

/**
 * Whether Word, counting headings by its own rules, prints the numbers they have; the plan for its
 * numbering when it does, and the first numbered level either way. Any difference (a skipped level, a list edited by hand)
 * turns native numbers off for the whole document, so that no number is wrong.
 */
export function planHeadings(ctx: WriteContext, headingSizes: number[], template?: Fitting): { plan?: HeadingPlan; appendix: boolean } {
  const top = headingTop(ctx, template);
  const level = (b: Of<"Heading">) => Math.max(1, Math.min(6, b.level - top + 1));
  const numbered: Of<"Heading">[] = [];
  walkBlocks(ctx.doc.blocks, (b) => {
    if (b.t === "Heading" && b.number) numbered.push(b);
  });
  if (!numbered.length) return { appendix: false };
  const first = Math.min(...numbered.map(level));
  let counts = new Array<number>(7).fill(0);
  let appendix = false;
  let same = true;
  const longest = new Array<number>(7).fill(0);
  for (const b of numbered) {
    const n = level(b);
    if (!appendix && n === first && b.attr?.classes?.includes("appendix")) {
      appendix = true;
      counts = counts.map(() => 0);
    }
    for (let k = first; k < n; k++) counts[k] ||= 1;
    counts[n]!++;
    counts.fill(0, n + 1);
    const word = counts.slice(first, n + 1).map((c, k) => (k === 0 && appendix ? letters(c) : String(c)));
    if (word.join(".") !== b.number) same = false;
    longest[n] = Math.max(longest[n]!, textWidth(b.number!, headingSizes[n - 1]!, true) + headingSizes[n - 1]! * 0.75);
  }
  if (!same) return { appendix: false };
  return { plan: { first, indent: Array.from({ length: 6 }, (_, k) => (k + 1 < first ? 0 : tw(longest[k + 1] || headingSizes[k]! * (1.4 + 0.6 * (k + 2 - first))))) }, appendix };
}

/** Word's letters: A to Z, then AA, BB, CC. */
const letters = (n: number): string => (n < 1 ? "" : String.fromCharCode(65 + ((n - 1) % 26)).repeat(Math.floor((n - 1) / 26) + 1));

export class DocxWriter extends InlineWriter {
  private readonly size: number;
  private readonly step: number;
  private pageBreak = false;
  private afterHeading = true;
  /** Goes before the text of the next paragraph (a footnote's own number). */
  private lead = "";
  private bibliographyWritten = false;
  private written = false;
  private readonly contents: { style: number; bookmark: string; number?: string; content: Inline[] }[] = [];
  private readonly top: number;
  private readonly listed = new Set<Block>();

  constructor(
    ctx: WriteContext,
    images: ImagePolicy,
    styles: Styles,
    private readonly lists: ListNumbering,
    private readonly native: boolean,
    private readonly page: { width: number; height: number },
    private readonly template?: Fitting,
  ) {
    super(ctx, images, styles);
    this.size = styles.look.size;
    this.step = tw(this.size * 1.9);
    this.top = headingTop(ctx, template);
    if (native) {
      let first = 6;
      walkBlocks(ctx.doc.blocks, (b) => {
        if (b.t === "Heading" && b.number) first = Math.min(first, b.level - this.top + 1);
      });
      this.sectionLevel = first;
    }
    this.scan();
  }

  /** Finds the anchors links point at, and the headings of the contents. */
  private scan(): void {
    const { doc } = this.ctx;
    const link = (id: string) => {
      this.linked.add(id);
      try {
        this.linked.add(decodeURIComponent(id));
      } catch {
        // Not encoded.
      }
    };
    const raw = (html: string) => {
      for (const m of html.matchAll(/href\s*=\s*["']?#([^"'\s>]+)/gi)) link(m[1]!);
    };
    allInlines(doc, (i) => {
      if (i.t === "Link" && i.url.startsWith("#")) link(i.url.slice(1));
      if (i.t === "RawInline") raw(i.text);
    });
    walkBlocks(doc.blocks, (b) => {
      if (b.t === "RawBlock") raw(b.text);
    });
    for (const b of doc.blocks) if (b.t === "Heading" && !b.attr?.classes?.includes("unlisted")) this.listed.add(b);
  }

  // ------------------------------------------------------------ document

  /** The content of `<w:body>` without the section properties, and the footnotes. */
  body(): { body: string; notes: string[] } {
    const { doc, citations } = this.ctx;
    const env: Env = { left: 0, right: 0, width: this.page.width, list: 0 };
    const hasToc = doc.blocks.some((b) => b.t === "TOC");
    const parts = [this.titleBlock(env)];
    if (doc.meta.toc && !hasToc) parts.push(this.toc());
    parts.push(this.blocks(doc.blocks, env));
    if (citations.bibliography.length && !this.bibliographyWritten) parts.push(this.bibliography(env, true));
    const end = this.waiting || (parts.join("") ? "" : " ");
    if (end) parts.push(this.para("", {}, env));
    let body = parts.join("");
    // Word wants a paragraph at the end; a table or control there would leave none.
    if (!body.endsWith("</w:p>")) body += this.spacer();
    return { body: this.settle(body), notes: this.notes.map((n) => this.settle(n)) };
  }

  private fmt(env: Env, more: Partial<Fmt> = {}): Fmt {
    return { italic: env.italic, note: env.note, bounds: { width: env.width / 20, height: this.page.height * 0.85 / 20, em: this.size }, ...more };
  }

  private titleBlock(env: Env): string {
    const m = this.ctx.doc.meta;
    if (!m.title && !m.author && !m.abstract) return "";
    const f = this.fmt(env);
    const line = (style: string, content: string) => this.para(content, { style }, env);
    const out: string[] = [];
    if (m.title) out.push(line("Title", this.inlines(m.title, { ...f, bold: true, baseBold: true })));
    if (m.subtitle) out.push(line("Subtitle", this.inlines(m.subtitle, f)));
    if (m.author?.length) {
      const affs = m.author.map((_, k) => m.affiliation?.[k] ?? null);
      const distinct = new Set(affs.filter((a): a is Inline[] => !!a).map((a) => plainText(a)));
      if (distinct.size > 1) {
        m.author.forEach((a, k) => {
          out.push(line("Author", this.inlines(a, f)));
          if (affs[k]) out.push(line("Affiliation", this.inlines(affs[k]!, f)));
        });
      } else {
        out.push(line("Author", m.author.map((a) => this.inlines(a, f)).join(this.run(", ", f))));
        const shared = affs.find((a) => a);
        if (shared) out.push(line("Affiliation", this.inlines(shared, f)));
      }
    }
    if (m.date) out.push(line("Date", this.inlines(m.date, f)));
    if (m.abstract?.length) {
      out.push(line("AbstractTitle", this.run("Abstract", f)));
      const inset = this.styles.look.centered ? tw(this.size * 2.2) : 0;
      out.push(this.blocks(m.abstract, { ...env, left: inset, right: inset, width: env.width - 2 * inset, style: "Abstract", size: 0.9, inner: true }));
      if (m.keywords?.length) out.push(line("Keywords", this.run("Keywords:", { ...f, bold: true }) + this.run(` ${m.keywords.join(", ")}`, f)));
    }
    this.afterHeading = true;
    return out.join("");
  }

  protected noteBody(blocks: Block[]): string {
    const saved = [this.pageBreak, this.afterHeading, this.waiting, this.lead] as const;
    this.pageBreak = this.afterHeading = false;
    this.waiting = "";
    const env: Env = { left: 0, right: 0, width: this.page.width, list: 0, style: "FootnoteText", size: 0.84, note: true, inner: true };
    this.lead = '<w:r><w:rPr><w:rStyle w:val="FootnoteReference"/></w:rPr><w:footnoteRef/></w:r><w:r><w:t xml:space="preserve"> </w:t></w:r>';
    let out = isText(blocks[0]) ? "" : this.para("", {}, env);
    out += this.blocks(blocks, env);
    if (!out.endsWith("</w:p>")) out += this.spacer();
    [this.pageBreak, this.afterHeading, this.waiting, this.lead] = saved;
    return out;
  }

  // ------------------------------------------------------------ paragraphs

  private styleLeft(style: string | undefined): [number, number] {
    const s = this.size;
    // Its indents are the template's own there; what stands under a list item or a term has to line up with it.
    if (this.template && (style === "ListContinue" || style === "Definition")) return [-1, 0];
    switch (style) {
      case "Quote":
        return [tw(s * 1.6), tw(s * 1.6)];
      case "Abstract":
        return this.styles.look.centered ? [tw(s * 2.2), tw(s * 2.2)] : [0, 0];
      case "ListParagraph":
      case "ListContinue":
      case "Definition":
        return [this.step, 0];
      default:
        return style && (style.startsWith("SourceCode") || style === "RawLatex") ? [120, 120] : [0, 0];
    }
  }

  /** Any paragraph: puts what waits (a page break, bookmarks) into it, and its indents where they differ from the style's. */
  private para(content: string, p: ParaProps, env: Env, o: { left?: number; right?: number; rtl?: boolean } = {}): string {
    const props: ParaProps = { ...p };
    const [left, right] = this.styleLeft(p.style);
    if (o.left !== undefined && o.left !== left) props.left = o.left;
    if (o.right !== undefined && o.right !== right) props.right = o.right;
    if (this.pageBreak) props.pageBreakBefore = true;
    if (o.rtl) props.bidi = true;
    if (props.align === undefined && env.align) props.align = env.align;
    const xml = `<w:p>${pPr(props)}${this.lead}${this.waiting}${content}</w:p>`;
    this.lead = this.waiting = "";
    this.pageBreak = this.afterHeading = false;
    this.written = true;
    return xml;
  }

  /** Text in the style of its surroundings, with tab stops for \hfill and its kin. */
  private text(list: readonly Inline[], env: Env, o: { style?: string; before?: string; after?: string; props?: ParaProps; left?: number; f?: Partial<Fmt>; qed?: boolean } = {}): string {
    const style = o.style ?? env.style ?? (this.afterHeading ? "FirstParagraph" : undefined);
    // Theorem styles are italic themselves; abstract and footnote styles have their size.
    const f = this.fmt(env, { baseItalic: style?.startsWith("Theorem") ? env.italic : undefined, size: style === "Abstract" || style === "FootnoteText" ? undefined : env.size, ...o.f });
    const tabs: Tab[] = [];
    const fills = list.flatMap((i) => (i.t === "Span" ? (i.attr.classes ?? []).filter((c) => /^(hfill|hrulefill|dotfill)$/.test(c)) : []));
    const left = o.left ?? env.left;
    fills.forEach((c, k) => {
      const last = k === fills.length - 1;
      tabs.push({ at: left + (env.width * (k + 1)) / fills.length, kind: last ? "right" : "center", leader: c === "hrulefill" ? "underscore" : c === "dotfill" ? "dot" : undefined });
    });
    if (o.qed && !tabs.length) tabs.push({ at: left + env.width, kind: "right" });
    const content = (o.before ?? "") + this.inlines(list, f) + (o.qed ? this.run("\u25a1", { ...f, italic: false }).replace("<w:t>", "<w:tab/><w:t>") : "") + (o.after ?? "");
    const rtl = startsRtl(plainText([...list]).slice(0, 200));
    return this.para(content, { style, ...(tabs.length ? { tabs } : {}), ...o.props }, env, { left, right: env.right, rtl });
  }

  /** The empty paragraph after a table: it keeps two tables apart, and a cell must end in one. */
  private spacer(): string {
    return this.para("", { style: "TableSpacer" }, { left: 0, right: 0, width: 0, list: 0 });
  }

  /** A page break or an anchor waiting for a paragraph gets one of its own before a table. */
  private beforeTable(): string {
    return this.pageBreak || this.waiting || this.lead ? this.spacer() : "";
  }

  // ------------------------------------------------------------ blocks

  blocks(blocks: Block[], env: Env): string {
    const list = this.html_(blocks);
    let out = "";
    for (const b of list) out += this.block(b, env);
    return out;
  }

  /** Raw HTML blocks, with whatever stands between their tags, as the blocks they stand for. */
  private html_(blocks: Block[]): Block[] {
    if (!blocks.some((b) => b.t === "RawBlock" && b.format === "html")) return blocks;
    const tree = new HtmlTree();
    const session = this.sanitizer();
    let pos: Block["pos"];
    for (const b of blocks) {
      if (b.t === "RawBlock" && b.format === "html") {
        pos ??= b.pos;
        tree.feed(this.sanitize(session, b.text, b.pos));
      } else tree.block(b);
    }
    tree.feed(session.close());
    this.reduced(tree, pos);
    return tree.blocks();
  }

  private block(b: Block, env: Env): string {
    switch (b.t) {
      case "Heading":
        return this.heading(b, env);
      case "Para":
      case "Plain":
        return b.content.length ? this.text(b.content, env) : "";
      case "CodeBlock":
        return this.code(b, env);
      case "MathBlock":
        return this.math_(b, env);
      case "BlockQuote":
        return this.quote(b, env);
      case "List":
        return this.list(b, env);
      case "DefList":
        return b.items.map((it) => this.text(it.term, env, { style: "DefinitionTerm", f: { bold: true, baseBold: true } }) + it.defs.map((d) => this.blocks(d, this.indent(env, this.step, "Definition"))).join("")).join("");
      case "Table":
        return this.table(b, env);
      case "Figure":
        return this.figure(b, env);
      case "Div":
        return this.div(b, env);
      case "Theorem":
        return this.theorem(b, env);
      case "RawBlock":
        return this.codePara(b.text, undefined, "RawLatex", env);
      case "HorizontalRule":
        return this.para("", { style: "HorizontalRule" }, { ...env, align: undefined }, { left: env.left, right: env.right });
      case "PageBreak":
        // At the very start there is nothing to break after.
        this.pageBreak = this.written;
        return "";
      case "TOC":
        return this.toc();
      case "Bibliography":
        return this.bibliography(env, false);
    }
  }

  private indent(env: Env, by: number, style: string | undefined): Env {
    return { ...env, left: env.left + by, width: Math.max(720, env.width - by), style, inner: true };
  }

  private heading(b: Of<"Heading">, env: Env): string {
    const n = Math.max(1, Math.min(6, b.level - this.top + 1));
    const listed = this.listed.has(b);
    const f = this.fmt({ ...env, italic: undefined }, { bold: true, baseBold: true, italic: n === 6, baseItalic: n === 6 });
    const at = n - 1;
    let num: [number, number] | undefined;
    let content = "";
    if (b.number && this.native) {
      const appendix = this.inAppendix(b);
      // The style numbers it; an appendix, or a style based on it, says so itself.
      if (appendix) num = [this.lists.appendix, at];
      else if (this.template ? !this.template.numbered(n) : !listed) num = [this.lists.heading, at];
    } else {
      if (b.number) content = this.run(`${b.number} `, { ...f, style: "SectionNumber" });
      if (this.template ? this.template.numbered(n) : this.native && n >= this.sectionLevel) num = [0, at];
    }
    if (n === this.sectionLevel && listed) this.section = { count: this.section.count + 1, number: this.native ? b.number : undefined };
    const id = b.id ?? "";
    const literal = b.number && !this.native;
    let text = this.inlines(b.content, f);
    if (id && (b.label !== undefined || this.linked.has(id))) {
      const t = this.target(id, b.label, b.number ? (literal ? "number" : "heading") : "place", b.number);
      if (literal) content = this.marked(t.bookmark, content.replace(/ (<\/w:t>)/, "$1").replace(' xml:space="preserve"', "")) + this.run(" ", f);
      else text = this.marked(t.bookmark, text);
    }
    if (listed) {
      const bookmark = `_Toc${String(this.contents.length + 1).padStart(8, "0")}`;
      this.contents.push({ style: n, bookmark, number: b.number, content: b.content });
      text = this.marked(bookmark, text);
    }
    const xml = this.para(content + text, { style: `Heading${n}${listed ? "" : "Unlisted"}`, num, ...(num?.[0] === 0 ? { left: 0, firstLine: 0 } : {}) }, { ...env, align: undefined });
    this.afterHeading = true;
    return xml;
  }

  private appendixSeen = false;
  private inAppendix(b: Of<"Heading">): boolean {
    if (!this.appendixSeen && this.lists.appendix && b.attr?.classes?.includes("appendix") && b.level - this.top + 1 === this.sectionLevel) this.appendixSeen = true;
    return this.appendixSeen;
  }

  // ------------------------------------------------------------ contents

  private toc(): string {
    const depth = this.ctx.doc.meta.tocDepth ?? 3;
    if (![...this.listed].some((b) => b.t === "Heading" && b.level - this.top < depth)) return "";
    this.tell(PAGE_NUMBERS, undefined, undefined, "info");
    const env: Env = { left: 0, right: 0, width: this.page.width, list: 0 };
    const head = this.para(this.run("Contents", { bounds: this.fmt(env).bounds }), { style: "TOCHeading" }, env);
    this.afterHeading = true;
    // The entries come from headings not yet written.
    return this.tocControl(
      head +
        this.defer(() => {
          const code = `TOC \\o "1-${Math.max(1, Math.min(9, depth))}" \\h \\z`;
          const items = this.contents.filter((c) => c.style <= depth);
          const f: Fmt = { flat: true, bounds: this.fmt(env).bounds };
          return items
            .map((c, k) => {
              const text = `${c.number ? `${this.run(c.number, f)}<w:r><w:tab/></w:r>` : ""}${this.inlines(c.content, f)}`;
              const start = k ? "" : `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> ${code.replace(/"/g, "&quot;")} </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>`;
              const end = k === items.length - 1 ? '<w:r><w:fldChar w:fldCharType="end"/></w:r>' : "";
              return `<w:p>${pPr({ style: `TOC${Math.min(6, c.style)}` })}${start}<w:hyperlink w:anchor="${c.bookmark}" w:history="1">${text}</w:hyperlink>${end}</w:p>`;
            })
            .join("");
        }),
    );
  }

  private bibliography(env: Env, append: boolean): string {
    if (this.bibliographyWritten) return "";
    this.bibliographyWritten = true;
    const items = this.ctx.citations.bibliography;
    if (!items.length) return "";
    const { blocks, meta } = this.ctx.doc;
    const at = blocks.findIndex((b) => b.t === "Bibliography");
    let out = "";
    if (append || !(at > 0 && blocks[at - 1]!.t === "Heading")) {
      const title = meta.extra?.["reference-section-title"];
      out += this.para(this.run(typeof title === "string" ? title : "References", this.fmt(env, { bold: true, baseBold: true })), { style: "Heading1Unlisted", ...((this.template ? this.template.numbered(1) : this.native) ? { num: [0, 0] as [number, number], left: 0, firstLine: 0 } : {}) }, env);
    }
    // Labels longer than the style's indent ("[Doe20]") widen it for all entries.
    const label = Math.max(0, ...items.map((it) => (it.label ? textWidth(it.label, this.size * 0.95) + this.size * 0.6 : 0)));
    const hang = tw(this.size * 2);
    const wide = tw(label) > hang ? tw(label) : undefined;
    const f = this.fmt(env);
    for (const it of items) {
      const text = (it.label ? this.run(it.label, f) + "<w:r><w:tab/></w:r>" : "") + this.inlines(it.content, f);
      out += this.para(this.markedKey(it.id, it.key, text), { style: "Bibliography", ...(wide ? { left: wide, hanging: wide, tabs: [{ at: wide, kind: "left" as const }] } : {}) }, env);
    }
    return out;
  }

  // ------------------------------------------------------------ lists, quotes, code

  private list(b: Of<"List">, env: Env): string {
    const level = Math.min(8, env.list);
    const left = env.left + this.step;
    const inner: Env = { ...env, left, width: Math.max(720, env.width - this.step), style: "ListContinue", list: env.list + 1, align: undefined, size: env.size, inner: true };
    const num = b.ordered ? this.lists.ordered(b, level) : b.items.some((_, k) => b.task?.[k] === undefined || b.task[k] === null) ? this.lists.bullets() : 0;
    const usual = (level + 1) * this.step;
    let out = "";
    b.items.forEach((item, k) => {
      const blocks = this.html_(item);
      const task = b.ordered ? undefined : b.task?.[k];
      const props: ParaProps = { ...(b.tight ? {} : { contextual: false }) };
      let before = "";
      if (typeof task === "boolean") {
        before = `${this.checkbox(task)}<w:r><w:tab/></w:r>`;
        Object.assign(props, { left, hanging: this.step, tabs: [{ at: left, kind: "left" }] });
      } else {
        props.num = [num, level];
        if (left !== usual) Object.assign(props, { left, hanging: this.step });
        if (b.ordered && typeof b.task?.[k] === "boolean") before = `${this.checkbox(b.task[k]!)}${this.run(" ", this.fmt(env))}`;
      }
      const first = blocks[0];
      const f = this.fmt(env, { size: env.size });
      const text = isText(first) ? this.inlines(first.content, f) : "";
      const rtl = isText(first) && startsRtl(plainText(first.content).slice(0, 200));
      out += this.para(before + text, { style: "ListParagraph", ...props }, { ...env, align: undefined }, { right: env.right, rtl });
      for (const x of isText(first) ? blocks.slice(1) : blocks) out += this.block(x, inner);
    });
    return out;
  }

  private quote(b: Of<"BlockQuote">, env: Env): string {
    const by = tw(this.size * 1.6);
    const inner: Env = { ...env, left: env.left + by, right: env.right + by, width: Math.max(720, env.width - 2 * by), style: "Quote", inner: true };
    const out = this.blocks(b.blocks, inner);
    return b.blocks.every(isText) && env.style !== "Quote" ? out : this.control("quote", out);
  }

  private code(b: Of<"CodeBlock">, env: Env): string {
    const caption = b.attr?.attrs?.caption;
    const number = b.attr?.attrs?.number;
    const id = b.attr?.id;
    const label = b.attr?.attrs?.label;
    const f = this.fmt({ ...env, italic: undefined });
    let out = "";
    if (caption) {
      const c: Fmt = { ...f, style: "CaptionLabel" };
      const num = number ? this.numbered("listing", number, numbersWithin(this.ctx.doc, "listing"), id, label, c) : "";
      out = this.para(this.run(number ? "Listing " : "Listing", c) + num + this.run(":", c) + this.run(` ${caption}`, f), { style: "Caption", keepNext: true, align: "left" }, env, { left: env.left });
    } else if (id) this.waiting += this.place(id, label);
    return out + this.codePara(b.text, b.lang, this.styles.code(b.lang), env);
  }

  private codePara(source: string, lang: string | undefined, style: string, env: Env): string {
    const text = source.replace(/\r\n?/g, "\n").replace(/\n$/, "");
    const tokens = lang && languageName(lang) ? tokenize(text, lang) : [{ text, kind: "" as const }];
    const runs = tokens
      .map((t) => {
        const body = runText(t.text);
        const s = tokenStyle(t.kind);
        return body ? `<w:r>${s ? `<w:rPr><w:rStyle w:val="${s}"/></w:rPr>` : ""}${body}</w:r>` : "";
      })
      .join("");
    const lines = text.split("\n").length;
    return this.para(runs, { style, keepLines: lines <= 20 || undefined }, { ...env, align: undefined }, { left: env.left + 120, right: env.right + 120 });
  }

  // ------------------------------------------------------------ numbers in captions

  /** A number in its bookmark: a label's, or one something links to. */
  private numbered(counter: string, number: string, within: boolean, id: string | undefined, label: string | undefined, f: Fmt, always = false): string {
    const xml = this.number(counter, number, within, f);
    if (!id || (label === undefined && !this.linked.has(id) && !always)) return xml;
    return this.marked(this.target(id, label, "number", number).bookmark, xml);
  }

  // ------------------------------------------------------------ tables

  private grid(cols: number[]): string {
    return `<w:tblGrid>${cols.map((c) => `<w:gridCol w:w="${Math.max(1, Math.round(c))}"/>`).join("")}</w:tblGrid>`;
  }

  /** A borderless table that only places things side by side. */
  private layout(cols: number[], rows: { xml: string; v?: "center" | "bottom" }[][], env: Env): string {
    const w = cols.map((c) => Math.max(20, Math.round(c)));
    const total = w.reduce((a, c) => a + c, 0);
    return (
      `<w:tbl><w:tblPr><w:tblStyle w:val="LayoutGrid"/><w:tblW w:w="${total}" w:type="dxa"/>${env.left ? `<w:tblInd w:w="${env.left}" w:type="dxa"/>` : ""}<w:tblLayout w:type="fixed"/><w:tblLook w:val="0600" w:firstRow="0" w:lastRow="0" w:firstColumn="0" w:lastColumn="0" w:noHBand="1" w:noVBand="1"/></w:tblPr>${this.grid(w)}` +
      rows.map((r) => `<w:tr><w:trPr><w:cantSplit/></w:trPr>${r.map((c, k) => `<w:tc><w:tcPr><w:tcW w:w="${w[k]}" w:type="dxa"/>${c.v ? `<w:vAlign w:val="${c.v}"/>` : ""}</w:tcPr>${c.xml}</w:tc>`).join("")}</w:tr>`).join("") +
      "</w:tbl>"
    );
  }

  private table(b: Of<"Table">, env: Env): string {
    const rows = [...b.head.map((r) => ({ r, part: "head" })), ...b.body.map((r) => ({ r, part: "body" })), ...(b.foot ?? []).map((r) => ({ r, part: "foot" }))];
    let out = "";
    const f = this.fmt({ ...env, italic: undefined });
    if (b.caption?.length) {
      const c: Fmt = { ...f, style: "CaptionLabel" };
      const num = b.number ? this.run("Table ", c) + this.numbered("table", b.number, numbersWithin(this.ctx.doc, "table"), b.id, b.label, c) + this.run(":", c) + this.run(" ", f) : "";
      if (!b.number && b.id) this.waiting += this.place(b.id, b.label);
      out += this.para(num + this.inlines(b.caption, f), { style: "Caption", keepNext: true, after: tw(this.size * 0.4) }, { ...env, align: undefined }, { left: env.left, right: env.right });
    } else if (b.id) this.waiting += this.place(b.id, b.label, b.number);
    if (!rows.length) return out;

    // Where each cell starts: columns covered by a cell from a row above are left out of the row.
    type Placed = { col: number; span: number; cell?: TableCell; down?: boolean; continues?: boolean };
    let ncol = Math.max(1, b.align.length);
    const placed: Placed[][] = [];
    let covered = new Map<number, { rows: number; span: number }>();
    rows.forEach(({ r }, i) => {
      const line: Placed[] = [];
      const added = new Map<number, { rows: number; span: number }>();
      let col = 0;
      const skip = () => {
        for (let c = covered.get(col); c; c = covered.get(col)) {
          line.push({ col, span: c.span, continues: true });
          col += c.span;
        }
      };
      for (const cell of r) {
        skip();
        let span = Math.max(1, Math.min(1000, cell.colspan ?? 1));
        for (let k = 1; k < span; k++) if (covered.has(col + k)) span = k;
        const down = Math.min(cell.rowspan ?? 1, rows.length - i);
        line.push({ col, span, cell, down: down > 1 });
        if (down > 1) added.set(col, { rows: down - 1, span });
        col += span;
      }
      skip();
      for (const [k, c] of covered) if (k >= col) line.push({ col: k, span: c.span, continues: true });
      ncol = Math.max(ncol, ...line.map((p) => p.col + p.span));
      placed.push(line);
      covered = new Map([...[...covered].map(([k, c]): [number, typeof c] => [k, { ...c, rows: c.rows - 1 }]).filter(([, c]) => c.rows > 0), ...added]);
    });
    if (ncol > MAX_COLUMNS) return out + this.wideTable(b, rows, ncol, env);

    const align = (p: Placed) => p.cell?.align ?? b.align[p.col] ?? null;
    const headed = !b.plainHead;
    const cellSize = this.size * 0.9;
    const pad = 5.4;
    const need = Array.from({ length: ncol }, () => ({ line: cellSize + 2 * pad, word: cellSize + 2 * pad }));
    placed.forEach((line, i) => {
      for (const p of line) {
        if (!p.cell || p.span !== 1) continue;
        const e = extent(this.shown(p.cell.content), cellSize, headed && rows[i]!.part === "head");
        for (const x of p.cell.content) if (x.t === "Image") e.line = e.word = Math.max(e.line, 90);
        const c = need[p.col]!;
        // Two points to spare: a column estimated a hair too narrow would wrap every line.
        c.line = Math.max(c.line, e.line + 2 * pad + 2);
        c.word = Math.max(c.word, e.word + 2 * pad + 2);
      }
    });
    const available = env.width / 20;
    let widths: number[];
    let full = true;
    let fixed = false;
    if (b.widths?.some((w) => w)) {
      const given = Array.from({ length: ncol }, (_, k) => b.widths![k] ?? 0);
      const natural = given.reduce((a, w, k) => a + (w ? 0 : need[k]!.line), 0);
      const relative = given.reduce((a, w) => a + w, 0) * available;
      const room = Math.max(available - natural, available * 0.25);
      const scale = given.some((w) => !w) && relative > room ? room / relative : 1;
      widths = given.map((w, k) => (w ? w * available * scale : need[k]!.line));
      fixed = true;
    } else {
      const s = shareWidths(need, available);
      widths = s.widths;
      full = !s.fits;
    }
    const share = tableShare(b);
    if (share) {
      // As in the PDF: room to spare goes to the columns of words.
      const spare = available * share - widths.reduce((a, x) => a + x, 0);
      const words = widths.map((x, k) => (b.align[k] === "right" || b.align[k] === "center" ? 0 : x));
      const by = words.some((x) => x) ? words : widths;
      const sum = by.reduce((a, x) => a + x, 0);
      if (spare > 0) widths = widths.map((x, k) => x + (spare * by[k]!) / sum);
      full = true;
      fixed = true;
    }
    const w = widths.map((x) => Math.max(40, tw(x)));
    const total = w.reduce((a, c) => a + c, 0);

    const { ink } = this.styles;
    const ruled = new Set(b.rules ?? []);
    const last = !!b.foot?.length;
    const cellEnv = (p: Placed): Env => ({ left: 0, right: 0, width: Math.max(200, w.slice(p.col, p.col + p.span).reduce((a, c) => a + c, 0) - 216), list: 0, inner: true });
    out += this.beforeTable();
    const body = placed.map((line, i) => {
      const part = rows[i]!.part;
      const head = part === "head";
      // The style's first row covers one row; further header rows are formatted here.
      const more = head && i > 0;
      const rule = (part === "body" && ruled.has(i - b.head.length)) || (part === "foot" && i === b.head.length + b.body.length && (b.foot?.length ?? 0) > 1);
      const under = more && b.plainHead && i === b.head.length - 1;
      const at = [...line].sort((x, y) => x.col - y.col);
      const cells: string[] = [];
      let col = 0;
      const fill = (to: number) => {
        for (; col < to; col++) cells.push(tc({ col, span: 1 }));
      };
      const tc = (p: Placed): string => {
        const borders = (rule ? side("top", b.plainHead ? ink.text : ink.primary, 0.5) : "") + (under ? side("bottom", ink.text, 0.5) : "");
        const props =
          `<w:tcW w:w="${w.slice(p.col, p.col + p.span).reduce((a, c) => a + c, 0)}" w:type="dxa"/>` +
          (p.span > 1 ? `<w:gridSpan w:val="${p.span}"/>` : "") +
          (p.down ? '<w:vMerge w:val="restart"/>' : p.continues ? "<w:vMerge/>" : "") +
          (borders ? `<w:tcBorders>${borders}</w:tcBorders>` : "") +
          (more && headed ? shdEl(ink.primary) : "") +
          (p.down ? '<w:vAlign w:val="center"/>' : "");
        const a = align(p);
        const text: Partial<Fmt> = head && headed ? { bold: true, baseBold: !more && this.template?.boldHead !== false, ...(more ? { color: `#${ink.onPrimary.hex}` } : {}) } : {};
        const content = this.text(p.cell?.content ?? [], cellEnv(p), { style: "TableText", props: { ...(a && a !== "left" ? { align: a } : {}), ...(head ? { keepNext: true } : {}) }, f: text });
        return `<w:tc><w:tcPr>${props}</w:tcPr>${content}</w:tc>`;
      };
      for (const p of at) {
        fill(p.col);
        cells.push(tc(p));
        col = p.col + p.span;
      }
      fill(ncol);
      return `<w:tr><w:trPr><w:cantSplit/>${head ? "<w:tblHeader/>" : ""}</w:trPr>${cells.join("")}</w:tr>`;
    });
    const look = (b.head.length ? 0x20 : 0) | (last ? 0x40 : 0) | 0x400;
    const caption = plainText(b.caption).trim().slice(0, 250);
    out +=
      `<w:tbl><w:tblPr>${el("w:tblStyle", { "w:val": b.plainHead ? "DocumentTablePlain" : "DocumentTable" })}<w:tblW ${share && !env.left ? `w:w="${Math.round(share * 5000)}" w:type="pct"` : full ? `w:w="${total}" w:type="dxa"` : 'w:w="0" w:type="auto"'}/>` +
      (env.left ? `<w:tblInd w:w="${env.left}" w:type="dxa"/>` : `<w:jc w:val="${tablePlace(b, /^(modern|compact)$/.test(this.styles.look.theme))}"/>`) +
      (fixed ? '<w:tblLayout w:type="fixed"/>' : "") +
      `<w:tblLook w:val="${look.toString(16).toUpperCase().padStart(4, "0")}" w:firstRow="${b.head.length ? 1 : 0}" w:lastRow="${last ? 1 : 0}" w:firstColumn="0" w:lastColumn="0" w:noHBand="0" w:noVBand="1"/>` +
      (caption ? el("w:tblCaption", { "w:val": caption }) : "") +
      `</w:tblPr>${this.grid(w)}${body.join("")}</w:tbl>`;
    return out + this.spacer();
  }

  /** More columns than Word can have: each row as a line of text, cells apart by tabs. */
  private wideTable(b: Of<"Table">, rows: { r: TableCell[] }[], ncol: number, env: Env): string {
    this.tell(`A table with ${ncol} columns is written as lines of text: Word tables have at most ${MAX_COLUMNS}`, b.pos, "Split the table, or turn rows into columns");
    const f = this.fmt(env);
    return rows.map(({ r }) => this.para(r.map((c) => this.inlines(c.content, f)).join("<w:r><w:tab/></w:r>"), { style: "TableText" }, env)).join("");
  }

  // ------------------------------------------------------------ figures

  private figure(b: Of<"Figure">, env: Env): string {
    if (b.attr?.classes?.includes("algorithm")) return this.algorithm(b, env);
    const f = this.fmt({ ...env, italic: undefined });
    const inner: Env = { ...env, style: "Figure", align: undefined, italic: undefined, inner: true };
    const subs = b.content.filter((c): c is Of<"Figure"> => c.t === "Figure");
    const parent = b.number && subs.some((s) => s.number) ? b.id : undefined;
    const caption = b.caption?.length
      ? () => {
          const c: Fmt = { ...f, style: "CaptionLabel" };
          const num = b.number ? this.run("Figure ", c) + this.numbered("figure", b.number, numbersWithin(this.ctx.doc, "figure"), b.id, b.label, c, parent !== undefined) + this.run(":", c) + this.run(" ", f) : "";
          if (!b.number && b.id) this.waiting += this.place(b.id, b.label);
          return this.para(num + this.inlines(b.caption!, f), { style: "Caption" }, { ...env, align: undefined }, { left: env.left, right: env.right });
        }
      : () => "";
    if (!b.caption?.length && b.id) this.waiting += this.place(b.id, b.label, b.number);
    let out: string;
    if (subs.length) {
      const rest = b.content.filter((c) => c.t !== "Figure");
      out = (rest.length ? this.blocks(rest, inner) : "") + this.beforeTable();
      const per = subs.length <= 4 ? subs.length : 3;
      const width = Math.floor(env.width / per);
      const rows: { xml: string; v: "bottom" }[][] = [];
      subs.forEach((s, k) => {
        if (k % per === 0) rows.push([]);
        rows[rows.length - 1]!.push({ xml: this.subfigure(s, b, { left: 0, right: 0, width: width - 80, list: 0, style: "Figure", inner: true }), v: "bottom" });
      });
      const lastRow = rows[rows.length - 1]!;
      while (lastRow.length < per) lastRow.push({ xml: this.spacer(), v: "bottom" });
      out += this.layout(new Array<number>(per).fill(width), rows, env) + this.spacer();
      return out + caption();
    }
    out = this.blocks(b.content, inner) + caption();
    const simple = b.caption?.length && b.content.every((c) => isText(c) && c.content.every((i) => i.t === "Image" || i.t === "SoftBreak" || (i.t === "Text" && !i.text.trim())));
    return simple ? out : this.control("figure", out);
  }

  private subfigure(s: Of<"Figure">, parent: Of<"Figure">, env: Env): string {
    const f = this.fmt(env);
    let out = this.blocks(s.content, env);
    if (s.caption?.length) {
      const c: Fmt = { ...f, style: "CaptionLabel" };
      let label = "";
      if (s.number) {
        const letter = s.number.replace(/^\d+(\.\d+)*/, "");
        let num = this.run(letter, c);
        if (s.id && (s.label !== undefined || this.linked.has(s.id))) {
          const t = this.target(s.id, s.label, "number", s.number, parent.number && s.number === parent.number + letter ? parent.id : undefined);
          num = this.marked(t.bookmark, num);
        }
        label = this.run("(", c) + num + this.run(")", c) + this.run(" ", f);
      }
      out += this.para(label + this.inlines(s.caption, f), { style: "Subcaption" }, env);
    } else if (s.id) this.waiting += this.place(s.id, s.label, s.number);
    return out.endsWith("</w:p>") ? out : out + this.spacer();
  }

  private algorithm(b: Of<"Figure">, env: Env): string {
    const { ink } = this.styles;
    const f = this.fmt({ ...env, italic: undefined });
    const c: Fmt = { ...f, style: "CaptionLabel" };
    const num = b.number ? this.run(" ", c) + this.numbered("algorithm", b.number, numbersWithin(this.ctx.doc, "algorithm"), b.id, b.label, c) : "";
    if (!b.number && b.id) this.waiting += this.place(b.id, b.label);
    const head = this.para(this.run("Algorithm", c) + num + this.run(" ", f) + this.inlines(b.caption ?? [], f), { style: "Caption", keepNext: true, align: "left", border: side("top", ink.text, 1, 3) + side("bottom", ink.text, 0.5, 3), after: tw(this.size * 0.4) }, { ...env, align: undefined }, { left: env.left, right: env.right });
    const body = this.blocks(b.content, { ...env, align: undefined, italic: undefined, style: "Algorithm", inner: true });
    const end = this.para("", { style: "TableSpacer", border: side("top", ink.text, 0.5, 2) }, { ...env, align: undefined }, { left: env.left, right: env.right });
    return this.control("algorithm", head + body + end);
  }

  // ------------------------------------------------------------ divs and theorems

  private div(b: Of<"Div">, env: Env): string {
    const space = verticalSpace(b);
    // Word has no space that fills the page; the text after \vfill follows with a line between, and the
    // twentieth of a point before it is how the reader knows it for what it was.
    if (space) return `<w:p><w:pPr><w:spacing w:before="${space === "fill" ? 1 : 0}" w:after="0" w:line="${Math.round((space === "fill" ? 24 : space) * 20)}" w:lineRule="exact"/>${env.left ? `<w:ind w:left="${env.left}"/>` : ""}</w:pPr></w:p>`;
    const classes = b.attr.classes ?? [];
    if (b.attr.id) this.waiting += this.place(b.attr.id, undefined);
    const kind = classes.find((c) => KINDS.has(c));
    if (kind) return this.callout(b, kind, env);
    if (classes.includes("algorithmic")) return this.control("div:algorithmic", this.pseudocode(b, env));
    const cards = cardColumns(b, `#${this.styles.ink.primary.hex}`);
    if (cards) return this.control(`div:${classes.join(" ")}`, cards.map((row) => this.block(row, env)).join(""));
    const inner: Env = { ...env, inner: true };
    if (classes.includes("center")) inner.align = "center";
    else if (classes.includes("flushright")) inner.align = "right";
    else if (classes.includes("flushleft")) inner.align = "left";
    if (classes.includes("letter-from") || classes.includes("letter-closing")) {
      inner.left += Math.round(env.width / 2);
      inner.width = Math.round(env.width / 2);
    }
    if (classes.includes("hrule") && !b.blocks.length) return this.block({ t: "HorizontalRule" }, env);
    const cols = columnsOf(b);
    if (cols && env.width / cols.length > 700) return this.columns(b, cols, env);
    const out = this.blocks(b.blocks, inner);
    return classes.length ? this.control(`div:${classes.join(" ")}`, out) : out;
  }

  /** Columns side by side: a table without lines, whose cells may go on over a page. */
  private columns(b: Of<"Div">, cols: Of<"Div">[], env: Env): string {
    const before = this.beforeTable();
    const w = columnShares(cols).map((s) => Math.round(s * env.width));
    const cells = cols.map((c, k) => {
      this.afterHeading = false;
      const inner: Env = { left: 0, right: 0, width: Math.max(300, w[k]! - (k < cols.length - 1 ? 360 : 80)), list: 0, note: env.note, inner: true };
      let xml = this.div(c, inner);
      if (!xml.endsWith("</w:p>")) xml += this.spacer();
      return xml;
    });
    const row = cells.map((xml, k) => `<w:tc><w:tcPr><w:tcW w:w="${w[k]}" w:type="dxa"/>${k < cols.length - 1 ? '<w:tcMar><w:right w:w="320" w:type="dxa"/></w:tcMar>' : ""}</w:tcPr>${xml}</w:tc>`).join("");
    const table =
      `<w:tbl><w:tblPr><w:tblStyle w:val="LayoutGrid"/><w:tblW w:w="${w.reduce((a, x) => a + x, 0)}" w:type="dxa"/>${env.left ? `<w:tblInd w:w="${env.left}" w:type="dxa"/>` : ""}<w:tblLayout w:type="fixed"/><w:tblLook w:val="0600" w:firstRow="0" w:lastRow="0" w:firstColumn="0" w:lastColumn="0" w:noHBand="1" w:noVBand="1"/></w:tblPr>${this.grid(w)}<w:tr>${row}</w:tr></w:tbl>`;
    this.afterHeading = false;
    return this.control(`div:${b.attr.classes!.join(" ")}`, before + table + this.spacer());
  }

  private callout(b: Of<"Div">, kind: string, env: Env): string {
    const title = b.attr.attrs?.title ?? capital(kind);
    const color = (h: string | undefined) => (h && /^#[0-9a-f]{6}$/i.test(h) ? h : undefined);
    const bg = color(b.attr.attrs?.background);
    const frame = color(b.attr.attrs?.frame);
    const before = this.beforeTable();
    const inner: Env = { left: 0, right: 0, width: Math.max(720, env.width - 340), list: 0, note: env.note, inner: true };
    this.afterHeading = false;
    let content = title ? this.para(this.run(title, this.fmt(inner, { bold: true, baseBold: true })), { style: "CalloutTitle" }, inner) : "";
    content += this.blocks(b.blocks, inner);
    if (!content.endsWith("</w:p>")) content += this.spacer();
    const direct = (frame ? `<w:tcBorders>${side("left", { hex: hex6(frame) }, 3)}</w:tcBorders>` : "") + (bg ? shdEl({ hex: hex6(bg) }) : "");
    return (
      `${before}<w:tbl><w:tblPr><w:tblStyle w:val="${this.styles.callout(kind)}"/><w:tblW w:w="${env.width}" w:type="dxa"/>${env.left ? `<w:tblInd w:w="${env.left}" w:type="dxa"/>` : ""}<w:tblLayout w:type="fixed"/><w:tblLook w:val="0600" w:firstRow="0" w:lastRow="0" w:firstColumn="0" w:lastColumn="0" w:noHBand="1" w:noVBand="1"/></w:tblPr>${this.grid([env.width])}` +
      `<w:tr><w:tc><w:tcPr><w:tcW w:w="${env.width}" w:type="dxa"/>${direct}</w:tcPr>${content}</w:tc></w:tr></w:tbl>${this.spacer()}`
    );
  }

  private pseudocode(b: Of<"Div">, env: Env): string {
    const every = Math.max(0, Math.round(Number(b.attr.attrs?.numbered ?? 0)) || 0);
    const lines = b.blocks.filter((x): x is Of<"Div"> => x.t === "Div");
    const count = lines.filter((l) => !l.attr.classes?.includes("alg-nonum")).length;
    const gutter = every ? tw(textWidth(`${count}:`, this.size) + this.size * 0.7) : 0;
    let n = 0;
    return b.blocks
      .map((line) => {
        if (line.t !== "Div") return this.block(line, env);
        const level = Math.max(0, Math.min(20, Number(line.attr.attrs?.level ?? 0) || 0));
        const numbered = every && !line.attr.classes?.includes("alg-nonum");
        if (numbered) n++;
        const left = env.left + gutter + tw(level * 1.5 * this.size);
        const content = line.blocks.flatMap((x) => (isText(x) ? x.content : []));
        const before = every ? `${numbered && n % every === 0 ? this.run(`${n}:`, this.fmt(env, { size: 0.85 })) : ""}<w:r><w:tab/></w:r>` : "";
        return this.text(content, env, { style: "Algorithm", before, left, props: every ? { hanging: left - env.left, tabs: [{ at: left, kind: "left" }] } : {} });
      })
      .join("");
  }

  private theorem(b: Of<"Theorem">, env: Env): string {
    const name = b.name ?? capital(b.kind);
    const italic = ITALIC_THEOREMS.has(b.kind);
    const style = this.styles.theorem(b.kind);
    const inner: Env = { ...env, style, italic, inner: true };
    const f = this.fmt(inner, { baseItalic: italic });
    // The head's style is upright itself; its note is upright by hand.
    const h: Fmt = { ...f, style: "TheoremHead", italic: false, baseItalic: false };
    const within = b.withinSection || numbersWithin(this.ctx.doc, `thm:${b.counter ?? b.kind}`);
    const num = b.number ? this.run(" ", h) + this.numbered(`thm:${b.counter ?? b.kind}`, b.number, within, b.id, b.label, h) : "";
    if (!b.number && b.id) this.waiting += this.place(b.id, b.label);
    const note: Fmt = { ...f, italic: false };
    const head = this.run(name, h) + num + (b.title?.length ? this.run(" (", note) + this.inlines(b.title, note) + this.run(")", note) : "") + this.run(".", h) + this.run(" ", f);
    const qed = b.kind === "proof" && !hasQedHere(b.blocks);
    const blocks = [...this.html_(b.blocks)];
    let out = "";
    const first = blocks[0];
    if (isText(first)) {
      blocks.shift();
      out += this.text(first.content, inner, { before: head, qed: qed && !blocks.length });
    } else out += this.text([], inner, { before: head, qed: qed && !blocks.length, props: { keepNext: blocks.length > 0 } });
    blocks.forEach((x, k) => {
      const end = qed && k === blocks.length - 1;
      if (isText(x)) out += this.text(x.content, inner, { qed: end });
      else {
        out += this.block(x, inner);
        if (end) out += this.text([], inner, { qed: true });
      }
    });
    return this.control(`theorem:${b.kind}`.slice(0, 64), out);
  }

  // ------------------------------------------------------------ equations

  private math_(b: Of<"MathBlock">, env: Env): string {
    const { macros, diagnostics } = this.ctx;
    const { tex, tags } = displaySource(b, liftMacros(b.tex, macros, diagnostics, b.pos));
    const d = ommlDisplay(tex, { display: true, macros, diagnostics, pos: b.pos, tags, run: this.mathRun });
    const within = numbersWithin(this.ctx.doc, "equation");
    const f = this.fmt({ ...env, italic: undefined });
    /** The number of the block (row -1) or of a row, in parentheses; a \tag is text. */
    const tag = (shown: string, row: number): string => {
      const number = row < 0 ? b.number : (b.lineNumbers?.[row] ?? undefined);
      const label = row < 0 ? b.label : (b.lineLabels?.[row] ?? undefined);
      const id = label !== undefined ? (this.ctx.numbering.labels.get(label)?.id ?? b.id) : row <= 0 ? b.id : undefined;
      if (!number || shown !== `(${number})`) return (id && (row < 0 || label !== undefined) ? this.place(id, label, number) : "") + this.run(shown, f);
      return this.run("(", f) + this.numbered("equation", number, within, id, label, f) + this.run(")", f);
    };
    const jc = (at: string) => `<m:oMathParaPr><m:jc m:val="${at}"/></m:oMathParaPr>`;
    const formula = (math: string, at: string) => `<m:oMathPara>${jc(at)}<m:oMath>${math}</m:oMath></m:oMathPara>`;
    const plain: Env = { ...env, align: undefined };
    if (!d) {
      const source = `<w:r>${rPr({ style: "InlineCode" })}${runText(b.tex.trim().replace(/\s+/g, " "))}</w:r>`;
      const number = b.number ? this.run(" ", f) + tag(`(${b.number})`, -1) : "";
      if (!b.number && b.id) this.waiting += this.place(b.id, b.label);
      return this.para(source + number, { style: "Equation", align: "center" }, plain, { left: env.left, right: env.right });
    }
    if (!d.tag && !d.lines) {
      if (b.id) this.waiting += this.place(b.id, b.label);
      return this.para(formula(d.math, "center"), { style: "Equation" }, plain, { left: env.left, right: env.right });
    }
    if (env.note) {
      // A footnote takes the number after the formula, in the line.
      const rows = d.lines ?? [{ cells: [d.math], tag: d.tag }];
      return rows.map((l, k) => this.para(`<m:oMath>${l.cells.join("")}</m:oMath>${l.tag ? this.run("  ", f) + tag(l.tag, d.lines ? k : -1) : ""}`, { style: "Equation", align: "center" }, plain)).join("");
    }
    const tight: ParaProps = { style: "Equation", before: tw(this.size * 0.15), after: tw(this.size * 0.15) };
    const cell = (xml: string, align?: "left" | "center" | "right"): string => this.para(xml, { ...tight, align }, { ...env, align: undefined });
    let out = this.beforeTable();
    const all = d.lines ? d.lines.map((l) => l.tag ?? "") : [d.tag!];
    const numW = tw(Math.max(...all.map((t) => textWidth(t, this.size))) + 10);
    if (!d.lines) {
      const mid = Math.max(720, env.width - 2 * numW);
      const math = cell(formula(d.math, "center"));
      out += this.layout([numW, mid, numW], [[{ xml: cell(""), v: "center" }, { xml: math, v: "center" }, { xml: cell(tag(d.tag!, -1), "right"), v: "center" }]], env);
      return out + this.spacer();
    }
    // Rows with numbers of their own: one table row each, with a column for every aligned part.
    const ncol = d.aligns!.length;
    let cols = Array.from({ length: ncol }, (_, j) => tw((Math.max(...d.lines!.map((l) => l.widths[j] ?? 0)) * 1.06 + 0.6) * this.size + 4) + (j > 0 && d.aligns![j] === "right" ? tw(this.size * 2) : 0));
    const sum = cols.reduce((a, c) => a + c, 0);
    let pad = (env.width - sum) / 2;
    if (pad < numW) pad = Math.max(20, env.width - sum - numW);
    const room = env.width - pad - Math.max(numW, env.width - pad - sum);
    if (sum > room) cols = cols.map((c) => (c * room) / sum);
    const end = env.width - pad - cols.reduce((a, c) => a + c, 0);
    const rows: { xml: string; v?: "center" }[][] = [];
    const flush = () => {
      if (rows.length) out += this.layout([pad, ...cols, end], rows.splice(0), env) + this.spacer();
    };
    d.lines.forEach((l, k) => {
      if (l.before) {
        flush();
        out += this.para(this.run(l.before, f), {}, plain, { left: env.left, right: env.right });
      }
      rows.push([
        { xml: cell(""), v: "center" },
        ...l.cells.map((m, j) => ({ xml: cell(m ? formula(m, d.aligns![j]!) : ""), v: "center" as const })),
        { xml: cell(l.tag ? tag(l.tag, k) : "", "right"), v: "center" },
      ]);
    });
    flush();
    return out;
  }

  // ------------------------------------------------------------ header and footer

  /** The header and footer paragraphs, each with the relationships of its own part. */
  furniture(o: { logo?: Picture & { alt: string }; header?: string; footer?: string; pageNumbers: "center" | "right" | "none" }): { header?: { xml: string; rels: Rels }; footer?: { xml: string; rels: Rels } } {
    const tab = "<w:r><w:tab/></w:r>";
    const text = (s: string) => `<w:r>${runText(s.replace(/\s+/g, " "))}</w:r>`;
    const line = (style: string, content: string) => `<w:p>${pPr({ style })}${content}</w:p>`;
    const out: ReturnType<DocxWriter["furniture"]> = {};
    const saved = this.rels;
    if (o.logo || o.header) {
      // As on a PDF page: the logo at the right, the text then at the left.
      this.rels = new Rels();
      const xml = line("Header", o.logo ? (o.header ? text(o.header) : "") + tab + tab + this.logo(o.logo, o.logo.alt) : tab + tab + text(o.header!));
      out.header = { xml, rels: this.rels };
    }
    if (o.footer || o.pageNumbers !== "none") {
      this.rels = new Rels();
      const number = field("PAGE", "<w:r><w:t>1</w:t></w:r>");
      const xml = line("Footer", (o.footer ? text(o.footer) : "") + (o.pageNumbers === "center" ? tab + number : o.pageNumbers === "right" ? tab + tab + number : ""));
      out.footer = { xml, rels: this.rels };
    }
    this.rels = saved;
    return out;
  }
}
