/**
 * Native Office charts: a ChartSpec as a chart part (DrawingML charts, ECMA-376 part 1 chapter 21)
 * and the workbook with its numbers, so that "Edit Data" works. Word and PowerPoint use the same
 * two parts; each places the frame itself.
 *
 * For the caller: put `chart` in a part of its own, `workbook` in another, `chartRels(target)` next
 * to the chart, and `chartGraphic(rId)` where the chart goes. Colours come through `paint`, so
 * PowerPoint and Word each decide how a colour refers to their theme.
 *
 * What it doesn't do: axes on a second scale, logarithmic axes, 3-D, trend lines.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import type { ChartSeries, ChartSpec } from "../chart.js";
import { chartColors } from "../charts/colors.js";
import { parseColor } from "../svg/color.js";
import { XLSX_TYPE, type CellValue, columnName, numberFormat, numberText, writeXlsx } from "./xlsx.js";
import { XML_HEAD, el, xmlText } from "./xml.js";

const NS_C = "http://schemas.openxmlformats.org/drawingml/2006/chart";
const NS_A = "http://schemas.openxmlformats.org/drawingml/2006/main";
const NS_R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

export const CHART_TYPE = "application/vnd.openxmlformats-officedocument.drawingml.chart+xml";
export const CHART_REL = `${NS_R}/chart`;
/** Relationship from the chart to its workbook. */
export const WORKBOOK_REL = `${NS_R}/package`;

export interface ChartStyle {
  /** Series colours in order (a brand's `chart` colours). */
  colors: string[];
  /** Titles and value labels; axis labels; grid lines and axes; what the chart sits on. */
  text: string;
  muted: string;
  rule: string;
  background: string;
  /** Points. */
  size: number;
  lang: string;
  /** A colour element for "#rrggbb": `<a:schemeClr .../>` where the theme has it, else `<a:srgbClr .../>`. */
  paint(hex: string): string;
}

export interface ChartParts {
  /** The chart part's XML, with its declaration. */
  chart: string;
  chartType: string;
  /** The .xlsx with the same numbers. */
  workbook: Uint8Array;
  workbookType: string;
}

const SHEET = "Sheet1";

/** The relationships part of a chart; `target` is the workbook as seen from the chart's folder ("../embeddings/x.xlsx"). */
export function chartRels(target: string): string {
  return XML_HEAD + el("Relationships", { xmlns: "http://schemas.openxmlformats.org/package/2006/relationships" }, el("Relationship", { Id: "rId1", Type: WORKBOOK_REL, Target: target }));
}

/** `<a:graphic>` for the frame in a slide or a document; `rid` is the relationship to the chart part. */
export function chartGraphic(rid: string): string {
  return el("a:graphic", { "xmlns:a": NS_A }, el("a:graphicData", { uri: NS_C }, el("c:chart", { "xmlns:c": NS_C, "xmlns:r": NS_R, "r:id": rid })));
}

/** A column of the workbook, as the chart refers to it. */
interface Column {
  heading: string;
  cells: CellValue[];
  /** 0-based column in the sheet. */
  at: number;
}

interface Data {
  /** Categories, or x values shared by a scatter chart's series. */
  first: Column;
  series: { spec: ChartSeries; index: number; y: Column; x: Column }[];
  columns: Column[];
  rows: number;
}

/** The numbers laid out as a sheet: categories in column A, then one column per series. */
function dataOf(spec: ChartSpec): Data {
  const scatter = spec.kind === "scatter";
  const rows = Math.max(1, scatter ? 0 : spec.categories.length, ...spec.series.map((s) => s.values.length));
  const pad = <T extends CellValue>(v: readonly T[], blank: T): T[] => Array.from({ length: rows }, (_, i) => v[i] ?? blank);
  const columns: Column[] = [];
  const add = (heading: string, cells: CellValue[]): Column => {
    const c = { heading, cells, at: columns.length };
    columns.push(c);
    return c;
  };
  const xOf = (s: ChartSeries): CellValue[] => pad(s.x ?? s.values.map((_, i) => i + 1), null);
  const first = scatter ? add(spec.xLabel || "X", xOf(spec.series[0]!)) : add("", pad(spec.categories, ""));
  const series = spec.series.map((s, index) => {
    let x = first;
    if (scatter && index) {
      const own = xOf(s);
      // Series with their own x values bring a column of their own.
      if (own.some((v, i) => v !== first.cells[i])) x = add(`${spec.xLabel || "X"} (${s.name})`, own);
    }
    return { spec: s, index, x, y: add(s.name || `Series ${index + 1}`, pad(s.values, null)) };
  });
  return { first, series, columns, rows };
}

