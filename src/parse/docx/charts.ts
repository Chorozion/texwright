/**
 * A native chart (DrawingML) back to a ```chart block: its kind, categories,
 * series, titles and axis limits, from the numbers the chart part caches.
 * Colors are left to the brand. A kind texwright does not draw (radar, stock)
 * becomes a table of its numbers.
 *
 * It reads neither the workbook behind the chart nor anything outside the file.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import type { Block, TableCell } from "../../ast.js";
import type { ChartKind, ChartSpec } from "../../chart.js";
import { attr, deep, kid, kids, local } from "../../ooxml/package.js";
import type { XmlElement } from "../../svg/xml.js";
import type { Losses } from "./losses.js";
import { onOff } from "./styles.js";

const MAX_SERIES = 40;
const MAX_POINTS = 2000;

const KINDS: Record<string, ChartKind> = {
  barChart: "column",
  bar3DChart: "column",
  lineChart: "line",
  line3DChart: "line",
  areaChart: "area",
  area3DChart: "area",
  pieChart: "pie",
  pie3DChart: "pie",
  ofPieChart: "pie",
  doughnutChart: "doughnut",
  scatterChart: "scatter",
};
const OTHERS = /^(radarChart|stockChart|bubbleChart|surfaceChart|surface3DChart)$/;

const words = (e: XmlElement | undefined): string =>
  deep(e, "t")
    .map((t) => t.children.map((c) => (c.type === "text" ? c.value : "")).join(""))
    .join("")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 240);

/** The cached points of a c:cat, c:val, c:xVal or c:tx, by index. */
function points(e: XmlElement | undefined): { values: (string | undefined)[]; format?: string } {
  // Categories on several levels: the innermost names the bars.
  const cache = deep(e, "numCache")[0] ?? deep(e, "strCache")[0] ?? deep(e, "numLit")[0] ?? deep(e, "strLit")[0] ?? deep(e, "lvl")[0];
  const values: (string | undefined)[] = [];
  for (const pt of kids(cache, "pt")) {
    const at = Number(attr(pt, "idx"));
    // sx! The index comes from the file; an array of two billion holes must not.
    if (Number.isInteger(at) && at >= 0 && at < MAX_POINTS) values[at] = (kid(pt, "v")?.children.map((c) => (c.type === "text" ? c.value : "")).join("") ?? "").trim();
  }
  const count = Number(attr(kid(cache, "ptCount"), "val"));
  if (count > values.length && count <= MAX_POINTS) values.length = count;
  const format = kid(cache, "formatCode")
    ?.children.map((c) => (c.type === "text" ? c.value : ""))
    .join("");
  return { values: Array.from(values), ...(format && format !== "General" ? { format } : {}) };
}

const number = (v: string | undefined): number | null => (v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));

interface Read {
  spec: ChartSpec;
  /** All of it is of a kind texwright draws. */
  known: boolean;
}

export function readChart(root: XmlElement): Read | undefined {
  const chart = kid(root, "chart");
  const plot = kid(chart, "plotArea");
  const groups = kids(plot).filter((k) => KINDS[local(k)] || OTHERS.test(local(k)));
  if (!groups.length) return undefined;
  const main = groups.find((g) => /^bar/.test(local(g))) ?? groups[0]!;
  let kind = KINDS[local(main)] ?? "line";
  if (kind === "column" && attr(kid(main, "barDir"), "val") === "bar") kind = "bar";
  const spec: ChartSpec = { kind, categories: [], series: [] };
  const grouping = attr(kid(main, "grouping"), "val");
  if (grouping === "stacked") spec.stacked = true;
  else if (grouping === "percentStacked") spec.stacked = "percent";

  let format: string | undefined;
  for (const g of groups) {
    for (const s of kids(g, "ser")) {
      if (spec.series.length >= MAX_SERIES) break;
      const val = points(kid(s, kind === "scatter" ? "yVal" : "val") ?? kid(s, "yVal"));
      const cat = points(kid(s, kind === "scatter" ? "xVal" : "cat") ?? kid(s, "xVal"));
      format ??= val.format;
      const name = (points(kid(s, "tx")).values[0] ?? words(kid(s, "tx"))) || `Series ${spec.series.length + 1}`;
      if (kind === "scatter") {
        const n = Math.max(val.values.length, cat.values.length);
        const x: number[] = [];
        const y: (number | null)[] = [];
        for (let k = 0; k < n; k++) {
          const v = number(val.values[k]);
          // Words for x mean the points are counted.
          if (v !== null) (x.push(number(cat.values[k]) ?? k + 1), y.push(v));
        }
        spec.series.push({ name, values: y, x });
      } else {
        if (cat.values.length > spec.categories.length) spec.categories = cat.values.map((v, k) => v ?? String(k + 1));
        spec.series.push({ name, values: val.values.map(number), ...(g !== main && KINDS[local(g)] === "line" && kind === "column" ? { as: "line" as const } : {}) });
      }
    }
  }
  if (!spec.series.length) return undefined;
  const longest = Math.max(...spec.series.map((s) => s.values.length));
  if (kind !== "scatter") {
    while (spec.categories.length < longest) spec.categories.push(String(spec.categories.length + 1));
    for (const s of spec.series) while (s.values.length < spec.categories.length) s.values.push(null);
  }

  const title = kid(chart, "title");
  if (title && onOff(kid(chart, "autoTitleDeleted")) !== true) {
    const t = words(title);
    if (t) spec.title = t;
  }
  const values = kids(plot, "valAx");
  const cats = kid(plot, "catAx") ?? kid(plot, "dateAx") ?? (kind === "scatter" ? values[0] : undefined);
  const value = kind === "scatter" ? values[1] : values[0];
  const xl = words(kid(cats, "title"));
  const yl = words(kid(value, "title"));
  if (xl) spec.xLabel = xl;
  if (yl) spec.yLabel = yl;
  const limit = (name: string) => number(attr(kid(value, "scaling", name), "val"));
  const [min, max] = [limit("min"), limit("max")];
  if (min !== null) spec.yMin = min;
  if (max !== null) spec.yMax = max;
  if (deep(main, "dLbls").some((d) => ["showVal", "showPercent"].some((n) => onOff(kid(d, n))))) spec.labels = true;
  if (format) spec.format = format;
  const legend = kid(chart, "legend");
  if (!legend) {
    if (spec.series.length > 1 || kind === "pie" || kind === "doughnut") spec.legend = "none";
  } else {
    const pos = attr(kid(legend, "legendPos"), "val") ?? "r";
    spec.legend = pos === "b" || pos === "t" ? "bottom" : "right";
  }
  return { spec, known: groups.every((g) => !!KINDS[local(g)]) };
}

