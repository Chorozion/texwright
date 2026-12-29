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

/** Notes by how much a line's content is wider than the line, as the line breaker measured it. */
export function markOverfull(line: object, amount: number): void {
  OVERFULL.set(line, amount);
}

export function overfullOf(line: object): number {
  return OVERFULL.get(line) ?? 0;
}