function ref(c: Column, rows: number): string {
  const col = columnName(c.at);
  return `${SHEET}!$${col}$2:$${col}$${rows + 1}`;
}

/** A number column with its cached values, which are what the workbook holds. */
function numbers(tag: string, c: Column, rows: number, format: string): string {
  const pts = c.cells.map((v, i) => (typeof v === "number" ? el("c:pt", { idx: i }, `<c:v>${numberText(v)}</c:v>`) : "")).join("");
  return el(tag, null, el("c:numRef", null, `<c:f>${ref(c, rows)}</c:f>`, el("c:numCache", null, `<c:formatCode>${xmlText(format)}</c:formatCode>`, el("c:ptCount", { val: rows }), pts)));
}

function strings(tag: string, c: Column, rows: number): string {
  const pts = c.cells.map((v, i) => (v === null || v === "" ? "" : el("c:pt", { idx: i }, `<c:v>${xmlText(String(v))}</c:v>`))).join("");
  return el(tag, null, el("c:strRef", null, `<c:f>${ref(c, rows)}</c:f>`, el("c:strCache", null, el("c:ptCount", { val: rows }), pts)));
}

const val = (tag: string, v: string | number): string => el(tag, { val: v });

function fill(style: ChartStyle, hex: string): string {
  return el("a:solidFill", null, style.paint(hex));
}

function line(style: ChartStyle, hex: string, pt: number, round = false): string {
  return el("a:ln", { w: Math.round(pt * 12700), cap: round ? "rnd" : "flat" }, fill(style, hex), round ? "<a:round/>" : "");
}

const NO_LINE = "<a:ln><a:noFill/></a:ln>";

function textProps(style: ChartStyle, hex: string, size: number, o: { bold?: boolean; rotate?: number } = {}): string {
  const rPr = el("a:defRPr", { sz: Math.max(100, Math.round(size * 100)), b: o.bold ? 1 : 0 }, fill(style, hex), '<a:latin typeface="+mn-lt"/>');
  return el("c:txPr", null, el("a:bodyPr", o.rotate === undefined ? null : { rot: o.rotate, vert: "horz" }), "<a:lstStyle/>", el("a:p", null, el("a:pPr", null, rPr), el("a:endParaRPr", { lang: style.lang })));
}

/** A chart or axis title. */
function title(style: ChartStyle, text: string, size: number, o: { bold?: boolean; rotate?: number; color?: string }): string {
  const props = (tag: string, lang?: string): string => el(tag, { ...(lang ? { lang } : {}), sz: Math.max(100, Math.round(size * 100)), b: o.bold ? 1 : 0 }, fill(style, o.color ?? style.text), '<a:latin typeface="+mn-lt"/>');
  const rich = el("c:rich", null, el("a:bodyPr", o.rotate === undefined ? null : { rot: o.rotate, vert: "horz" }), "<a:lstStyle/>", el("a:p", null, el("a:pPr", null, props("a:defRPr")), el("a:r", null, props("a:rPr", style.lang), `<a:t>${xmlText(text)}</a:t>`)));
  return el("c:title", null, el("c:tx", null, rich), val("c:overlay", 0));
}

/** Where value labels go. sx! PowerPoint calls the file damaged when a chart type doesn't know the place, so only these pairs are written. */
type LabelPlace = "outEnd" | "ctr" | "t" | "bestFit" | undefined;

function labels(style: ChartStyle, show: boolean, format: string, place: LabelPlace, o: { percent?: boolean; color?: string } = {}): string {
  const flags = (v: number, p: number): string => val("c:showLegendKey", 0) + val("c:showVal", v) + val("c:showCatName", 0) + val("c:showSerName", 0) + val("c:showPercent", p) + val("c:showBubbleSize", 0);
  if (!show) return el("c:dLbls", null, flags(0, 0));
  return el(
    "c:dLbls",
    null,
    el("c:numFmt", { formatCode: o.percent ? "0%" : format, sourceLinked: 0 }),
    el("c:spPr", null, "<a:noFill/>", NO_LINE),
    textProps(style, o.color ?? style.text, style.size),
    place && val("c:dLblPos", place),
    flags(o.percent ? 0 : 1, o.percent ? 1 : 0),
  );
}

