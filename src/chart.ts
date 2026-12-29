/**
 * Charts as data. A ```chart block, or a Mermaid pie or xychart, reaches the writers as a picture
 * (the SVG that PDF and HTML show) that also carries its numbers, so PowerPoint and Word can make a
 * native chart someone can edit.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import type { Inline } from "./ast.js";

export const CHART_KINDS = ["column", "bar", "line", "area", "pie", "doughnut", "scatter"] as const;
export type ChartKind = (typeof CHART_KINDS)[number];

export interface ChartSeries {
  name: string;
  /** One per category; null leaves a gap. Scatter: the y values. */
  values: (number | null)[];
  /** Scatter: the x values. */
  x?: number[];
  /** Drawn as a line over columns (a combined chart). */
  as?: "line";
  color?: string;
}

export interface ChartSpec {
  kind: ChartKind;
  title?: string;
  categories: string[];
  series: ChartSeries[];
  stacked?: boolean | "percent";
  xLabel?: string;
  yLabel?: string;
  yMin?: number;
  yMax?: number;
  /** Values written on the marks. */
  labels?: boolean;
  /** Excel's code for how values are written: "0.0", "#,##0", "0%", "$#,##0". */
  format?: string;
  legend?: "right" | "bottom" | "none";
}

/** The attribute of a chart's picture that holds its ChartSpec as JSON. */
export const CHART_ATTR = "chart";

/** The numbers behind a picture, when it is a chart. */
export function chartOf(image: Extract<Inline, { t: "Image" }>): ChartSpec | undefined {
  const raw = image.attr?.attrs?.[CHART_ATTR];
  if (!raw || !image.attr?.classes?.includes("tw-diagram")) return undefined;
  try {
    const c = JSON.parse(raw) as ChartSpec;
    // sx!: a JSON document can carry anything here, so what writers index into is checked.
    const ok = CHART_KINDS.includes(c.kind) && Array.isArray(c.categories) && c.categories.every((s) => typeof s === "string") && Array.isArray(c.series) && c.series.length > 0 && c.series.length <= 64 && c.series.every((s) => typeof s.name === "string" && Array.isArray(s.values) && s.values.every((v) => v === null || Number.isFinite(v)) && (s.x === undefined || (Array.isArray(s.x) && s.x.every((v) => Number.isFinite(v)))));
    return ok ? c : undefined;
  } catch {
    return undefined;
  }
}
