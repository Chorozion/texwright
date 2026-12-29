/**
 * What the chart drawings share: text taken literally and fitted to a width, axis scales that hold
 * for any size of number, the legend, and names set beside the marks they belong to.
 *
 * The Mermaid chart kit (src/diagram/chartkit.ts) keeps its own scale and label rules, because the
 * look of Mermaid charts does not change.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import { luminance, mix, paper } from "../diagram/chartkit.js";
import { esc, labelSvg, n } from "../diagram/svg.js";
import { DIAGRAM_FONT, type Label, layoutLabel, type Line, textWidth, wrap } from "../diagram/text.js";
import type { Theme } from "../diagram/theme.js";

/** Everything a drawing needs besides the numbers. */
export interface Look {
  theme: Theme;
  /** One per series, or per slice. */
  colors: string[];
  width: number;
  /** Of the whole picture; without it the drawing takes what it needs. */
  height?: number;
}

export interface Drawn {
  body: string;
  width: number;
  height: number;
}

export const MARGIN = 6;
/** Labels, ticks and legends; the title is larger. */
export const TEXT = 12;
export const LINE = TEXT * 1.3;

export interface Inks {
  text: string;
  muted: string;
  paper: string;
  grid: string;
  axis: string;
}

export function inks(t: Theme): Inks {
  const p = paper(t);
  return { text: t.text, muted: t.mutedText, paper: p, grid: mix(t.clusterStroke, p, 0.45), axis: mix(t.mutedText, p, 0.25) };
}

// ---------------------------------------------------------------- text

const width = (s: string, size = TEXT, bold = false) => textWidth(s, size, bold);

/** Cut with an ellipsis so it fits; whole when it already does. */
export function fitText(s: string, max: number, size = TEXT, bold = false): string {
  if (width(s, size, bold) <= max) return s;
  const chars = [...s];
  let lo = 0;
  let hi = chars.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (width(`${chars.slice(0, mid).join("").trimEnd()}…`, size, bold) <= max) lo = mid;
    else hi = mid - 1;
  }
  return lo ? `${chars.slice(0, lo).join("").trimEnd()}…` : "…";
}

/** Text as it is, no markup read from it, wrapped to `max` and cut to `maxLines`. */
export function block(s: string, max = Infinity, maxLines = Infinity, size = TEXT, bold = false): Label {
  const raw: Line[] = s
    .split("\n")
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter((l) => l)
    .map((text) => [{ text, ...(bold ? { bold: true } : {}) }]);
  let lines = max === Infinity ? raw : wrap(raw, size, max);
  if (lines.length > maxLines) {
    const rest = lines.slice(maxLines - 1).map((l) => l.map((p) => p.text).join("")).join(" ");
    lines = [...lines.slice(0, maxLines - 1), [{ text: fitText(`${rest}`, max, size, bold), ...(bold ? { bold: true } : {}) }]];
  }
  lines = lines.map((l) => (max === Infinity ? l : [{ ...l[0], text: fitText(l.map((p) => p.text).join(""), max, size, bold) }]));
  const probe = layoutLabel("Hg", size);
  return { lines, size, lineHeight: probe.lineHeight, ascent: probe.ascent, height: lines.length * probe.lineHeight, width: lines.reduce((w, l) => Math.max(w, l.reduce((a, p) => a + width(p.text, size, p.bold), 0)), 0) };
}

/** One line of text at a baseline-free height: centered on cy. */
export function text(s: string, x: number, cy: number, fill: string, align: "start" | "middle" | "end" = "start", size = TEXT, extra = ""): string {
  const probe = layoutLabel("Hg", size);
  return `<text x="${n(x)}" y="${n(cy - probe.height / 2 + probe.ascent)}" font-family="${DIAGRAM_FONT}" font-size="${n(size)}" fill="${fill}" text-anchor="${align}"${extra}>${esc(s)}</text>`;
}

/** The title, wrapped, at the top left; the height it takes. */
export function titleOf(title: string | undefined, look: Look, ink: Inks): { svg: string; height: number } {
  if (!title?.trim()) return { svg: "", height: 0 };
  const lab = block(title, look.width - 2 * MARGIN, 3, 15, true);
  return { svg: labelSvg(lab, MARGIN, MARGIN + lab.height / 2, ink.text, { align: "start" }), height: lab.height + 10 };
}

/** Black or white ink on a fill, whichever reads better. */
export function inkOn(fill: string): string {
  const l = luminance(fill);
  return 1.05 / (l + 0.05) >= (l + 0.05) / 0.06 ? "#ffffff" : "#16202c";
}