function channels(hex: string): number[] {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
}

/** Whether white text reads better than dark on a colour (WCAG luminance, cut where both contrast alike). */
function isDark(hex: string): boolean {
  const [r, g, b] = channels(hex).map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b < 0.18;
}

/** The colours the drawn chart has (src/charts), one per series or slice, as "#rrggbb": the same chart looks the same in a PDF. */
function markColors(spec: ChartSpec, style: ChartStyle): string[] {
  return chartColors(spec, style.colors.length ? style.colors : undefined).map((c) => {
    const rgb = parseColor(c);
    if (!rgb || rgb === "currentColor") return "#4472c4";
    return `#${[rgb.r, rgb.g, rgb.b].map((v) => Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16).padStart(2, "0")).join("")}`;
  });
}

/** Text that is readable on a filled mark. */
function onFill(style: ChartStyle, hex: string): string {
  const light = isDark(style.text) ? style.background : style.text;
  const dark = isDark(style.text) ? style.text : style.background;
  return isDark(hex) ? light : dark;
}

/** sx! A ChartSpec can come from a JSON document, where only its numbers were checked: anything else of the wrong type is dropped. */
function checked(s: ChartSpec): ChartSpec {
  const text = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v : undefined);
  const { title, xLabel, yLabel, format, legend, ...rest } = s;
  const out: ChartSpec = { ...rest, series: s.series.map(({ color, ...x }) => ({ ...x, ...(text(color) ? { color: color! } : {}) })) };
  for (const [k, v] of Object.entries({ title, xLabel, yLabel, format })) if (text(v)) (out as unknown as Record<string, unknown>)[k] = v;
  if (legend === "right" || legend === "bottom" || legend === "none") out.legend = legend;
  return out;
}

/** The chart part and its workbook. */
export function chartParts(given: ChartSpec, style: ChartStyle): ChartParts {
  const spec = checked(given);
  const data = dataOf(spec);
  const format = numberFormat(spec.format);
  const round = spec.kind === "pie" || spec.kind === "doughnut";
  const drawn = spec.kind === "pie" ? data.series.slice(0, 1) : data.series;
  const plot = round ? roundPlot(spec, style, data, drawn, format) : axisPlot(spec, style, data, format);
  const entries = round ? data.rows : drawn.length;
  const where = spec.legend ?? (entries > 1 ? (round ? "right" : "bottom") : "none");
  const legend = where !== "none" && el("c:legend", null, val("c:legendPos", where === "right" ? "r" : "b"), val("c:overlay", 0), textProps(style, style.text, style.size));
  const chart = el(
    "c:chartSpace",
    { "xmlns:c": NS_C, "xmlns:a": NS_A, "xmlns:r": NS_R },
    val("c:date1904", 0),
    val("c:lang", style.lang),
    val("c:roundedCorners", 0),
    el(
      "c:chart",
      null,
      spec.title ? title(style, spec.title, style.size * 1.2, { bold: true }) : "",
      // Without this a chart with one series puts the series' name on top as a title.
      val("c:autoTitleDeleted", spec.title ? 0 : 1),
      el("c:plotArea", null, "<c:layout/>", plot, el("c:spPr", null, "<a:noFill/>", NO_LINE)),
      legend,
      val("c:plotVisOnly", 1),
      val("c:dispBlanksAs", "gap"),
    ),
    el("c:spPr", null, "<a:noFill/>", NO_LINE),
    textProps(style, style.text, style.size),
    el("c:externalData", { "r:id": "rId1" }, val("c:autoUpdate", 0)),
  );
  const workbook = writeXlsx({
    name: SHEET,
    rows: [data.columns.map((c) => c.heading), ...Array.from({ length: data.rows }, (_, i) => data.columns.map((c) => c.cells[i] ?? null))],
    formats: data.columns.map((c) => (data.series.some((s) => s.y === c) ? format : undefined)),
  });
  return { chart: XML_HEAD + chart, chartType: CHART_TYPE, workbook, workbookType: XLSX_TYPE };
}

type DrawnSeries = Data["series"][number];

