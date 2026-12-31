/**
 * Colors as people write them in settings, read to "#rrggbb". It knows no
 * themes or brands and reports nothing.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import { parseColor } from "../math/parser.js";

const hex = (c: readonly number[]): string => `#${c.map((v) => Math.round(v * 255).toString(16).padStart(2, "0")).join("")}`;

/** "#rgb", "#rrggbb", "rgb(1, 2, 3)" or a color name as "#rrggbb". */
export function cssColor(s: string): string | undefined {
  const m = /^rgba?\(\s*(\d{1,3})\s*[, ]\s*(\d{1,3})\s*[, ]\s*(\d{1,3})\s*\)$/i.exec(s);
  const c = m ? parseColor(`${m[1]},${m[2]},${m[3]}`, "RGB") : /^[0-9a-f]{6}$/i.test(s) ? parseColor(`#${s}`) : /^(#[0-9a-f]{3,6}|[a-z]+)$/i.test(s) ? parseColor(s) : null;
  return c ? hex(c) : undefined;
}

