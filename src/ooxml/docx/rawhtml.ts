/**
 * Raw HTML for Word: markup that has passed the sanitizer is read into the same tree the rest of
 * the document is in, with whatever Markdown stands between its tags. It takes sanitized,
 * well-nested HTML only; it is no HTML parser. Elements without a counterpart keep their content.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import type { Align, Block, Inline, TableCell } from "../../ast.js";
import { plainText } from "../../ast.js";
import { decodeAttribute } from "../../util/sanitize.js";

interface Element {
  tag: string;
  attrs: Record<string, string>;
  children: HtmlNode[];
}
type HtmlNode = Element | { text: string } | { inline: Inline } | { block: Block };

const VOID = new Set(["br", "hr", "img", "wbr", "col"]);
const BLOCK = new Set([
  "address", "article", "aside", "footer", "header", "h1", "h2", "h3", "h4", "h5", "h6", "hgroup", "main", "nav", "section", "blockquote", "dd", "div", "dl", "dt",
  "figcaption", "figure", "hr", "li", "menu", "ol", "p", "pre", "ul", "caption", "col", "colgroup", "table", "tbody", "td", "tfoot", "th", "thead", "tr", "details", "summary",
]);
/** Shown as plain content in Word: what they do has no counterpart. */
const REDUCED: Record<string, string> = { details: "<details> is shown open", ruby: "<ruby> annotations are shown in the line" };

/** Collects sanitized fragments and the document's own nodes between them. */
export class HtmlTree {
  private readonly root: Element = { tag: "", attrs: {}, children: [] };
  private readonly stack: Element[] = [this.root];
  /** What could not be kept, for one diagnostic. */
  readonly reduced = new Set<string>();

  private get top(): Element {
    return this.stack[this.stack.length - 1]!;
  }

