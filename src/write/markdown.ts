/**
 * The document tree as texwright Markdown: the way back from Word, LaTeX or
 * JSON to a text people and agents edit. Reading the result gives the same
 * tree (test/markdown-write.test.ts holds that over the repository's own
 * documents), so what nobody touched does not change.
 *
 * People read this text, so it is escaped where the reader would take a
 * character for markup and nowhere else, and no line is wrapped: a break is
 * written where the tree has one. What Markdown has no form for (underline,
 * merged cells, lettered lists) is raw LaTeX, by src/write/latexfrag.ts.
 *
 * It writes no pictures and no files, and it does not check addresses: links
 * are written as they are in the tree, and the readers and writers after it
 * apply their own rules to unsafe schemes.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */
import { type Align, type Attr, type Block, type Document, type Inline, type Meta, type TableCell, plainText, slugify, verticalSpace, walkBlocks, walkInlines } from "../ast.js";
import { findLinks, hasLink } from "../parse/md/linkify.js";
import { entityAt } from "../parse/md/linkparts.js";
import { crossRefLabel, findBackslashClose, findInlineDollarClose, isMathEnv, isWordChar, readCiteKey, splitLocator } from "../parse/md/scan.js";
import { normalizeLink, normalizeLinkText } from "../parse/md/url.js";
import { parseYaml } from "../util/yaml.js";
import { joined, texBibliography, texBlocks, texCite, texInlines, texList, texSpan, texTable } from "./latexfrag.js";

export interface MarkdownOptions {
  /**
   * Straight quotes, and three dots in a row, are typeset as curly quotes and
   * an ellipsis when Markdown is read. "exact" (the default) escapes them, so
   * that they stay as they are; "plain" writes them bare, which reads better.
   */
  quotes?: "exact" | "plain";
  /** Told about each thing the text cannot hold, in a few words. */
  lost?(what: string): void;
}

/** The document as Markdown, front matter first, ending in a newline. */
export function writeMarkdown(doc: Document, options: MarkdownOptions = {}): string {
  return new MarkdownWriter(options).document(doc);
}

type Of<T extends Block["t"]> = Extract<Block, { t: T }>;
type InlineOf<T extends Inline["t"]> = Extract<Inline, { t: T }>;

/** Where a run of text is being written. */
interface Where {
  /** Headings, captions, cells and front matter are one line: breaks become spaces or `<br>`. */
  line?: boolean;
  /** A `{...}` at the end would be read as attributes (headings and captions). */
  trailing?: boolean;
  /** Inside the brackets of a link, a picture or an inline note. */
  label?: boolean;
  /** Inside a link, where bare addresses are not looked for. */
  link?: boolean;
  /** Notes are written in place, as ^[...]: there is nowhere for a definition (front matter). */
  notesInline?: boolean;
  /** Dollar signs in the whole paragraph: a lone one is never math. */
  dollars?: number;
  /** What is around the run in the text: the delimiter it is wrapped in. */
  before?: string;
  after?: string;
}

const THEOREMS: Record<string, string> = {
  theorem: "Theorem",
  lemma: "Lemma",
  proposition: "Proposition",
  corollary: "Corollary",
  definition: "Definition",
  example: "Example",
  remark: "Remark",
  conjecture: "Conjecture",
  proof: "Proof",
};

const SPECIAL_LINES = new Set(["[[toc]]", "[TOC]", "[[bibliography]]"]);
const PUNCT = /[\p{P}\p{S}]/u;
const isBlank = (c: string): boolean => c === "" || /\s/.test(c);
const isPunct = (c: string): boolean => PUNCT.test(c);
const lastChar = (s: string): string => (s === "" ? "" : (/[\uD800-\uDBFF][\uDC00-\uDFFF]$/.exec(s)?.[0] ?? s[s.length - 1]!));
const firstChar = (s: string): string => (s === "" ? "" : String.fromCodePoint(s.codePointAt(0)!));

/** Characters nobody can see, or tell from a space: written by name. */
const INVISIBLE: Record<string, string> = {
  "\u00a0": "&nbsp;",
  "\u00ad": "&shy;",
  "\u2002": "&ensp;",
  "\u2003": "&emsp;",
  "\u2009": "&thinsp;",
  "\u200b": "&#8203;",
  "\u200c": "&zwnj;",
  "\u200d": "&zwj;",
  "\u200e": "&lrm;",
  "\u200f": "&rlm;",
  "\u2028": " ",
  "\u2029": " ",
  "\u202f": "&#8239;",
  "\ufeff": "",
};

class MarkdownWriter {
  /** Notes met and not yet written, with the number each was given. */
  private pending: { n: number; blocks: Block[] }[] = [];
  private noteCount = 0;
  /** Headings whose id the reader would not make from their text. */
  private explicitIds = new Set<Block>();

  constructor(private readonly o: MarkdownOptions) {}

  document(doc: Document): string {
    this.explicitIds = headingsWithOwnIds(doc.blocks);
    const front = this.frontMatter(doc.meta);
    const parts: string[] = [];
    // Definitions of notes follow the top-level block they are used in, where an editor will look for them.
    let prev: Block | undefined;
    let mark = "";
    for (const b of doc.blocks) {
      const r = this.next(b, prev, mark, !parts.length && !front, false);
      if (r.text === "") continue;
      parts.push(...r.before, r.text, ...this.flushNotes());
      mark = r.mark;
      prev = b;
    }
    const body = parts.join("\n\n");
    return `${front}${front && body ? "\n" : ""}${body}${body ? "\n" : ""}`;
  }

  private lost(what: string): void {
    this.o.lost?.(what);
  }

  private flushNotes(): string[] {
    const out: string[] = [];
    // A note may hold notes of its own, which join the queue while it is written.
    while (this.pending.length) {
      const { n, blocks } = this.pending.shift()!;
      const body = this.blocks(blocks, false);
      const head = `[^${n}]:`;
      if (!body) out.push(head);
      else {
        const inPlace = blocks[0]!.t === "Para" || blocks[0]!.t === "Plain";
        const text = indent(body, "    ");
        out.push(inPlace ? `${head} ${text.slice(4)}` : `${head}\n${text}`);
      }
    }
    return out;
  }

  // ---------------------------------------------------------------- blocks

  /** A list of blocks. In a `tight` list item they follow one another without blank lines. */
  private blocks(blocks: Block[], tight: boolean, first = false): string {
    let out = "";
    let prev: Block | undefined;
    let mark = "";
    for (const b of blocks) {
      const r = this.next(b, prev, mark, first && !out, true);
      if (r.text === "") continue;
      if (out) out += tight && followsTightly(prev!, b) && !r.before.length ? "\n" : "\n\n";
      out += [...r.before, r.text].join("\n\n");
      mark = r.mark;
      prev = b;
    }
    return out;
  }