/** What every series starts with: its place, its name (a reference to its heading), its look. */
function seriesHead(s: DrawnSeries, spPr: string): string {
  const name = el("c:tx", null, el("c:strRef", null, `<c:f>${SHEET}!$${columnName(s.y.at)}$1</c:f>`, el("c:strCache", null, val("c:ptCount", 1), el("c:pt", { idx: 0 }, `<c:v>${xmlText(s.y.heading)}</c:v>`))));
  return val("c:idx", s.index) + val("c:order", s.index) + name + el("c:spPr", null, spPr);
}

function roundPlot(spec: ChartSpec, style: ChartStyle, data: Data, drawn: DrawnSeries[], format: string): string {
  const colors = markColors(spec, style);
  const doughnut = spec.kind === "doughnut";
  const slices = Array.from({ length: data.rows }, (_, i) => colors[i % colors.length] ?? "#4472c4");
  const ser = drawn.map((s) => {
    // Slices differ in colour, not series; a gap in the background colour keeps them apart.
    const points = slices.map((c, i) => el("c:dPt", null, val("c:idx", i), val("c:bubble3D", 0), el("c:spPr", null, fill(style, c), line(style, style.background, 1.5)))).join("");
    const label = labels(style, !!spec.labels, format, doughnut ? undefined : "outEnd", doughnut ? { color: onFill(style, slices[0]!) } : {});
    return el("c:ser", null, seriesHead(s, fill(style, slices[0]!)), points, label, strings("c:cat", data.first, data.rows), numbers("c:val", s.y, data.rows, format));
  });
  return el(doughnut ? "c:doughnutChart" : "c:pieChart", null, val("c:varyColors", 1), ...ser, labels(style, false, format, undefined), val("c:firstSliceAng", 0), doughnut && val("c:holeSize", 58));
}

const CATEGORY_AXIS = 111111111;
const VALUE_AXIS = 222222222;

