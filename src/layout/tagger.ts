/**
 * Decides, while a page is shipped, which element of the document each thing
 * drawn belongs to, so that the PDF writer can build its structure tree
 * (src/pdf/structure.ts). Reading order is drawing order: the page builder's.
 *
 * Running heads, page numbers, table rules, backgrounds and the headers a long
 * table repeats are artifacts: assistive technology skips them. It does not
 * mark formulas inside a line, a change of language inside a paragraph, or
 * the halves of a word hyphenated over two lines.
 *
 * A space is stored where a line was broken at one, as Word does: a reader that takes text from the
 * structure alone would otherwise join the words on either side.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import type { PdfPage } from "../pdf/api.js";
import { type ElementTag, type StructNode, structOf, tagOf } from "./tags.js";
import type { Drawing, Glyphs, HBox, Image, Mark } from "./types.js";

export type Owner = StructNode | Artifact;
export type Artifact = "Artifact" | "Header" | "Footer";

const NODES = new WeakMap<ElementTag, StructNode>();

/** The structure element a tagged box stands for (one per tag, however many boxes carry it). */
export function nodeOf(tag: ElementTag): StructNode {
  let n = NODES.get(tag);
  if (!n) NODES.set(tag, (n = make(tag)));
  return n;
}

function make(tag: ElementTag): StructNode {
  const { up } = tag;
  switch (tag.kind) {
    case "title":
      return { role: "Title", up };
    case "heading":
      return { role: `H${Math.min(6, Math.max(1, tag.level ?? 1))}`, up };
    case "caption":
      return { role: "Caption", up };
    case "contents":
      return { role: "TOCI", up };
    case "display":
      return { role: "Formula", alt: tag.alt, up };
    case "code":
      return { role: "Code", up: { role: "P", up } };
    case "table":
      return { role: "Table", up };
    case "cell":
      return { role: tag.head || tag.side ? "TH" : "TD", up, colspan: tag.colspan, rowspan: tag.rowspan, ...(tag.side && !tag.head ? { scope: "row" as const } : {}) };
    case "image":
      return up ?? { role: "Div" };
    case "callout":
      return { role: "Div", up };
    default:
      return { role: "P", up };
  }
}

/** Elements that hold others: a rule or background drawn directly in one is decoration. */
const FRAMES = new Set(["Table", "Div", "Code"]);

export class Tagger {
  private stack: (Owner | undefined)[] = [];
  private link: { node: StructNode; leaf: StructNode } | undefined;
  private linked = false;
  /** Text no tag accounts for: consecutive pieces make one paragraph. */
  private loose: StructNode | undefined;
  /** Nothing has been drawn yet on the line entered last. */
  private wrapped = false;

  constructor(private page: PdfPage) {}

  /** Goes on with the next page: a link open at the foot of one continues there. */
  on(page: PdfPage): this {
    this.page = page;
    this.stack = [];
    return this;
  }

  enter(box: object): void {
    const node = structOf(box);
    const tag = node ? undefined : tagOf(box);
    const top = this.stack[this.stack.length - 1];
    if (typeof top === "string") this.stack.push(top); // Everything in an artifact is one.
    else if (node) this.stack.push(node.role === "Artifact" ? "Artifact" : node);
    else if (tag) this.stack.push(tag.kind === "header" ? "Header" : tag.kind === "footer" ? "Footer" : nodeOf(tag));
    else this.stack.push(top);
    // A link's text, unlike the page's, gets the space between two lines of a paragraph.
    if (tag) this.wrapped = true;
  }

  leave(box: object): void {
    if ((box as Partial<HBox>).brokeAtSpace && typeof this.stack[this.stack.length - 1] !== "string") this.page.lineSpace?.();
    this.stack.pop();
  }

  mark(m: Mark): void {
    if (m.t === "link-start") this.linked = true;
    else if (m.t === "link-end") this.linked = false;
    if (m.t === "link-start") this.link = undefined;
  }

  private leaf(): Owner {
    const top = this.stack[this.stack.length - 1];
    if (top) {
      this.loose = undefined;
      return top;
    }
    return (this.loose ??= { role: "P" });
  }

  /** What text drawn now belongs to: the open link, or the element it is in. */
  private owner(): Owner {
    const leaf = this.leaf();
    if (!this.linked || typeof leaf === "string") return leaf;
    if (this.link?.leaf !== leaf) this.link = { leaf, node: { role: "Link", up: leaf } };
    return this.link.node;
  }

  text(run: Glyphs, space: boolean): void {
    const owner = this.owner();
    this.page.belongs!(owner);
    if (typeof owner !== "string" && owner.role === "Link") owner.text = `${owner.text ?? ""}${(space || this.wrapped) && owner.text ? " " : ""}${run.text.join("")}`;
    this.wrapped = false;
  }

  rule(): void {
    const top = this.stack[this.stack.length - 1];
    this.page.belongs!(top === undefined || typeof top === "string" ? (top ?? "Artifact") : FRAMES.has(top.role) ? "Artifact" : this.owner());
  }

  /** An image or drawing whose lower left corner lands at (x, y) on the page. */
  picture(node: Image | Drawing, x: number, y: number): void {
    const owner = this.owner();
    if (typeof owner === "string") return this.page.belongs!(owner);
    // sx: a drawing without a description of its own is part of its formula, not a picture (a TikZ picture has one).
    const known = structOf(node);
    if (!known && owner.role === "Formula") return this.page.belongs!(owner);
    const figure: StructNode = { role: "Figure", alt: known?.alt, up: owner, bbox: [x, y, x + node.width, y + node.height + ("depth" in node ? node.depth : 0)] };
    this.page.belongs!(figure);
  }

  /** The element a clickable area belongs to. */
  target(): StructNode | undefined {
    return this.link?.node;
  }
}
