/**
 * Colour arithmetic for slides: mixing brand colours, and darkening or lightening one
 * until it can be read on what is behind it. No drawing.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import type { Color } from "../layout/types.js";
import { contrast } from "../lint.js";

/** "#rrggbb" as components 0..1; black for anything else. */
export function rgb(hex: string | undefined): Color {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex ?? "");
  return m ? [parseInt(m[1]!, 16) / 255, parseInt(m[2]!, 16) / 255, parseInt(m[3]!, 16) / 255] : [0, 0, 0];
}

export function toHex(c: readonly number[]): string {
  return `#${c.map((v) => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, "0")).join("")}`;
}

/** `share` of a, the rest b. */
export function mix(a: string, b: string, share: number): string {
  const x = rgb(a);
  const y = rgb(b);
  return toHex([0, 1, 2].map((k) => x[k]! * share + y[k]! * (1 - share)));
}

export function contrastOf(a: string, b: string): number {
  return contrast(rgb(a), rgb(b));
}

/** The colour itself when it reads on `behind`, else moved toward black or white until it does. */
export function readable(color: string, behind: string, least = 4.5): string {
  if (contrastOf(color, behind) >= least) return color;
  const toward = contrastOf("#000000", behind) >= contrastOf("#ffffff", behind) ? "#000000" : "#ffffff";
  for (let k = 1; k < 20; k++) {
    const c = mix(toward, color, k / 20);
    if (contrastOf(c, behind) >= least) return c;
  }
  return toward;
}
