/**
 * Sets a table: works out its column widths (tablefit.ts), wraps and aligns
 * the cells, stacks the rows with booktabs rules, and can set any run of rows
 * under a repeated header for a table that goes over several pages.
 *
 * It does not place the table on a page (typesetter.ts and the page builder
 * do) and reports nothing itself: what gave way is returned as notes.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import { type Block, type Inline, type Pos, type TableCell, headedByRow, tablePlace, tableShare } from "../ast.js";
import { type LineBreakResult, VListBuilder, breakParagraph, glue, hpack, kern, nodeOf, setStruct, tagBox, vpack } from "../layout/index.js";
import type { ElementTag, StructNode } from "../layout/tags.js";
import type { HBox, HNode, Rule, VBox, VNode } from "../layout/types.js";
import { type BreakLevel, breakable, keepNumbersWhole } from "./breaks.js";
import type { InlineState, Theme } from "./style.js";
import { PADDING, type TableFit, fitTable } from "./tablefit.js";

export type TableBlock = Extract<Block, { t: "Table" }>;

export interface TableHost {
  theme: Theme;
  /** Inline content as a horizontal list; with `whole`, short formulas are kept in one piece. */
  content(c: Inline[], state: InlineState, whole: boolean): HNode[];
  hyphenator(): { points(word: string): number[] } | undefined;
  /** Whether the layout may be changed to make the table fit (front matter `layout-repair`). */
  repair: boolean;
}

export interface SetTable {
  /** The whole table, in a box as wide as the column. */
  box: HBox;
  fit: TableFit;
  /** What gave way to make it fit, for a reader: "text 10pt to 8.5pt". Empty when nothing did. */
  changes: string[];
  bodyRows: number;
  /**
   * Body rows from `from` on that fit in `height`, under the header, as a box; `next` is the first
   * row left out. Null when fewer than a sensible number fit.
   */
  chunk(from: number, height: number): { box: HBox; next: number } | null;
}

/** Most cells whose words are measured; past this the table is judged by the ones seen. */
const MEASURE_LIMIT = 2000;

/** The column each cell starts in: a \multirow cell covers its column in the rows below, which leave it out. */
export function cellColumns(rows: readonly TableCell[][]): number[][] {
  const starts: number[][] = [];
  const covered = new Map<number, number>();
  for (const r of rows) {
    const s: number[] = [];
    const added = new Map<number, number>();
    let col = 0;
    for (const c of r) {
      while ((covered.get(col) ?? 0) > 0) col++;
      s.push(col);
      const span = c.colspan ?? 1;
      if ((c.rowspan ?? 1) > 1) for (let k = 0; k < span; k++) added.set(col + k, c.rowspan! - 1);
      col += span;
    }
    for (const [k, n] of covered) covered.set(k, n - 1);
    for (const [k, n] of added) covered.set(k, n);
    starts.push(s);
  }
  return starts;
}

/** A cell's own place in the source when its content has one, else the table's. */
function cellPos(c: TableCell, table: Pos | undefined): Pos | undefined {
  for (const i of c.content) if (i.pos) return i.pos;
  return table;
}

/** A copy of a header row for the next page: same ink, without the marks (anchors, notes) that may exist only once. */
function repeated(n: HNode | VNode): HNode | VNode {
  if (n.t !== "hbox" && n.t !== "vbox") return n;
  const children = (n.children as (HNode | VNode)[]).filter((c) => c.t !== "anchor" && c.t !== "footnote" && c.t !== "float" && c.t !== "outline" && c.t !== "struct").map(repeated);
  return { ...n, children } as HBox | VBox;
}

interface Row {
  box: HBox;
  head: boolean;
  /** \multirow cells that start here: placed once the rows below are known. */
  tall: { cell: HBox; span: number; height: number; depth: number; lastDepth: number }[];
}