function axisPlot(spec: ChartSpec, style: ChartStyle, data: Data, format: string): string {
  const { kind } = spec;
  const scatter = kind === "scatter";
  const horizontal = kind === "bar";
  const colors = markColors(spec, style);
  const stacked = !scatter && kind !== "line" && spec.stacked ? (spec.stacked === "percent" ? "percentStacked" : "stacked") : undefined;
  const axes = val("c:axId", CATEGORY_AXIS) + val("c:axId", VALUE_AXIS);
  // Only columns can share their axes with a line; PowerPoint has no such pair for horizontal bars.
  const asLine = (s: DrawnSeries): boolean => kind === "line" || (s.spec.as === "line" && (kind === "column" || kind === "area"));
  const lines = scatter ? [] : data.series.filter(asLine);
  const others = data.series.filter((s) => !lines.includes(s));
  const off = labels(style, false, format, undefined);
  let out = "";

  if (others.length && !scatter) {
    const ser = others.map((s) => {
      const c = colors[s.index]!;
      // Area charts take no label position at all; stacked bars only one inside.
      const label = labels(style, !!spec.labels, format, kind === "area" ? undefined : stacked ? "ctr" : "outEnd", stacked || kind === "area" ? { color: onFill(style, c) } : {});
      // Areas that lie over each other let the ones behind show through.
      const look = kind === "area" && !stacked && others.length > 1 ? el("a:solidFill", null, seeThrough(style.paint(c))) + line(style, c, 1.5) : fill(style, c);
      return el("c:ser", null, seriesHead(s, look), kind !== "area" && val("c:invertIfNegative", 0), label, strings("c:cat", data.first, data.rows), numbers("c:val", s.y, data.rows, format));
    });
    out +=
      kind === "area"
        ? el("c:areaChart", null, val("c:grouping", stacked ?? "standard"), val("c:varyColors", 0), ...ser, off, axes)
        : el("c:barChart", null, val("c:barDir", horizontal ? "bar" : "col"), val("c:grouping", stacked ?? "clustered"), val("c:varyColors", 0), ...ser, off, val("c:gapWidth", others.length > 1 && !stacked ? 60 : 70), val("c:overlap", stacked ? 100 : 0), axes);
  }
  if (lines.length) {
    const ser = lines.map((s) => {
      const c = colors[s.index]!;
      return el("c:ser", null, seriesHead(s, line(style, c, 2.25, true)), marker(style, c, data.rows > 40 ? 0 : 6), labels(style, !!spec.labels, format, "t"), strings("c:cat", data.first, data.rows), numbers("c:val", s.y, data.rows, format), val("c:smooth", 0));
    });
    out += el("c:lineChart", null, val("c:grouping", "standard"), val("c:varyColors", 0), ...ser, off, val("c:marker", 1), axes);
  }
  if (scatter) {
    const ser = others.map((s) => {
      const c = colors[s.index]!;
      return el("c:ser", null, seriesHead(s, NO_LINE), marker(style, c, 7), labels(style, !!spec.labels, format, "t"), numbers("c:xVal", s.x, data.rows, "General"), numbers("c:yVal", s.y, data.rows, format), val("c:smooth", 0));
    });
    out += el("c:scatterChart", null, val("c:scatterStyle", "lineMarker"), val("c:varyColors", 0), ...ser, off, axes);
  }

  const min = Number.isFinite(spec.yMin) ? spec.yMin : undefined;
  const max = Number.isFinite(spec.yMax) && (min === undefined || spec.yMax! > min) ? spec.yMax : undefined;
  const valueFormat = stacked === "percentStacked" ? "0%" : format;
  const scaling = (reversed: boolean, lo?: number, hi?: number): string => el("c:scaling", null, val("c:orientation", reversed ? "maxMin" : "minMax"), hi !== undefined && val("c:max", hi), lo !== undefined && val("c:min", lo));
  const axis = el("c:spPr", null, "<a:noFill/>", line(style, style.rule, 0.75));
  const grid = el("c:majorGridlines", null, el("c:spPr", null, line(style, style.rule, 0.5)));
  const text = textProps(style, style.muted, style.size);
  const axisTitle = (t: string | undefined, vertical: boolean): string => (t ? title(style, t, style.size, { color: style.muted, ...(vertical ? { rotate: -5400000 } : {}) }) : "");
  const ticks = (place: string): string => val("c:majorTickMark", "none") + val("c:minorTickMark", "none") + val("c:tickLblPos", place);
  const number = (f: string): string => el("c:numFmt", { formatCode: f, sourceLinked: 0 });
  // Horizontal bars list their categories from the top, as the picture and any table do; PowerPoint's
  // own order is from the bottom, so the axis is reversed and the value axis kept below ("max").
  if (scatter) {
    out += el("c:valAx", null, val("c:axId", CATEGORY_AXIS), scaling(false), val("c:delete", 0), val("c:axPos", "b"), axisTitle(spec.xLabel, false), number("General"), ticks("low"), axis, text, val("c:crossAx", VALUE_AXIS), val("c:crosses", "autoZero"), val("c:crossBetween", "midCat"));
  } else {
    out += el("c:catAx", null, val("c:axId", CATEGORY_AXIS), scaling(horizontal), val("c:delete", 0), val("c:axPos", horizontal ? "l" : "b"), axisTitle(spec.xLabel, horizontal), number("General"), ticks("low"), axis, text, val("c:crossAx", VALUE_AXIS), val("c:crosses", "autoZero"), val("c:auto", 1), val("c:lblAlgn", "ctr"), val("c:lblOffset", 100), val("c:noMultiLvlLbl", 0));
  }
  const between = scatter || (kind === "area" && !lines.length) ? "midCat" : "between";
  out += el("c:valAx", null, val("c:axId", VALUE_AXIS), scaling(false, min, max), val("c:delete", 0), val("c:axPos", horizontal ? "b" : "l"), grid, axisTitle(spec.yLabel, !horizontal), number(valueFormat), ticks("nextTo"), el("c:spPr", null, "<a:noFill/>", NO_LINE), text, val("c:crossAx", CATEGORY_AXIS), val("c:crosses", horizontal ? "max" : "autoZero"), val("c:crossBetween", between));
  return out;
}

/** A colour element at 45% opacity. */
function seeThrough(xml: string): string {
  const alpha = '<a:alpha val="45000"/>';
  return xml.endsWith("/>") && !xml.includes("</") ? `${xml.slice(0, -2)}>${alpha}</${/^<([\w:]+)/.exec(xml)![1]}>` : xml.replace(/<\/[\w:]+>$/, (end) => alpha + end);
}

function marker(style: ChartStyle, hex: string, size: number): string {
  if (!size) return el("c:marker", null, val("c:symbol", "none"));
  return el("c:marker", null, val("c:symbol", "circle"), val("c:size", size), el("c:spPr", null, fill(style, hex), line(style, style.background, 0.75)));
}
