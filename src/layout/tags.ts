/**
 * What a laid-out box is: a side table from boxes to the element of the
 * document they set (a paragraph, a table cell, a figure), so that checks
 * can say what overflowed and where it came from. Layout itself never reads
 * these tags, and nothing drawn depends on them.
 *
 * sx: a WeakMap and not a field, so the box model (types.ts), the layout
 * cache's copies and their fingerprints stay as they are.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import type { Pos } from "../ast.js";

export type ElementKind =
  | "text"
  | "title"
  | "heading"
  | "caption"
  | "contents"
  | "bibliography"
  | "display"
  | "code"
  | "table"
  | "cell"
  | "image"
  | "callout"
  | "footnote"
  | "header"
  | "footer";

/** One element of the document. Every line of a paragraph carries the same object, so identity groups them. */
export interface ElementTag {
  kind: ElementKind;
  pos?: Pos;
  /** For a cell or callout: how far its content may reach, from the box's left edge. */
  inner?: { left: number; right: number };
  /** Anchor id or a short name, for messages. */
  id?: string;
  // For the structure tree of a tagged PDF (tagger.ts); the checks do not read these.
  /** The element this one is in, when it is not the document itself. */
  up?: StructNode;
  /** A heading's level, 1 to 6. */
  level?: number;
  /** What the element says, for one that is not read letter by letter (a formula). */
  alt?: string;
  /** A header cell. */
  head?: boolean;
  colspan?: number;
  rowspan?: number;
  /** This cell names its row: a table with its headings down the side. */
  side?: boolean;
}

/** An element of a tagged PDF's structure tree. The first thing drawn in it gives it its place. */
export interface StructNode {
  /** A standard structure type (P, H1, L, LI, Table, Figure...), Title, or Artifact for what is not read. */
  role: string;
  up?: StructNode;
  alt?: string;
  /** For a link: its text. */
  text?: string;
  id?: string;
  colspan?: number;
  rowspan?: number;
  /** What a TH names; its column unless this says its row. */
  scope?: "row";
  /** For a list: how its items are labeled. */
  numbering?: "Decimal" | "Disc" | "LowerAlpha" | "UpperAlpha" | "LowerRoman" | "UpperRoman" | "None";
  /** For a figure: where it is, in points from the page's bottom-left. */
  bbox?: [number, number, number, number];
}

const TAGS = new WeakMap<object, ElementTag>();
const OVERFULL = new WeakMap<object, number>();

/** Notes what a box sets. A box already tagged keeps its first tag (the innermost element made it). */
export function tagBox<T extends object>(box: T, tag: ElementTag): T {
  if (!TAGS.has(box)) TAGS.set(box, tag);
  return box;
}

export function tagOf(box: object): ElementTag | undefined {
  return TAGS.get(box);
}

const STRUCT = new WeakMap<object, StructNode>();

/** Gives a box (a list label) or a picture its own structure element. */
export function setStruct<T extends object>(box: T, node: StructNode): T {
  STRUCT.set(box, node);
  return box;
}

export function structOf(box: object): StructNode | undefined {
  return STRUCT.get(box);
}

/** Notes by how much a line's content is wider than the line, as the line breaker measured it. */
export function markOverfull(line: object, amount: number): void {
  OVERFULL.set(line, amount);
}

export function overfullOf(line: object): number {
  return OVERFULL.get(line) ?? 0;
}
