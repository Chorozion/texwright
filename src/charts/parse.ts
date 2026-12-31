/**
 * What a ```chart block says, as a ChartSpec.
 *
 *   type: column                       x: [Q1, Q2, Q3]
 *   title: Revenue                     series:
 *   format: "#,##0"                      2024: [120, 135, 150]
 *   y-label: EUR thousands               2025: [140, 160, 155]
 *
 * The same thing may be a table (first column: the categories), Chart.js or plain records; keys may
 * be spelled the ways models spell them. A mistake is reported at its place and the rest is kept:
 * a value that is no number leaves a gap, a kind nobody knows becomes the nearest one.
 * It does not draw (draw.ts, round.ts), and does not read files or fetch data.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import { AGGREGATES, type Aggregate, askCsv } from "./csvfile.js";
import { CHART_KINDS, type ChartKind, type ChartSeries, type ChartSpec } from "../chart.js";
import { safeColor } from "../diagram/theme.js";
import type { DiagramError } from "../diagram/types.js";
import { closestFix } from "../fixes.js";
import { formatCode } from "./format.js";
import { type At, type ListNode, type MapEntry, type MapNode, type Node, readNodes, readTable, type ScalarNode, tableStart } from "./read.js";

export interface ChartError extends DiagramError {
  /** Something was left out of the chart; otherwise it was read a likely way and drawn. */
  severe: boolean;
}

export interface ParsedChart {
  spec?: ChartSpec;
  errors: ChartError[];
  /** Given in the body rather than on the fence. */
  caption?: string;
  label?: string;
  width?: string;
  height?: string;
}

/** Bounds that keep a hostile chart from costing more than a drawing should. */
export const MAX_SERIES = 40;
export const MAX_POINTS = 10_000;
const MAX_TEXT = 240;

type OptionKey = "kind" | "title" | "x" | "y" | "series" | "xLabel" | "yLabel" | "yMin" | "yMax" | "range" | "stacked" | "labels" | "format" | "legend" | "caption" | "label" | "width" | "height" | "lines" | "names" | "horizontal" | "colors" | "unit" | "ignore";

/** Every spelling of an option, squeezed (lower case, no spaces, dashes or underscores). */
const KEYS: Record<string, OptionKey> = {};
const spell = (key: OptionKey, words: string) => {
  for (const w of words.split(" ")) KEYS[w] = key;
};
spell("kind", "type kind chart charttype chartkind");
spell("title", "title charttitle heading");
spell("x", "x xs categories category xaxis xvalues xcategories xdata labels");
spell("y", "y ys yaxis yvalues ydata");
spell("series", "series data datasets dataset values points rows bars columns csv table slices");
spell("xLabel", "xlabel xtitle xaxislabel xaxistitle xname categorylabel");
spell("yLabel", "ylabel ytitle yaxislabel yaxistitle yname valuelabel valueaxis");
spell("yMin", "ymin min minimum yaxismin");
spell("yMax", "ymax max maximum yaxismax");
spell("range", "yrange range ylim ylimits ydomain domain yscale");
spell("stacked", "stacked stack stacking");
spell("labels", "valuelabels showvalues datalabels showlabels showdatalabels showdata annotate");
spell("format", "format numberformat valueformat yformat tickformat labelformat numfmt");
spell("legend", "legend legendposition showlegend");
spell("caption", "caption");
spell("label", "label id ref anchor");
spell("width", "width");
spell("height", "height");
spell("lines", "line lines lineseries aslines");
spell("names", "names seriesnames");
spell("horizontal", "horizontal orientation direction indexaxis");
spell("colors", "colors colours color colour palette");
spell("unit", "unit units");
spell("ignore", "alt description source note notes comment subtitle grid gridlines options plugins responsive theme style");

const squeeze = (s: string) => s.toLowerCase().replace(/[\s_-]/g, "");

const KIND_WORDS: Record<string, ChartKind> = {
  column: "column", columns: "column", verticalbar: "column", verticalbars: "column", vbar: "column", histogram: "column", combo: "column", combined: "column", mixed: "column", combination: "column", columnline: "column", barline: "column",
  bar: "bar", bars: "bar", horizontalbar: "bar", horizontalbars: "bar", hbar: "bar", barh: "bar",
  line: "line", lines: "line", linechart: "line", spline: "line", curve: "line", timeseries: "line", trend: "line",
  area: "area", areas: "area", filledline: "area",
  pie: "pie", pies: "pie",
  doughnut: "doughnut", donut: "doughnut", ring: "doughnut",
  scatter: "scatter", scatterplot: "scatter", xy: "scatter", points: "scatter", dots: "scatter", bubble: "scatter",
};

/** "100% stacked bar chart" -> kind bar, stacked percent. */
export function kindOf(text: string): { kind?: ChartKind; stacked?: boolean | "percent"; combo: boolean } {
  let w = squeeze(text).replace(/[+&,/]|and(?=line|col)|with(?=line)/g, "").replace(/(chart|graph|plot|diagram)$/, "");
  let stacked: boolean | "percent" | undefined;
  const pct = /percent(age)?|100%?|normali[sz]ed|proportional/;
  if (pct.test(w)) {
    stacked = "percent";
    w = w.replace(pct, "");
  }
  if (/stack(ed)?/.test(w)) {
    stacked ??= true;
    w = w.replace(/stack(ed)?/, "");
  }
  w = w.replace(/^(clustered|grouped|simple|basic|multi)/, "");
  const kind = Object.hasOwn(KIND_WORDS, w) ? KIND_WORDS[w] : undefined;
  return { ...(kind ? { kind } : {}), ...(stacked !== undefined ? { stacked } : {}), combo: /^(combo|combined|mixed|combination|columnline|barline)$/.test(w) };
}

interface ReadNumber {
  value: number | null;
  /** The plain number to write instead, when the text needed cleaning. */
  cleaned?: string;
  prefix?: string;
  suffix?: string;
  bad?: "text" | "infinite";
}

const GAP = /^(|-|–|—|~|null|none|nil|n\/?a|nan|\.nan|missing|undefined|\?|\.{2,3})$/i;
const SUFFIX: Record<string, number> = { k: 1e3, m: 1e6, mn: 1e6, mio: 1e6, million: 1e6, b: 1e9, bn: 1e9, billion: 1e9, t: 1e12, trillion: 1e12 };