  /** The next block's text, what must stand between it and the one before, and the list marker it used. */
  private next(b: Block, prev: Block | undefined, mark: string, first: boolean, nested: boolean): { text: string; before: string[]; mark: string } {
    if (b.t === "List") {
      // Two lists in a row are one list to the reader unless the marker changes.
      const again = prev?.t === "List" && prev.ordered === b.ordered;
      const own = b.ordered ? (b.delim === ")" ? ")" : ".") : "-";
      const other = b.ordered ? (own === "." ? ")" : ".") : "*";
      const use = again && mark === own ? other : own;
      return { text: this.list(b, use), before: [], mark: use };
    }
    // sx: a link definition nobody uses is Markdown's comment; it keeps two definition lists apart and leaves no node.
    const before = b.t === "DefList" && prev?.t === "DefList" ? ["[//]: # (another list)"] : [];
    return { text: this.block(b, first, nested), before, mark: "" };
  }

  private block(b: Block, first: boolean, nested: boolean): string {
    switch (b.t) {
      case "Para":
        return this.para(b.content, false);
      case "Plain":
        return this.para(b.content, true);
      case "Heading":
        return this.heading(b);
      case "CodeBlock":
        return this.codeBlock(b);
      case "MathBlock":
        return mathBlock(b);
      case "BlockQuote":
        return this.blocks(b.blocks, false)
          .split("\n")
          .map((l) => (l ? `> ${l}` : ">"))
          .join("\n");
      case "List":
        return this.list(b, b.ordered ? "." : "-");
      case "DefList":
        return this.defList(b);
      case "Table":
        return this.table(b);
      case "Figure":
        return this.figure(b);
      case "Div":
        return verticalSpace(b) ? spaceCommand(b) : this.div(b.attr, b.blocks);
      case "Theorem":
        return this.theorem(b);
      case "RawBlock":
        return b.text.replace(/\n\s*\n(?=\s*\S)/g, b.format === "html" && !/^<(?:script|pre|style|textarea|!--|\?|!)/i.test(b.text) ? "\n" : "$&").replace(/^\n+|\n+$/g, "");
      case "HorizontalRule":
        // --- opens front matter on a first line, and after "- " makes one long rule of the item.
        return first || nested ? "***" : "---";
      case "PageBreak":
        return "\\newpage";
      case "TOC":
        return "[[toc]]";
      case "Bibliography":
        return b.items ? texBibliography(b.items, this.o) : "[[bibliography]]";
    }
  }

  private para(run: Inline[], plain: boolean): string {
    const content = trimBreaks(joined(run));
    if (!content.length) return "";
    // A paragraph of nothing but commands is handed to the LaTeX reader whole, line breaks and all.
    if (content.some(isTexOnly) && content.every((i) => isTexOnly(i) || i.t === "SoftBreak" || i.t === "LineBreak" || (i.t === "Text" && !i.text.trim()))) {
      if (plain && content.length === 1 && content[0]!.t === "Underline") return `<u>${this.run(content[0]!.content, {})}</u>`;
      return texInlines(content, { ...this.o }).trim();
    }
    // Lines that each start with a bold label are kept apart by the reader, wanted or not.
    const text = this.run(labelLines(content) ? content.map((i): Inline => (i.t === "SoftBreak" ? { t: "Text", text: " " } : i)) : content, {});
    // A paragraph of one picture is a figure to the reader; a command that prints nothing says it is not.
    const alone = !plain && content.filter((i) => i.t === "Image").length === 1 && content.every((i) => i.t === "Image" || i.t === "SoftBreak" || (i.t === "Text" && !i.text.trim()));
    return lineStarts(text) + (alone ? "\\relax" : "");
  }