export function setTable(b: TableBlock, host: TableHost, width: number, opts: { force: boolean; tag?: ElementTag }): SetTable | null {
  const t = host.theme;
  const base = t.name === "article" ? t.size * 0.91 : t.size * 0.9;
  const tag: ElementTag = opts.tag ?? { kind: "table", pos: b.pos, id: b.id };
  const rows = [...b.head.map((r) => ({ r, head: true })), ...b.body.map((r) => ({ r, head: false })), ...(b.foot ?? []).map((r) => ({ r, head: false }))];
  const starts = cellColumns(rows.map((x) => x.r));
  const ncol = Math.max(b.align.length, ...rows.map(({ r }, i) => r.reduce((m, c, j) => Math.max(m, starts[i]![j]! + (c.colspan ?? 1)), 0)), 1);
  const state = (head: boolean, size: number): InlineState => ({ bold: head && !b.plainHead, italic: false, mono: false, sans: false, size, smallCaps: false });
  // sx: numbers and short formulas stay whole only where layout repair is on; without it tables are set as 0.3 set them.
  const content = (c: Inline[], st: InlineState): HNode[] => {
    const list = host.content(c, st, host.repair);
    return host.repair ? keepNumbersWhole(list) : list;
  };

  // ---- widths
  const natural = new Array<number>(ncol).fill(0);
  const spanning: { c: TableCell; head: boolean; col: number; width: number }[] = [];
  rows.forEach(({ r, head }, i) => {
    r.forEach((c, j) => {
      const col = starts[i]![j]!;
      const w = hpack(content(c.content, state(head, base))).box.width;
      if ((c.colspan ?? 1) === 1) natural[col] = Math.max(natural[col]!, w);
      else spanning.push({ c, head, col, width: w });
    });
  });
  const pieces = new Map<string, number[]>();
  /** The widest piece of each column that `level` does not break, measured as it is set (code, bold, math). */
  const least = (level: BreakLevel, hyphenate: boolean): number[] => {
    const key = `${level}${hyphenate}`;
    let out = pieces.get(key);
    if (out) return out;
    out = new Array<number>(ncol).fill(0);
    let measured = 0;
    const widest = (c: TableCell, head: boolean): number => {
      // Broken at every opportunity, each line's overflow past a near-zero width is the width of a piece.
      const res = breakParagraph(content(breakable(c.content, level), state(head, base)), { lineWidth: 0.01, raggedRight: true, hyphenate: hyphenate ? host.hyphenator() : undefined });
      return Math.max(0, ...res.overfull.map((o) => o.amount));
    };
    rows.forEach(({ r, head }, i) => {
      r.forEach((c, j) => {
        if ((c.colspan ?? 1) !== 1 || measured++ > MEASURE_LIMIT) return;
        const col = starts[i]![j]!;
        out![col] = Math.max(out![col]!, widest(c, head));
      });
    });
    if (host.repair) {
      // A spanning cell's longest word needs its columns together to be as wide.
      for (const s of spanning) {
        const span = s.c.colspan!;
        const have = out.slice(s.col, s.col + span).reduce((x, w) => x + w, 0) + 2 * PADDING[PADDING.length - 1]! * (span - 1);
        const lack = measured++ > MEASURE_LIMIT ? 0 : widest(s.c, s.head) - have;
        if (lack > 0) for (let k = s.col; k < s.col + span && k < ncol; k++) out[k] = out[k]! + lack / span;
      }
      for (let k = 0; k < ncol; k++) natural[k] = Math.max(natural[k]!, out[k]!);
    }
    pieces.set(key, out);
    return out;
  };

  const available = width - 2 * PADDING[0] * ncol;
  const plain = natural.map((w) => Math.max(w, base));
  let given: number[] | null = null;
  if (b.widths?.some((w) => w)) {
    const asked = b.widths.slice(0, ncol);
    // Columns without a width (tabularx's l beside an X) keep their natural width; the
    // sized ones share what is left when they would not fit beside them.
    const natTotal = asked.reduce((a: number, w, k) => a + (w ? 0 : plain[k]!), 0);
    const relTotal = asked.reduce((a: number, w) => a + (w ?? 0), 0) * available;
    const room = Math.max(available - natTotal, available * 0.25);
    const scale = asked.some((w) => !w) && relTotal > room ? room / relTotal : 1;
    given = asked.map((w, k) => (w ? w * available * scale : plain[k]!));
    while (given.length < ncol) given.push(plain[given.length]!);
  }
  let fit: TableFit | null;
  const usual = (widths: number[]): TableFit => ({ widths, pad: PADDING[0], scale: 1, level: 1, hyphenate: false });
  if (!given && plain.reduce((a, w) => a + w, 0) <= available) fit = usual(plain);
  else if (host.repair) fit = fitTable(natural, given, width, base, least, opts.force);
  else if (given) fit = usual(given);
  else {
    const floor = least(1, false).map((w, k) => Math.min(plain[k]!, Math.max(w + 0.5, base)));
    const spare = available - floor.reduce((a, w) => a + w, 0);
    const want = plain.map((w, k) => w - floor[k]!);
    const total = want.reduce((a, w) => a + w, 0);
    fit = usual(spare > 0 && total > 0 ? floor.map((w, k) => w + (spare * want[k]!) / total) : floor);
  }
  if (!fit) return null;
  const asked = tableShare(b);
  if (asked) {
    // Room to spare goes to the columns of words, so numbers stay near their headings.
    const spare = width * asked - fit.widths.reduce((a, w) => a + w, 0) - 2 * fit.pad * ncol;
    const words = fit.widths.map((w, k) => (["left", null, undefined].includes(b.align[k]) ? w : 0));
    const by = words.some((w) => w) ? words : fit.widths;
    const total = by.reduce((a, w) => a + w, 0);
    if (spare > 0.01) fit = { ...fit, widths: fit.widths.map((w, k) => w + (spare * by[k]!) / total) };
  }
  const { widths, pad, level: maxLevel } = fit;
  const size = base * fit.scale;
  const tableWidth = widths.reduce((a, w) => a + w, 0) + 2 * pad * ncol;

  // ---- cells and rows
  const wrap = (c: TableCell, head: boolean, w: number, align: TableCell["align"]): LineBreakResult => {
    let best: LineBreakResult | undefined;
    // Lines follow the column's alignment, as the cells that fit on one line do.
    const skips = !host.repair || !align || align === "left" ? { raggedRight: true, emergencyStretch: w } : { leftSkip: glue(0, 1, 0, 1), rightSkip: align === "center" ? glue(0, 1, 0, 1) : glue(0), parFillSkip: glue(0) };
    // The mildest breaks that keep the cell inside its column.
    for (let level = 0 as BreakLevel; level <= maxLevel; level++) {
      const res = breakParagraph(content(breakable(c.content, level), state(head, size)), {
        lineWidth: w,
        ...skips,
        hyphenate: fit!.hyphenate && level === maxLevel ? host.hyphenator() : undefined,
      });
      const bad = (r: LineBreakResult) => r.overfull.filter((o) => o.amount > 1).length;
      if (!best || bad(res) <= bad(best)) best = res;
      if (!bad(best)) break;
    }
    return best!;
  };
  const side = headedByRow(b);
  const cellBox = (c: TableCell, head: boolean, col: number, row: StructNode): { box: HBox; lastDepth: number } => {
    const span = c.colspan ?? 1;
    const w = widths.slice(col, col + span).reduce((a, x) => a + x, 0) + 2 * pad * (span - 1);
    const align = c.align ?? b.align[col] ?? null;
    const list = content(c.content, state(head, size));
    const tag: ElementTag = { kind: "cell", pos: cellPos(c, b.pos), inner: { left: 0, right: w }, up: row, head, ...(side && col === 0 ? { side } : {}), ...(span > 1 ? { colspan: span } : {}), ...((c.rowspan ?? 1) > 1 ? { rowspan: c.rowspan } : {}) };
    if (hpack([...list]).box.width <= w + 0.01) {
      const left = align === "right" || align === "center" ? [glue(0, 1, 0, 1)] : [];
      const right = align === "left" || align === null || align === "center" ? [glue(0, 1, 0, 1)] : [];
      const box = tagBox(hpack([...left, ...list, ...right], { width: w }).box, tag);
      return { box, lastDepth: box.depth };
    }
    // Wrapped: a top-aligned paragraph (LaTeX's p{} column).
    const inner = new VListBuilder({ baselineSkip: size * 1.2, lineSkip: 1, lineSkipLimit: 0 });
    for (const l of wrap(c, head, w, align).lines) inner.box(l);
    const v = vpack(inner.list).box;
    const firstH = (v.children.find((x) => x.t === "hbox") as HBox | undefined)?.height ?? 0;
    return { box: tagBox(hpack([{ ...v, height: firstH, depth: v.height + v.depth - firstH }], { width: w }).box, tag), lastDepth: v.depth };
  };
  let wraps = false;
  const rowOf = (r: TableCell[], head: boolean, at: number[]): Row => {
    const children: HNode[] = [];
    const tall: Row["tall"] = [];
    const row: StructNode = { role: "TR", up: nodeOf(tag) };
    let col = 0;
    r.forEach((c, j) => {
      // Columns covered by a cell from a row above stay empty.
      for (; col < at[j]!; col++) children.push(kern(widths[col]! + 2 * pad));
      const { box: cell, lastDepth } = cellBox(c, head, col, row);
      if ((c.rowspan ?? 1) > 1) {
        tall.push({ cell, span: c.rowspan!, height: cell.height, depth: cell.depth, lastDepth });
        // Placed below, across its rows; it does not make its first row taller.
        if (host.repair) {
          cell.height = Math.min(cell.height, size * 0.75);
          cell.depth = Math.min(cell.depth, size * 0.3);
        }
      } else if (cell.depth > size * 1.1) {
        // The last line counts as one with tails (g, p), so the room under a row does not hang on its letters.
        cell.depth += Math.max(0, size * 0.3 - lastDepth);
        if (!head && cell.depth - lastDepth > size * 0.9) wraps = true;
      }
      children.push(kern(pad), cell, kern(pad));
      col += c.colspan ?? 1;
    });
    const box = hpack(children, { width: tableWidth }).box;
    box.height = Math.max(box.height, size * 0.75);
    box.depth = Math.max(box.depth, size * 0.3);
    return { box, head, tall };
  };
  const set = rows.map(({ r, head }, i) => rowOf(r, head, starts[i]!));

  // ---- stacking
  const isArticle = t.name === "article";
  const rule = (thick: number): Rule => ({ t: "rule", height: thick, depth: 0, color: t.ruleColor });
  const heads = b.head.length;
  const ruled = new Set((b.rules ?? []).map((i) => i + heads));
  // Where text wraps, rows as close as lines would run together: a little room says where each one starts.
  const apart = wraps ? size * 0.2 : 0;
  /** The rows given (indexes into `set`) between the table's rules, as a vertical list. */
  const stack = (which: readonly number[], again: boolean): VNode[] => {
    const tv = new VListBuilder({ baselineSkip: size * 1.25, lineSkip: 2, lineSkipLimit: 0 });
    tv.rule(rule(isArticle ? 0.88 : 0.6));
    tv.kern(size * 0.3);
    which.forEach((k, at) => {
      if (ruled.has(k) && !(again && at === heads)) {
        tv.kern(size * 0.2);
        tv.rule(rule(isArticle ? 0.4 : 0.5));
        tv.kern(size * 0.4);
      }
      else if (apart && at > 0 && !set[k]!.head && !set[which[at - 1]!]!.head) tv.kern(apart);
      const row = set[k]!;
      // The header is read once; its copies are for the eye.
      tv.box(again && row.head ? setStruct(repeated(row.box) as HBox, { role: "Artifact" }) : row.box);
      if (row.head && which[at + 1] !== undefined && !set[which[at + 1]!]!.head) {
        tv.kern(size * 0.3);
        tv.rule(rule(isArticle ? 0.55 : 0.8));
        tv.kern(size * 0.3);
      }
    });
    tv.kern(size * 0.35);
    tv.rule(rule(isArticle ? 0.88 : 0.6));
    return tv.list;
  };
  /** Baseline of every row, from the top. */
  const baselines = (list: readonly VNode[]): Map<object, number> => {
    const at = new Map<object, number>();
    let y = 0;
    for (const n of list) {
      if (n.t === "glue" || n.t === "kern") y += n.width;
      else if (n.t === "rule") y += (n.height ?? 0) + (n.depth ?? 0);
      else if (n.t === "hbox") {
        at.set(n, y + n.height);
        y += n.height + n.depth;
      }
    }
    return at;
  };
  const all = set.map((_, k) => k);
  let list = stack(all, false);
  if (set.some((r) => r.tall.length)) {
    // \multirow: centred between the first baseline of its first row and the last of its last; a cell
    // taller than its rows makes the last of them deeper, so it never reaches the row below.
    for (const pass of [1, 2]) {
      const y = baselines(list);
      set.forEach((row, k) => {
        for (const m of row.tall) {
          const last = set[Math.min(k + m.span, set.length) - 1]!;
          const from = y.get(row.box)!;
          const to = y.get(last.box)! + last.box.depth;
          if (pass === 1) {
            const lack = m.height + m.depth - (to - from + row.box.height);
            if (host.repair && lack > 0.01) last.box.depth += lack;
          } else {
            const free = to - from + row.box.height - (m.height + m.depth);
            const lines = m.depth - m.lastDepth;
            m.cell.shift = host.repair ? Math.max(0, lines < 0.01 ? (y.get(last.box)! - from) / 2 : free / 2 - row.box.height + m.height) : ((m.span - 1) / 2) * size * 1.25;
          }
        }
      });
      if (pass === 1) list = stack(all, false);
    }
  }
  const place = tablePlace(b, t.bodySans);
  const placed = (l: VNode[]): HBox => {
    const box = tagBox(vpack(l).box, tag);
    const fill = glue(0, 1, 0, 1);
    return hpack([...(place === "left" ? [] : [fill]), box, ...(place === "right" ? [] : [fill])], { width }).box;
  };

  // ---- runs of rows
  const tops: number[] = [];
  const bottoms: number[] = [];
  {
    const y = baselines(list);
    for (const r of set) {
      tops.push(y.get(r.box)! - r.box.height);
      bottoms.push(y.get(r.box)! + r.box.depth);
    }
  }
  /** Rows that belong to a \multirow cell above them: no page break before these. */
  const held = new Set<number>();
  set.forEach((r, k) => {
    for (const m of r.tall) for (let i = 1; i < m.span; i++) held.add(k + i);
  });
  const total = set.length;
  const frame = (heads ? bottoms[heads - 1]! + size * 0.6 + 0.8 : size * 0.3 + 0.88) + size * 0.35 + 0.88 + 2;
  const chunk: SetTable["chunk"] = (from, height) => {
    const first = heads + from;
    let to = first;
    while (to < total && frame + bottoms[to]! - tops[first]! <= height) to++;
    if (to < total) {
      while (to > first && held.has(to)) to--;
      // Two rows at least on either side of the break, unless the rows are too tall for that.
      const roomy = (bottoms[Math.min(first + 1, total - 1)]! - tops[first]!) * 2 < height;
      if (total - to === 1 && to - first > 2 && !held.has(to - 1)) to--;
      if (to === first || (roomy && to - first < 2)) return null;
    }
    const which = [...all.slice(0, heads), ...all.slice(first, to)];
    return { box: placed(stack(which, from > 0)), next: to - heads };
  };

  const changes: string[] = [];
  if (fit.pad !== PADDING[0]) changes.push(`padding ${PADDING[0]}pt to ${fit.pad}pt`);
  if (fit.scale !== 1) changes.push(`text ${round(base)}pt to ${round(size)}pt`);
  if (fit.level === 2 && (fit.pad !== PADDING[0] || breaksTokens(least))) changes.push(fit.hyphenate ? "long words hyphenated" : "long words broken at their separators");
  if (fit.level === 3) changes.push("words broken anywhere");
  return { box: placed(list), fit, changes, bodyRows: total - heads, chunk };
}

function round(v: number): number {
  return Math.round(v * 10) / 10;
}

/** Whether breaking long tokens narrowed any column. */
function breaksTokens(least: (level: BreakLevel, hyphenate: boolean) => number[]): boolean {
  const words = least(1, false);
  return least(2, false).some((w, k) => w < words[k]! - 0.5);
}
