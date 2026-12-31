/**
 * Charts from data: a ```chart block's body to a picture and the numbers behind it.
 *
 *   renderChart("type: column\nx: [A, B]\ndata: [3, 5]") -> { svg, spec, alt, errors }
 *
 * drawChart draws a ChartSpec from anywhere else (a JSON document, a Mermaid chart). Neither throws,
 * and both are bounded: parse.ts caps series, points and text before anything is measured.
 * Putting the picture into a document is src/transform/diagrams.ts; native Office charts are made
 * from the ChartSpec by the Office writers.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import { DEFAULT_BRAND } from "../brand.js";
import type { ChartSpec } from "../chart.js";
import { esc, n } from "../diagram/svg.js";
import { makeTheme } from "../diagram/theme.js";
import { isDark } from "../diagram/chartkit.js";
import { Lru, memoRender } from "../typeset/cache.js";
import { describeChart } from "./alt.js";
import { chartColors } from "./colors.js";
import { drawBars, drawScatter, drawUpright } from "./draw.js";
import type { Drawn, Look } from "./kit.js";
import { drawRound } from "./round.js";
import { type ParsedChart, parseChart } from "./parse.js";

export { chartColors } from "./colors.js";
export { describeChart } from "./alt.js";
export type { ChartError } from "./parse.js";

export interface ChartOptions {
  /** Series colors in order (a brand's `colors.chart`). */
  palette?: readonly string[];
  /** A diagram theme: default, neutral, forest, dark. */
  theme?: string;
  /** What the fence says: options the body leaves out, width and height. */
  attrs?: Record<string, string>;
  classes?: readonly string[];
  /** Reads a data file the chart names (`data: sales.csv`); without it, such a chart is an error. */
  readFile?: (path: string) => string | undefined;
}

export interface ChartResult extends ParsedChart {
  svg: string;
  alt: string;
}

export interface DrawOptions {
  palette?: readonly string[];
  theme?: string;
  /** Pixels at 96 to the inch: what the chart is laid out for, so its text keeps its size. */
  width?: number;
  height?: number;
}

/** Text width of an ordinary page, which a chart fills. */
const FULL = 600;

const chartCache = new Lru<{ calls: [string, string, string][]; result: ChartResult }>("chart", 128, 300_000);

export function renderChart(body: string, opts: ChartOptions = {}): ChartResult {
  return memoRender(chartCache, body, opts, renderFresh);
}

function renderFresh(body: string, opts: ChartOptions): ChartResult {
  const attrs = opts.attrs ?? {};
  let parsed: ParsedChart;
  try {
    parsed = parseChart(body, attrs, opts.classes, opts.readFile);
  } catch (e) {
    return { svg: "", alt: "", errors: [{ line: 0, col: 0, message: `Internal error while reading the chart: ${(e as Error).message}`, severe: true }] };
  }
  if (!parsed.spec) return { ...parsed, svg: "", alt: "" };
  const width = pixels(attrs.width ?? parsed.width, FULL);
  const height = pixels(attrs.height ?? parsed.height, undefined);
  try {
    const drawn = drawChart(parsed.spec, { ...(opts.palette ? { palette: opts.palette } : {}), ...(opts.theme ? { theme: opts.theme } : {}), ...(width ? { width } : {}), ...(height ? { height } : {}) });
    return { ...parsed, svg: drawn.svg, alt: drawn.alt };
  } catch (e) {
    return { ...parsed, svg: "", alt: "", errors: [...parsed.errors, { line: 0, col: 0, message: `Internal error while drawing the chart: ${(e as Error).message}`, severe: true }] };
  }
}

/** The picture of a chart. */
export function drawChart(spec: ChartSpec, opts: DrawOptions = {}): { svg: string; alt: string; width: number; height: number } {
  const theme = makeTheme(opts.theme);
  const dark = isDark(theme);
  // A theme asked for by name brings its own colors, unless a brand does.
  const palette = opts.palette ?? (opts.theme && theme.name !== "default" ? theme.palette : DEFAULT_BRAND.colors.chart);
  const look: Look = {
    theme,
    colors: chartColors(spec, palette, dark),
    width: Math.max(240, Math.min(1200, opts.width ?? FULL)),
    ...(opts.height ? { height: Math.max(140, Math.min(1600, opts.height)) } : {}),
  };
  const draw: Record<ChartSpec["kind"], (s: ChartSpec, l: Look) => Drawn> = { column: drawUpright, line: drawUpright, area: drawUpright, bar: drawBars, pie: drawRound, doughnut: drawRound, scatter: drawScatter };
  const d = draw[spec.kind](spec, look);
  const w = Math.ceil(d.width);
  const h = Math.ceil(d.height);
  const alt = describeChart(spec);
  const bg = theme.background !== "transparent" ? `<rect width="${n(w)}" height="${n(h)}" fill="${theme.background}"/>` : "";
  return { svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(alt)}">${bg}${d.body}</svg>`, alt, width: w, height: h };
}

const UNITS: Record<string, number> = { px: 1, "": 1, pt: 96 / 72, in: 96, cm: 96 / 2.54, mm: 96 / 25.4, pc: 16, em: 14, rem: 16 };

/** A CSS length in pixels; a percentage of `full`. */
function pixels(v: string | undefined, full: number | undefined): number | undefined {
  const m = /^\s*(\d+\.?\d*|\.\d+)\s*(px|pt|in|cm|mm|pc|em|rem|%|)\s*$/i.exec(v ?? "");
  if (!m) return undefined;
  const x = Number(m[1]);
  if (m[2] === "%") return full && x > 0 ? (full * x) / 100 : undefined;
  return x > 0 ? x * UNITS[m[2].toLowerCase()] : undefined;
}
