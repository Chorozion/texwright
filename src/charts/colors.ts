/**
 * Series colors that can be told apart: by most readers, by readers with red-green color blindness,
 * and on a gray printout.
 *
 * Starts from a palette (a brand's chart colors) and keeps each hue where it is, moving only its
 * lightness, and only as far as the distance to the colors before it demands. The first color is
 * always the palette's own, and a series keeps its color when series are added after it.
 * It does not judge a palette's taste, and leaves colors an author gave a series alone.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import { DEFAULT_BRAND } from "../brand.js";
import type { ChartSpec } from "../chart.js";
import { safeColor } from "../diagram/theme.js";

type Rgb = [number, number, number];
type Lab = [number, number, number];

function toRgb(hex: string): Rgb | undefined {
  let h = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim())?.[1];
  if (!h) return undefined;
  if (h.length === 3) h = h.replace(/./g, "$&$&");
  const lin = (i: number) => {
    const v = parseInt(h!.slice(i, i + 2), 16) / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return [lin(0), lin(2), lin(4)];
}

function toHex(c: Rgb): string {
  return `#${c
    .map((v) => {
      const x = Math.max(0, Math.min(1, v));
      return Math.round((x <= 0.0031308 ? x * 12.92 : 1.055 * x ** (1 / 2.4) - 0.055) * 255)
        .toString(16)
        .padStart(2, "0");
    })
    .join("")}`;
}

/** OKLab, whose distances follow what people see better than RGB or HSL. */
function toLab([r, g, b]: Rgb): Lab {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}

function fromLab([L, a, b]: Lab): Rgb {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s];
}

/** The two common color-blindnesses, simulated at full strength (Machado, Oliveira and Fernandes, 2009). */
const PROTAN = [0.152286, 1.052583, -0.204868, 0.114503, 0.786281, 0.099216, -0.003882, -0.048116, 1.051998];
const DEUTAN = [0.367322, 0.860646, -0.227968, 0.280085, 0.672501, 0.047413, -0.01182, 0.04294, 0.968881];
const see = (m: number[], [r, g, b]: Rgb): Rgb => [0, 3, 6].map((i) => Math.max(0, Math.min(1, m[i] * r + m[i + 1] * g + m[i + 2] * b))) as Rgb;

const apart = (x: Lab, y: Lab) => Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]) * 100;

interface Seen {
  views: Lab[];
  L: number;
}
const seen = (hex: string): Seen => {
  const rgb = toRgb(hex) ?? [0.2, 0.2, 0.2];
  const views = [rgb, see(PROTAN, rgb), see(DEUTAN, rgb)].map(toLab);
  return { views, L: views[0][0] };
};

/** The least distance between two colors over the three ways of seeing (OKLab x 100; under 8 is hard to tell). */
export function colorDistance(a: string, b: string): number {
  const x = seen(a);
  const y = seen(b);
  return Math.min(...x.views.map((v, i) => apart(v, y.views[i])));
}

/** How far apart two colors are in lightness alone, 0 to 100: what is left of them on a gray printout. */
export function grayDistance(a: string, b: string): number {
  return Math.abs(seen(a).L - seen(b).L) * 100;
}

/** Lightness that still reads as a color on the paper: not black, not vanishing. */
const RANGE_LIGHT: [number, number] = [0.32, 0.8];
const RANGE_DARK: [number, number] = [0.52, 0.9];

/** Lightness tried for a color, nearest its own first. */
const SHIFTS = [0, 0.04, -0.04, 0.08, -0.08, 0.12, -0.12, 0.16, -0.16, 0.2, -0.2, 0.25, -0.25, 0.3, -0.3, 0.36, -0.36, 0.42, -0.42];

const cache = new Map<string, string[]>();

/** `count` colors from `palette`, in order, each told apart from those before it. */
export function seriesColors(palette: readonly string[], count: number, dark = false): string[] {
  let base = palette.map((c) => safeColor(c)).filter((c): c is string => !!c && !!toRgb(c)).slice(0, 24);
  if (!base.length) base = DEFAULT_BRAND.colors.chart;
  const key = `${dark} ${base.join(" ")}`;
  const out = cache.get(key) ?? [];
  if (cache.size > 100) cache.clear();
  cache.set(key, out);
  const [low, high] = dark ? RANGE_DARK : RANGE_LIGHT;
  const taken = out.map(seen);
  while (out.length < Math.min(count, 64)) {
    const i = out.length;
    const own = base[i % base.length];
    if (!i) {
      out.push(own);
      taken.push(seen(own));
      continue;
    }
    const [L, a, b] = toLab(toRgb(own)!);
    let best = own;
    let bestScore = -Infinity;
    for (const d of SHIFTS) {
      const l = L + d;
      if (d && (l < low || l > high)) continue;
      // Lighter tints carry less color, or they turn neon.
      const fade = d > 0 ? 1 - d : 1;
      const hex = d ? toHex(fromLab([l, a * fade, b * fade])) : own;
      const s = seen(hex);
      // Neighbors must differ on paper too; colors further back need only be other colors.
      let next = Infinity;
      let near = Infinity;
      let gray = Infinity;
      taken.forEach((t, j) => {
        const gap = Math.min(...s.views.map((v, k) => apart(v, t.views[k])));
        near = Math.min(near, gap);
        if (j === i - 1) next = gap;
        if (j >= i - 2) gray = Math.min(gray, Math.abs(s.L - t.L) * 100 * (j === i - 1 ? 1 : 2));
      });
      const score = 2 * Math.min(next / 12, 1) + Math.min(near / 8, 1) + Math.min(gray / 11, 1) - Math.abs(d) * 0.6;
      if (score > bestScore + 1e-9) {
        bestScore = score;
        best = hex;
      }
    }
    out.push(best);
    taken.push(seen(best));
  }
  return out.slice(0, count);
}

/**
 * The colors a chart is drawn in: one per series, or one per slice of a pie or doughnut.
 * For anything that draws the same chart another way (an Office file), so both agree.
 */
export function chartColors(spec: ChartSpec, palette: readonly string[] = DEFAULT_BRAND.colors.chart, dark = false): string[] {
  if (spec.kind === "pie" || spec.kind === "doughnut") {
    const n = spec.categories.length;
    const colors = seriesColors(palette, Math.min(n, 64), dark);
    return Array.from({ length: n }, (_, i) => colors[i % colors.length]);
  }
  const colors = seriesColors(palette, spec.series.length, dark);
  return spec.series.map((s, i) => safeColor(s.color) ?? colors[i % colors.length]);
}
