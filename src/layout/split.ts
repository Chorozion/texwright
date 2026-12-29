/**
 * Boxes that can be divided when they do not fit: a long table (its header
 * row repeated) or a callout. The typesetter registers how; the page builder
 * asks, giving the height it has. A box without an entry is never divided.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import type { HBox, VBox } from "./types.js";

export type SplitBox = HBox | VBox;

export interface Splitter {
  /**
   * The part of the box that fits in `height`, and the rest (which may have a splitter of its
   * own). Null when no sensible part fits.
   */
  split(height: number): { first: SplitBox; rest: SplitBox } | null;
  /** Called once when the page builder does divide the box. */
  used?(): void;
}

const SPLITTERS = new WeakMap<object, Splitter>();

export function setSplitter<T extends SplitBox>(box: T, s: Splitter): T {
  SPLITTERS.set(box, s);
  return box;
}

export function splitterOf(box: object): Splitter | undefined {
  return SPLITTERS.get(box);
}
