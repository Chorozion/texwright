/**
 * A chart in words, for someone who cannot see it: what kind it is, what it shows over what, and
 * for each series its range with the highest and lowest point named.
 * It reports the numbers and draws no conclusion from them.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import type { ChartSpec } from "../chart.js";
import { plainNumber, valueWriter } from "./format.js";

const NAMES: Record<ChartSpec["kind"], string> = { column: "Column chart", bar: "Bar chart", line: "Line chart", area: "Area chart", pie: "Pie chart", doughnut: "Doughnut chart", scatter: "Scatter chart" };

/** Series described one by one; the rest are only counted. */
const DETAILED = 6;

const short = (s: string, max = 60) => {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};

export function describeChart(spec: ChartSpec): string {
  const { series, categories: cats } = spec;
  const values: number[] = [];
  for (const s of series) for (const v of s.values) if (v !== null) values.push(v);
  const write = valueWriter(values, spec.format);
  const kind = spec.stacked === "percent" ? `100 percent stacked ${NAMES[spec.kind].toLowerCase()}` : spec.stacked ? `Stacked ${NAMES[spec.kind].toLowerCase()}` : NAMES[spec.kind];
  const lines = series.filter((s) => s.as === "line");
  const out: string[] = [`${kind}${lines.length ? ` with ${lines.length === 1 ? "a line" : "lines"}` : ""}${spec.title ? `: ${short(spec.title, 160)}` : ""}`.replace(/([^.!?])$/, "$1.")];

  if (spec.kind === "pie" || spec.kind === "doughnut") {
    const parts = cats.map((c, i) => ({ c, v: series[0]?.values[i] ?? 0 })).filter((p) => p.v > 0);
    const unit = Math.max(...parts.map((p) => p.v), 1e-300);
    const total = parts.reduce((s, p) => s + p.v / unit, 0);
    const sorted = [...parts].sort((a, b) => b.v - a.v);
    const say = (p: (typeof parts)[number]) => `${short(p.c)} ${plainNumber((p.v / unit / total) * 100, 1).replace(/\.0$/, "")}%`;
    if (!parts.length) out.push("Every value is zero.");
    else if (parts.length <= 8) out.push(`${parts.length} part${parts.length === 1 ? "" : "s"}: ${sorted.map(say).join(", ")}.`);
    else out.push(`${parts.length} parts, the largest ${sorted.slice(0, 5).map(say).join(", ")}; the smallest ${say(sorted[sorted.length - 1])}.`);
    return out.join(" ");
  }

  const names = series.map((s) => short(s.name, 40)).filter((s) => s);
  const count = series.length > 1 ? `${series.length} series${names.length ? ` (${names.length > 8 ? `${names.slice(0, 8).join(", ")} and ${names.length - 8} more` : names.join(", ")})` : ""}` : (names[0] ?? "One series");
  if (spec.kind === "scatter") {
    let lo = Infinity;
    let hi = -Infinity;
    let k = 0;
    for (const s of series)
      for (const x of s.x ?? []) {
        lo = Math.min(lo, x);
        hi = Math.max(hi, x);
        k++;
      }
    out.push(`${count}, ${k} point${k === 1 ? "" : "s"}${k ? `, ${spec.xLabel ? short(spec.xLabel) : "x"} from ${plainNumber(lo)} to ${plainNumber(hi)}` : ""}.`);
  } else out.push(`${count} over ${cats.length} categor${cats.length === 1 ? "y" : "ies"}${cats.length > 1 ? `, ${short(cats[0])} to ${short(cats[cats.length - 1])}` : cats.length ? `, ${short(cats[0])}` : ""}.`);

  const unit = spec.yLabel ? ` (${short(spec.yLabel)})` : "";
  for (const s of series.slice(0, DETAILED)) {
    let lo = -1;
    let hi = -1;
    s.values.forEach((v, i) => {
      if (v === null) return;
      if (lo < 0 || v < s.values[lo]!) lo = i;
      if (hi < 0 || v > s.values[hi]!) hi = i;
    });
    const who = series.length > 1 ? short(s.name || "Unnamed series", 40) : "Values";
    if (lo < 0) {
      out.push(`${who}: no values.`);
      continue;
    }
    const where = (i: number) => (spec.kind === "scatter" ? ` at ${s.x ? plainNumber(s.x[i]) : i + 1}` : ` (${short(cats[i] ?? "", 40)})`);
    if (s.values[lo] === s.values[hi]) out.push(`${who}${unit}: ${write(s.values[lo]!)}${s.values.filter((v) => v !== null).length > 1 ? " throughout" : where(lo)}.`);
    else out.push(`${who}${unit}: lowest ${write(s.values[lo]!)}${where(lo)}, highest ${write(s.values[hi]!)}${where(hi)}.`);
  }
  if (series.length > DETAILED) out.push(`${series.length - DETAILED} more series.`);
  return out.join(" ");
}