  private heading(b: Of<"Heading">): string {
    const classes = (b.attr?.classes ?? []).filter((c) => c !== "unnumbered");
    if (!b.numbered) classes.push("unnumbered");
    const label = b.label !== undefined && b.label.includes(":") && isWord(b.label) ? b.label : undefined;
    const id = label ?? (b.label === undefined && this.explicitIds.has(b) && b.id && isWord(b.id) ? b.id : undefined);
    const attr = attributes({ id, classes, attrs: b.attr?.attrs });
    // A label without a colon would be taken for an id: \label says it is one.
    const tex = b.label !== undefined && label === undefined ? `\\label{${b.label.replace(/[\\{}%\n]/g, "")}}` : "";
    const tail = [tex, attr].filter(Boolean).join(" ");
    let broken = false;
    walkInlines(b.content, (i) => (broken ||= i.t === "SoftBreak" || i.t === "LineBreak"));
    if (broken && b.level <= 2) {
      const text = lineStarts(this.run(trimBreaks(b.content), { trailing: true }));
      return `${text}${tail ? ` ${tail}` : ""}\n${(b.level === 1 ? "=" : "-").repeat(Math.max(3, Math.min(60, lastLine(text).length)))}`;
    }
    const text = this.run(b.content, { trailing: true, line: true }).trim().replace(/(^|[ \t])(#+)$/, (_, s: string, h: string) => `${s}\\${h}`);
    return ["#".repeat(b.level), text, tail].filter(Boolean).join(" ");
  }

  private codeBlock(b: Of<"CodeBlock">): string {
    const lang = (b.lang ?? "").replace(/[\s{}`]/g, "");
    const attr = attributes({ id: b.attr?.id && isWord(b.attr.id) ? b.attr.id : undefined, classes: b.attr?.classes, attrs: b.attr?.attrs });
    // The info string's backslashes and entities are read as in text.
    const info = [lang, attr].filter(Boolean).join(" ").replace(/\\(?=[!-/:-@[-`{-~])/g, "\\\\").replace(/&(?=#?\w+;)/g, "\\&");
    const mark = info.includes("`") ? "~" : "`";
    let longest = 2;
    for (const m of b.text.matchAll(mark === "`" ? /`{3,}/g : /~{3,}/g)) longest = Math.max(longest, m[0].length);
    const fence = mark.repeat(longest + 1);
    return `${fence}${info}\n${b.text}${b.text === "" ? "" : "\n"}${fence}`;
  }

  private list(b: Of<"List">, marker: string): string {
    const ordered = b.ordered;
    if (ordered && ((b.style && b.style !== "decimal") || b.delim === "()")) return texList(b, this.o);
    const start = b.start ?? 1;
    // Tightness is what its paragraphs say: the reader makes Plain of every one, or Para.
    const tight = !b.items.some((it) => it.some((x) => x.t === "Para")) && b.items.every((it) => it.every((x, k) => k === 0 || followsTightly(it[k - 1]!, x)));
    const items = b.items.map((blocks, k) => {
      const head = ordered ? `${start + k}${marker}` : marker;
      const task = b.task?.[k];
      let body = this.blocks(blocks, tight, true);
      if (task !== null && task !== undefined) body = `[${task ? "x" : " "}]${body ? (isText(blocks[0]) ? " " : "\n") : ""}${body}`;
      else if (/^\\?\[[ xX]\](?:[ \t]|$)/.test(body)) body = `\\relax{}${body}`;
      return body ? `${head} ${indent(body, " ".repeat(head.length + 1)).slice(head.length + 1)}` : head;
    });
    return items.join(tight ? "\n" : "\n\n");
  }

  private defList(b: Of<"DefList">): string {
    return b.items
      .map((it) => {
        const term = lineStarts(this.run(it.term, { line: true }).trim()) || "&#8203;";
        const loose = it.defs.some((d) => d.length === 1 && d[0]!.t === "Para");
        const defs = it.defs.map((d) => {
          const body = indent(this.blocks(d, false), "  ");
          return body ? `: ${body.slice(2)}` : ":";
        });
        return `${term}\n${loose ? "\n" : ""}${defs.join(loose || it.defs.some((d) => d.length > 1) ? "\n\n" : "\n")}`;
      })
      .join("\n\n");
  }

  private div(attr: Attr, blocks: Block[]): string {
    if (attr.classes?.[0] === "algorithmic") return texBlocks([{ t: "Div", attr, blocks }], this.o);
    const body = this.blocks(blocks, false);
    const only = attr.classes?.length === 1 && !attr.id && !Object.keys(attr.attrs ?? {}).length ? attr.classes[0]! : "";
    const head = /^[^\s:{}]+$/.test(only) ? only : attributes(attr) || "div";
    return `::: ${head}\n${body}${body ? "\n" : ""}:::`;
  }

  private theorem(b: Of<"Theorem">): string {
    const own = b.kind in THEOREMS ? b.kind : Object.keys(THEOREMS).find((k) => THEOREMS[k] === b.name);
    const title = b.title?.length ? this.run(b.title, { line: true, notesInline: true }).trim() : undefined;
    if (!own || (title?.includes('"') && title.includes("'"))) {
      if (!own && b.name && b.name.toLowerCase() !== b.kind) this.lost(`the name of the "${b.name}" theorem style`);
      return texBlocks([own ? { ...b, kind: own } : b], this.o);
    }
    const classes = [own];
    if (!b.numbered && own !== "proof") classes.push("unnumbered");
    return this.div({ id: b.label && isWord(b.label) ? b.label : undefined, classes, ...(title !== undefined ? { attrs: { title } } : {}) }, b.blocks);
  }

  // ---------------------------------------------------------------- figures and tables

  private figure(b: Of<"Figure">): string {
    const holder = b.content.length === 1 && isText(b.content[0]) ? trimBreaks((b.content[0] as Of<"Plain">).content) : [];
    const img = holder.length === 1 && holder[0]!.t === "Image" ? holder[0] : undefined;
    if (!img || img.attr?.id || b.attr?.classes?.length || Object.keys(b.attr?.attrs ?? {}).length) return texBlocks([b], this.o);
    const caption = b.caption?.length ? lineStarts(this.run(trimBreaks(b.caption), { label: true }), true) : "";
    const classes = [...(img.attr?.classes ?? [])];
    if (caption && !b.numbered && !classes.includes("unnumbered")) classes.push("unnumbered");
    // The caption doubles as the picture's alternative text; one of its own goes into alt="...".
    const alt = plainText(img.alt).replace(/\s+/g, " ").trim();
    const attrs = { ...img.attr?.attrs, ...(alt && alt !== plainText(b.caption).replace(/\s+/g, " ").trim() ? { alt } : {}) };
    const labelled = b.label && !isWord(b.label) ? `\\label{${b.label.replace(/[\\{}%\n]/g, "")}}` : "";
    return this.picture(img, caption, { id: b.label && !labelled ? b.label : undefined, classes, attrs }) + labelled;
  }

  private picture(img: InlineOf<"Image">, alt: string, attr: Attr): string {
    const size: Record<string, string> = {};
    if (img.width) size.width = img.width;
    if (img.height) size.height = img.height;
    const title = img.title !== undefined ? ` ${quoted(img.title)}` : "";
    return `![${alt}](${destination(pathUrl(img.src))}${title})${attributes({ ...attr, attrs: { ...size, ...attr.attrs } })}`;
  }

  private table(b: Of<"Table">): string {
    const cols = b.align.length;
    const simple =
      cols > 0 &&
      b.head.length <= 1 &&
      b.body.length > 0 &&
      !b.foot?.length &&
      !b.widths?.some((w) => w) &&
      !b.rules?.length &&
      !b.plainHead &&
      [...b.head, ...b.body].every((row) => row.length <= cols && row.every((c, k) => !((c.colspan ?? 1) > 1) && !((c.rowspan ?? 1) > 1) && (c.align === undefined || c.align === b.align[k])));
    if (!simple) {
      if (b.attr) this.lost("a table's own attributes");
      return texTable(b, this.o);
    }
    const cell = (c: TableCell | undefined): string => this.run(c?.content ?? [], { line: true }).trim().replace(/\|/g, "\\|");
    const rows = [...(b.head.length ? b.head : [[]]), ...b.body].map((row) => Array.from({ length: cols }, (_, k) => cell(row[k])));
    // Columns line up while the table still fits a screen; a wide one is easier to read ragged.
    const widths = Array.from({ length: cols }, (_, k) => Math.max(3, ...rows.map((r) => r[k]!.length)));
    const pad = widths.reduce((s, w) => s + w + 3, 1) <= 110;
    const line = (r: string[]): string => `| ${r.map((c, k) => (!pad ? c : b.align[k] === "right" ? c.padStart(widths[k]!) : c.padEnd(widths[k]!))).join(" | ")} |`;
    const rule = `|${b.align.map((a, k) => delimiter(a, pad ? widths[k]! + 2 : 5)).join("|")}|`;
    const out = [line(rows[0]!), rule, ...rows.slice(1).map(line)].join("\n");
    const attr = attributes({ id: b.label && isWord(b.label) ? b.label : undefined, classes: b.attr?.classes, attrs: b.attr?.attrs });
    if (!b.caption?.length && !attr) return out;
    const caption = lineStarts(this.run(trimBreaks(b.caption ?? []), { trailing: true }), true);
    return `${out}\n\n${["Table:", caption, attr].filter(Boolean).join(" ")}`;
  }

  // ---------------------------------------------------------------- inline runs

  private run(nodes: Inline[], w: Where): string {
    const run = joined(nodes);
    const at: Where = w.dollars === undefined ? { ...w, dollars: countDollars(run) } : w;
    let out = "";
    for (let k = 0; k < run.length; k++) {
      const i = run[k]!;
      const prev = out ? lastChar(out) : (at.before ?? "");
      const next = run[k + 1] ? startOf(run[k + 1]!) : (at.after ?? "");
      switch (i.t) {
        case "Text":
          out += this.text(i.text, prev, next, run[k - 1], k + 1 < run.length, at);
          break;
        case "SoftBreak":
          out = out.replace(/[ \t]+$/, "") + (at.line ? " " : "\n");
          break;
        case "LineBreak":
          out = at.line ? `${out}<br>` : `${out.replace(/[ \t]+$/, "")}${/(?:^|\s)(?:[a-z]+:\/|www\.)\S*[ \t]+$/i.test(out) ? " " : ""}\\\n`;
          break;
        default:
          out += this.inline(i, prev, next, at);
      }
    }
    return out;
  }

  private inline(i: Exclude<Inline, { t: "Text" | "SoftBreak" | "LineBreak" }>, prev: string, next: string, w: Where): string {
    switch (i.t) {
      case "Emph":
      case "Strong":
      case "Strike":
        return this.emphasis(i, prev, next, w);
      case "Underline":
      case "SmallCaps":
        return this.tex([i]);
      case "Superscript":
      case "Subscript": {
        const m = i.t === "Superscript" ? "^" : "~";
        const s = this.run(i.content, { ...w, line: true, before: m, after: m });
        return s && !/[\s^~]/.test(s) && s[0] !== "[" && prev !== m && next !== m ? m + s + m : this.tex([i]);
      }
      case "Code":
        return codeSpan(i.text);
      case "Math":
        return inlineMath(i.tex, next, !!w.line);
      case "Link":
        return this.link(i, prev, next, w);
      case "Image":
        return this.picture(i, this.run(i.alt, { ...w, label: true, before: "", after: "" }), i.attr ?? {});
      case "Ref":
        return reference(i, prev, next);
      case "Cite":
        return this.cite(i, prev, next);
      case "Note":
        return this.note(i, w);
      case "Span":
        return this.span(i, w);
      case "RawInline":
        // A command with no argument would take the letter after it for its own name.
        return i.format === "latex" && /\\[A-Za-z]+$/.test(i.text) && /[A-Za-z*[{]/.test(next) ? `${i.text}{}` : i.text;
    }
  }

  private tex(run: Inline[]): string {
    return texInlines(run, { ...this.o, flat: true });
  }

  private emphasis(i: InlineOf<"Emph" | "Strong" | "Strike">, prev: string, next: string, w: Where): string {
    // Blank space at the edges keeps the marks from opening or closing: it belongs outside them.
    const { lead, content, tail } = hoistSpace(i.content);
    if (!content.length) return lead + tail;
    if (lead || tail) return lead + this.emphasis({ t: i.t, content }, lead || prev, tail || next, w) + tail;
    for (const mark of i.t === "Emph" ? ["*", "_"] : i.t === "Strong" ? ["**", "__"] : ["~~"]) {
      const c = mark[0]!;
      const s = this.run(content, { ...w, before: c, after: c });
      if (canWrap(mark, s, prev, next)) return mark + s + mark;
    }
    return this.tex([{ t: i.t, content }]);
  }

  private link(i: InlineOf<"Link">, prev: string, next: string, w: Where): string {
    const text = i.content.length === 1 && i.content[0]!.t === "Text" ? i.content[0].text : undefined;
    if (text !== undefined && i.title === undefined && !w.label && !/[\s<>]/.test(text)) {
      if (/^[A-Za-z][A-Za-z0-9+.-]{1,31}:/.test(i.url) && !i.url.startsWith("mailto:")) {
        // Shown as its own address: bare where the reader finds it again, else between angle brackets.
        const shown = normalizeLink(text) === i.url && normalizeLinkText(text) === text ? text : normalizeLinkText(i.url) === text ? i.url : undefined;
        if (shown !== undefined) {
          const found = isBlank(prev) && (next === "" || next === "\n" || next === " ") ? findLinks(shown) : [];
          return found.length === 1 && found[0]!.index === 0 && found[0]!.lastIndex === shown.length && !/["'*_~`\\$&]/.test(shown) ? shown : `<${shown}>`;
        }
      } else if (i.url === `mailto:${text}` && /^[\w.+-]+@[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+$/.test(text)) return `<${text}>`;
    }
    const s = this.run(i.content, { ...w, label: true, link: true, before: "[", after: "]" });
    // A link cannot hold another construct in brackets (a note, a citation, a link).
    if (hasBrackets(i.content)) return this.tex([i]);
    return `[${s}](${destination(i.url)}${i.title !== undefined ? ` ${quoted(i.title)}` : ""})`;
  }

  private cite(c: InlineOf<"Cite">, prev: string, next: string): string {
    const key = (k: string, after: string): string => (readCiteKey(k, 0)?.end === k.length && !/^[\w:.#$%&\-+?<>~/]/.test(after) ? k : `{${k}}`);
    const fits = (s: string | undefined): boolean => !s || !/[;[\]@\\{}*_`$<\n]/.test(s);
    const plain = c.items.every((it) => fits(it.prefix) && fits(it.locator) && fits(it.suffix) && !crossRefLabel(it.key) && /^[^{}\n]+$/.test(it.key));
    const rest = (it: (typeof c.items)[number]): string => [it.locator, it.suffix].filter((s): s is string => !!s).join(", ");
    // What follows a key is split into page and remark again; only what comes out the same may be written that way.
    const same = c.items.every((it) => {
      const back = splitLocator(rest(it));
      return back.locator === it.locator && back.suffix === it.suffix;
    });
    if (plain && same && next !== "(" && next !== "[") {
      if (c.mode === "paren") return `[${c.items.map((it) => `${it.prefix ? `${it.prefix} ` : ""}@${key(it.key, "")}${rest(it) ? `, ${rest(it)}` : ""}`).join("; ")}]`;
      if (c.mode === "year" && c.items.length === 1 && !c.items[0]!.prefix) return `[-@${key(c.items[0]!.key, "")}${rest(c.items[0]!) ? `, ${rest(c.items[0]!)}` : ""}]`;
      if (c.mode === "text" && c.items.length === 1 && !c.items[0]!.prefix && !isWordChar(prev)) return `@${key(c.items[0]!.key, rest(c.items[0]!) ? "" : next)}${rest(c.items[0]!) ? ` [${rest(c.items[0]!)}]` : ""}`;
    }
    return texCite(c, this.o);
  }

  private note(i: InlineOf<"Note">, w: Where): string {
    if (w.notesInline) {
      const run = i.blocks.flatMap((b, k): Inline[] => [...(k ? [{ t: "Text", text: " " } as Inline] : []), ...("content" in b && isText(b) ? b.content : [{ t: "Text", text: plainOf(b) } as Inline])]);
      return `^[${this.run(run, { ...w, label: true, before: "", after: "" })}]`;
    }
    const n = ++this.noteCount;
    this.pending.push({ n, blocks: i.blocks });
    return `[^${n}]`;
  }

  private span(given: InlineOf<"Span">, w: Where): string {
    const i = oneStyle(given);
    // Colored text as the reader takes it, [text]{color="#1f3a5f"}, where nothing in it could end the bracket early.
    const look = isStyled(i) ? [...i.attr.classes!.filter((c) => c !== "color").map((c) => `size=${c.slice(5)}`), ...(i.attr.attrs?.color ? [`color="${i.attr.attrs.color}"`] : [])].join(" ") : "";
    if (look && !w.label && !w.link && !hasBrackets(i.content)) {
      const inside = this.run(i.content, w);
      // Styled words within are brackets that close; any other could end this one early.
      let rest = inside;
      for (let was = ""; was !== rest; ) [was, rest] = [rest, rest.replace(/\[[^[\]]*\]\{[^{}[\]]*\}/g, "")];
      if (inside && !/[[\]]/.test(rest)) return `[${inside}]{${look}}`;
    }
    const tex = texSpan(i, { ...this.o, flat: true });
    // The commands know LaTeX's named sizes only, so a span with one in points stays a span.
    if (!i.attr.classes?.some((c) => /^size-[\d.]/.test(c)) && /^\\(?:textcolor|mbox|rule|hfill|numpages|noindent|dotfill|hrulefill|label|[cC]ref)\b/.test(tex)) return tex;
    const { id, classes, attrs } = i.attr;
    const inner = this.run(i.content, w);
    const list = [id ? `id=${quotedAttr(id)}` : "", classes?.length ? `class=${quotedAttr(classes.join(" "))}` : "", ...Object.entries(attrs ?? {}).filter(([k]) => /^[A-Za-z_][\w:.-]*$/.test(k)).map(([k, v]) => `${k}=${quotedAttr(v)}`)].filter(Boolean);
    return list.length ? `<span ${list.join(" ")}>${inner}</span>` : inner;
  }

  // ---------------------------------------------------------------- text

  /** Plain text, with a backslash before each character the reader would take for markup where it stands. */
  private text(raw: string, before: string, after: string, prevNode: Inline | undefined, more: boolean, w: Where): string {
    const s = raw.replace(/[\n\t\r]/g, " ").replace(/[\u0000-\u001f\u007f]/g, "");
    const exact = this.o.quotes !== "plain";
    const marked = new Set<number>();
    if (!w.link && hasLink(s)) {
      for (const m of findLinks(s)) {
        const at = m.text.indexOf("@");
        const colon = m.text.indexOf(":");
        marked.add(m.index + (m.schema === "//" ? 0 : colon >= 0 && (at < 0 || colon < at) ? colon : Math.max(0, at)));
      }
    }
    // Typography: -- and .. and friends are typeset as other characters, unless they are escaped.
    for (const m of s.matchAll(/-{2,3}(?!-)|\.{2,}|\+-|,{2,}|[?!]{4,}|\((?:c|tm|r)\)/gi)) {
      const t = m[0];
      if (t[0] === "-" && m.index > 0 && s[m.index - 1] === "-") continue;
      if (t === "..." && !exact) continue;
      const n = t[0] === "(" || t[0] === "+" ? 1 : t.length - 1;
      for (let k = 0; k < n; k++) marked.add(m.index + k);
    }
    const nested = !!w.label && !balanced(s);
    const afterCommand = prevNode !== undefined && (isTexOnly(prevNode) || prevNode.t === "Emph" || prevNode.t === "Strong" || prevNode.t === "Strike" || prevNode.t === "Superscript" || prevNode.t === "Subscript") && before === "}";
    let out = "";
    for (let k = 0; k < s.length; k++) {
      const c = s[k]!;
      const prev = k ? s[k - 1]! : before;
      const next = k + 1 < s.length ? s[k + 1]! : after;
      const hidden = INVISIBLE[c];
      if (hidden !== undefined) {
        // After a digit \, is LaTeX's thin space (5\,km).
        out += c === "\u202f" && /\d/.test(prev) && /[^\s\d]/.test(next) ? "\\," : hidden;
        continue;
      }
      if (k === 0 && afterCommand && (c === "[" || c === "{")) {
        out += c === "[" ? "&#91;" : "&#123;";
        continue;
      }
      if ((c === "[" || c === "]") && nested) {
        out += c === "[" ? "&#91;" : "&#93;";
        continue;
      }
      if (c === "," && marked.has(k) && /\d/.test(prev)) {
        out += "&#44;";
        continue;
      }
      out += marked.has(k) || this.special(c, s, k, prev, next, prevNode, more, w, exact) ? `\\${c}` : c;
    }
    return out;
  }

  private special(c: string, s: string, k: number, prev: string, next: string, prevNode: Inline | undefined, more: boolean, w: Where, exact: boolean): boolean {
    const end = k + 1 >= s.length;
    switch (c) {
      case "\\":
      case "`":
        return true;
      case "*":
      case "_": {
        // Both ends of the run decide: marks between blanks do nothing, nor does an underscore inside a word.
        let a = k;
        let b = k;
        while (a > 0 && s[a - 1] === c) a--;
        while (b + 1 < s.length && s[b + 1] === c) b++;
        const p = a ? s[a - 1]! : prev;
        const n = b + 1 < s.length ? s[b + 1]! : next;
        if (isBlank(p) && isBlank(n)) return false;
        return !(c === "_" && a > 0 && b + 1 < s.length && isWordChar(p) && isWordChar(n));
      }
      case "~":
      case "^": {
        if (next === c || prev === c) return true;
        if (c === "^" && next === "[") return true;
        const stretch = /^\S*/.exec(s.slice(k + 1))![0];
        return stretch.includes(c) || (more && k + 1 + stretch.length === s.length && !isBlank(next));
      }
      case "[": {
        if (next === "^") return true;
        if (k <= 1 && prevNode?.t === "Cite" && (k === 0 || prev === " ")) return true;
        const close = s.indexOf("]", k);
        if (close < 0) return more;
        const then = s[close + 1] ?? "";
        return s.slice(k, close).includes("@") || then === "(" || then === "[" || (then === "" && more && /[[(]/.test(next));
      }
      case "!":
        return end && next === "[";
      case "<":
        return /[A-Za-z/!?]/.test(next) || (end && more);
      case "&":
        return entityAt(s, k) !== null;
      case "$":
        if (next === "$" || prev === "$") return true;
        if (/[A-Za-z\\]/.test(next)) return true;
        // Amounts of money stay as they are while no pair of them could enclose a formula. Any other lone sign could close one that begins earlier.
        if ((w.dollars ?? 0) > 1 && !/^\.?\d/.test(s.slice(k + 1, k + 3))) return true;
        return (w.dollars ?? 0) > 1 && (s.split("$").length - 1 !== w.dollars || findInlineDollarClose(s, k, s.length) >= 0);
      case "@":
        return !isWordChar(prev) && (isWordChar(next) || next === "{");
      case "{":
        return (k === 0 && prevNode !== undefined && prevNode.t !== "SoftBreak" && prevNode.t !== "LineBreak") || (!!w.trailing && s.includes("}", k));
      case '"':
      case "'":
        return exact;
      default:
        return false;
    }
  }

  // ---------------------------------------------------------------- front matter

  private frontMatter(meta: Meta): string {
    const lines: string[] = [];
    const text = (run: Inline[]): string => this.run(trimBreaks(run), { line: true, notesInline: true }).trim();
    const put = (key: string, value: unknown): void => {
      lines.push(yamlEntry(key, value));
    };
    if (meta.title?.length) put("title", text(meta.title));
    if (meta.pageTitle) put("pagetitle", meta.pageTitle);
    if (meta.subtitle?.length) put("subtitle", text(meta.subtitle));
    if (meta.author?.length) {
      const names = meta.author.map(text);
      const places = (meta.affiliation ?? []).map((a) => (a?.length ? text(a) : ""));
      const shared = names.every((_, k) => places[k] === places[0]);
      if (shared) {
        put("author", names.length === 1 ? names[0] : names);
        if (places[0]) put("affiliation", places[0]);
      } else lines.push(`author:\n${names.map((n, k) => `  - ${yamlEntry("name", n)}${places[k] ? `\n    ${yamlEntry("affiliation", places[k])}` : ""}`).join("\n")}`);
    }
    if (meta.date?.length) put("date", text(meta.date));
    if (meta.abstract?.length) {
      const body = [this.blocks(meta.abstract, false), ...this.flushNotes()].join("\n\n");
      if (body) lines.push(`abstract: |\n${indent(body, "  ")}`);
    }
    if (meta.keywords?.length) put("keywords", meta.keywords);
    if (meta.lang) put("lang", meta.lang);
    if (meta.bibliography?.length) put("bibliography", meta.bibliography.length === 1 ? meta.bibliography[0] : meta.bibliography);
    if (meta.citationStyle) put("citation-style", meta.citationStyle);
    const macros = Object.entries(meta.macros ?? {});
    if (macros.length) lines.push(`macros:\n${macros.map(([k, v]) => `  ${yamlEntry(k.replace(/^\\/, ""), v)}`).join("\n")}`);
    if (meta.toc !== undefined) put("toc", meta.toc);
    if (meta.tocDepth !== undefined) put("toc-depth", meta.tocDepth);
    if (meta.numberSections !== undefined) put("number-sections", meta.numberSections);
    if (meta.numberWithin !== undefined) put("number-within", meta.numberWithin);
    // Figures, tables, equations and code go together there.
    if (meta.numberWithin && meta.numberWithinFor) this.lost(`that only ${meta.numberWithinFor.join(" and ")} numbers start again in each section`);
    for (const [k, v] of Object.entries(meta.extra ?? {})) if (v !== undefined) put(k, v);
    return lines.length ? `---\n${lines.join("\n")}\n---\n` : "";
  }
}

// ------------------------------------------------------------------ inline pieces

/** The first character `i` will put on the page, as far as the text before it needs to know. */
function startOf(i: Inline): string {
  switch (i.t) {
    case "Text":
      return firstChar(i.text);
    case "SoftBreak":
      return "\n";
    case "Emph":
    case "Strong":
      return i.content[0]?.t === "Text" && /^\s/.test(i.content[0].text) ? " " : "*";
    case "Strike":
    case "Subscript":
      return "~";
    case "Superscript":
      return "^";
    case "Code":
      return "`";
    case "Math":
      return "$";
    case "Link":
    case "Note":
      return "[";
    case "Image":
      return "!";
    case "Cite":
      return i.mode === "paren" || i.mode === "year" ? "[" : i.mode === "text" ? "@" : "\\";
    case "Ref":
      return i.style === "auto" ? "@" : "\\";
    case "RawInline":
      return firstChar(i.text);
    default:
      return "\\";
  }
}

/** \vspace or \vfill, as the LaTeX they were. */
function spaceCommand(b: Of<"Div">): string {
  const h = verticalSpace(b);
  return h === "fill" ? "\\vfill" : `\\vspace${b.attr.attrs?.keep ? "*" : ""}{${h}pt}`;
}

/** Text in a color or a size of its own (points or ems), and nothing else asked of it. */
function isStyled(i: Inline): boolean {
  if (i.t !== "Span" || i.attr.id || !i.attr.classes?.length || !i.content.length) return false;
  const colored = i.attr.classes.includes("color");
  if (!i.attr.classes.every((c) => c === "color" || /^size-[\d.]+(pt|em)$/.test(c))) return false;
  const keys = Object.keys(i.attr.attrs ?? {});
  return colored ? keys.length === 1 && /^#[0-9a-f]{6}$/i.test(i.attr.attrs!.color ?? "") : !keys.length;
}

/** A color around a size, or the other way about, as one span with both. */
function oneStyle(i: InlineOf<"Span">): InlineOf<"Span"> {
  const only = i.content[0];
  if (i.content.length !== 1 || only?.t !== "Span" || !isStyled(i) || !isStyled(only)) return i;
  const sets = (s: InlineOf<"Span">) => s.attr.classes!.map((c) => c.slice(0, 5));
  if (sets(i).some((c) => sets(only).includes(c))) return i;
  return { ...i, attr: { classes: [...i.attr.classes!, ...only.attr.classes!], attrs: { ...i.attr.attrs, ...only.attr.attrs } }, content: only.content };
}

/** Nodes that are written as a LaTeX command. */
function isTexOnly(i: Inline): boolean {
  if (isStyled(i) && i.t === "Span" && !hasBrackets(i.content)) return false;
  return i.t === "Underline" || i.t === "SmallCaps" || (i.t === "RawInline" && i.format === "latex") || (i.t === "Span" && (!!i.attr.classes?.some((c) => /^(color|size-.+|rule|hfill|numpages|noindent|dotfill|hrulefill)$/.test(c)) || (!i.content.length && !!i.attr.id)));
}

/** Whether the run holds something that is written in square brackets, which a link's text may not. */
function hasBrackets(run: Inline[]): boolean {
  return run.some((i) => i.t === "Link" || i.t === "Note" || i.t === "Cite" || (i.t === "Ref" && i.style === "auto") || ("content" in i && hasBrackets(i.content)));
}

/** Spec 6.2 for one pair of marks: whether `mark` around `s` opens and closes between `prev` and `next`. */
function canWrap(mark: string, s: string, prev: string, next: string): boolean {
  const c = mark[0]!;
  if (!s) return false;
  const first = firstChar(s);
  const last = lastChar(s);
  if (prev === c || next === c || first === c || last === c || isBlank(first) || isBlank(last)) return false;
  const opens = !isPunct(first) || isBlank(prev) || isPunct(prev);
  const closes = !isPunct(last) || isBlank(next) || isPunct(next);
  if (!opens || !closes) return false;
  return c !== "_" || ((isBlank(prev) || isPunct(prev)) && (isBlank(next) || isPunct(next)));
}

/** Blank space at the edges of a run, taken off it. */
function hoistSpace(run: Inline[]): { lead: string; content: Inline[]; tail: string } {
  let content = run;
  let lead = "";
  let tail = "";
  const first = content[0];
  if (first?.t === "Text") {
    const m = /^[ \t\n]+/.exec(first.text);
    if (m) {
      lead = " ";
      const text = first.text.slice(m[0].length);
      content = [...(text ? [{ t: "Text", text } as Inline] : []), ...content.slice(1)];
    }
  }
  const last = content[content.length - 1];
  if (last?.t === "Text") {
    const m = /[ \t\n]+$/.exec(last.text);
    if (m) {
      tail = " ";
      const text = last.text.slice(0, -m[0].length);
      content = [...content.slice(0, -1), ...(text ? [{ t: "Text", text } as Inline] : [])];
    }
  }
  return { lead, content, tail };
}

/** A code span with a fence of backticks its text does not hold. */
function codeSpan(raw: string): string {
  const text = raw.replace(/\n/g, " ");
  if (!text) return "";
  const runs = new Set((text.match(/`+/g) ?? []).map((r) => r.length));
  let n = 1;
  while (runs.has(n)) n++;
  const pad = text[0] === "`" || text[text.length - 1] === "`" || (text[0] === " " && text[text.length - 1] === " " && text.trim() !== "") ? " " : "";
  return "`".repeat(n) + pad + text + pad + "`".repeat(n);
}

const MONEY = /^\d/;

/** `$tex$`, or `\(tex\)` where a dollar sign would not close (before a digit) or reads as money. */
function inlineMath(tex: string, next: string, oneLine: boolean): string {
  let t = tex.replace(/\n[ \t]*(?=\n)/g, "");
  if (/\n/.test(t)) t = oneLine ? t.replace(/[ \t]*\n[ \t]*/g, " ") : t.replace(/\n[ \t]*(?=[-+*>#:~=|<$[\\]|\d+[.)]|[Tt]able:)/g, " ");
  if (!t.trim()) return "";
  const dollar = `$${t}$`;
  if (findInlineDollarClose(dollar + (/\d/.test(next) ? "0" : ""), 0, dollar.length + 1) === dollar.length - 1 && !(MONEY.test(t) && /[A-Za-z]{2,}\s+[A-Za-z]{2,}/.test(t))) return dollar;
  const paren = `\\(${t}\\)`;
  return findBackslashClose(paren, 2, paren.length, ")") === paren.length - 2 ? paren : dollar;
}

function reference(i: InlineOf<"Ref">, prev: string, next: string): string {
  if (i.style !== "auto") return `\\${i.style === "number" ? "ref" : i.style === "eq" ? "eqref" : "pageref"}{${i.label}}`;
  if (crossRefLabel(i.label) !== i.label || isWordChar(prev) || /[{}\n]/.test(i.label)) return `\\autoref{${i.label}}`;
  // A key goes on over letters, digits and single marks inside a word: braces end it.
  return readCiteKey(i.label, 0)?.end === i.label.length && !/^[\p{L}\p{N}_:.#$%&+?<>~/[(-]/u.test(next.replace(/^[.:?]$/, "")) ? `@${i.label}` : `@{${i.label}}`;
}

/** A link's destination, between angle brackets when it has spaces or stray parentheses. */
function destination(url: string): string {
  let depth = 0;
  let plain = url !== "" && !/[\s<>\u0000-\u001f\u007f]/.test(url);
  for (const c of url) {
    if (c === "(") depth++;
    else if (c === ")" && --depth < 0) break;
    if (depth > 30) break;
  }
  if (depth !== 0) plain = false;
  const safe = url.replace(/[\n\r]/g, "").replace(/\\/g, "\\\\").replace(/&(?=#?\w+;)/g, "\\&");
  return plain ? safe : `<${safe.replace(/[<>]/g, "\\$&")}>`;
}

/** A picture's path, percent signs written so that the reader's decoding gives the path back. */
function pathUrl(src: string): string {
  try {
    if (decodeURI(normalizeLink(src)) === src) return src;
  } catch {
    // A path with a stray percent sign: written with each one encoded.
  }
  return src.replace(/%/g, "%25");
}

/** A link or picture title in quotes. */
function quoted(title: string): string {
  const t = title.replace(/\s*\n\s*/g, " ").replace(/\\(?=[!-/:-@[-`{-~])/g, "\\\\").replace(/&(?=#?\w+;)/g, "\\&");
  return `"${t.replace(/"/g, '\\"')}"`;
}

const quotedAttr = (v: string): string => `"${v.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;")}"`;

/** Dollar signs anywhere in a run, formulas included. */
function countDollars(run: Inline[]): number {
  let n = 0;
  for (const i of run) {
    if (i.t === "Text") n += i.text.split("$").length - 1;
    else if (i.t === "Math") n += 2;
    else if (i.t === "Image") n += countDollars(i.alt);
    else if ("content" in i) n += countDollars(i.content);
    else if (i.t === "RawInline") n += i.text.split("$").length - 1;
  }
  return n;
}

function balanced(s: string): boolean {
  let depth = 0;
  for (const c of s) {
    if (c === "[") depth++;
    else if (c === "]" && --depth < 0) return false;
  }
  return depth === 0;
}

// ------------------------------------------------------------------ lines

/**
 * Lines whose first characters would start a block, given a backslash.
 * Marks inside formulas and commands never stand at a line's start here
 * (inlineMath sees to it), so what matches came from text.
 */
function lineStarts(text: string, after = false): string {
  return text
    .split("\n")
    .map((line, k) => {
      const first = k === 0 && !after;
      const l = line.replace(/^[ \t]+/, "");
      if (/^(?:#{1,6}(?=[ \t]|$)|>|[-+*](?=[ \t]|$)|[:~](?=[ \t]|$)|:::)/.test(l)) return `\\${l}`;
      const n = /^(\d{1,9})([.)])(?=[ \t]|$)/.exec(l);
      if (n && (first || Number(n[1]) === 1)) return `${n[1]}${n[2] === "." ? "\\." : "&#41;"}${l.slice(n[0].length)}`;
      if (/^[Tt]able:/.test(l)) return `${l.slice(0, 5)}\\${l.slice(5)}`;
      if (/^(?:_[ \t]*){3,}$/.test(l) || SPECIAL_LINES.has(l.trimEnd())) return `\\${l}`;
      if (!first && (/^=+[ \t]*$/.test(l) || /^[|:-][|:\- \t]*$/.test(l))) return `\\${l}`;
      // [word]: at the start of a paragraph defines a link.
      const def = /^\[[^\]\\]*\](?=:)/.exec(l);
      if (def && first) return `${def[0]}\\${l.slice(def[0].length)}`;
      return l;
    })
    .join("\n");
}

const lastLine = (s: string): string => s.slice(s.lastIndexOf("\n") + 1);

/** Every line but the blank ones, pushed in. */
function indent(text: string, by: string): string {
  return text
    .split("\n")
    .map((l) => (l ? by + l : l))
    .join("\n");
}

/** A run without breaks and blank text at its ends, which the reader drops. */
function trimBreaks(run: Inline[]): Inline[] {
  let a = 0;
  let b = run.length;
  const empty = (i: Inline): boolean => i.t === "SoftBreak" || i.t === "LineBreak" || (i.t === "Text" && !i.text.trim());
  while (a < b && empty(run[a]!)) a++;
  while (b > a && empty(run[b - 1]!)) b--;
  const out = run.slice(a, b);
  const first = out[0];
  if (first?.t === "Text") out[0] = { t: "Text", text: first.text.trimStart() };
  const last = out[out.length - 1];
  if (last?.t === "Text") out[out.length - 1] = { t: "Text", text: last.text.trimEnd() };
  return out;
}

/** Whether every line starts with a bold label ("**Date:** Tuesday"): the reader keeps such lines apart. */
function labelLines(run: Inline[]): boolean {
  let start = true;
  let soft = false;
  for (let k = 0; k < run.length; k++) {
    const n = run[k]!;
    if (n.t === "SoftBreak") {
      soft = start = true;
      continue;
    }
    if (!start || (n.t === "Text" && !n.text.trim())) continue;
    if (n.t !== "Strong") return false;
    const next = run[k + 1];
    if (!plainText(n.content).trimEnd().endsWith(":") && !(next?.t === "Text" && next.text.startsWith(":"))) return false;
    start = false;
  }
  return soft;
}

const isText = (b: Block | undefined): b is Of<"Para" | "Plain"> => b?.t === "Para" || b?.t === "Plain";
const plainOf = (b: Block): string => ("content" in b && Array.isArray(b.content) ? plainText((b.content as Inline[]).filter((x) => x && typeof x === "object" && "t" in x && x.t !== "Note")) : "");

/** Whether `next` can stand on the line right after `prev` in a tight list item and still be read as a block of its own. */
function followsTightly(prev: Block, next: Block): boolean {
  if (prev.t === "Plain" || prev.t === "Para") {
    switch (next.t) {
      case "List":
        return !next.ordered || ((next.start ?? 1) === 1 && !(next.style && next.style !== "decimal") && next.delim !== "()");
      case "CodeBlock":
      case "BlockQuote":
      case "MathBlock":
      case "Heading":
      case "HorizontalRule":
      case "Div":
      case "Theorem":
        return true;
      default:
        return false;
    }
  }
  if (prev.t === "BlockQuote" && (next.t === "CodeBlock" || next.t === "List" || next.t === "Heading" || next.t === "MathBlock" || next.t === "Div")) return true;
  return prev.t === "CodeBlock" || prev.t === "Heading" || prev.t === "HorizontalRule" || (prev.t === "MathBlock" && next.t !== "MathBlock") || (prev.t === "List" && next.t !== "List" && !isText(next) && next.t !== "DefList" && next.t !== "Table" && next.t !== "Figure") || (prev.t === "Div" && !isText(next));
}

// ------------------------------------------------------------------ block pieces

/** Display math exactly as the tree has it, between $$ or in its environment. */
function mathBlock(b: Of<"MathBlock">): string {
  // A blank line would end the formula.
  let tex = b.tex.replace(/\n[ \t]*(?=\n)/g, "");
  const has = /\\label\s*\{/.test(tex);
  let env = b.env && isMathEnv(b.env) ? b.env : undefined;
  if (!env && b.numbered && !b.label) env = "equation";
  if (env) {
    if (b.label && !has) tex = `${tex.replace(/\s+$/, "")}\\label{${b.label}}${/\s$/.test(tex) ? "\n" : ""}`;
    const lead = /^\s/.test(tex) ? "" : "\n";
    const tail = /\n[ \t]*$/.test(tex) ? "" : "\n";
    return `\\begin{${env}}${lead}${tex}${tail}\\end{${env}}`;
  }
  const attr = attributes({ id: b.label && !has && isWord(b.label) ? b.label : undefined, classes: b.label && !b.numbered ? ["unnumbered"] : [] });
  // A formula of several lines stands on its own lines.
  if (tex.includes("\n") && !/^\s*\n/.test(tex)) tex = `\n${tex}`;
  if (tex.includes("\n") && !/\n[ \t]*$/.test(tex)) tex = `${tex}\n`;
  return `$$${tex}$$${attr ? ` ${attr}` : ""}`;
}

const isWord = (s: string): boolean => /^[^\s"'{}\\]+$/.test(s);

/** `{#id .class key="value"}`, or nothing when there is nothing to say. */
function attributes(a: Attr): string {
  const classes = (a.classes ?? []).filter(isWord);
  if (!a.id && classes.length === 1 && classes[0] === "unnumbered" && !Object.keys(a.attrs ?? {}).length) return "{-}";
  const parts = [a.id && isWord(a.id) ? `#${a.id}` : "", ...classes.map((c) => `.${c}`)];
  for (const [k, raw] of Object.entries(a.attrs ?? {})) {
    if (!/^[A-Za-z_][\w:.-]*$/.test(k)) continue;
    const v = raw.replace(/\s*\n\s*/g, " ");
    // There is no escape inside the quotes: a value with both kinds gets a curly one.
    parts.push(`${k}=${/^[\w.%:/+-]+$/.test(v) ? v : !v.includes('"') ? `"${v}"` : !v.includes("'") ? `'${v}'` : `"${v.replace(/"/g, "\u201d")}"`}`);
  }
  const list = parts.filter(Boolean);
  return list.length ? `{${list.join(" ")}}` : "";
}

function delimiter(a: Align, width: number): string {
  const dashes = "-".repeat(Math.max(3, width - (a === "center" ? 2 : a ? 1 : 0)));
  return a === "left" ? `:${dashes}` : a === "right" ? `${dashes}:` : a === "center" ? `:${dashes}:` : dashes;
}

/** Headings whose id is not the one the reader gives them from their text (finish.ts, assignHeadingIds). */
function headingsWithOwnIds(blocks: Block[]): Set<Block> {
  const own = new Set<Block>();
  const headings: Of<"Heading">[] = [];
  const taken = new Set<string>();
  walkBlocks(blocks, (b) => {
    if (b.t === "Heading" && b.label === undefined) headings.push(b);
    else if (b.t === "Div") b.attr.id && taken.add(b.attr.id);
    else if (b.t === "CodeBlock") b.attr?.id && taken.add(b.attr.id);
    else if ("id" in b && b.id) taken.add(b.id);
  });
  // An id written out frees or takes a name the others count from, so the answer is looked for until it stays.
  for (let round = 0; round < 5; round++) {
    const used = new Set(taken);
    for (const h of own) used.add((h as Of<"Heading">).id!);
    const next = new Map<string, number>();
    let changed = false;
    for (const h of headings) {
      if (own.has(h)) continue;
      const base = slugify(plainText(h.content));
      let id = base;
      if (used.has(id)) {
        let n = next.get(base) ?? 1;
        while (used.has(`${base}-${n}`)) n++;
        id = `${base}-${n}`;
        next.set(base, n + 1);
      }
      used.add(id);
      if (h.id !== undefined && h.id !== id) {
        own.add(h);
        changed = true;
      }
    }
    if (!changed) break;
  }
  return own;
}

// ------------------------------------------------------------------ YAML

/** `key: value` for front matter, in the plainest form that reads back as the same value. */
function yamlEntry(key: string, value: unknown): string {
  const k = /^[A-Za-z_][\w-]*$/.test(key) ? key : JSON.stringify(key);
  return `${k}: ${yamlValue(value)}`;
}

function yamlValue(value: unknown): string {
  const candidates: string[] = [];
  if (typeof value === "string") candidates.push(value, `'${value.replace(/'/g, "''")}'`);
  else if (Array.isArray(value) && value.every((v) => typeof v === "string" || typeof v === "number" || typeof v === "boolean")) {
    candidates.push(`[${value.join(", ")}]`, `[${value.map((v) => (typeof v === "string" ? yamlValue(v).replace(/^[^'"].*[[\]{},].*$/s, (s) => JSON.stringify(s)) : String(v))).join(", ")}]`);
  } else if (typeof value === "number" || typeof value === "boolean" || value === null) candidates.push(String(value));
  const wanted = JSON.stringify(value);
  for (const c of candidates) {
    if (/[\n\r]/.test(c)) continue;
    const back = parseYaml(`k: ${c}`);
    if (!back.error && JSON.stringify((back.value as { k?: unknown } | null)?.k) === wanted) return c;
  }
  // JSON is YAML; U+2028 and friends are fine inside its quotes.
  return wanted ?? "null";
}