// ---------------------------------------------------------------- scale

/** An axis in units of a power of ten, so 1e-300 and 1e308 are as easy as 1 to 10. */
export interface Axis {
  lo: number;
  hi: number;
  step: number;
  ticks: number[];
}

/** The power of ten a set of numbers is measured in; dividing by it leaves values up to 10. */
export function unitOf(values: Iterable<number>): number {
  let m = 0;
  for (const v of values) m = Math.max(m, Math.abs(v));
  // sx!: below this, powers of ten lose their digits; such values are zero for a picture.
  if (m < 1e-290) return 1;
  return 10 ** Math.floor(Math.log10(m));
}

export interface AxisWish {
  /** Ends the author gave. */
  lo?: number;
  hi?: number;
  /** Roughly how many steps. */
  steps: number;
  /** Values are counts: no ticks between whole numbers. `unit` is what one means here. */
  whole?: number;
}

export function axisFor(min: number, max: number, wish: AxisWish): Axis {
  let lo = wish.lo ?? min;
  let hi = wish.hi ?? max;
  if (!(hi > lo)) {
    const d = Math.abs(lo) * 0.1 || (wish.whole ?? 1);
    if (wish.lo !== undefined) hi = lo + d;
    else if (wish.hi !== undefined) lo = hi - d;
    else if (lo === 0) hi = d;
    else [lo, hi] = [lo - d, hi + d];
  }
  // A spread too small to tell from rounding is no spread.
  if (hi - lo < Math.max(Math.abs(lo), Math.abs(hi)) * 1e-12) [lo, hi] = [lo - Math.abs(lo) * 1e-6, hi + Math.abs(hi) * 1e-6];
  const raw = (hi - lo) / Math.max(1, wish.steps);
  const p = 10 ** Math.floor(Math.log10(raw));
  let step = 10 * p;
  for (const m of [1, 2, 2.5, 5]) {
    // 2.5 is a good step for 25 and 250, not for 2.5 of something counted.
    const s = m * p;
    if (m === 2.5 && wish.whole && Math.abs(s / wish.whole - Math.round(s / wish.whole)) > 1e-9) continue;
    if (s >= raw * 0.8) {
      step = s;
      break;
    }
  }
  if (wish.whole) step = Math.max(step, wish.whole);
  const from = Math.floor(lo / step + 1e-9);
  const to = Math.ceil(hi / step - 1e-9);
  const clean = (k: number) => Number((k * step).toPrecision(13)) || 0;
  const ticks: number[] = [];
  for (let k = from; k <= to && ticks.length < 60; k++) {
    const v = clean(k);
    if ((wish.lo !== undefined && v < lo - step * 1e-6) || (wish.hi !== undefined && v > hi + step * 1e-6)) continue;
    ticks.push(v);
  }
  return { lo: wish.lo ?? clean(from), hi: wish.hi ?? clean(to), step, ticks };
}

// ---------------------------------------------------------------- marks

/** Marker shapes, so lines and dots differ without color. */
export function marker(shape: number, x: number, y: number, r: number, fill: string, ring: string, ringWidth = 1.4): string {
  const a = `fill="${fill}"${ringWidth ? ` stroke="${ring}" stroke-width="${ringWidth}"` : ""}`;
  switch (shape % 4) {
    case 1: {
      const s = r * 0.9;
      return `<rect x="${n(x - s)}" y="${n(y - s)}" width="${n(2 * s)}" height="${n(2 * s)}" ${a}/>`;
    }
    case 2:
      return `<path d="M${n(x)} ${n(y - r * 1.25)}L${n(x + r * 1.15)} ${n(y + r * 0.8)}H${n(x - r * 1.15)}Z" ${a}/>`;
    case 3:
      return `<path d="M${n(x)} ${n(y - r * 1.3)}L${n(x + r * 1.3)} ${n(y)}L${n(x)} ${n(y + r * 1.3)}L${n(x - r * 1.3)} ${n(y)}Z" ${a}/>`;
    default:
      return `<circle cx="${n(x)}" cy="${n(y)}" r="${n(r)}" ${a}/>`;
  }
}

export interface Key {
  name: string;
  color: string;
  mark: "box" | "line" | "dot";
  shape: number;
}

const KEY_W = 18;

