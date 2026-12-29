/**
 * How wide a table's columns are. When the natural widths fit, they are
 * used. When they do not, the table gives way in the order a person would
 * choose: cells wrap at spaces, then long addresses, paths and identifiers
 * break at their separators, then the padding tightens, then the text gets
 * smaller in small steps, then long words hyphenate, down to a size that can
 * still be read. Past that the caller may turn the page sideways; the last
 * resort breaks words anywhere, so that cells never run into each other.
 *
 * Pure arithmetic over measured widths: it shapes no text and draws nothing.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import type { BreakLevel } from "./breaks.js";

/** Padding at each side of a cell, in points: the usual one and the steps down from it. */
export const PADDING = [6, 5, 4, 3] as const;
/** Text sizes tried, as factors of the table's usual size. */
const SCALES = [1, 0.95, 0.9, 0.85, 0.8, 0.75, 0.7] as const;
/** Long words hyphenate from this size down: a table a little smaller reads better than one full of hyphens. */
const HYPHENATE_AT = 0.85;
/** Smallest table text we choose on our own, in points. */
export const MIN_TABLE_SIZE = 7;

/** Widest unbreakable piece of each column at the table's usual size. */
export type LeastWidths = (level: BreakLevel, hyphenate: boolean) => number[];

export interface TableFit {
  widths: number[];
  pad: number;
  scale: number;
  level: BreakLevel;
  hyphenate: boolean;
  /** The width the table would need to keep its words whole at the smallest size; set when that was not possible. */
  needs?: number;
}

const sum = (a: readonly number[]) => a.reduce((x, y) => x + y, 0);

/** Shares `available` out as a browser lays out an automatic table: the least each column needs, then the rest in proportion to what each would still like. */
export function shareOut(preferred: readonly number[], least: readonly number[], available: number): number[] {
  const floor = least.map((w, k) => Math.min(preferred[k]!, w));
  const spare = available - sum(floor);
  const want = preferred.map((w, k) => w - floor[k]!);
  const total = sum(want);
  return spare > 0 && total > 0 ? floor.map((w, k) => w + (Math.min(spare, total) * want[k]!) / total) : floor;
}

/** Given widths, raised to what each column needs; what that costs comes off the columns with room. */
function honor(given: readonly number[], least: readonly number[], available: number): number[] {
  const out = given.map((w, k) => Math.max(w, least[k]!));
  const over = sum(out) - Math.max(available, sum(given));
  if (over <= 0) return out;
  const slack = out.map((w, k) => w - least[k]!);
  const room = sum(slack);
  return room > 0 ? out.map((w, k) => w - (Math.min(over, room) * slack[k]!) / room) : out;
}

/**
 * Widths for columns with these natural widths in `width` points. `given` are widths the source
 * asked for (padding excluded), honored as far as the content allows. Returns null when the words
 * do not fit whole at a readable size and `force` is not set.
 */
export function fitTable(natural: readonly number[], given: readonly number[] | null, width: number, size: number, least: LeastWidths, force: boolean): TableFit | null {
  const n = natural.length;
  const room = (pad: number) => width - 2 * pad * n;
  const at = (pad: number, scale: number, level: BreakLevel, hyphenate: boolean): TableFit | null => {
    const floor = least(level, hyphenate).map((w, k) => Math.max(Math.min(natural[k]!, w + 0.5), size) * scale);
    const available = room(pad);
    if (sum(floor) > available + 0.01) return null;
    const widths = given
      ? honor(given.map((w) => (w * available) / room(PADDING[0])), floor, available)
      : shareOut(natural.map((w) => Math.max(w, size) * scale), floor, available);
    return { widths, pad, scale, level, hyphenate };
  };
  const scales = SCALES.filter((s) => s === 1 || size * s >= MIN_TABLE_SIZE);
  const tight = PADDING[PADDING.length - 1]!;
  let fit = at(PADDING[0], 1, 1, false);
  for (const pad of PADDING) fit ??= at(pad, 1, 2, false);
  for (const s of scales) fit ??= at(tight, s, 2, false) ?? (s <= HYPHENATE_AT ? at(tight, s, 2, true) : null);
  if (fit || !force) return fit;
  const scale = scales[scales.length - 1]!;
  const needs = sum(least(2, true).map((w) => Math.max(w, size) * scale)) + 2 * tight * n;
  // sx! Down to about one letter a column; a table with more columns than that keeps them and sticks out.
  const letters = least(3, false).map((w) => (w + 0.5) * scale);
  const whole = least(2, true).map((w, k) => Math.max(Math.min(natural[k]!, w + 0.5) * scale, letters[k]!));
  const pad = room(2) > sum(letters) ? 2 : 1;
  return { widths: room(pad) > sum(letters) ? shareOut(whole, letters, room(pad)) : letters, pad, scale, level: 3, hyphenate: false, needs };
}