  feed(html: string): void {
    for (const m of html.matchAll(/<(\/?)([a-z][a-z0-9]*)((?:\s+[^\s=>"]+(?:="[^"]*")?)*)\s*\/?>|([^<]+)/gi)) {
      if (m[4] !== undefined) {
        this.top.children.push({ text: decodeAttribute(m[4]) });
        continue;
      }
      const tag = m[2]!.toLowerCase();
      if (m[1]) {
        const at = this.stack.map((e) => e.tag).lastIndexOf(tag);
        if (at > 0) this.stack.length = at;
        continue;
      }
      const attrs: Record<string, string> = {};
      for (const a of m[3]!.matchAll(/([^\s=>"]+)(?:="([^"]*)")?/g)) attrs[a[1]!.toLowerCase()] = decodeAttribute(a[2] ?? "");
      const e: Element = { tag, attrs, children: [] };
      if (REDUCED[tag]) this.reduced.add(REDUCED[tag]);
      this.top.children.push(e);
      if (!VOID.has(tag)) this.stack.push(e);
    }
  }

  inline(i: Inline): void {
    this.top.children.push({ inline: i });
  }

  block(b: Block): void {
    this.top.children.push({ block: b });
  }

  inlines(): Inline[] {
    return toInlines(this.root.children, false);
  }

  blocks(): Block[] {
    return toBlocks(this.root.children);
  }
}

const isElement = (n: HtmlNode): n is Element => "tag" in n;
const isBlock = (n: HtmlNode): boolean => "block" in n || (isElement(n) && (BLOCK.has(n.tag) || n.children.some(isBlock)));

function toInlines(nodes: HtmlNode[], pre: boolean): Inline[] {
  const out: Inline[] = [];
  for (const n of nodes) {
    if ("text" in n) out.push({ t: "Text", text: pre ? n.text : n.text.replace(/\s+/g, " ") });
    else if ("inline" in n) out.push(n.inline);
    else if ("block" in n) out.push({ t: "Text", text: " " }, ...blockText(n.block));
    else out.push(...element(n, pre));
  }
  return out;
}

/** A block where only inlines fit (a heading or a cell): its own runs. */
function blockText(b: Block): Inline[] {
  if (b.t === "Para" || b.t === "Plain" || b.t === "Heading") return b.content;
  if (b.t === "CodeBlock") return [{ t: "Code", text: b.text }];
  if (b.t === "MathBlock") return [{ t: "Math", tex: b.tex }];
  if (b.t === "BlockQuote" || b.t === "Div" || b.t === "Theorem") return b.blocks.flatMap(blockText);
  if (b.t === "Figure") return [...b.content.flatMap(blockText), ...(b.caption ?? [])];
  if (b.t === "List") return b.items.flatMap((it) => [...it.flatMap(blockText), { t: "LineBreak" } as Inline]);
  return [];
}

function element(e: Element, pre: boolean): Inline[] {
  const content = toInlines(e.children, pre);
  const one = (i: Inline): Inline[] => [i];
  let out: Inline[];
  switch (e.tag) {
    case "b":
    case "strong":
      out = one({ t: "Strong", content });
      break;
    case "i":
    case "em":
    case "cite":
    case "var":
    case "dfn":
      out = one({ t: "Emph", content });
      break;
    case "u":
    case "ins":
      out = one({ t: "Underline", content });
      break;
    case "s":
    case "del":
      out = one({ t: "Strike", content });
      break;
    case "sub":
      out = one({ t: "Subscript", content });
      break;
    case "sup":
      out = one({ t: "Superscript", content });
      break;
    case "code":
    case "samp":
    case "kbd":
      out = content.every((c) => c.t === "Text") ? one({ t: "Code", text: plainText(content) }) : content;
      break;
    case "mark":
    case "small":
      out = one({ t: "Span", attr: { classes: [e.tag === "mark" ? "mark" : "size-small"] }, content });
      break;
    case "q":
      out = [{ t: "Text", text: "\u201c" }, ...content, { t: "Text", text: "\u201d" }];
      break;
    case "rt":
      out = [{ t: "Text", text: " (" }, ...content, { t: "Text", text: ")" }];
      break;
    case "rp":
      out = [];
      break;
    case "br":
      out = one({ t: "LineBreak" });
      break;
    case "wbr":
      out = one({ t: "Text", text: "\u200b" });
      break;
    case "a":
      out = e.attrs.href ? one({ t: "Link", url: e.attrs.href, ...(e.attrs.title ? { title: e.attrs.title } : {}), content }) : content;
      break;
    case "img":
      out = e.attrs.src ? one({ t: "Image", src: e.attrs.src, alt: [{ t: "Text", text: e.attrs.alt ?? "" }], ...(e.attrs.title ? { title: e.attrs.title } : {}), width: e.attrs.width, height: e.attrs.height }) : [{ t: "Text", text: e.attrs.alt ?? "" }];
      break;
    default:
      out = content;
  }
  const id = e.attrs.id || (e.tag === "a" ? e.attrs.name : undefined);
  if (id || e.attrs.lang) out = one({ t: "Span", attr: { ...(id ? { id } : {}), classes: ["html"], ...(e.attrs.lang ? { attrs: { lang: e.attrs.lang } } : {}) }, content: out });
  return out;
}

const blank = (list: Inline[]): boolean => list.every((i) => (i.t === "Text" ? !i.text.trim() : i.t === "SoftBreak"));

/** Removes the white space HTML ignores at the ends of a block. */
function trim(list: Inline[]): Inline[] {
  const out = [...list];
  const first = out[0];
  if (first?.t === "Text") out[0] = { ...first, text: first.text.trimStart() };
  const last = out[out.length - 1];
  if (last?.t === "Text") out[out.length - 1] = { ...last, text: last.text.trimEnd() };
  return out;
}

function toBlocks(nodes: HtmlNode[], loose = true): Block[] {
  const out: Block[] = [];
  let run: HtmlNode[] = [];
  const flush = () => {
    const content = trim(toInlines(run, false));
    if (!blank(content)) out.push(loose ? { t: "Para", content } : { t: "Plain", content });
    run = [];
  };
  for (const n of nodes) {
    if (!isBlock(n)) {
      run.push(n);
      continue;
    }
    flush();
    if ("block" in n) out.push(n.block);
    else if (isElement(n)) out.push(...blockElement(n));
  }
  flush();
  return out;
}

const all = (e: Element, tag: string): Element[] => e.children.filter((c): c is Element => isElement(c) && c.tag === tag);

function blockElement(e: Element): Block[] {
  const align = /^(center|right)$/.test(e.attrs.align ?? "") ? e.attrs.align : undefined;
  let out: Block[];
  switch (e.tag) {
    case "p":
      out = toBlocks(e.children);
      break;
    case "h1":
    case "h2":
    case "h3":
    case "h4":
    case "h5":
    case "h6":
      return [{ t: "Heading", level: Number(e.tag[1]) as 1, numbered: false, content: trim(toInlines(e.children, false)), ...(e.attrs.id ? { id: e.attrs.id } : {}), attr: { classes: ["unlisted"] } }];
    case "blockquote":
      out = [{ t: "BlockQuote", blocks: toBlocks(e.children) }];
      break;
    case "pre":
      out = [{ t: "CodeBlock", text: plainText(toInlines(e.children, true)).replace(/^\n|\n$/g, "") }];
      break;
    case "hr":
      return [{ t: "HorizontalRule" }];
    case "ul":
    case "ol":
    case "menu":
      out = [{ t: "List", ordered: e.tag === "ol", tight: true, items: e.children.filter((c) => !("text" in c && !c.text.trim())).map((c) => (isElement(c) && c.tag === "li" ? toBlocks(c.children, false) : toBlocks([c], false))) }];
      break;
    case "dl": {
      const items: Extract<Block, { t: "DefList" }>["items"] = [];
      for (const c of e.children) {
        if (!isElement(c)) continue;
        if (c.tag === "dt") items.push({ term: trim(toInlines(c.children, false)), defs: [] });
        else (items[items.length - 1] ?? items[items.push({ term: [], defs: [] }) - 1]!).defs.push(toBlocks(c.children));
      }
      out = [{ t: "DefList", items }];
      break;
    }
    case "summary":
      out = [{ t: "Para", content: [{ t: "Strong", content: trim(toInlines(e.children, false)) }] }];
      break;
    case "figcaption":
    case "caption":
      out = [{ t: "Div", attr: { classes: ["center"] }, blocks: toBlocks(e.children) }];
      break;
    case "table":
      out = table(e);
      break;
    default:
      out = toBlocks(e.children);
  }
  if (align) out = [{ t: "Div", attr: { classes: [align === "right" ? "flushright" : "center"] }, blocks: out }];
  if (e.attrs.id) out = [{ t: "Para", content: [{ t: "Span", attr: { id: e.attrs.id, classes: ["html"] }, content: [] }] }, ...out];
  return out;
}

function table(e: Element): Block[] {
  const span = (v: string | undefined) => Math.max(1, Math.min(1000, Math.round(Number(v)) || 1));
  const row = (tr: Element): TableCell[] =>
    tr.children.filter((c): c is Element => isElement(c) && (c.tag === "td" || c.tag === "th")).map((c) => ({
      content: trim(toInlines(c.children, false)),
      ...(span(c.attrs.colspan) > 1 ? { colspan: span(c.attrs.colspan) } : {}),
      ...(span(c.attrs.rowspan) > 1 ? { rowspan: span(c.attrs.rowspan) } : {}),
      ...(/^(left|center|right)$/.test(c.attrs.align ?? "") ? { align: c.attrs.align as Align } : {}),
    }));
  const rows = (tag: string) => all(e, tag).flatMap((s) => all(s, "tr"));
  const head = rows("thead").map(row);
  const loose = [...all(e, "tr"), ...rows("tbody")];
  // Without a <thead>, a first row of <th> is one.
  if (!head.length && loose[0] && loose[0].children.every((c) => !isElement(c) || c.tag === "th") && loose[0].children.some(isElement)) head.push(row(loose.shift()!));
  const caption = all(e, "caption")[0];
  const foot = rows("tfoot").map(row);
  const out: Block[] = caption ? blockElement(caption) : [];
  out.push({ t: "Table", align: [], head, body: loose.map(row), ...(foot.length ? { foot } : {}) });
  return out;
}