function keyMark(k: Key, x: number, cy: number, ring: string): string {
  if (k.mark === "box") return `<rect x="${n(x)}" y="${n(cy - 5)}" width="10" height="10" rx="1.5" fill="${k.color}"/>`;
  if (k.mark === "dot") return marker(k.shape, x + 5, cy, 4, k.color, ring, 0);
  return `<path d="M${n(x - 1)} ${n(cy)}H${n(x + 13)}" stroke="${k.color}" stroke-width="2.25" stroke-linecap="round"/>${marker(k.shape, x + 6, cy, 3.2, k.color, ring, 1)}`;
}

/** Keys in rows (above or below a chart), or one below the other (at its right). */
export function legend(keys: Key[], maxWidth: number, stacked: boolean, ink: Inks): { width: number; height: number; at: (x: number, y: number) => string } {
  const gap = 18;
  const names = keys.map((k) => fitText(k.name || "(no name)", Math.min(220, maxWidth - KEY_W)));
  const widths = names.map((t) => KEY_W + width(t));
  const pos: [number, number][] = [];
  let x = 0;
  let row = 0;
  let w = 0;
  // Many keys line up in columns, few run on.
  const cell = keys.length > 6 && !stacked ? Math.max(...widths) + gap : 0;
  const cols = cell ? Math.max(1, Math.floor((maxWidth + gap) / cell)) : 0;
  keys.forEach((_, i) => {
    if (stacked) pos.push([0, i]);
    else if (cols) pos.push([(i % cols) * cell, Math.floor(i / cols)]);
    else {
      if (x && x + widths[i] > maxWidth) {
        x = 0;
        row++;
      }
      pos.push([x, row]);
      x += widths[i] + gap;
    }
    w = Math.max(w, pos[i][0] + widths[i]);
  });
  const rowH = LINE + 3;
  const height = (pos.length ? pos[pos.length - 1][1] + 1 : 0) * rowH;
  return {
    width: w,
    height,
    at: (x0, y0) => keys.map((k, i) => keyMark(k, x0 + pos[i][0], y0 + (pos[i][1] + 0.5) * rowH, ink.paper) + text(names[i], x0 + pos[i][0] + KEY_W, y0 + (pos[i][1] + 0.5) * rowH, ink.text)).join(""),
  };
}

/**
 * Heights moved apart until none overlap, each as near its own as the others allow, inside [top, bottom].
 * `want` need not be sorted; the answer is in its order.
 */
export function spread(want: number[], heights: number[], top: number, bottom: number): number[] {
  const order = want.map((_, i) => i).sort((a, b) => want[a] - want[b] || a - b);
  interface Run {
    items: number[];
    h: number;
    y: number;
  }
  const runs: Run[] = [];
  const settle = (r: Run) => {
    // The middle of the run goes where its members would like it on average.
    let off = 0;
    let sum = 0;
    for (const i of r.items) {
      sum += want[i] - (off + heights[i] / 2);
      off += heights[i];
    }
    r.h = off;
    r.y = Math.max(top, Math.min(bottom - off, sum / r.items.length));
  };
  for (const i of order) {
    const r: Run = { items: [i], h: 0, y: 0 };
    settle(r);
    runs.push(r);
    while (runs.length > 1 && runs[runs.length - 2].y + runs[runs.length - 2].h > runs[runs.length - 1].y + 1e-6) {
      const last = runs.pop()!;
      runs[runs.length - 1].items.push(...last.items);
      settle(runs[runs.length - 1]);
    }
  }
  const out: number[] = [];
  for (const r of runs) {
    let y = r.y;
    for (const i of r.items) {
      out[i] = y + heights[i] / 2;
      y += heights[i];
    }
  }
  return out;
}

/** Boxes already taken, for labels that go only where there is room. */
export class Taken {
  private readonly rows = new Map<number, [number, number, number, number][]>();

  private each(y: number, h: number, fn: (list: [number, number, number, number][]) => boolean): boolean {
    for (let r = Math.floor(y / 24); r <= Math.floor((y + h) / 24); r++) {
      let l = this.rows.get(r);
      if (!l) this.rows.set(r, (l = []));
      if (fn(l)) return true;
    }
    return false;
  }

  free(x: number, y: number, w: number, h: number): boolean {
    return !this.each(y, h, (l) => l.some((b) => x < b[0] + b[2] && b[0] < x + w && y < b[1] + b[3] && b[1] < y + h));
  }

  add(x: number, y: number, w: number, h: number): void {
    this.each(y, h, (l) => {
      l.push([x, y, w, h]);
      return false;
    });
  }
}
