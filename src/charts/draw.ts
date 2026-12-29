/**
 * Charts on axes: columns, bars, lines, areas and scatter, drawn as SVG.
 *
 * The rules the drawing keeps: bars and areas stand on zero; one value axis, with a light grid and
 * round steps; every label is measured and then wrapped, turned or thinned until none touch; series
 * are named beside their lines or areas when the names fit there, and in a legend when they do not;
 * neighboring marks are parted by paper, and series differ in lightness or shape besides hue.
 * It does not judge the data (parse.ts reports what is wrong with it), and it does not interact:
 * a page is what it is drawn for.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import type { ChartSpec } from "../chart.js";
import { labelSvg, n } from "../diagram/svg.js";
import { type Label, textWidth } from "../diagram/text.js";
import { barPath } from "../diagram/xychart.js";
import { decimalsIn, magnitudeOf, plainNumber, valueWriter, writeNumber } from "./format.js";
import { type Axis, axisFor, block, type Drawn, fitText, type Inks, inkOn, inks, type Key, legend, LINE, type Look, MARGIN, marker, spread, Taken, TEXT, text, titleOf, unitOf } from "./kit.js";

const wide = (s: string, size = TEXT) => textWidth(s, size);

/** Tick labels for an axis measured in `unit`, all in one style with the decimals their step needs. */
function tickTexts(axis: Axis, unit: number, format: string | undefined, plainYears = false): string[] {
  const real = axis.ticks.map((t) => Number((t * unit).toPrecision(13)));
  const top = Math.max(...real.map(Math.abs), 0);
  if (plainYears) return real.map((v) => String(v));
  if (format && format !== "General" && top < 1e15) {
    const plain = format.replace(/"[^"]*"|\\./g, "");
    const scale = (plain.includes("%") ? 100 : 1) / 1000 ** (/[0#](,+)(?![\d#0,])/.exec(plain)?.[1].length ?? 0);
    const d = decimalsIn(real.map((v) => v * scale), 6);
    return real.map((v) => writeNumber(v, format, d));
  }
  const m = magnitudeOf(top);
  if (m.exp) {
    // Far ends of the scale: 2e300, worked out before it can overflow.
    const e = Math.round(Math.log10(unit));
    const d = decimalsIn(axis.ticks, 3);
    return axis.ticks.map((t) => (t === 0 ? "0" : `${t < 0 ? "−" : ""}${Number(Math.abs(t).toFixed(d))}e${e < 0 ? "−" : ""}${Math.abs(e)}`));
  }
  const d = decimalsIn(real.map((v) => v / m.unit), 10);
  // 1.2345M is harder than 1,234,500.
  if (m.unit > 1 && d > 2) return real.map((v) => plainNumber(v, 0, { unit: 1, suffix: "" }));
  return real.map((v) => plainNumber(v, d, m));
}

/** Categories that run in order (dates, numbers): leaving some out loses nothing. */
function inOrder(cats: string[]): boolean {
  const step = Math.max(1, Math.floor(cats.length / 60));
  let hits = 0;
  let seen = 0;
  for (let i = 0; i < cats.length; i += step) {
    seen++;
    if (/^\W{0,2}\d/.test(cats[i]) || /^(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|mon|tue|wed|thu|fri|sat|sun|week|wk|day|month|year|q[1-4]|h[12]|fy|round|step|epoch|hour)[a-z]*\.?[\s\-/'’]*\d*/i.test(cats[i])) hits++;
  }
  return hits >= seen * 0.8;
}

const EVERY = [1, 2, 3, 4, 5, 6, 7, 8, 10, 12, 15, 20, 24, 25, 30, 40, 50, 60, 75, 100, 120, 150, 200, 250, 300, 400, 500, 600, 750, 1000, 1500, 2000, 2500, 5000, 10000];

interface CategoryLabels {
  mode: "flat" | "slant" | "upright";
  every: number;
  labels: Map<number, Label>;
  height: number;
  /** Size of turned text, a little smaller when that saves a name from being left out. */
  size: number;
}

/** How to write categories along the bottom, `step` px apart and at most `limit` wide: on one line, wrapped, thinned, or turned. */
function planCategories(cats: string[], step: number, ordered: boolean, limit = 260): CategoryLabels {
  const count = cats.length;
  const oneLine = (i: number) => wide(fitText(cats[i].replace(/\s+/g, " "), 260));
  let widest = 0;
  const probe = Math.max(1, Math.floor(count / 400));
  for (let i = 0; i < count; i += probe) widest = Math.max(widest, oneLine(i));
  const flat = (every: number, max: number, lines: number): CategoryLabels => {
    const labels = new Map<number, Label>();
    let height = 0;
    for (let i = 0; i < count; i += every) {
      const l = block(cats[i], max, lines);
      labels.set(i, l);
      height = Math.max(height, l.height);
    }
    return { mode: "flat", every, labels, height, size: TEXT };
  };
  if (widest + 8 <= step && widest <= limit) return flat(1, limit, 1);
  // Wrapped, when no word is wider than its place.
  if (step >= 40 && count <= 24) {
    const wrapped = flat(1, Math.min(limit, step - 8), 99);
    const whole = [...wrapped.labels].every(([i, l]) => l.lines.length <= 3 && !(l.lines.some((x) => x.some((p) => p.text.endsWith("…"))) && !cats[i].endsWith("…")));
    if (whole) return wrapped;
  }
  if (ordered || count > 60) {
    const every = EVERY.find((e) => Math.min(widest, 120) + 14 <= step * e) ?? Math.ceil((widest + 14) / step);
    return flat(Math.max(1, every), 120, 1);
  }
  const labels = new Map<number, Label>();
  let h = 0;
  const upright = step < 19;
  // Turned names stand a line apart, and shrink a little before any is left out.
  const size = upright ? Math.max(9, Math.min(TEXT, step - 0.5)) : TEXT;
  const every = upright ? Math.max(1, Math.ceil(9 / step)) : 1;
  for (let i = 0; i < count; i += every) {
    const l = block(cats[i].replace(/\s+/g, " "), 132, 1, size);
    labels.set(i, l);
    h = Math.max(h, upright ? l.width : (l.width + LINE) * Math.SQRT1_2);
  }
  return { mode: upright ? "upright" : "slant", every, labels, height: h, size };
}

interface Span {
  from: number;
  to: number;
}

/** Where each series' mark begins and ends in every category, in units of `unit`; null leaves a gap. */
function layers(spec: ChartSpec, unit: number): (Span | null)[][] {
  const { series, categories, stacked } = spec;
  const up = new Float64Array(categories.length);
  const down = new Float64Array(categories.length);
  const total = new Float64Array(categories.length);
  if (stacked === "percent") for (const s of series) if (!s.as) s.values.forEach((v, i) => v !== null && (total[i] += Math.abs(v / unit)));
  return series.map((s) =>
    s.values.map((raw, i) => {
      if (raw === null) return null;
      let v = raw / unit;
      if (!stacked || s.as) return { from: 0, to: v };
      if (stacked === "percent") v = total[i] ? v / total[i] : 0;
      const pile = v < 0 ? down : up;
      const from = pile[i];
      pile[i] += v;
      return { from, to: pile[i] };
    }),
  );
}

function valueAxis(spec: ChartSpec, spans: (Span | null)[][], unit: number, steps: number): Axis {
  if (spec.stacked === "percent") {
    const neg = spans.some((l) => l.some((s) => s && s.to < -1e-9));
    const pos = spans.some((l) => l.some((s) => s && s.to > 1e-9));
    return neg ? { lo: -1, hi: pos ? 1 : 0, step: 0.5, ticks: pos ? [-1, -0.5, 0, 0.5, 1] : [-1, -0.75, -0.5, -0.25, 0] } : { lo: 0, hi: 1, step: 0.25, ticks: [0, 0.25, 0.5, 0.75, 1] };
  }
  let min = Infinity;
  let max = -Infinity;
  let whole = true;
  spans.forEach((l) =>
    l.forEach((s) => {
      if (!s) return;
      min = Math.min(min, s.to);
      max = Math.max(max, s.to);
    }),
  );
  for (const s of spec.series) for (const v of s.values) if (v !== null && !Number.isInteger(v)) whole = false;
  const solid = spec.kind !== "line";
  if (solid) [min, max] = [Math.min(0, min), Math.max(0, max)];
  // A line may start above zero, and does when zero would only squeeze it.
  else if (min > 0 && min < max * 0.4) min = 0;
  else if (max < 0 && max > min * 0.4) max = 0;
  return axisFor(min, max, { steps, ...(spec.yMin !== undefined ? { lo: spec.yMin / unit } : {}), ...(spec.yMax !== undefined ? { hi: spec.yMax / unit } : {}), ...(whole && unit <= 1e6 ? { whole: 1 / unit } : {}) });
}

/** The part of a line between two heights: what lies outside the axis is not drawn. */
function clipped(pts: ([number, number] | null)[], lo: number, hi: number): string {
  let d = "";
  let prev: [number, number] | null = null;
  let open = false;
  for (const p of pts) {
    if (p && prev) {
      let [ax, ay] = prev;
      let [bx, by] = p;
      if (!((ay < lo && by < lo) || (ay > hi && by > hi))) {
        const at = (y: number): [number, number] => [ax + ((bx - ax) * (y - ay)) / (by - ay), y];
        const a: [number, number] = ay < lo ? at(lo) : ay > hi ? at(hi) : [ax, ay];
        const b: [number, number] = by < lo ? at(lo) : by > hi ? at(hi) : [bx, by];
        if (!open || a[0] !== ax || a[1] !== ay) d += `M${n(a[0])} ${n(a[1])}`;
        d += `L${n(b[0])} ${n(b[1])}`;
        open = b[0] === bx && b[1] === by;
      } else open = false;
    } else open = false;
    prev = p;
  }
  return d;
}

/** The unit all of a chart's drawing is done in: the size of its values, with limits the author gave. */
function chartUnit(spec: ChartSpec): number {
  const all: number[] = [];
  for (const s of spec.series) for (const v of s.values) if (v !== null) all.push(v);
  if (spec.yMin !== undefined) all.push(spec.yMin);
  if (spec.yMax !== undefined) all.push(spec.yMax);
  return unitOf(all);
}

function allValues(spec: ChartSpec): number[] {
  const out: number[] = [];
  for (const s of spec.series) for (const v of s.values) if (v !== null) out.push(v);
  return out;
}

/** The name above the value axis: its label, or the one series' name when nothing else gives it. */
function valueTitle(spec: ChartSpec): string | undefined {
  if (spec.yLabel) return spec.yLabel;
  const only = spec.series.length === 1 ? spec.series[0].name : "";
  return only && !(spec.title ?? "").toLowerCase().includes(only.toLowerCase()) ? only : undefined;
}

const markOf = (spec: ChartSpec, i: number): Key["mark"] => (spec.kind === "scatter" ? "dot" : spec.kind === "line" || spec.series[i].as ? "line" : "box");

function keysOf(spec: ChartSpec, look: Look): Key[] {
  return spec.series.map((s, i) => ({ name: s.name, color: look.colors[i], mark: markOf(spec, i), shape: i }));
}

/** Where the legend goes, when there is one, and what it takes from each side. */
function placeLegend(spec: ChartSpec, look: Look, ink: Inks, direct: boolean): { top: number; bottom: number; right: number; tall: number; draw: (x: number, y: number) => string } {
  const none = { top: 0, bottom: 0, right: 0, tall: 0, draw: () => "" };
  const wanted = spec.legend !== "none" && (spec.series.length > 1 ? !direct || !!spec.legend : !!spec.legend && !!spec.series[0].name);
  if (!wanted) return none;
  let keys = keysOf(spec, look);
  const side = spec.legend === "right" && keys.length <= 16;
  // Beside a stack, the names stand in the order of its layers.
  if (side && spec.stacked && spec.kind !== "bar") keys = [...keys].reverse();
  const l = legend(keys, side ? look.width * 0.3 : look.width - 2 * MARGIN, side, ink);
  if (side) return { top: 0, bottom: 0, right: l.width + 20, tall: l.height, draw: l.at };
  return spec.legend === "bottom" || spec.legend === "right" ? { top: 0, bottom: l.height + 8, right: 0, tall: 0, draw: l.at } : { top: l.height + 8, bottom: 0, right: 0, tall: 0, draw: l.at };
}

// ---------------------------------------------------------------- upright charts

export function drawUpright(spec: ChartSpec, look: Look): Drawn {
  const ink = inks(look.theme);
  const { series, categories: cats } = spec;
  const count = cats.length;
  const W = look.width;
  const unit = chartUnit(spec);
  const spans = layers(spec, unit);
  const percent = spec.stacked === "percent";
  const columns = series.map((_, i) => i).filter((i) => spec.kind === "column" && !series[i].as);
  const areas = series.map((_, i) => i).filter((i) => spec.kind === "area" && !series[i].as);
  const lines = series.map((_, i) => i).filter((i) => spec.kind === "line" || series[i].as === "line");
  const write = valueWriter(allValues(spec), spec.format);

  const head = titleOf(spec.title, look, ink);
  const axis = valueAxis(spec, spans, unit, look.height && look.height < 220 ? 3 : 5);
  const ticks = percent ? axis.ticks.map((t) => plainNumber(t * 100, 0) + "%") : tickTexts(axis, unit, spec.format);
  const tickW = Math.max(...ticks.map((t) => wide(t)));
  const vTitle = valueTitle(spec);

  // Names at the right end: for lines and areas, when every one has an end to stand at.
  const ends = series.map((s) => {
    for (let i = s.values.length - 1; i >= 0; i--) if (s.values[i] !== null) return i;
    return -1;
  });
  const nameW = Math.min(W * 0.28, Math.max(...series.map((s) => wide(fitText(s.name, W * 0.28)))) + 4);
  const endLabels = spec.legend === undefined && series.length > 1 && series.length <= 8 && !columns.length && series.every((s) => s.name) && ends.every((e) => e >= count - Math.max(1, Math.ceil(count * 0.15))) && (count > 1 || areas.length === 0) && W >= 320;
  const leg = placeLegend(spec, look, ink, endLabels);

  // ---- across
  const showLast = !!spec.labels && lines.length > 0 && !endLabels;
  let px0 = MARGIN + tickW + 8;
  const nameAt = areas.length ? 16 : 8;
  const right = endLabels ? nameW + nameAt : leg.right || MARGIN + (showLast ? 6 : 2);
  const points = !columns.length;
  const inset = points ? (areas.length ? 0 : count > 40 ? 4 : 12) : 0;
  const ordered = inOrder(cats);
  const place = (len: number) => {
    const step = points ? (count > 1 ? (len - 2 * inset) / (count - 1) : len) : len / count;
    return { step, at: (i: number) => (points ? (count > 1 ? inset + i * step : len / 2) : (i + 0.5) * step) };
  };
  let plotW = W - px0 - right;
  // Names under the first and last point hang over the ends, so they are kept narrow.
  const limit = points ? W * 0.36 : 260;
  let plan = planCategories(cats, place(plotW).step, ordered, limit);
  // The outer labels may reach past the plot: make room, then plan again.
  for (let pass = 0; pass < 2; pass++) {
    const pos = place(plotW);
    let over = 0;
    let under = 0;
    for (const [i, l] of plan.labels) {
      const x = pos.at(i);
      if (plan.mode === "flat") {
        over = Math.max(over, x + l.width / 2 - plotW);
        under = Math.max(under, l.width / 2 - x);
      } else if (plan.mode === "slant") under = Math.max(under, l.width * Math.SQRT1_2 - x);
    }
    const left = Math.max(px0, MARGIN + Math.min(under, W * 0.25));
    const rightNow = Math.max(right, Math.min(over, W * 0.2) + MARGIN);
    if (W - left - rightNow === plotW) break;
    px0 = left;
    plotW = W - left - rightNow;
    plan = planCategories(cats, place(plotW).step, ordered, limit);
  }
  const { step, at } = place(plotW);

  // ---- down
  const top = MARGIN + head.height + leg.top + (vTitle ? LINE + 8 : 4) + (spec.labels ? 10 : 0) + 3;
  const xTitleH = spec.xLabel ? LINE + 6 : 0;
  const below = 8 + plan.height + xTitleH + leg.bottom + MARGIN;
  const plotH = look.height ? Math.max(90, look.height - top - below) : Math.round(Math.max(150, Math.min(270, W * 0.45), leg.tall));
  const height = top + plotH + below;
  const py1 = top + plotH;
  const y = (v: number) => py1 - ((v - axis.lo) / (axis.hi - axis.lo)) * plotH;
  const held = (v: number) => Math.max(axis.lo, Math.min(axis.hi, v));

  const out: string[] = [head.svg];
  if (vTitle) out.push(text(fitText(vTitle.replace(/\s+/g, " "), W - 2 * MARGIN), MARGIN, MARGIN + head.height + leg.top + LINE / 2, ink.muted));
  axis.ticks.forEach((t, i) => {
    out.push(`<path d="M${n(px0)} ${n(y(t))}H${n(px0 + plotW)}" stroke="${ink.grid}" stroke-width="1"/>`);
    out.push(text(ticks[i], px0 - 8, y(t), ink.muted, "end"));
  });

  const base = held(0);
  const taken = new Taken();
  // Nothing is written over the ticks, the axis title or the categories.
  taken.add(0, 0, W, top - (spec.labels ? 18 : 6));
  taken.add(0, py1 + 1, W, height);
  axis.ticks.forEach((t, i) => taken.add(px0 - 8 - wide(ticks[i]), y(t) - 7, wide(ticks[i]) + 2, 14));
  const values: string[] = [];
  /** A value beside its mark, when nothing is there yet. */
  const edge = endLabels ? px0 + plotW + nameAt - 2 : W - 1;
  const label = (s: string, wantX: number, cy: number, fill = ink.text, clear?: (x: number, y: number, w: number, h: number) => boolean, plate = false): boolean => {
    const w = wide(s, 11) + 4;
    const x = Math.min(wantX, edge - w / 2);
    if (x - w / 2 < 0 || wantX > edge || !taken.free(x - w / 2, cy - 6, w, 12) || (clear && !clear(x - w / 2 + 2, cy - 5, w - 4, 10))) return false;
    taken.add(x - w / 2, cy - 6, w, 12);
    if (plate) values.push(`<rect x="${n(x - w / 2)}" y="${n(cy - 6)}" width="${n(w)}" height="12" rx="2" fill="${ink.paper}" fill-opacity="0.88"/>`);
    values.push(text(s, x, cy, fill, "middle", 11));
    return true;
  };

  // ---- areas
  if (areas.length) {
    for (const i of spec.stacked ? areas : [...areas].reverse()) {
      const spansOf = spans[i];
      let d = "";
      let k = 0;
      while (k < count) {
        while (k < count && !spansOf[k]) k++;
        const from = k;
        while (k < count && spansOf[k]) k++;
        if (k === from) break;
        if (k - from === 1) {
          // One value has no width; it gets a sliver.
          const s = spansOf[from]!;
          d += `M${n(px0 + at(from) - 1.5)} ${n(y(held(s.from)))}V${n(y(held(s.to)))}h3V${n(y(held(s.from)))}Z`;
          continue;
        }
        for (let j = from; j < k; j++) d += `${j === from ? "M" : "L"}${n(px0 + at(j))} ${n(y(held(spansOf[j]!.to)))}`;
        for (let j = k - 1; j >= from; j--) d += `L${n(px0 + at(j))} ${n(y(held(spansOf[j]!.from)))}`;
        d += "Z";
      }
      if (!d) continue;
      if (spec.stacked) out.push(`<path d="${d}" fill="${look.colors[i]}" stroke="${ink.paper}" stroke-width="1.2" stroke-linejoin="round"/>`);
      else out.push(`<path d="${d}" fill="${look.colors[i]}" fill-opacity="${areas.length > 1 ? 0.18 : 0.22}"/>`);
    }
    if (!spec.stacked)
      for (const i of areas) out.push(`<path d="${clipped(spans[i].map((s, k) => (s ? [px0 + at(k), y(s.to)] : null)), top, py1)}" fill="none" stroke="${look.colors[i]}" stroke-width="2.25" stroke-linejoin="round" stroke-linecap="round"/>`);
  }

  // ---- columns
  if (columns.length) {
    const lanes = spec.stacked ? 1 : columns.length;
    const group = Math.min(step * (lanes > 1 ? 0.8 : count > 40 ? 0.8 : 0.66), lanes * 56);
    const gap = lanes > 1 ? Math.min(2, group / lanes / 5) : 0;
    const w = (group - gap * (lanes - 1)) / lanes;
    const P = (c: number, v: number): [number, number] => [px0 + c, y(v)];
    for (const i of columns) {
      const lane = spec.stacked ? 0 : columns.indexOf(i);
      let thin = "";
      spans[i].forEach((s, k) => {
        if (!s) return;
        const x = at(k) - group / 2 + lane * (w + gap);
        const [a, b] = [held(s.from), held(s.to)];
        if (Math.abs(y(a) - y(b)) < 0.05) return;
        if (w < 4) thin += `M${n(px0 + x)} ${n(y(a))}V${n(y(b))}H${n(px0 + x + w)}V${n(y(a))}Z`;
        else if (!spec.stacked) out.push(barPath(P, x, w, a, b, false, look.colors[i]));
        else {
          // A pixel of paper between layers, taken from the layer so heights stay true.
          const y0 = Math.min(y(a), y(b));
          const h = Math.abs(y(a) - y(b));
          const cut = h > 3 && s.from !== 0 ? 1.2 : 0;
          out.push(`<rect x="${n(px0 + x)}" y="${n(s.to < 0 ? y0 + cut : y0)}" width="${n(w)}" height="${n(h - cut)}" fill="${look.colors[i]}"/>`);
        }
      });
      if (thin) out.push(`<path d="${thin}" fill="${look.colors[i]}"/>`);
    }
    if (spec.labels) {
      const shown: { s: string; x: number; cy: number; fill: string; size: number }[] = [];
      for (const i of columns)
        spans[i].forEach((s, k) => {
          if (!s) return;
          const v = series[i].values[k]!;
          const x = px0 + at(k) - group / 2 + (spec.stacked ? 0 : columns.indexOf(i)) * (w + gap) + w / 2;
          const str = percent && !spec.format ? `${plainNumber(Math.abs(s.to - s.from) * 100, 0)}%` : write(v);
          if (spec.stacked) {
            const h = Math.abs(y(held(s.to)) - y(held(s.from)));
            if (h >= 14 && wide(str, 11) + 4 <= w) shown.push({ s: str, x, cy: (y(held(s.to)) + y(held(s.from))) / 2, fill: inkOn(look.colors[i]), size: 1e9 });
          } else if (lines.length && Math.abs(y(held(s.to)) - y(base)) > 34 && wide(str, 11) + 4 <= w) {
            // Under a line, a column carries its value at its foot, out of the line's way.
            shown.push({ s: str, x, cy: y(base) + (v < 0 ? 11 : -11), fill: inkOn(look.colors[i]), size: 1e9 });
          } else shown.push({ s: str, x, cy: y(held(s.to)) + (v < 0 ? 9 : -9), fill: ink.text, size: Math.abs(s.to) });
        });
      // Lines are drawn over columns, so their dots are in the way too.
      for (const i of lines) spans[i].forEach((s, k) => s && taken.add(px0 + at(k) - 4, y(held(s.to)) - 4, 8, 8));
      const bars = new Taken();
      if (!spec.stacked && lanes * count <= 200)
        for (const i of columns)
          spans[i].forEach((s, k) => {
            if (s) bars.add(px0 + at(k) - group / 2 + columns.indexOf(i) * (w + gap), Math.min(y(held(s.to)), y(base)) + 1, w, Math.abs(y(held(s.to)) - y(base)) - 1);
          });
      // The largest first: when there is no room for all, those are the ones to know.
      shown.sort((a, b) => b.size - a.size || a.x - b.x);
      for (const l of shown) label(l.s, l.x, l.cy, l.fill, l.size < 1e9 ? (...b) => bars.free(...b) : undefined);
    }
  }
  if (axis.lo <= 0 && axis.hi >= 0) out.push(`<path d="M${n(px0)} ${n(y(base))}H${n(px0 + plotW)}" stroke="${ink.axis}" stroke-width="1"/>`);

  // ---- lines
  const dots = (count <= 26 && lines.length <= 6) || (count <= 12 && lines.length <= 8);
  const weight = count > 300 ? 1.3 : 2.25;
  for (const i of lines) {
    const pts = spans[i].map((s, k): [number, number] | null => (s ? [px0 + at(k), y(s.to)] : null));
    const d = clipped(pts, top, py1);
    const color = look.colors[i];
    if (columns.length && d) out.push(`<path d="${d}" fill="none" stroke="${ink.paper}" stroke-width="5" stroke-linejoin="round" stroke-linecap="round"/>`);
    if (d) out.push(`<path d="${d}" fill="none" stroke="${color}" stroke-width="${weight}" stroke-linejoin="round" stroke-linecap="round"/>`);
    pts.forEach((p, k) => {
      if (!p || p[1] < top - 0.5 || p[1] > py1 + 0.5) return;
      const alone = !pts[k - 1] && !pts[k + 1];
      if (dots || alone) out.push(marker(lines.length > 1 || columns.length ? i : 0, p[0], p[1], alone && !dots ? 2.4 : 3.4, color, ink.paper));
    });
  }
  const pointed = [...lines, ...(spec.stacked ? [] : areas)];
  if (spec.labels && pointed.length) {
    for (const i of pointed) spans[i].forEach((s, k) => s && taken.add(px0 + at(k) - 3, y(held(s.to)) - 3, 6, 6));
    // Where each line runs, so a number is not struck through by another series.
    const runs = pointed.map((i) => {
      const t = new Taken();
      if (pointed.length > 1 && count <= 30)
        spans[i].forEach((s, k) => {
          const e = spans[i][k + 1];
          if (!s || !e) return;
          const [x0, y0, x1, y1] = [px0 + at(k), y(held(s.to)), px0 + at(k + 1), y(held(e.to))];
          const parts = Math.min(80, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / 4));
          for (let q = 0; q <= parts; q++) t.add(x0 + ((x1 - x0) * q) / parts - 1, y0 + ((y1 - y0) * q) / parts - 1, 2, 2);
        });
      return t;
    });
    for (const i of pointed) {
      const seen = spans[i].map((s, k) => ({ s, k })).filter((p): p is { s: Span; k: number } => !!p.s);
      if (!seen.length) continue;
      const hi = seen.reduce((a, b) => (b.s.to > a.s.to ? b : a));
      const lo = seen.reduce((a, b) => (b.s.to < a.s.to ? b : a));
      // Highest, lowest, last, first; then the rest as room allows.
      const order = [hi, lo, seen[seen.length - 1], seen[0], ...(count <= 30 ? seen : [])];
      const done = new Set<number>();
      for (const p of order) {
        if (done.has(p.k)) continue;
        done.add(p.k);
        const str = write(series[i].values[p.k]!);
        const [x, cy] = [px0 + at(p.k), y(held(p.s.to))];
        const l = spans[i][p.k - 1]?.to ?? p.s.to;
        const r = spans[i][p.k + 1]?.to ?? p.s.to;
        const valley = l + r > 2 * p.s.to;
        const clear = (...b: [number, number, number, number]) => runs.every((t, q) => pointed[q] === i || t.free(...b));
        const [near, other] = valley ? [cy + 12, cy - 12] : [cy - 12, cy + 12];
        const plate = columns.length > 0;
        // On a steep stretch, the side the line has just left is clear of it.
        const lean = (p.s.to - l) * (r - p.s.to) >= 0 && Math.abs(y(r) - y(l)) > step * 0.4 ? Math.sign(r - l) * (wide(str, 11) / 2 - 1) : 0;
        if (lean && (label(str, x - lean, cy - 11, ink.text, clear, plate) || label(str, x + lean, cy + 11, ink.text, clear, plate))) continue;
        // The extremes are worth a crossed line; the others are not.
        if (label(str, x, near, ink.text, clear, plate) || label(str, x, other, ink.text, clear, plate)) continue;
        if ((p === hi || p === lo) && !label(str, x, near, ink.text, undefined, true)) label(str, x, other, ink.text, undefined, true);
      }
    }
  }
  if (areas.length && spec.stacked && spec.labels) {
    for (const i of areas)
      spans[i].forEach((s, k) => {
        if (!s || k === 0 || k === count - 1 || Math.abs(y(s.from) - y(s.to)) < 16) return;
        label(percent && !spec.format ? `${plainNumber(Math.abs(s.to - s.from) * 100, 0)}%` : write(series[i].values[k]!), px0 + at(k), (y(held(s.from)) + y(held(s.to))) / 2, inkOn(look.colors[i]));
      });
  }
  out.push(...values);

  // ---- names at the ends
  if (endLabels) {
    const mid = series.map((_, i) => {
      const s = spans[i][ends[i]]!;
      return y(held(spec.stacked ? (s.from + s.to) / 2 : s.to));
    });
    const where = spread(mid, series.map(() => LINE), Math.min(top - LINE / 2, py1 - series.length * LINE), py1 + LINE / 2);
    series.forEach((s, i) => {
      const x = px0 + plotW + nameAt;
      const from = px0 + at(ends[i]) + (dots && !areas.length ? 6 : 2);
      const off = Math.abs(where[i] - mid[i]) > 3;
      const far = from < px0 + plotW - inset - 1;
      const color = look.colors[i];
      // A short stroke in the series' color ties the name to its line; it bends when the name had to move.
      if (spec.stacked && !off) out.push(`<path d="M${n(px0 + plotW + 2)} ${n(mid[i])}H${n(x - 4)}" stroke="${color}" stroke-width="1.2"/>`);
      else if (off || far) out.push(`<path d="M${n(from)} ${n(mid[i])}L${n(Math.max(from, px0 + plotW - inset + 6))} ${n(mid[i])}L${n(x - 3)} ${n(where[i])}" fill="none" stroke="${color}" stroke-width="1"/>`);
      out.push(text(fitText(s.name.replace(/\s+/g, " "), nameW), x, where[i], ink.text));
    });
  }

  // ---- along the bottom
  for (const [i, l] of plan.labels) {
    const x = px0 + at(i);
    if (plan.every > 1 || points) out.push(`<path d="M${n(x)} ${n(py1)}v4" stroke="${ink.axis}" stroke-width="1"/>`);
    if (plan.mode === "flat") out.push(labelSvg(l, x, py1 + 8 + l.height / 2, ink.muted));
    else {
      const s = l.lines[0]?.map((p) => p.text).join("") ?? "";
      const [tx, ty, turn] = plan.mode === "slant" ? [x + 3, py1 + 11, -45] : [x, py1 + 8, -90];
      if (s) out.push(`<g transform="rotate(${turn} ${n(tx)} ${n(ty)})">${text(s, tx, ty, ink.muted, "end", plan.size)}</g>`);
    }
  }
  if (spec.xLabel) out.push(text(fitText(spec.xLabel.replace(/\s+/g, " "), W - 2 * MARGIN), Math.max(MARGIN + wide(fitText(spec.xLabel, W - 2 * MARGIN)) / 2, px0 + plotW / 2), py1 + 8 + plan.height + 4 + LINE / 2, ink.muted, "middle"));
  if (leg.top) out.push(leg.draw(MARGIN, MARGIN + head.height));
  if (leg.bottom) out.push(leg.draw(Math.min(px0, W / 4), height - MARGIN - leg.bottom + 8));
  if (leg.right) out.push(leg.draw(W - leg.right + 16, top));
  return { body: out.join(""), width: W, height };
}

// ---------------------------------------------------------------- lying bars

export function drawBars(spec: ChartSpec, look: Look): Drawn {
  const ink = inks(look.theme);
  const { series, categories: cats } = spec;
  const count = cats.length;
  const W = look.width;
  const unit = chartUnit(spec);
  const spans = layers(spec, unit);
  const percent = spec.stacked === "percent";
  const write = valueWriter(allValues(spec), spec.format);
  const head = titleOf(spec.title, look, ink);
  const leg = placeLegend(spec, look, ink, false);
  const lanes = spec.stacked ? 1 : series.length;

  // Names get what they need, up to two fifths of the width.
  let nameMax = 0;
  for (let i = 0; i < count; i += Math.max(1, Math.floor(count / 400))) nameMax = Math.max(nameMax, wide(fitText(cats[i].replace(/\s+/g, " "), W * 0.4)));
  const wraps = nameMax > W * 0.3 && count <= 30;
  // Two lines when they hold every name, three when they do not.
  let nameW = wraps ? W * 0.3 : nameMax;
  const lay = (lines: number) => cats.map((c) => block(c, Math.max(nameW, 20) + 1, lines));
  let names = count <= 300 ? lay(wraps ? 3 : 1) : [];
  if (wraps && names.some((l) => l.lines.length > 2)) {
    nameW = W * 0.38;
    names = lay(3);
  }
  nameW = names.length ? Math.max(...names.map((l) => l.width)) : nameW;
  const tallest = Math.max(LINE, ...names.map((l) => l.height));

  // ---- down
  const vTitle = valueTitle(spec);
  const top = MARGIN + head.height + leg.top + (spec.xLabel ? LINE + 6 : 4);
  const below = 8 + LINE + (vTitle ? LINE + 4 : 0) + leg.bottom + MARGIN;
  const ideal = Math.max(tallest + 6, lanes === 1 ? 26 : lanes * 13 + 10);
  // Long lists tighten up until a page can hold them.
  const row = look.height ? Math.max(1, (look.height - top - below) / count) : Math.max(Math.min(ideal, 780 / count), Math.min(1.5, ideal), leg.tall / count);
  const plotH = Math.min(row * count, 15000);
  const step = plotH / count;
  const height = top + plotH + below;
  const every = step >= 12.4 ? 1 : (EVERY.find((e) => step * e >= LINE - 1) ?? count);

  // ---- across
  const axisOf = (steps: number) => valueAxis(spec, spans, unit, steps);
  let axis = axisOf(5);
  const px0 = MARGIN + nameW + 8;
  const tickList = (a: Axis) => (percent ? a.ticks.map((t) => plainNumber(t * 100, 0) + "%") : tickTexts(a, unit, spec.format));
  let ticks = tickList(axis);
  const valueW = spec.labels && !spec.stacked ? Math.max(...sample(allValues(spec)).map((v) => wide(write(v), 11))) + 8 : 0;
  const right = Math.max(MARGIN + wide(ticks[ticks.length - 1]) / 2, leg.right, MARGIN + valueW);
  const plotW = W - px0 - right - (axis.lo < 0 && valueW ? valueW : 0);
  const left = px0 + (axis.lo < 0 && valueW ? valueW : 0);
  for (let k = 4; k >= 2 && ticks.some((t) => wide(t) + 14 > plotW / Math.max(1, ticks.length - 1)); k--) {
    axis = axisOf(k);
    ticks = tickList(axis);
  }
  const x = (v: number) => left + ((v - axis.lo) / (axis.hi - axis.lo)) * plotW;
  const held = (v: number) => Math.max(axis.lo, Math.min(axis.hi, v));
  const py1 = top + plotH;

  const out: string[] = [head.svg];
  if (spec.xLabel) out.push(text(fitText(spec.xLabel.replace(/\s+/g, " "), W - 2 * MARGIN), MARGIN, MARGIN + head.height + leg.top + LINE / 2, ink.muted));
  const seenTicks = new Taken();
  axis.ticks.forEach((t, i) => {
    out.push(`<path d="M${n(x(t))} ${n(top)}V${n(py1)}" stroke="${ink.grid}" stroke-width="1"/>`);
    const w = wide(ticks[i]) + 8;
    if (!seenTicks.free(x(t) - w / 2, 0, w, 10)) return;
    seenTicks.add(x(t) - w / 2, 0, w, 10);
    out.push(text(ticks[i], x(t), py1 + 8 + LINE / 2, ink.muted, "middle"));
  });

  const group = Math.min(step * (lanes > 1 ? 0.8 : 0.68), lanes * 30);
  const gap = lanes > 1 ? Math.min(2, group / lanes / 5) : 0;
  const h = (group - gap * (lanes - 1)) / lanes;
  const P = (c: number, v: number): [number, number] => [x(v), top + c];
  const taken = new Taken();
  const values: string[] = [];
  series.forEach((s, i) => {
    let thin = "";
    spans[i].forEach((p, k) => {
      if (!p) return;
      const c = (k + 0.5) * step - group / 2 + (spec.stacked ? 0 : i) * (h + gap);
      const [a, b] = [held(p.from), held(p.to)];
      const w = Math.abs(x(a) - x(b));
      if (w >= 0.05) {
        if (h < 4) thin += `M${n(x(a))} ${n(top + c)}H${n(x(b))}V${n(top + c + h)}H${n(x(a))}Z`;
        else if (!spec.stacked) out.push(barPath(P, c, h, a, b, true, look.colors[i]));
        else {
          const cut = w > 3 && p.from !== 0 ? 1.2 : 0;
          out.push(`<rect x="${n(Math.min(x(a), x(b)) + (p.to < 0 ? 0 : cut))}" y="${n(top + c)}" width="${n(w - cut)}" height="${n(h)}" fill="${look.colors[i]}"/>`);
        }
      }
      if (!spec.labels || h < 8) return;
      const v = s.values[k]!;
      const str = percent && !spec.format ? `${plainNumber(Math.abs(p.to - p.from) * 100, 0)}%` : write(v);
      const tw = wide(str, 11);
      const cy = top + c + h / 2;
      if (spec.stacked) {
        if (w >= tw + 6 && h >= 12) values.push(text(str, (x(a) + x(b)) / 2, cy, inkOn(look.colors[i]), "middle", 11));
        return;
      }
      const lx = v < 0 ? x(b) - 5 - tw : x(b) + 5;
      if (!taken.free(lx, cy - 6, tw, 12)) return;
      taken.add(lx, cy - 6, tw, 12);
      values.push(text(str, lx, cy, ink.text, "start", 11));
    });
    if (thin) out.push(`<path d="${thin}" fill="${look.colors[i]}"/>`);
  });
  if (axis.lo <= 0 && axis.hi >= 0) out.push(`<path d="M${n(x(0))} ${n(top)}V${n(py1)}" stroke="${ink.axis}" stroke-width="1"/>`);
  out.push(...values);
  for (let i = 0; i < count; i += every) {
    const cy = top + (i + 0.5) * step;
    const l = names[i] ?? block(cats[i], Math.max(nameW, 20) + 1, 1);
    out.push(labelSvg(l, px0 - 8, cy, ink.text, { align: "end" }));
  }
  if (vTitle) out.push(text(fitText(vTitle.replace(/\s+/g, " "), W - 2 * MARGIN), Math.min(left + plotW / 2, W - MARGIN - wide(fitText(vTitle, W - 2 * MARGIN)) / 2), py1 + 8 + LINE + 4 + LINE / 2, ink.muted, "middle"));
  if (leg.top) out.push(leg.draw(MARGIN, MARGIN + head.height));
  if (leg.bottom) out.push(leg.draw(Math.min(px0, W / 4), height - MARGIN - leg.bottom + 8));
  if (leg.right) out.push(leg.draw(W - leg.right + 16, top));
  return { body: out.join(""), width: W, height };
}

/** Enough of a long list to measure by. */
function sample<T>(list: T[]): T[] {
  return list.length <= 400 ? list : list.filter((_, i) => i % Math.ceil(list.length / 400) === 0);
}

// ---------------------------------------------------------------- scatter

export function drawScatter(spec: ChartSpec, look: Look): Drawn {
  const ink = inks(look.theme);
  const { series, categories: names } = spec;
  const W = look.width;
  const unit = chartUnit(spec);
  const xs = series.flatMap((s) => s.x ?? []);
  const xu = unitOf(xs);
  const ends = (list: number[], u: number): [number, number] => {
    let lo = Infinity;
    let hi = -Infinity;
    for (const v of list) [lo, hi] = [Math.min(lo, v / u), Math.max(hi, v / u)];
    return lo <= hi ? [lo, hi] : [0, 1];
  };
  const all = allValues(spec);
  const near = (r: [number, number]): [number, number] => (r[0] > 0 && r[0] < r[1] * 0.25 ? [0, r[1]] : r);
  const [ymin, ymax] = near(ends(all, unit));
  const yAxis = axisFor(ymin, ymax, { steps: 5, ...(spec.yMin !== undefined ? { lo: spec.yMin / unit } : {}), ...(spec.yMax !== undefined ? { hi: spec.yMax / unit } : {}), ...(all.every(Number.isInteger) && unit <= 1e6 ? { whole: 1 / unit } : {}) });
  const years = xs.length > 0 && xs.every((v) => Number.isInteger(v) && v >= 1500 && v <= 2200);
  const [xmin, xmax] = near(ends(xs, xu));
  const xWhole = xs.every(Number.isInteger) && xu <= 1e6 ? { whole: 1 / xu } : {};
  let xAxis = axisFor(xmin, xmax, { steps: 7, ...xWhole });
  let xt = tickTexts(xAxis, xu, undefined, years);

  const head = titleOf(spec.title, look, ink);
  const leg = placeLegend(spec, look, ink, false);
  const vTitle = valueTitle(spec);
  const yt = tickTexts(yAxis, unit, spec.format);
  const px0 = Math.max(MARGIN + Math.max(...yt.map((t) => wide(t))) + 8, MARGIN + wide(xt[0]) / 2);
  let right = Math.max(MARGIN + wide(xt[xt.length - 1]) / 2, leg.right || 0);
  let plotW = W - px0 - right;
  for (let k = 5; k >= 2 && xt.some((t) => wide(t) + 14 > plotW / Math.max(1, xt.length - 1)); k--) {
    xAxis = axisFor(xmin, xmax, { steps: k, ...xWhole });
    xt = tickTexts(xAxis, xu, undefined, years);
    right = Math.max(MARGIN + wide(xt[xt.length - 1]) / 2, leg.right || 0);
    plotW = W - px0 - right;
  }
  const top = MARGIN + head.height + leg.top + (vTitle ? LINE + 8 : 4) + 3;
  const below = 8 + LINE + (spec.xLabel ? LINE + 6 : 0) + leg.bottom + MARGIN;
  const plotH = look.height ? Math.max(90, look.height - top - below) : Math.round(Math.max(170, Math.min(310, W * 0.52), leg.tall));
  const height = top + plotH + below;
  const py1 = top + plotH;
  const x = (v: number) => px0 + ((v / xu - xAxis.lo) / (xAxis.hi - xAxis.lo)) * plotW;
  const y = (v: number) => py1 - ((v / unit - yAxis.lo) / (yAxis.hi - yAxis.lo)) * plotH;

  const out: string[] = [head.svg];
  if (vTitle) out.push(text(fitText(vTitle.replace(/\s+/g, " "), W - 2 * MARGIN), MARGIN, MARGIN + head.height + leg.top + LINE / 2, ink.muted));
  yAxis.ticks.forEach((t, i) => {
    const cy = y(t * unit);
    out.push(`<path d="M${n(px0)} ${n(cy)}h${n(plotW)}" stroke="${ink.grid}" stroke-width="1"/>`, text(yt[i], px0 - 8, cy, ink.muted, "end"));
  });
  const seenTicks = new Taken();
  xAxis.ticks.forEach((t, i) => {
    const cx = x(t * xu);
    out.push(`<path d="M${n(cx)} ${n(top)}V${n(py1)}" stroke="${ink.grid}" stroke-width="1"/>`);
    const w = wide(xt[i]) + 8;
    if (!seenTicks.free(cx - w / 2, 0, w, 10)) return;
    seenTicks.add(cx - w / 2, 0, w, 10);
    out.push(text(xt[i], cx, py1 + 8 + LINE / 2, ink.muted, "middle"));
  });
  // Axis lines at zero when it is inside, at the edges otherwise.
  const zx = xAxis.lo < 0 && xAxis.hi > 0 ? x(0) : px0;
  const zy = yAxis.lo < 0 && yAxis.hi > 0 ? y(0) : py1;
  out.push(`<path d="M${n(px0)} ${n(zy)}h${n(plotW)}M${n(zx)} ${n(top)}V${n(py1)}" stroke="${ink.axis}" stroke-width="1" fill="none"/>`);

  const total = series.reduce((s, q) => s + q.values.length, 0);
  const r = total > 2000 ? 1.4 : total > 400 ? 2.2 : total > 120 ? 3 : 4;
  const taken = new Taken();
  const placed: [number, number, number][] = [];
  series.forEach((s, i) => {
    let d = "";
    s.values.forEach((v, k) => {
      const xv = s.x?.[k] ?? k + 1;
      if (v === null) return;
      const [cx, cy] = [x(xv), y(v)];
      if (cy < top - 0.5 || cy > py1 + 0.5) return;
      if (total <= 400) {
        out.push(marker(i, cx, cy, r, look.colors[i], ink.paper, 1));
        taken.add(cx - r, cy - r, 2 * r, 2 * r);
        placed.push([cx, cy, k]);
      } else d += `M${n(cx - r)} ${n(cy)}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0`;
    });
    // A cloud is one path: thousands of elements would cost more than they show.
    if (d) out.push(`<path d="${d}" fill="${look.colors[i]}" fill-opacity="0.6"/>`);
  });
  if (names.length && spec.labels !== false && total <= 60) {
    for (const [cx, cy, k] of placed) {
      const s = fitText((names[k] ?? "").replace(/\s+/g, " "), 130, 11);
      const w = wide(s, 11);
      const spots: [number, number][] = [
        [cx + 7, cy],
        [cx - 7 - w, cy],
        [cx - w / 2, cy - 12],
        [cx - w / 2, cy + 12],
      ];
      const spot = spots.find(([lx, ly]) => lx > px0 && lx + w < W - 2 && ly > top && ly < py1 - 4 && taken.free(lx, ly - 6, w, 12));
      if (!s || !spot) continue;
      taken.add(spot[0], spot[1] - 6, w, 12);
      out.push(text(s, spot[0], spot[1], ink.text, "start", 11));
    }
  }
  if (spec.xLabel) out.push(text(fitText(spec.xLabel.replace(/\s+/g, " "), W - 2 * MARGIN), px0 + plotW / 2, py1 + 8 + LINE + 4 + LINE / 2, ink.muted, "middle"));
  if (leg.top) out.push(leg.draw(MARGIN, MARGIN + head.height));
  if (leg.bottom) out.push(leg.draw(Math.min(px0, W / 4), height - MARGIN - leg.bottom + 8));
  if (leg.right) out.push(leg.draw(W - leg.right + 16, top));
  return { body: out.join(""), width: W, height };
}
