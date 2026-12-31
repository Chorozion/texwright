/**
 * Pie and doughnut charts, drawn as SVG: slices clockwise from twelve in the order given, parted by
 * paper, each named beside its slice with its share. With many slices a list at the right names them.
 *
 * Mermaid's `pie` keeps its own drawing (src/diagram/pie.ts). Negative values never get here:
 * parse.ts reports them, since a part of a whole cannot be less than nothing.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import type { ChartSpec } from "../chart.js";
import { labelSvg, n } from "../diagram/svg.js";
import { textWidth } from "../diagram/text.js";
import { valueWriter } from "./format.js";
import { block, type Drawn, fitText, inks, LINE, type Look, MARGIN, spread, TEXT, text, titleOf, unitOf } from "./kit.js";

/** Slices named around the pie; more than this get a list. */
const AROUND = 8;
const LISTED = 24;

export function drawRound(spec: ChartSpec, look: Look): Drawn {
  const ink = inks(look.theme);
  const W = look.width;
  const head = titleOf(spec.title, look, ink);
  const values = spec.series[0].values.map((v) => Math.max(0, v ?? 0));
  const unit = unitOf(values);
  const total = values.reduce((s, v) => s + v / unit, 0);
  const write = valueWriter(values, spec.format);
  const doughnut = spec.kind === "doughnut";
  const top = MARGIN + head.height;

  let slices = values.map((v, i) => ({ name: spec.categories[i] ?? "", v, part: total ? v / unit / total : 0, color: look.colors[i] })).filter((s) => s.v > 0);
  if (!slices.length) {
    const r = 70;
    const h = top + 2 * r + 2 * MARGIN;
    const cy = top + r + MARGIN;
    return { body: `${head.svg}<circle cx="${n(W / 2)}" cy="${n(cy)}" r="${r}" fill="none" stroke="${ink.axis}" stroke-width="1"/>${text("All values are zero", W / 2, cy, ink.muted, "middle")}`, width: W, height: h };
  }
  // A drawing of a set height lists as many as it has rows for.
  const listed = look.height ? Math.max(AROUND, Math.min(LISTED, Math.floor((look.height - top - 2 * MARGIN) / (LINE + 4)))) : LISTED;
  if (slices.length > listed) {
    // Slivers past the list's length cannot be told apart; together they still add up.
    const order = [...slices].sort((a, b) => b.v - a.v).slice(0, listed - 1);
    const keep = new Set(order);
    const rest = slices.filter((s) => !keep.has(s));
    const part = rest.reduce((s, x) => s + x.part, 0);
    slices = [...slices.filter((s) => keep.has(s)), { name: `${rest.length} others`, v: rest.reduce((s, x) => s + x.v / unit, 0) * unit, part, color: ink.axis }];
  }

  // All shares with the same decimals: none when every one is a whole percentage.
  const few = slices.every((s) => Math.abs(s.part * 100 - Math.round(s.part * 100)) < 1e-6);
  const share = (p: number) => (p > 0 && p < 0.0005 ? "<0.1%" : `${(p * 100).toFixed(few ? 0 : 1)}%`);
  const detail = (s: (typeof slices)[number]) => {
    const p = share(s.part);
    const v = write(s.v);
    return spec.labels === true && v !== p ? `${v}  (${p})` : spec.labels === false ? "" : p;
  };

  let acc = 0;
  const arcs = slices.map((s) => {
    const a0 = acc * 2 * Math.PI;
    acc += s.part;
    return { a0, a1: acc * 2 * Math.PI };
  });
  const draw = (cx: number, cy: number, r: number): string => {
    const hole = doughnut ? r * 0.6 : 0;
    const at = (a: number, q: number) => `${n(cx + Math.sin(a) * q)} ${n(cy - Math.cos(a) * q)}`;
    const out: string[] = [];
    slices.forEach((s, i) => {
      const { a0, a1 } = arcs[i];
      const big = a1 - a0 > Math.PI ? 1 : 0;
      if (a1 - a0 > 2 * Math.PI - 1e-6) out.push(hole ? `<circle cx="${n(cx)}" cy="${n(cy)}" r="${n((r + hole) / 2)}" fill="none" stroke="${s.color}" stroke-width="${n(r - hole)}"/>` : `<circle cx="${n(cx)}" cy="${n(cy)}" r="${n(r)}" fill="${s.color}"/>`);
      else if (hole) out.push(`<path d="M${at(a0, r)}A${n(r)} ${n(r)} 0 ${big} 1 ${at(a1, r)}L${at(a1, hole)}A${n(hole)} ${n(hole)} 0 ${big} 0 ${at(a0, hole)}Z" fill="${s.color}"/>`);
      else out.push(`<path d="M${n(cx)} ${n(cy)}L${at(a0, r)}A${n(r)} ${n(r)} 0 ${big} 1 ${at(a1, r)}Z" fill="${s.color}"/>`);
    });
    // Cuts of one width all round, drawn over the slices.
    if (slices.length > 1) for (const a of arcs) out.push(`<path d="M${at(a.a0, hole ? hole - 1 : 0)}L${at(a.a0, r + 1)}" stroke="${ink.paper}" stroke-width="${slices.length > 40 ? 0.6 : 1.8}"/>`);
    if (hole && total * unit < Infinity) {
      const sum = write(Number((total * unit).toPrecision(12)));
      const pct = Math.abs(total * unit - 100) < 1.5 || Math.abs(total * unit - 1) < 0.015;
      // A total of 100 or 1 is a share again, and says nothing.
      if (!pct && textWidth(sum, 18, true) < hole * 1.7) out.push(labelSvg(block(sum, Infinity, 1, 18, true), cx, cy - 6, ink.text), text("Total", cx, cy + 12, ink.muted, "middle"));
    }
    return out.join("");
  };

  if (slices.length <= AROUND && spec.legend !== "right" && spec.legend !== "bottom") {
    const arm = 26;
    const most = look.height ? Math.min(105, (look.height - top - 2 * MARGIN - 20) / 2) : 105;
    const lay = (nameMax: number, lines: number) => slices.map((s, i) => {
      const mid = slices.length === 1 ? Math.PI / 2 : (arcs[i].a0 + arcs[i].a1) / 2;
      const name = spec.legend === "none" && !s.name ? block("") : block(s.name, nameMax, lines, TEXT);
      const d = detail(s);
      return { i, mid, side: Math.sin(mid) >= -1e-9 ? 1 : -1, name, d, w: Math.max(name.width, textWidth(d, TEXT)), h: name.height + (d ? LINE : 0) + 5 };
    });
    const beside = (list: typeof labs, side: number) => Math.max(0, ...list.filter((l) => l.side === side).map((l) => l.w));
    const radius = (list: typeof labs) => Math.min(most, (W - 2 * MARGIN - beside(list, -1) - beside(list, 1) - 2 * arm) / 2);
    let labs = lay(Math.min(190, W * 0.3), 2);
    if (radius(labs) < most * 0.85) {
      // Long names beside a small ring: they take another line instead, as long as every word stays whole.
      const word = Math.max(0, ...slices.flatMap((s) => s.name.split(/\s+/).map((x) => textWidth(x, TEXT))));
      const tight = lay(Math.max(word + 1, W * 0.17), 3);
      const cut = tight.some((l, i) => l.name.lines.length > labs[i]!.name.lines.length && l.name.lines.at(-1)!.some((p) => p.text.endsWith("\u2026")));
      if (word < W * 0.3 && !cut && radius(tight) > radius(labs) + 4) labs = tight;
    }
    const left = labs.filter((l) => l.side < 0);
    const right = labs.filter((l) => l.side > 0);
    const wl = beside(labs, -1);
    const wr = beside(labs, 1);
    const need = (list: typeof labs) => list.reduce((s, l) => s + l.h, 0);
    const r = Math.max(36, radius(labs));
    // Names go near their slices, past the top or bottom of the pie when a crowd needs it.
    const room = look.height ? Math.max(r + 10, need(left) / 2, need(right) / 2) : Infinity;
    const placed = [left, right].map((list) =>
      spread(
        list.map((l) => -Math.cos(l.mid) * (r + 12)),
        list.map((l) => l.h),
        -room,
        room,
      ),
    );
    let up = r + 6;
    let down = r + 6;
    [left, right].forEach((list, q) =>
      list.forEach((l, k) => {
        up = Math.max(up, l.h / 2 - placed[q][k]);
        down = Math.max(down, l.h / 2 + placed[q][k]);
      }),
    );
    const cx = W / 2 + (wl - wr) / 2;
    const cy = top + up + 2;
    const out = [head.svg, draw(cx, cy, r)];
    [left, right].forEach((list, q) => {
      const y = placed[q].map((v) => cy + v);
      list.forEach((l, k) => {
        const sx = cx + Math.sin(l.mid) * (r + 2);
        const sy = cy - Math.cos(l.mid) * (r + 2);
        const ex = cx + Math.sin(l.mid) * (r + 11);
        const ey = cy - Math.cos(l.mid) * (r + 11);
        const tx = cx + l.side * (r + arm);
        // The line meets the name at the height of its first line.
        const ly = y[k];
        out.push(`<path d="M${n(sx)} ${n(sy)}L${n(ex)} ${n(ey)}L${n(tx - l.side * 5)} ${n(ly)}" fill="none" stroke="${ink.axis}" stroke-width="1" stroke-linejoin="round"/>`);
        const align = l.side > 0 ? "start" : "end";
        const t = ly - (l.h - 5) / 2;
        out.push(labelSvg(l.name, tx, t + l.name.height / 2, ink.text, { align }));
        if (l.d) out.push(text(l.d, tx, t + l.name.height + LINE / 2, ink.muted, align));
      });
    });
    return { body: out.join(""), width: W, height: cy + down + MARGIN };
  }

  // A list: a box in the slice's color, the name, the share at the right.
  const rowH = LINE + 4;
  const details = slices.map(detail);
  const dw = Math.max(...details.map((d) => textWidth(d, TEXT)));
  const widest = Math.max(...slices.map((s) => textWidth(s.name, TEXT)));
  const r = Math.max(36, Math.min(look.height ? (look.height - top - 2 * MARGIN) / 2 : 110, W * 0.24));
  // In a narrow picture the names would be cut to nothing beside the pie; below it they have the full width.
  const beside = W - 2 * r - 34 - dw - 36 - 2 * MARGIN;
  const below = !look.height && ((spec.legend === "bottom" && slices.length <= AROUND) || beside < Math.min(100, widest));
  const nameMax = Math.max(40, below ? W - dw - 50 : beside);
  const names = slices.map((s) => fitText(s.name.replace(/\s+/g, " "), nameMax));
  const nw = Math.max(...names.map((s) => textWidth(s, TEXT)));
  const listW = 18 + nw + (dw ? 18 + dw : 0);
  const listH = slices.length * rowH;
  const plotH = below ? 2 * r + 14 + listH : Math.max(2 * r, listH);
  const block0 = below ? 0 : 2 * r + 34 + listW;
  const cx = below ? W / 2 : Math.max(MARGIN, (W - block0) / 2) + r;
  const cy = top + 4 + (below ? r : plotH / 2);
  const lx = below ? (W - listW) / 2 : cx + r + 34;
  const ly = below ? cy + r + 14 : top + 4 + (plotH - listH) / 2;
  const out = [head.svg, draw(cx, cy, r)];
  slices.forEach((s, i) => {
    const y = ly + (i + 0.5) * rowH;
    out.push(`<rect x="${n(lx)}" y="${n(y - 5)}" width="10" height="10" rx="1.5" fill="${s.color}"/>`, text(names[i], lx + 18, y, ink.text));
    if (details[i]) out.push(text(details[i], lx + listW, y, ink.muted, "end"));
  });
  return { body: out.join(""), width: W, height: top + 4 + plotH + MARGIN + 2 };
}
