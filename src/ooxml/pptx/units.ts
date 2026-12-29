/**
 * Numbers as DrawingML writes them: lengths in EMU (12,700 to the point), type sizes in
 * hundredths of a point, fractions in thousandths of a percent. Everything comes out as a
 * whole number inside the schema's range, whatever went in.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import { el } from "../xml.js";

export const NS = {
  a: "http://schemas.openxmlformats.org/drawingml/2006/main",
  r: "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
  p: "http://schemas.openxmlformats.org/presentationml/2006/main",
  mc: "http://schemas.openxmlformats.org/markup-compatibility/2006",
  a14: "http://schemas.microsoft.com/office/drawing/2010/main",
  m: "http://schemas.openxmlformats.org/officeDocument/2006/math",
} as const;

/** The namespaces on the root element of slides, layouts and masters. */
export const ROOT_NS = { "xmlns:a": NS.a, "xmlns:r": NS.r, "xmlns:p": NS.p };

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

function clamp(v: number, lo: number, hi: number): number {
  return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : Math.min(hi, Math.max(lo, 0));
}

/** Points to EMU. sx: PowerPoint reads coordinates into 32 bits, so nothing larger is written. */
export function emu(pt: number): number {
  return Math.round(clamp(pt * 12700, -2147483647, 2147483647)) || 0;
}

/** Points to EMU for a width or height, which is never negative. */
export function extent(pt: number): number {
  return Math.max(0, emu(pt));
}

/** Points to hundredths of a point, for type sizes. */
export function hundredths(pt: number): number {
  return Math.round(clamp(pt * 100, 100, 400000));
}

/** A fraction to thousandths of a percent. */
export function pct(f: number): number {
  return Math.round(clamp(f, -100, 100) * 100000) || 0;
}

/** `<a:xfrm>` (or `<p:xfrm>` in a graphic frame). */
export function xfrm(r: Rect, name = "a:xfrm"): string {
  return el(name, null, el("a:off", { x: emu(r.x), y: emu(r.y) }), el("a:ext", { cx: extent(r.w), cy: extent(r.h) }));
}

/** The same place to within a hundredth of a point. */
export function sameRect(a: Rect, b: Rect): boolean {
  return Math.abs(a.x - b.x) < 0.01 && Math.abs(a.y - b.y) < 0.01 && Math.abs(a.w - b.w) < 0.01 && Math.abs(a.h - b.h) < 0.01;
}