/** A word as YAML takes it: bare when nothing in it could be read as something else. */
const quote = (s: string): string => (/^[A-Za-z][A-Za-z0-9 _./%()&+-]*$/.test(s) && !/ $|^(true|false|yes|no|on|off|null|none|nan|inf)$/i.test(s) ? s : JSON.stringify(s));

/** The body of a ```chart block. */
export function chartSource(spec: ChartSpec): string {
  const out = [`type: ${spec.kind}`];
  const add = (key: string, v: string | number | boolean | undefined) => {
    if (v !== undefined) out.push(`${key}: ${typeof v === "string" ? quote(v) : v}`);
  };
  add("title", spec.title);
  add("stacked", spec.stacked);
  if (spec.kind !== "scatter") out.push(`x: [${spec.categories.map(quote).join(", ")}]`);
  out.push("series:");
  const seen = new Set<string>();
  const names = spec.series.map((s) => {
    let name = s.name;
    for (let k = 2; seen.has(name); k++) name = `${s.name} (${k})`;
    seen.add(name);
    return name;
  });
  spec.series.forEach((s, i) => {
    const values = spec.kind === "scatter" ? s.values.map((v, k) => `[${s.x?.[k] ?? k + 1}, ${v ?? "null"}]`) : s.values.map((v) => (v === null ? "null" : String(v)));
    out.push(`  ${quote(names[i]!)}: [${values.join(", ")}]`);
  });
  const lines = names.filter((_, i) => spec.series[i]!.as === "line");
  if (lines.length) out.push(`lines: [${lines.map(quote).join(", ")}]`);
  add("x-label", spec.xLabel);
  add("y-label", spec.yLabel);
  add("y-min", spec.yMin);
  add("y-max", spec.yMax);
  if (spec.labels) add("value-labels", true);
  if (spec.format) out.push(`format: ${JSON.stringify(spec.format)}`);
  if (spec.legend) add("legend", spec.legend);
  return out.join("\n");
}

/** The chart as a block: a ```chart, or a table when texwright has no such chart. */
export function chartBlock(root: XmlElement, alt: string, losses: Losses): Block | undefined {
  const r = readChart(root);
  if (!r) return undefined;
  if (r.known) return { t: "CodeBlock", lang: "chart", text: chartSource(r.spec) };
  losses.add("chart");
  const cell = (s: string): TableCell => ({ content: s ? [{ t: "Text", text: s }] : [] });
  const { categories, series, title } = r.spec;
  return {
    t: "Table",
    ...(title || alt ? { caption: [{ t: "Text", text: title || alt }] } : {}),
    align: [null, ...series.map((): "right" => "right")],
    head: [[cell(""), ...series.map((s) => cell(s.name))]],
    body: categories.map((c, k) => [cell(c), ...series.map((s) => cell(s.values[k] === null || s.values[k] === undefined ? "" : String(s.values[k])))]),
  };
}