/** A cell or value as a number: plain, or written for people ($1,200, 45%, 1.2M). */
export function readNumber(text: string): ReadNumber {
  const s = text.trim();
  if (/^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(s)) {
    const v = Number(s);
    return Number.isFinite(v) ? { value: v === 0 ? 0 : v } : { value: null, bad: "infinite" };
  }
  if (GAP.test(s)) return { value: null };
  if (/^[+-]?\.?inf(inity)?$/i.test(s)) return { value: null, bad: "infinite" };
  if (s.length > 60) return { value: null, bad: "text" };
  const paren = /^\((.+)\)$/.exec(s);
  const m = /^([+\-−–]?)\s*(US\$|[$€£¥₹])?\s*([+\-−]?)(\d[\d,_ \u00a0\u2009\u202f']*(?:\.\d+)?|\.\d+)(e[+-]?\d+)?\s*(%|[a-z]+|[€£¥]|°C?)?$/i.exec(paren ? paren[1] : s);
  if (!m || (m[1] && m[3])) return { value: null, bad: "text" };
  let digits = m[4].trim();
  if (/[^\d.]/.test(digits)) {
    // sx!: 1,5 may be one and a half. Only groups of three are thousands.
    if (!/^\d{1,3}([, _\u00a0\u2009\u202f']\d{3})+(\.\d+)?$/.test(digits) && !/^\d+(_\d+)*(\.\d+)?$/.test(digits)) return { value: null, bad: "text" };
    digits = digits.replace(/[^\d.]/g, "");
  }
  const unit = (m[6] ?? "").toLowerCase();
  const scale = unit && Object.hasOwn(SUFFIX, unit) ? SUFFIX[unit] : 1;
  if (unit && scale === 1 && !/^(%|[€£¥]|°c?)$/.test(unit)) return { value: null, bad: "text" };
  const minus = /[-−–]/.test(m[1] + m[3]) || !!paren;
  const v = Number(digits + (m[5] ?? "")) * scale * (minus ? -1 : 1);
  if (!Number.isFinite(v)) return { value: null, bad: "infinite" };
  const value = Number(v.toPrecision(15));
  return { value, cleaned: String(value), ...(m[2] ? { prefix: m[2] } : {}), ...(scale === 1 && m[6] ? { suffix: m[6] } : {}) };
}

/** Columns with names: what a table and a list of records both come down to. */
interface Frame {
  names: ScalarNode[];
  rows: (Node | undefined)[][];
}

interface RawSeries {
  name: string;
  at: At;
  values: Node[];
  x?: Node[];
  as?: string;
  asAt?: ScalarNode;
  color?: string;
}

const isMap = (n: Node | undefined): n is MapNode => n?.t === "map";
const isList = (n: Node | undefined): n is ListNode => n?.t === "list";
const isScalar = (n: Node | undefined): n is ScalarNode => n?.t === "scalar";

/** Where a chart names its data file, and what such a file is called. */
const FILE_KEYS = /^(data|csv|file|datafile|source|src|series|dataset)$/;
const DATA_FILE = /^[^\n,|]+\.(csv|tsv|tab|txt|xlsx?|ods|numbers)$/i;

class ChartReader {
  readonly errors: ChartError[] = [];
  readonly opt = new Map<OptionKey, { node: Node; at: At; key: string }>();
  categories?: ScalarNode[];
  frame?: Frame;
  raw: RawSeries[] = [];
  /** Units seen on the numbers, to write them the same way. */
  private units = new Map<string, number>();
  private numbers = 0;
  private points = 0;
  private clipped = false;
  /** Cells of a table are written for people, so $1,200 there is no mistake. */
  private lenient = false;

  /** Data under "line:": drawn as lines over the rest. */
  private overlays: Node[] = [];

  say(at: At, message: string, hint?: string, fix?: { old: string; new: string } | false, severe = false): void {
    if (this.errors.length < 200) this.errors.push({ line: at.line, col: at.col, message, severe, ...(hint ? { hint } : {}), ...(fix && fix.old && fix.old !== fix.new && !fix.old.includes("\n") ? { fix } : {}) });
  }

  text(n: Node | undefined): string | undefined {
    if (isScalar(n)) return clip(n.text);
    if (isMap(n)) {
      // Chart.js and friends: title: {text: ...}
      const t = n.entries.find((e) => /^(text|label|title|name|display)$/i.test(e.key) && isScalar(e.value) && !/^(true|false)$/.test(e.value.text));
      return t ? this.text(t.value) : undefined;
    }
    return undefined;
  }

  flag(n: Node | undefined): boolean | undefined {
    if (!isScalar(n)) return undefined;
    if (/^(true|yes|on|1|show|all|always)$/i.test(n.text)) return true;
    if (/^(false|no|off|0|none|hide|hidden|never)$/i.test(n.text)) return false;
    return undefined;
  }

  /** A list, or text with commas where a list was meant. */
  list(n: Node | undefined): Node[] | undefined {
    if (isList(n)) return n.items;
    if (!isScalar(n) || n.block) return undefined;
    if (!n.text.includes(",") || n.quoted) return undefined;
    const out: ScalarNode[] = [];
    let from = 0;
    for (const part of n.raw.split(",")) {
      const text = part.trim();
      out.push({ t: "scalar", text: text.replace(/^(["'])(.*)\1$/, "$2"), raw: text, line: n.line, col: n.col + from + (part.length - part.trimStart().length) });
      from += part.length + 1;
    }
    return out;
  }

  // ------------------------------------------------------------ options

  options(map: MapNode): void {
    for (const e of map.entries) this.option(e.key, e.value, e);
  }

  option(key: string, node: Node, at: At): void {
    const w = squeeze(key);
    let k: OptionKey | undefined = Object.hasOwn(KEYS, w) ? KEYS[w] : undefined;
    if (!k && Object.hasOwn(KIND_WORDS, w) && !isScalar(node)) k = "series";
    if (!k) {
      const near = closestFix(w, Object.keys(KEYS).filter((x) => x.length > 2), w.length < 5 ? 1 : 2);
      const known = "Options are type, title, x, series, x-label, y-label, y-min, y-max, stacked, labels, format and legend";
      this.say(at, `Unknown chart option "${clip(key, 40)}"`, near ? `Did you mean "${near.replacement}"? ${known}` : known, near && { old: key, new: near.replacement });
      if (!near) return;
      k = KEYS[near.replacement];
    }
    if (k === "ignore") {
      if (w === "options" || w === "plugins") this.nested(node);
      return;
    }
    // "labels" is the value labels when it is a yes or no, and the categories when it is a list.
    if (k === "x" && w === "labels" && isScalar(node) && !node.text.includes(",")) k = "labels";
    if (k === "labels" && (isList(node) || (isScalar(node) && node.text.includes(",") && this.flag(node) === undefined))) k = "x";
    if (k === "lines" && !isScalar(node) && !(isList(node) && node.items.every((x) => isScalar(x) && readNumber(x.text).bad))) {
      this.overlays.push(node);
      return;
    }
    if (k === "x" && isMap(node)) return this.axis(node, "x");
    if (k === "y" && isMap(node) && node.entries.some((e) => /^(title|label|name|min|max|range|format|unit|domain|values|data|begin.*|start|end|text)$/i.test(e.key))) return this.axis(node, "y");
    if (k === "y" && (isList(node) || isMap(node)) && !this.opt.has("series")) k = "series";
    if (k === "stacked" && isScalar(node) && node.text === "") return;
    const had = this.opt.get(k);
    if (had && had.key !== "fence") {
      if (k === "series" && isMap(had.node) && isMap(node)) {
        had.node.entries.push(...node.entries);
        return;
      }
      this.say(at, `"${clip(key, 40)}" is given twice (also on line ${had.at.line + 1} of the chart)`, "Keep one of them; the first is used");
      return;
    }
    this.opt.set(k, { node, at, key });
  }

  private axis(node: MapNode, which: "x" | "y"): void {
    for (const e of node.entries) {
      const w = squeeze(e.key);
      if (/^(title|label|name|text)$/.test(w)) this.option(`${which}label`, e.value, e);
      else if (/^(labels|categories|data|values)$/.test(w)) this.option(which === "x" ? "categories" : "series", e.value, e);
      else if (which === "y" && /^(min|beginat|start)$/.test(w)) this.option("ymin", e.value, e);
      else if (which === "y" && /^(max|end)$/.test(w)) this.option("ymax", e.value, e);
      else if (which === "y" && /^(range|domain|limits)$/.test(w)) this.option("yrange", e.value, e);
      else if (which === "y" && /^(format|numberformat|unit)$/.test(w)) this.option(e.key, e.value, e);
    }
  }

  /** Chart.js options: the few that say something about the chart. */
  private nested(node: Node): void {
    if (!isMap(node)) return;
    for (const e of node.entries) {
      const w = squeeze(e.key);
      if (w === "title" || w === "legend" || w === "indexaxis") this.option(e.key, e.value, e);
      else if (w === "plugins") this.nested(e.value);
      else if (w === "scales" && isMap(e.value)) {
        for (const a of e.value.entries) {
          if (!isMap(a.value) || !/^[xy]$/i.test(a.key)) continue;
          for (const o of a.value.entries) if (/^(title|min|max)$/i.test(o.key)) this.axis({ ...a.value, entries: [o] }, a.key.toLowerCase() as "x" | "y");
          const st = a.value.entries.find((o) => /^stacked$/i.test(o.key));
          if (st && !this.opt.has("stacked")) this.option("stacked", st.value, st);
        }
      }
    }
  }

  // ------------------------------------------------------------ data

  /** What `series`/`data` holds, in any of its shapes, as raw series. */
  data(node: Node): void {
    if (isScalar(node)) {
      const list = this.list(node);
      if (list) this.raw.push({ name: "", at: node, values: list });
      else if (node.block) {
        const lines = node.text.split("\n");
        const first = lines.findIndex((l) => l.trim());
        if (first >= 0) this.table(lines, first, node.line);
      } else if (node.text) {
        if (!readNumber(node.text).bad) this.raw.push({ name: "", at: node, values: [node] });
        else this.say(node, `The data is text ("${clip(node.text, 40)}"), not numbers`, "Write numbers in brackets, for example  data: [12, 18, 9]", false, true);
      }
      return;
    }
    if (isMap(node)) return this.mapData(node);
    const items = node.items;
    if (!items.length) return;
    // A null among the numbers does not make a list something else.
    if (items.every(isScalar)) {
      this.raw.push({ name: "", at: node, values: items });
      return;
    }
    const maps = items.filter(isMap);
    if (maps.length === items.length) {
      if (maps.some((m) => m.entries.some((e) => isList(e.value) || isMap(e.value)) || m.entries.some((e) => /^(values|data|points)$/i.test(e.key)))) {
        for (const m of maps) this.seriesMap(m);
      } else this.records(maps);
      return;
    }
    const lists = items.filter(isList);
    if (lists.length === items.length) {
      if (lists.every((l) => l.items.every(isScalar))) {
        const kind = this.kindWord();
        // [[1, 2], [3, 4]] is points, or rows with a name in front; without one, a series each.
        const named = lists.every((l) => isScalar(l.items[0]) && !!readNumber(l.items[0].text).bad);
        const pairs = lists.every((l) => l.items.length === 2);
        if (kind === "scatter" && pairs) this.raw.push({ name: "", at: node, values: lists.map((l) => l.items[1]), x: lists.map((l) => l.items[0]) });
        else if (named || (isScalar(lists[0].items[0]) && lists[0].items.some((c) => isScalar(c) && !!readNumber(c.text).bad))) this.setFrame(lists.map((l) => l.items as ScalarNode[]));
        else if (pairs && !this.categories && lists.length > 2) this.setFrame(lists.map((l) => l.items as ScalarNode[]), false);
        else for (const l of lists) this.raw.push({ name: "", at: l, values: l.items });
        return;
      }
    }
    // Mixed: keep the parts that make sense.
    const good = items.filter(isScalar);
    if (good.length) this.raw.push({ name: "", at: node, values: good });
    for (const m of maps) this.seriesMap(m);
    const odd = items.find((x) => !isScalar(x) && !isMap(x));
    if (odd) this.say(odd, "The data mixes numbers and lists", "Give each series a name and one list of numbers", false, true);
  }

  private mapData(node: MapNode): void {
    const known = (e: { key: string }) => /^(labels|datasets|categories|series|x|columns|rows)$/i.test(e.key);
    // Chart.js: data: {labels: [...], datasets: [...]}
    if (node.entries.some((e) => /^(labels|datasets|categories|series)$/i.test(e.key) && !isScalar(e.value)) || (node.entries.some(known) && node.entries.some((e) => /^(y|values)$/i.test(e.key)))) {
      const kept = this.opt.get("series");
      this.opt.delete("series");
      for (const e of node.entries) this.option(e.key, e.value, e);
      const inner = this.opt.get("series");
      if (inner && inner !== kept) {
        this.takeX();
        this.data(inner.node);
      }
      return;
    }
    if (node.entries.some((e) => /^(values|data|points)$/i.test(e.key) && isList(e.value))) return this.seriesMap(node);
    const scalars = node.entries.filter((e) => isScalar(e.value) && !this.list(e.value));
    // {Chrome: 64, Safari: 19}: categories and their values.
    if (scalars.length === node.entries.length) {
      if (!this.categories) this.categories = node.entries.map((e) => keyScalar(e));
      this.raw.push({ name: "", at: node, values: node.entries.map((e) => e.value) });
      return;
    }
    // {2024: {Q1: 1, Q2: 2}, 2025: {...}}
    const inner = node.entries.filter((e) => isMap(e.value) && (e.value as MapNode).entries.every((x) => isScalar(x.value)) && !(e.value as MapNode).entries.some((x) => /^(values|data|points|y)$/i.test(x.key)));
    if (inner.length === node.entries.length) {
      const cats = this.categories ?? [];
      const at = new Map(cats.map((c, i) => [c.text, i]));
      for (const e of inner)
        for (const x of (e.value as MapNode).entries)
          if (!at.has(x.key)) {
            at.set(x.key, cats.length);
            cats.push(keyScalar(x));
          }
      this.categories = cats;
      for (const e of inner) {
        const values: Node[] = cats.map(() => ({ t: "scalar", text: "", raw: "", line: e.line, col: e.col }));
        for (const x of (e.value as MapNode).entries) values[at.get(x.key)!] = x.value;
        this.raw.push({ name: e.key, at: e, values });
      }
      return;
    }
    for (const e of node.entries) {
      const list = this.list(e.value);
      if (list) this.named(e.key, e, list);
      else if (isMap(e.value)) this.seriesMap(e.value, e.key, e);
      else if (isScalar(e.value) && !e.value.text) this.say(e, `Series "${clip(e.key, 40)}" has no values`, "Write its numbers in brackets: [12, 18, 9]", false, true);
      else if (isScalar(e.value)) this.raw.push({ name: e.key, at: e, values: [e.value] });
    }
  }

  /** A named list: numbers, or for a scatter [[x, y], ...]. */
  private named(name: string, at: At, list: Node[], extra: Partial<RawSeries> = {}): void {
    const pairs = list.length > 0 && list.every((v) => (isList(v) && v.items.length >= 2) || isMap(v));
    if (!pairs) {
      this.raw.push({ name, at, values: list, ...extra });
      return;
    }
    const pick = (v: Node, i: number, key: RegExp): Node => (isList(v) ? v.items[i] : ((v as MapNode).entries.find((e) => key.test(e.key))?.value ?? (v as MapNode).entries[i]?.value ?? { t: "scalar", text: "", raw: "", line: v.line, col: v.col }));
    this.raw.push({ name, at, x: list.map((v) => pick(v, 0, /^(x|t|date|category|label|name)$/i)), values: list.map((v) => pick(v, 1, /^(y|value|v)$/i)), ...extra });
  }

  private seriesMap(m: MapNode, name = "", at: At = m): void {
    const get = (re: RegExp) => m.entries.find((e) => re.test(e.key))?.value;
    const values = get(/^(values|data|y|points|ys)$/i);
    const x = get(/^(x|xs)$/i);
    const title = this.text(get(/^(name|label|title|series|id)$/i)) ?? name;
    const type = get(/^(type|kind|as|mark|render)$/i);
    const color = this.text(get(/^(color|colour|backgroundcolor|bordercolor|fill|stroke)$/i));
    const list = values && (this.list(values) ?? (isScalar(values) && values.text ? [values] : undefined));
    if (!list) {
      if (isMap(values)) {
        const before = this.raw.length;
        this.mapData(values);
        for (const r of this.raw.slice(before)) r.name ||= title;
        return;
      }
      // {Alpha: [1, 2]} in a list: the key is the name.
      const own = m.entries.filter((e) => this.list(e.value));
      if (own.length) for (const e of own) this.named(e.key, e, this.list(e.value)!);
      else this.say(at, title ? `Series "${clip(title, 40)}" has no values` : "This series has no values", "Write a series as  name: Sales  and  values: [12, 18, 9]", false, true);
      return;
    }
    const xs = x && this.list(x);
    this.named(title, at, list, {
      ...(xs ? { x: xs } : {}),
      ...(isScalar(type) ? { as: type.text, asAt: type } : {}),
      ...(color ? { color } : {}),
    });
  }

  private records(maps: MapNode[]): void {
    const names: ScalarNode[] = [];
    const index = new Map<string, number>();
    for (const m of maps)
      for (const e of m.entries)
        if (!index.has(e.key) && names.length < 200) {
          index.set(e.key, names.length);
          names.push(keyScalar(e));
        }
    const rows = maps.map((m) => {
      const row: (Node | undefined)[] = names.map(() => undefined);
      for (const e of m.entries) {
        const i = index.get(e.key);
        if (i !== undefined) row[i] = e.value;
      }
      return row;
    });
    this.frame = { names, rows };
  }

  table(lines: string[], first: number, shift = 0): void {
    const t = readTable(lines, first);
    if (shift) for (const r of t.rows) for (const c of r) c.line += shift;
    this.lenient = true;
    this.setFrame(t.rows);
  }

  /** Columns of a CSV file beside the document. The entries that name the file and its columns are taken out of `map`. */
  file(map: MapNode, read: ((path: string) => string | undefined) | undefined): void {
    const from = map.entries.find((e) => FILE_KEYS.test(squeeze(e.key)) && isScalar(e.value) && DATA_FILE.test(e.value.text));
    if (!from || !isScalar(from.value)) return;
    const name = from.value.text;
    const at = from.value;
    const taken = new Set<MapEntry>([from]);
    const take = (keys: RegExp): MapEntry | undefined => {
      const e = map.entries.find((x) => !taken.has(x) && keys.test(squeeze(x.key)));
      if (e) taken.add(e);
      return e;
    };
    const one = (e: MapEntry | undefined): string | undefined => (e && isScalar(e.value) && e.value.text.trim() ? e.value.text.trim() : undefined);
    const xn = take(/^(x|category|categories|xaxis|xcolumn)$/)?.value;
    const x = xn && isScalar(xn) && xn.text.trim() ? xn.text.trim() : undefined;
    const yn = take(/^(y|ys|values|value|yaxis|ycolumn|ycolumns|columns)$/)?.value;
    const y = yn && (this.list(yn) ?? [yn]).flatMap((n) => (isScalar(n) && n.text.trim() ? [n.text.trim()] : []));
    const bn = take(/^(series|by|group|groupby|split|splitby|hue)$/)?.value;
    const by = bn && isScalar(bn) && bn.text.trim() ? bn.text.trim() : undefined;
    const how = take(/^(aggregate|agg|aggregation|aggfunc|combine)$/);
    map.entries = map.entries.filter((e) => !taken.has(e));
    this.fromFile = true;
    const word = one(how)?.toLowerCase().replace(/^(average|avg)$/, "mean").replace(/^total$/, "sum") as Aggregate | undefined;
    if (how && !AGGREGATES.includes(word!)) this.say(how, `"${clip(one(how) ?? "", 40)}" is not a way to put rows together; they are added up`, `One of ${AGGREGATES.join(", ")}`, false, true);
    if (/\.(xlsx?|ods|numbers)$/i.test(name)) return this.say(at, `${clip(name, 80)} is a spreadsheet; charts read CSV files`, "Save the sheet as CSV and name that file", false, true);
    const text = read?.(name);
    if (text === undefined) return this.say(at, `Cannot read ${clip(name, 80)}`, read ? "Give the path from the document's folder; files outside it are not read" : "No files can be read here; put the rows in the chart block", false, true);
    const kind = map.entries.find((e) => KEYS[squeeze(e.key)] === "kind")?.value;
    const r = askCsv(text, name.replace(/^.*[\\/]/, ""), { ...(x ? { x } : {}), ...(y?.length ? { y } : {}), ...(by ? { by } : {}), ...(word && AGGREGATES.includes(word) ? { aggregate: word } : {}), scatter: isScalar(kind) && kindOf(kind.text).kind === "scatter" }, readNumber);
    // A misspelt column is marked where it is written, not at the file's name.
    const asked = [xn, bn, ...(yn ? (this.list(yn) ?? [yn]) : [])];
    for (const p of r.problems) {
      const n = p.column === undefined ? undefined : asked.find((v): v is ScalarNode => isScalar(v) && v.text.trim() === p.column);
      this.say(n ?? at, p.message, p.hint, n && p.near ? { old: n.raw, new: p.near } : false, p.severe ?? false);
    }
    this.lenient = true;
    const node = (s: string): ScalarNode => ({ t: "scalar", text: s, raw: s, line: at.line, col: at.col });
    if (r.categories.length) this.categories = r.categories.map(node);
    for (const s of r.series) this.raw.push({ name: s.name, at, values: s.values.map(node), ...(s.x ? { x: s.x.map(node) } : {}) });
    const label = (k: "xLabel" | "yLabel", s: string | undefined) => {
      if (s && !map.entries.some((e) => KEYS[squeeze(e.key)] === k)) this.opt.set(k, { node: node(s), at, key: "fence" });
    };
    if (isScalar(kind) && /pie|doughnut|donut/i.test(kind.text)) return;
    label("yLabel", r.yName);
    if (r.series.some((s) => s.x)) label("xLabel", r.xName);
  }

  /** The numbers came from a file, so an error in it is not at a cell of the block. */
  fromFile = false;

  private setFrame(rows: ScalarNode[][], maybeHeader = true): void {
    if (!rows.length) return;
    const head = rows[0];
    const num = (c: ScalarNode) => !!c.text && !readNumber(c.text).bad;
    const years = (r: ScalarNode[]) => r.slice(1).every((c) => /^(19|20)\d\d$/.test(c.text));
    const header = maybeHeader && head.length > 0 && (!head[0].text || !head.slice(1).every(num) || (years(head) && rows.length > 1 && !years(rows[1]) && !num(head[0])));
    const width = Math.min(Math.max(...rows.slice(0, 5000).map((r) => r.length)), 200);
    const blank = { ...rows[0][0] ?? { t: "scalar" as const, line: 0, col: 0 }, text: "", raw: "" };
    const names = Array.from({ length: width }, (_, i) => (header ? (head[i] ?? blank) : blank));
    const body = header ? rows.slice(1) : rows;
    body.forEach((r) => {
      if (r.length > width || (header && r.length > head.length)) this.say(r[Math.min(head.length, r.length - 1)], `This row has ${r.length} cells but the header has ${head.length}`, this.lenient ? 'Put a cell with commas in double quotes: "1,200"' : "Give every row as many cells as the header", false, true);
    });
    this.frame = { names, rows: header ? body.map((r) => r.slice(0, head.length)) : body };
  }

  /** A frame's columns as categories and series, choosing by the x and y options when they name columns. */
  private useFrame(f: Frame, kind: ChartKind | undefined): void {
    const find = (name: string) => f.names.findIndex((n) => squeeze(n.text) === squeeze(name));
    const wanted = (k: "x" | "y"): number[] => {
      const o = this.opt.get(k);
      if (!o) return [];
      const names = isList(o.node) ? o.node.items : (this.list(o.node) ?? [o.node]);
      const cols = names.map((n) => (isScalar(n) ? find(n.text) : -1));
      if (!cols.length || cols.some((c) => c < 0)) return [];
      this.opt.delete(k);
      return cols;
    };
    const numeric = (c: number) => {
      let ok = 0;
      let bad = 0;
      for (const r of f.rows) {
        const v = r[c];
        if (!isScalar(v) || !v.text) continue;
        if (readNumber(v.text).bad) bad++;
        else ok++;
      }
      return ok > 0 && ok >= bad;
    };
    const xs = wanted("x");
    const ys = wanted("y");
    const all = f.names.map((_, i) => i);
    let x = xs[0] ?? all.find((c) => !ys.includes(c)) ?? -1;
    let names = -1;
    if (xs[0] === undefined) {
      // Records may give the name after the numbers; a table has it first.
      const text = all.find((c) => !ys.includes(c) && !numeric(c));
      if (kind === "scatter") {
        const nums = all.filter((c) => !ys.includes(c) && numeric(c));
        if (text !== undefined && nums.length >= (ys.length ? 1 : 2)) names = text;
        x = nums[0] ?? x;
      } else if (text !== undefined && !this.lenient) x = text;
      else if (f.names.length === 1) x = -1;
    }
    const cols = ys.length ? ys : all.filter((c) => c !== x && c !== names && (numeric(c) || this.lenient || f.rows.some((r) => isScalar(r[c]) && (r[c] as ScalarNode).text)));
    const at = f.names[0] ?? { line: 0, col: 0 };
    const nodes = (c: number): Node[] => f.rows.map((r) => r[c] ?? { t: "scalar", text: "", raw: "", line: r.find((v) => v)?.line ?? at.line, col: r.find((v) => v)?.col ?? at.col });
    if (kind === "scatter") {
      if (names >= 0) this.categories = nodes(names) as ScalarNode[];
      for (const c of cols) this.raw.push({ name: f.names[c].text, at: f.names[c], values: nodes(c), x: nodes(x) });
      if (x >= 0 && f.names[x].text && !this.opt.has("xLabel")) this.opt.set("xLabel", { node: f.names[x], at, key: "fence" });
      return;
    }
    if (x >= 0 && !this.categories) this.categories = nodes(x).filter(isScalar);
    for (const c of cols) this.raw.push({ name: f.names[c].text, at: f.names[c], values: nodes(c) });
    if (!cols.length) this.say(at, "The table has no column of numbers", "The first column is the categories; the others are the series", false, true);
  }

  /** The categories option, when it is a list; text there names the axis instead. */
  private takeX(): void {
    const o = this.opt.get("x");
    if (!o || this.categories) return;
    const list = this.list(o.node);
    if (list) {
      this.categories = list.map((n) => (isScalar(n) ? n : { t: "scalar", text: "", raw: "", line: n.line, col: n.col }));
      this.opt.delete("x");
    }
  }

  private kindWord(): ChartKind | undefined {
    const o = this.opt.get("kind");
    return o && isScalar(o.node) ? kindOf(o.node.text).kind : undefined;
  }

  // ------------------------------------------------------------ the spec

  number(n: Node | undefined, what: string): number | null {
    if (!n || !isScalar(n)) {
      if (n) this.say(n, `A number is missing ${what}`, "Each value is one number", false, true);
      return null;
    }
    const r = readNumber(n.text);
    if (r.bad) {
      const shown = clip(n.text, 40);
      this.say(n, r.bad === "infinite" ? `"${shown}" is too large to draw ${what}` : `"${shown}" is not a number ${what}`, r.bad === "infinite" ? "Use a finite number, or null for a gap" : "Write a plain number such as 1200 or 4.5, or null for a gap", false, true);
      return null;
    }
    if (r.value !== null) this.numbers++;
    const unit = r.prefix ? `<${r.prefix}` : r.suffix ? `>${r.suffix}` : "";
    if (unit) this.units.set(unit, (this.units.get(unit) ?? 0) + 1);
    if (r.cleaned !== undefined && !this.lenient) {
      const code = unitCode(unit);
      this.say(n, `"${clip(n.text, 40)}" is read as ${r.cleaned} ${what}`, code ? `Write the plain number, and  format: '${code}'  for the unit` : "Write numbers without separators or letters", { old: n.raw, new: r.cleaned });
    }
    return r.value;
  }

  spec(): ChartSpec | undefined {
    const o = (k: OptionKey) => this.opt.get(k);
    // ---- kind
    let kind: ChartKind | undefined;
    let stacked: boolean | "percent" | undefined;
    let combo = false;
    const ko = o("kind");
    const kt = this.text(ko?.node);
    if (ko && kt) {
      const k = kindOf(kt);
      kind = k.kind;
      stacked = k.stacked;
      combo = k.combo;
      if (squeeze(kt).startsWith("bubble")) this.say(ko.node, "Bubble sizes are not drawn; this is a scatter chart", "Use type: scatter");
      if (!kind && !(k.stacked && /^(stacked|percent)/i.test(kt))) {
        const near = closestFix(squeeze(kt).replace(/chart$/, ""), Object.keys(KIND_WORDS), 2);
        kind = near ? KIND_WORDS[near.replacement] : undefined;
        this.say(ko.node, `"${clip(kt, 40)}" is not a chart type; ${kind ? `drawn as ${kind}` : "drawn as columns"}`, `Types: ${CHART_KINDS.join(", ")} (column stands, bar lies)`, isScalar(ko.node) && kind ? { old: ko.node.raw, new: kind } : false, true);
      }
    }
    const hz = o("horizontal");
    if (hz && isScalar(hz.node)) {
      const h = this.flag(hz.node) ?? (/^(horizontal|h|y|row)/i.test(hz.node.text) ? true : /^(vertical|v|x|col)/i.test(hz.node.text) ? false : undefined);
      if (h === true && (!kind || kind === "column")) kind = "bar";
      if (h === false && kind === "bar") kind = "column";
    }

    // ---- data
    this.takeX();
    const so = o("series");
    if (so && !this.frame) this.data(so.node);
    if (!this.raw.length && !this.frame) {
      const y = o("y");
      const list = y && this.list(y.node);
      if (list) {
        this.raw.push({ name: "", at: y.at, values: list });
        this.opt.delete("y");
      }
    }
    if (this.frame) this.useFrame(this.frame, kind);
    for (const n of this.overlays) {
      const from = this.raw.length;
      this.data(n);
      for (const r of this.raw.slice(from)) r.as ??= "line";
    }
    // Series given with their own x: a scatter, or categories in another place.
    if (!kind && this.raw.some((r) => r.x?.length && r.x.every((n) => isScalar(n) && !!n.text && !readNumber(n.text).bad))) kind = "scatter";
    kind ??= "column";
    if (kind !== "scatter" && !this.categories) {
      const x = this.raw.find((r) => r.x)?.x;
      if (x) this.categories = x.filter(isScalar);
    }

    const st = o("stacked");
    if (st && isScalar(st.node)) {
      const f = this.flag(st.node);
      if (/percent|100|normal|full|%/i.test(st.node.text)) stacked = "percent";
      else if (f !== undefined) stacked = f ? (stacked ?? true) : false;
      else stacked = true;
    }

    if (this.raw.length > MAX_SERIES) {
      this.say(this.raw[MAX_SERIES].at, `The chart has ${this.raw.length} series; only the first ${MAX_SERIES} are drawn`, "Combine the small ones, or make several charts", false, true);
      this.raw.length = MAX_SERIES;
    }

    // ---- lengths
    const pie = kind === "pie" || kind === "doughnut";
    let cats = this.categories?.map((c) => clip(c.text));
    if (kind !== "scatter") {
      const longest = Math.max(0, ...this.raw.map((r) => r.values.length));
      if (!cats) cats = pie && this.raw.length > 1 && longest === 1 ? this.raw.map((r) => clip(r.name)) : Array.from({ length: longest }, (_, i) => String(i + 1));
      if (pie && this.raw.length > 1 && longest === 1 && cats.length === this.raw.length) this.raw = [{ name: "", at: this.raw[0].at, values: this.raw.map((r) => r.values[0]) }];
      const n = cats.length;
      for (const r of this.raw) {
        const got = r.values.length;
        if (got === n) continue;
        const who = r.name ? `Series "${clip(r.name, 40)}"` : "The data";
        const names = this.categories ? "" : " (as many as the longest series has values)";
        const sep = got > n && r.values.some((v) => isScalar(v) && /^[$€£]?\d{1,3}$/.test(v.raw)) && r.values.slice(1).some((v) => isScalar(v) && /^\d{3}$/.test(v.raw)) ? ". A number may not have commas in it: 1200, not 1,200" : "";
        this.say(r.at, `${who} has ${got} value${got === 1 ? "" : "s"} but there are ${n} categories${names}`, (got < n ? `Add the value for "${clip(cats[got], 40)}"${n - got > 1 ? " and after" : ""}, or null for a gap` : "Give one value for each category; the extra ones are left out") + sep, false, true);
      }
    }

    // ---- values
    const room = (want: number, at: At): number => {
      const left = Math.max(0, MAX_POINTS - this.points);
      if (want > left && !this.clipped) {
        this.clipped = true;
        this.say(at, `The chart has more than ${MAX_POINTS} points; the rest is left out`, "Summarize the data before drawing it: means, or one value a day", false, true);
      }
      const n = Math.min(want, left);
      this.points += n;
      return n;
    };
    const given = o("names");
    const names = given && this.list(given.node);
    const series: ChartSeries[] = [];
    if (kind !== "scatter" && cats && cats.length * Math.max(1, this.raw.length) > MAX_POINTS) {
      const n = Math.max(1, Math.floor(MAX_POINTS / Math.max(1, this.raw.length)));
      if (cats.length > n) {
        this.clipped = true;
        this.say(this.raw[0]?.at ?? { line: 0, col: 0 }, `The chart has ${cats.length} categories; only the first ${n} are drawn`, "Summarize the data before drawing it", false, true);
        cats.length = n;
      }
    }
    this.raw.forEach((r, i) => {
      let name = clip(r.name);
      if (!name && names && isScalar(names[i])) name = clip((names[i] as ScalarNode).text);
      if (!name && this.raw.length > 1) name = `Series ${i + 1}`;
      const s: ChartSeries = { name, values: [] };
      const whose = name ? `in series "${clip(name, 40)}"` : "in the data";
      if (kind === "scatter") {
        const shared = r.x ?? this.categories;
        if (!shared) {
          this.say(r.at, `A scatter chart needs x values ${whose}`, "Write x: [1, 2, 3] and y: [4, 5, 6], or points: [[1, 4], [2, 5]]; the points are numbered instead", false, true);
        } else if (shared.length !== r.values.length) this.say(r.at, `${name ? `Series "${clip(name, 40)}"` : "The data"} has ${shared.length} x values and ${r.values.length} y values`, "Give every point both; points without are left out", false, true);
        const n = room(Math.min(shared?.length ?? Infinity, r.values.length), r.at);
        const xs: number[] = [];
        for (let k = 0; k < n; k++) {
          const x = shared ? this.number(shared[k], `for x ${whose}`) : k + 1;
          const y = this.number(r.values[k], whose);
          if (x === null || y === null) continue;
          xs.push(x);
          s.values.push(y);
        }
        s.x = xs;
      } else {
        const n = room(cats!.length, r.at);
        for (let k = 0; k < n; k++) s.values.push(k < r.values.length ? this.number(r.values[k], whose) : null);
      }
      if (r.color) {
        const c = safeColor(r.color);
        if (c) s.color = c;
        else this.say(r.at, `"${clip(r.color, 40)}" is not a color`, 'Write a hex color in quotes: "#1f5a94"');
      }
      if (r.as) {
        const a = kindOf(r.as).kind;
        if (a === "line" && kind !== "line") s.as = "line";
        else if (!a && r.asAt) this.say(r.asAt, `"${clip(r.as, 40)}" is not a way to draw a series`, "Use  type: line  to draw one series as a line over columns");
      }
      series.push(s);
    });
    // Scatter names belong to points one to one; a single series can use them.
    if (kind === "scatter") cats = cats && series.length === 1 && cats.length === series[0].values.length && this.categories?.some((c) => !!readNumber(c.text).bad) ? cats : [];

    // ---- lines over columns
    const lo = o("lines");
    if (lo) {
      const wanted = (isList(lo.node) ? lo.node.items : (this.list(lo.node) ?? [lo.node])).filter(isScalar);
      for (const w of wanted) {
        const s = series.find((x) => squeeze(x.name) === squeeze(w.text));
        if (s) s.as = "line";
        else if (this.flag(w) === undefined && w.text) {
          const near = closestFix(w.text, series.map((x) => x.name));
          this.say(w, `No series is called "${clip(w.text, 40)}"`, `Series: ${series.slice(0, 8).map((x) => x.name || "(no name)").join(", ")}`, near && { old: w.raw, new: near.replacement });
        }
      }
    }
    if (combo && series.length > 1 && !series.some((s) => s.as)) series[series.length - 1].as = "line";
    if (series.some((s) => s.as)) {
      if (series.every((s) => s.as)) kind = kind === "area" ? "area" : "line";
      else if (kind === "bar") kind = "column";
      if (kind !== "column" && kind !== "area") for (const s of series) delete s.as;
    }

    if (!series.length || !series.some((s) => s.values.some((v) => v !== null))) {
      if (!this.errors.some((e) => e.severe)) this.say({ line: 0, col: 0 }, "The chart has no numbers to draw", "Give it data, for example  x: [Q1, Q2, Q3]  and  data: [12, 18, 9]", false, true);
      return undefined;
    }

    // ---- pies
    if (pie) {
      if (series.length > 1) {
        this.say(this.raw[1].at, `A ${kind} shows one series; only "${clip(series[0].name, 40)}" is drawn`, "Use type: column with stacked: percent to compare several wholes", false, true);
        series.length = 1;
      }
      const v = series[0].values;
      v.forEach((x, i) => {
        if (x !== null && x < 0) {
          this.say(this.raw[0]?.values[i] ?? { line: 0, col: 0 }, `A ${kind} cannot show the negative value ${x} ("${clip(cats![i], 40)}")`, "Use type: bar for values below zero", false, true);
          v[i] = null;
        }
      });
      stacked = undefined;
    }

    const out: ChartSpec = { kind, categories: cats ?? [], series };
    const title = this.text(o("title")?.node);
    if (title) out.title = title;
    if (stacked && kind === "line") {
      this.say(st?.at ?? ko?.at ?? { line: 0, col: 0 }, "Stacked lines read as plain lines, so this is drawn as stacked areas", "Use type: area with stacked: true, or drop stacked", false);
      out.kind = kind = "area";
    }
    if (stacked && kind !== "scatter" && !pie && series.filter((s) => !s.as).length > 1) {
      if (stacked === "percent" && series.some((s) => s.as)) {
        this.say(st?.at ?? ko?.at ?? { line: 0, col: 0 }, "A line cannot share its axis with columns of 100 percent; the columns are stacked by value", "Use stacked: true, or leave the line out");
        stacked = true;
      }
      out.stacked = stacked;
    }

    // ---- words
    const xl = this.text(o("xLabel")?.node) ?? (isScalar(o("x")?.node) ? this.text(o("x")!.node) : undefined);
    const yl = this.text(o("yLabel")?.node) ?? (isScalar(o("y")?.node) ? this.text(o("y")!.node) : undefined) ?? this.text(o("unit")?.node);
    if (xl) out.xLabel = xl;
    if (yl) out.yLabel = yl;

    this.range(out, pie);
    this.numberFormat(out);

    const vl = o("labels");
    if (vl) {
      const f = this.flag(vl.node) ?? (isMap(vl.node) ? true : undefined);
      if (f !== undefined) out.labels = f;
      else if (isScalar(vl.node) && vl.node.text) {
        // labels: "0.0": shown, in that format.
        out.labels = true;
        const code = formatCode(vl.node.text);
        if (code && !out.format) out.format = code;
      }
    }
    const lg = o("legend");
    if (lg) {
      const pos = isMap(lg.node) ? lg.node.entries.find((e) => /^(position|placement|loc|display)$/i.test(e.key))?.value : lg.node;
      const w = isScalar(pos) ? pos.text.toLowerCase() : "";
      if (/right|east|side/.test(w)) out.legend = "right";
      else if (/bottom|below|south|top|above|under/.test(w)) out.legend = "bottom";
      else if (/left/.test(w)) out.legend = "right";
      else if (this.flag(pos) === false) out.legend = "none";
      else if (w && this.flag(pos) === undefined && !/auto|best/.test(w)) this.say(lg.at, `"${clip(w, 40)}" is not a place for the legend`, "Use legend: right, bottom or none");
    }
    const co = o("colors");
    if (co) {
      const list = this.list(co.node) ?? (isScalar(co.node) ? [co.node] : []);
      if (pie && list.length) this.say(co.at, "Slices take their colors from the document's brand", "Leave colors out, or set the brand's chart colors");
      else
        list.forEach((c, i) => {
          const v = isScalar(c) ? safeColor(c.text) : undefined;
          if (v && series[i] && !series[i].color) series[i].color = v;
          else if (!v && isScalar(c) && c.text && series[i]) this.say(c, `"${clip(c.text, 40)}" is not a color`, 'Write a hex color in quotes: "#1f5a94"');
        });
    }
    return out;
  }

  private range(out: ChartSpec, pie: boolean): void {
    const read = (k: OptionKey): number | undefined => {
      const x = this.opt.get(k);
      if (!x || (isScalar(x.node) && /^(|auto|null)$/i.test(x.node.text))) return undefined;
      const units = new Map(this.units);
      const v = this.number(x.node, `for ${x.key === "fence" ? k : `"${clip(x.key, 20)}"`}`);
      this.units = units;
      return v ?? undefined;
    };
    let lo = read("yMin");
    let hi = read("yMax");
    const r = this.opt.get("range");
    if (r) {
      let ends = this.list(r.node);
      if (!ends && isScalar(r.node)) {
        const m = /^(-?[\d.]+)\s*(?:\.\.+|-->|->|to|-|–|:)\s*(-?[\d.]+)$/i.exec(r.node.text);
        if (m) ends = [m[1], m[2]].map((t) => ({ ...(r.node as ScalarNode), text: t }));
      }
      if (ends?.length === 2) {
        const [a, b] = ends.map((e) => (isScalar(e) && /^(auto|null|)$/.test(e.text) ? undefined : (this.number(e, "in the range") ?? undefined)));
        lo ??= a;
        hi ??= b;
      } else this.say(r.at, "Cannot read this range", "Write y-min: 0 and y-max: 100, or range: [0, 100]");
    }
    if (lo === undefined && hi === undefined) return;
    const at = (this.opt.get("yMin") ?? this.opt.get("yMax") ?? r)!.at;
    if (pie) return;
    if (lo !== undefined && hi !== undefined && lo >= hi) {
      this.say(at, lo === hi ? "The y range is empty" : "The y range runs backwards", "y-min is the smaller of the two");
      if (lo === hi) return;
      [lo, hi] = [hi, lo];
    }
    // sx: a bar's length is its value, so an axis that starts elsewhere tells a lie.
    const solid = out.kind === "column" || out.kind === "bar" || out.kind === "area";
    if (solid && lo !== undefined && lo > 0) {
      this.say(at, `${out.kind === "area" ? "Areas are" : "Bars are"} measured from zero, so y-min: ${lo} is not used`, "Use type: line to look closely at a small range");
      lo = undefined;
    }
    if (solid && hi !== undefined && hi < 0) {
      this.say(at, `${out.kind === "area" ? "Areas are" : "Bars are"} measured from zero, so y-max: ${hi} is not used`, "Use type: line to look closely at a small range");
      hi = undefined;
    }
    if (out.stacked === "percent") return;
    if (lo !== undefined) out.yMin = lo;
    if (hi !== undefined) out.yMax = hi;
    let min = Infinity;
    let max = -Infinity;
    for (const s of out.series) for (const v of s.values) if (v !== null) [min, max] = [Math.min(min, v), Math.max(max, v)];
    if ((lo !== undefined && min < lo) || (hi !== undefined && max > hi)) this.say(at, `Some values lie outside the y range (they run from ${min} to ${max})`, "Widen y-min and y-max, or leave them out");
  }

  private numberFormat(out: ChartSpec): void {
    const f = this.opt.get("format");
    const written = this.text(f?.node);
    if (f && written) {
      const code = formatCode(written);
      if (code) out.format = code;
      else this.say(f.node, `Cannot read the number format "${clip(written, 40)}"`, 'Use an Excel code: "0.0", "#,##0", "0%", "$#,##0"');
    }
    if (!out.format) {
      const [unit] = [...this.units].sort((a, b) => b[1] - a[1]);
      if (unit && unit[1] >= this.numbers / 2) out.format = unitCode(unit[0], out);
    }
    // 45 with the format 0% prints 4500%, which is never what was meant.
    if (out.format && /%/.test(out.format.replace(/"[^"]*"|\\./g, ""))) {
      let max = 0;
      let min = Infinity;
      for (const s of out.series) for (const v of s.values) if (v) [max, min] = [Math.max(max, Math.abs(v)), Math.min(min, Math.abs(v))];
      if (max > 10 || (max > 2 && min >= 1)) {
        const code = out.format.replace(/%/g, '"%"');
        if (f) this.say(f.node, `The format ${out.format} multiplies by 100, and the values already are percentages (up to ${max})`, `Write  format: '${code}'  or give fractions such as 0.45`, isScalar(f.node) && { old: f.node.raw, new: `'${code}'` });
        out.format = code;
      }
    }
  }
}

/** The Excel code for a unit people put on numbers. */
function unitCode(unit: string, spec?: ChartSpec): string | undefined {
  if (!unit) return undefined;
  let d = 0;
  for (const s of spec?.series ?? []) for (const v of s.values) if (v !== null && !Number.isInteger(v)) d = Math.max(d, Math.min(2, (String(v).split(".")[1] ?? "").length));
  const digits = `#,##0${d ? `.${"0".repeat(d)}` : ""}`;
  const u = unit.slice(1);
  return unit[0] === "<" ? `${u === "US$" ? "$" : u}${digits}` : `${u === "%" ? digits.replace("#,##", "") : digits}"${u === "%" ? "%" : ` ${u}`}"`;
}

const keyScalar = (e: { key: string } & At): ScalarNode => ({ t: "scalar", text: e.key, raw: e.key, line: e.line, col: e.col });

/** Text cut to a length a label can be, on whole characters. */
function clip(s: string, max = MAX_TEXT): string {
  const t = s.replace(/<br\s*\/?>/gi, "\n").replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, " ");
  return t.length <= max ? t : `${t.slice(0, max - 1).replace(/[\ud800-\udbff]$/, "")}…`;
}

/** Fence attributes that say something about the chart itself, as opposed to its figure. */
const FIGURE_ATTRS = /^(caption|title|width|height|label|id|alt|class)$/i;

export function parseChart(body: string, attrs: Record<string, string> = {}, classes: readonly string[] = [], readFile?: (path: string) => string | undefined): ParsedChart {
  const lines = body.replace(/\r\n?/g, "\n").replace(/^\ufeff/, "").split("\n");
  const r = new ChartReader();
  const table = tableStart(lines);
  let node = readNodes(table < 0 ? lines : lines.slice(0, table), r.errors as unknown as DiagramError[]);
  // What the reader could not make out was left out of the chart; what it could mend was not.
  for (const e of r.errors) e.severe = !e.fix;
  if (!node && table < 0 && Object.entries(attrs).some(([k, v]) => FILE_KEYS.test(squeeze(k)) && DATA_FILE.test(v))) node = { t: "map", entries: [], line: 0, col: 0 };
  if (isMap(node)) {
    if (table >= 0) node.entries = node.entries.filter((e) => !(/^(data|csv|table|values|rows)$/i.test(e.key) && isScalar(e.value) && (!e.value.text.trim() || e.value.block)));
    // The fence may name the file and its columns too: ```{.chart data=sales.csv x=month y=revenue}.
    if (table < 0) for (const [k, v] of Object.entries(attrs)) if (/^(data|csv|file|source|x|y|series|by|group|aggregate|type|kind)$/i.test(k) && !node.entries.some((e) => squeeze(e.key) === squeeze(k))) node.entries.push({ key: k, line: 0, col: 0, value: { t: "scalar", text: v, raw: v, line: 0, col: 0 } });
    if (table < 0) r.file(node, readFile);
    r.options(node);
  } else if (node) r.opt.set("series", { node, at: node, key: "data" });
  // The fence says what the body does not.
  for (const [k, v] of Object.entries(attrs)) {
    const key = KEYS[squeeze(k)];
    if (r.fromFile && /^(data|csv|file|source|x|y|series|by|group|aggregate)$/i.test(k)) continue;
    if (FIGURE_ATTRS.test(k) || !key || !Object.hasOwn(KEYS, squeeze(k)) || r.opt.has(key)) continue;
    const at = { line: 0, col: 0 };
    r.option(k, /^\s*[[{]/.test(v) ? (readNodes([v], []) ?? { t: "scalar", text: v, raw: "", ...at }) : { t: "scalar", text: v, raw: "", ...at }, at);
    const o = r.opt.get(key);
    if (o) o.key = "fence";
  }
  if (!r.opt.has("kind")) {
    const c = classes.find((x) => kindOf(x).kind);
    if (c) r.opt.set("kind", { node: { t: "scalar", text: c, raw: "", line: 0, col: 0 }, at: { line: 0, col: 0 }, key: "fence" });
  }
  if (attrs.caption && attrs.title && !r.opt.has("title")) r.opt.set("title", { node: { t: "scalar", text: attrs.title, raw: "", line: 0, col: 0 }, at: { line: 0, col: 0 }, key: "fence" });
  if (table >= 0) r.table(lines, table);
  const spec = r.spec();
  const text = (k: OptionKey) => {
    const n = r.opt.get(k)?.node;
    return isScalar(n) && n.text.trim() ? n.text.trim() : undefined;
  };
  const extra = { caption: text("caption"), label: text("label"), width: text("width"), height: text("height") };
  const out: ParsedChart = { errors: r.errors };
  if (spec) out.spec = spec;
  if (extra.caption) out.caption = extra.caption;
  if (extra.label && /^[^\s{}#"]+$/.test(extra.label)) out.label = extra.label;
  if (extra.width) out.width = extra.width;
  if (extra.height) out.height = extra.height;
  return out;
}
