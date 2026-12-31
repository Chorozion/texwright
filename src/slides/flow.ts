/**
 * Fitting content into a region of a slide: items get sizes, are stacked, and when they do not
 * fit are tightened, shrunk, set in two columns or cut into pages at sensible points.
 *
 * The order is: tighter spacing; text smaller in steps of 5%, never below the brand's minimum;
 * a long list of short items in two columns; then pages. What is left too big after that (a cell
 * taller than a slide, a wide formula) stays too big, for check.ts to report.
 *
 * Coordinates here are relative to the region. build.ts puts the results on slides.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import type { Brand } from "../brand.js";
import type { ChartSpec } from "../chart.js";
import { drawChart } from "../charts/index.js";
import { inkWidth } from "../lint.js";
import { perRow } from "../transform/cards.js";
import { readable } from "./color.js";
import type { CardsItem, CellSpec, CodeItem, ColumnsItem, Item, Palette, PanelItem, ParaSpec, PictureItem, Span, TableItem, TextItem } from "./content.js";
import { type Line, Measurer, WRAP_SAFETY } from "./measure.js";
import type { BoxRole, ImageBox, MathBox, Run, ShapeBox, SlideBox, SlidePara, TableBox, TextBox } from "./types.js";

/** Text size as a share of the brand's, and the space between things as a share of the usual. */
export interface Scale {
  text: number;
  space: number;
}

export interface Stack {
  /** Placed from the region's top left corner. */
  boxes: SlideBox[];
  height: number;
  /** Something is wider than its place and cannot be broken. */
  wide: boolean;
  /** Footnotes marked in it. */
  notes: number[];
}

const FULL: Scale = { text: 1, space: 1 };
const TIGHT_SPACE = 0.6;
/** Tried in this order on a slide with room to spare, up to this share of it. */
const ROOMY: readonly Scale[] = [{ text: 1, space: 1.3 }, { text: 1.1, space: 1.3 }, { text: 1.1, space: 1.6 }, { text: 1.2, space: 1.6 }, { text: 1.2, space: 2 }];
const FULL_ENOUGH = 0.8;
/** Space between two items, in ems of the body size. */
const ITEM_GAP = 0.8;
const CODE_PAD: [number, number] = [10, 14];
const PANEL_PAD: [number, number] = [12, 16];
const COLUMN_GAP = 32;
/** Between cards, inside them, and the least a card may be wide. */
const CARD_GAP = 16;
const CARD_PAD: [number, number] = [14, 18];
const CARD_LEAST = 120;
/** How tall a card may be drawn when the slide has room: figures, points. */
const CARD_TALL: Readonly<Record<string, number>> = { stats: 170, cards: 220, steps: 0 };
/** Pictures drawn by texwright may be enlarged this far past their natural size, photographs less. */
const DIAGRAM_ZOOM = 1.8;
const PHOTO_ZOOM = 1.5;
/** Points a chart's pixel becomes, across a slide and in part of one: its labels are 12 pixels high. */
const CHART_ZOOM: [number, number] = [1.3, 1.1];
/** Charts with more marks than this keep the picture they came with. */
const CHART_MARKS = 4000;
/** Rows looked at for a table's column widths. */
const WIDTH_ROWS = 400;
/** An indent step, in ems. */
const STEP = 1.15;

/** Sizes in half points: what PowerPoint's size box shows. */
const half = (v: number): number => Math.round(v * 2) / 2;
const sum = (list: readonly number[]): number => list.reduce((a, b) => a + b, 0);

interface Sized {
  /** Height wanted and the least it can be drawn in (they differ for pictures only). */
  height: number;
  least: number;
  wide: boolean;
  make(y: number, height: number): SlideBox[];
}

/** Part of an item that is never cut. */
interface Chunk {
  item: Item;
  height: number;
  /** Space above it when it is not first on its page. */
  gap: number;
  /** Height its item adds on every page it is on (padding, a repeated table head). */
  lead: number;
  /** Cost of starting a page here, where a page more costs 10; Infinity forbids it. */
  cost: number;
  notes: number[];
  /** Paragraph, code line or table row. */
  index: number;
  /** The text line taken of a paragraph that is cut. */
  line?: Line;
  /** A blank code line: nothing at the foot of a page. */
  blank?: boolean;
  /** It holds the start of its item's part (a paragraph's first line). */
  first: boolean;
}

export class Flow {
  readonly body: number;
  readonly min: number;
  private chartPalette: readonly string[];
  /** What a table cell without a colour of its own is drawn in. */
  private readonly usualText: string;
  /** Charts drawn for a size, since fitting asks for the same one several times. */
  private readonly charts = new WeakMap<ChartSpec, Map<string, { bytes: Uint8Array; natural: [number, number] }>>();

  constructor(
    readonly measurer: Measurer,
    brand: Brand,
    private readonly colors: Palette,
    /** Height a footnote takes at the foot of a slide, by number. */
    private readonly noteHeight: (n: number) => number,
    /** How charts are drawn: a diagram theme, when one is called for. */
    private chartTheme?: string,
  ) {
    this.chartPalette = brand.colors.chart;
    this.usualText = brand.colors.text;
    this.body = brand.slides.bodySize;
    this.min = Math.min(brand.slides.minSize, this.body);
  }

  /** Colours for what is laid out from here on: the palette object itself is changed by the caller. */
  chartsIn(palette: readonly string[], theme: string | undefined): void {
    this.chartPalette = palette;
    this.chartTheme = theme;
  }

  size(rel: number, scale: Scale): number {
    return Math.max(this.min, half(this.body * rel * scale.text));
  }

  private step(scale: Scale): number {
    return Math.max(this.min, this.body * scale.text) * STEP;
  }

  // ---------------------------------------------------------------- paragraphs

  para(p: ParaSpec, scale: Scale): SlidePara {
    const byLevel = p.rel === 1 && p.kind !== "heading" ? [1, 0.9, 0.85][Math.min(p.level, 2)]! : 1;
    const size = this.size(p.rel * byLevel, scale);
    const step = this.step(scale);
    const hanging = p.hanging * step;
    let indent = p.indent * step;
    if (p.label) indent = Math.max(indent, hanging + this.measurer.unit(p.label, "body", false, false) * size + size * 0.45);
    return {
      runs: p.runs.map((r) => this.run(r, size)),
      level: p.level,
      size,
      ...(p.bullet ? { bullet: p.bullet } : {}),
      indent,
      hanging,
      align: p.align ?? "left",
      lineSpacing: p.kind === "code" ? 1.25 : 1.3,
      spaceBefore: p.before * this.body * scale.text * scale.space,
      spaceAfter: 0,
      ...(p.kind ? { kind: p.kind } : {}),
      ...(p.pos ? { pos: p.pos } : {}),
    };
  }

  run(r: Span, size: number): Run {
    if (r.lineBreak) return { text: "", lineBreak: true };
    const out: Run = { text: r.text };
    if (r.bold) out.bold = true;
    if (r.italic) out.italic = true;
    if (r.underline) out.underline = true;
    if (r.strike) out.strike = true;
    if (r.mono) out.mono = true;
    if (r.smallCaps) out.smallCaps = true;
    if (r.color) out.color = r.color;
    if (r.highlight) out.highlight = r.highlight;
    if (r.link) out.link = r.link;
    if (r.math !== undefined) out.math = r.math;
    // Text asked to be small is still held to the readable minimum; raised marks are smaller by nature.
    let own = r.rel ? Math.max(this.min, half(size * r.rel)) : size;
    if (r.script) {
      out.script = r.script;
      own = half(own * 0.68);
    }
    if (own !== size) out.size = own;
    return out;
  }

  /** A text box as tall as its text, unless `extra` gives a height. */
  textBox(paras: SlidePara[], x: number, y: number, w: number, extra: Partial<TextBox> = {}): TextBox {
    const box: TextBox = { kind: "text", id: "", role: "body", x, y, w, h: 0, paras, insets: [0, 0, 0, 0], valign: "top", font: "body", color: this.colors.text, ...extra };
    const m = this.measurer.textBox(box);
    box.contentHeight = m.full;
    box.contentWidth = m.fullWidth;
    if (!box.h) box.h = m.full;
    return box;
  }

  private codeLine(runs: readonly Span[], size: number): SlidePara {
    return { runs: runs.map((r) => this.run(r, size)), level: 0, size, indent: 0, hanging: 0, align: "left", lineSpacing: 1.25, spaceBefore: 0, spaceAfter: 0, kind: "code" };
  }

  // ---------------------------------------------------------------- items

  private sized(item: Item, width: number, region: number, scale: Scale): Sized {
    const x = item.indent * this.step(scale);
    const w = Math.max(40, width - x);
    const pos = item.pos ? { pos: item.pos } : {};
    const fixed = (height: number, wide: boolean, make: (y: number) => SlideBox[]): Sized => ({ height, least: height, wide, make });
    /** A box with its caption above. */
    const captioned = (spec: ParaSpec | undefined, box: SlideBox, wide: boolean): Sized => {
      const caption = spec ? this.textBox([this.para(spec, scale)], x, 0, w, { role: "caption", ...pos }) : undefined;
      const lead = caption ? caption.h + 5 : 0;
      return fixed(lead + box.h, wide, (y) => [...(caption ? [{ ...caption, y }] : []), { ...box, y: y + lead }]);
    };
    switch (item.k) {
      case "text": {
        const box = this.textBox(item.paras.map((p) => this.para(p, scale)), 0, 0, width, { ...pos, scale: scale.text });
        return fixed(box.h, box.contentWidth! > width + 0.5, (y) => [{ ...box, y }]);
      }
      case "code": {
        const size = this.size(0.8, scale);
        const box = this.textBox(item.lines.map((runs) => this.codeLine(runs, size)), x, 0, w, { insets: [CODE_PAD[0], CODE_PAD[1], CODE_PAD[0], CODE_PAD[1]], font: "mono", fill: this.colors.surface, ...pos, scale: scale.text });
        return captioned(item.caption, box, box.contentWidth! > w + 0.5);
      }
      case "math": {
        let size = this.size(1.1, scale);
        const box: MathBox = { kind: "math", id: "", role: "body", x, y: 0, w, h: 0, tex: item.tex, size, color: this.colors.text, ...(item.env ? { env: item.env } : {}), ...(item.number ? { number: item.number } : {}), ...(item.tags ? { tags: item.tags } : {}), ...pos };
        let set = this.measurer.display(box, w);
        let ink = inkWidth(set);
        // A formula is one word: it gets smaller on its own, whatever the text around it does.
        while (ink > w + 0.5 && size > this.min) {
          size = Math.max(this.min, half(Math.min(size - 1, (size * w) / ink)));
          box.size = size;
          set = this.measurer.display(box, w);
          ink = inkWidth(set);
        }
        box.h = set.height + set.depth;
        box.contentHeight = box.h;
        box.contentWidth = Math.max(ink, Math.min(w, set.width));
        return fixed(box.h, ink > w + 0.5, (y) => [{ ...box, y }]);
      }
      case "picture":
        return this.pictures(item, x, w, region, scale);
      case "table": {
        const box = this.table(item, x, w, scale);
        return captioned(item.caption, box, box.contentWidth! > w + 0.5);
      }
      case "panel":
        return this.panel(item, x, w, region, scale);
      case "columns":
        return this.columns(item, x, w, region, scale);
      case "cards":
        return this.cards(item, x, w, region, scale);
    }
  }

  /** A chart's picture laid out for the place it gets, in points. */
  private chartFor(spec: ChartSpec, w: number, h: number): { bytes: Uint8Array; natural: [number, number] } {
    const zoom = CHART_ZOOM[w > 560 ? 0 : 1];
    const width = Math.round(w / zoom);
    const height = Math.round(h / zoom);
    let made = this.charts.get(spec);
    if (!made) this.charts.set(spec, (made = new Map()));
    const key = `${width}x${height}`;
    let c = made.get(key);
    if (!c) {
      const d = drawChart(spec, { palette: this.chartPalette, ...(this.chartTheme ? { theme: this.chartTheme } : {}), width, height });
      made.set(key, (c = { bytes: new TextEncoder().encode(d.svg), natural: [d.width, d.height] }));
    }
    return c;
  }

  /** A chart alone in its item is drawn again from its numbers, so it fills its place and its labels stay readable. */
  private chart(item: PictureItem, x: number, w: number, region: number, scale: Scale): Sized {
    const p = item.pictures[0]!;
    const spec = p.chart!;
    const wide = p.width ? Math.min(w, "share" in p.width ? p.width.share * w : p.width.points) : w;
    const spot = item.caption ?? p.caption;
    const caption = spot ? this.textBox([this.para(spot, scale)], x, 0, w, { role: "caption", ...(p.pos ? { pos: p.pos } : {}) }) : undefined;
    const extra = caption ? caption.h + 6 : 0;
    const height = Math.max(120, Math.min(wide * (wide > 560 ? 0.62 : 0.8), region - extra));
    const least = Math.min(height, Math.max(120, region * 0.4));
    return {
      height: height + extra,
      least: least + extra,
      wide: false,
      make: (y, total) => {
        const room = Math.max(40, total - extra);
        const c = this.chartFor(spec, wide, room);
        const fit = Math.min(wide / c.natural[0], room / c.natural[1]);
        const cw = c.natural[0] * fit;
        const ch = c.natural[1] * fit;
        const image: ImageBox = { kind: "image", id: "", role: "media", x: x + (w - cw) / 2, y, w: cw, h: ch, bytes: c.bytes, mime: "image/svg+xml", natural: c.natural, alt: p.alt, chart: spec, ...(p.pos ? { pos: p.pos } : {}) };
        return caption ? [image, { ...caption, y: y + ch + 6 }] : [image];
      },
    };
  }

  /** Pictures side by side at one height, each with its caption under it. */
  private pictures(item: PictureItem, x: number, w: number, region: number, scale: Scale): Sized {
    const spec = item.pictures.length === 1 ? item.pictures[0]!.chart : undefined;
    if (spec && spec.categories.length * spec.series.length <= CHART_MARKS && spec.series.every((s) => s.values.length <= CHART_MARKS)) return this.chart(item, x, w, region, scale);
    const gap = 20;
    const list = item.pictures;
    const aspect = list.map((p) => p.natural[0] / p.natural[1]);
    const room = Math.max(20, w - gap * (list.length - 1));
    let height = room / sum(aspect);
    list.forEach((p, k) => {
      const zoom = (p.diagram || p.mime === "image/svg+xml" ? DIAGRAM_ZOOM : PHOTO_ZOOM) * 0.75;
      const asked = p.width ? ("share" in p.width ? p.width.share * (list.length > 1 ? room : w) : p.width.points) / aspect[k]! : p.natural[1] * zoom;
      height = Math.min(height, asked);
    });
    const captions = (h: number): (TextBox | undefined)[] =>
      list.map((p, k) => (p.caption ? this.textBox([this.para(p.caption, scale)], 0, 0, list.length > 1 ? Math.max(80, room / list.length) : Math.min(w, Math.max(h * aspect[k]!, w * 0.8)), { role: "caption", ...(p.pos ? { pos: p.pos } : {}) }) : undefined));
    const shared = item.caption ? this.textBox([this.para(item.caption, scale)], x, 0, w, { role: "caption" }) : undefined;
    const extra = Math.max(0, ...captions(height).map((c) => (c ? c.h + 6 : 0))) + (shared ? shared.h + 6 : 0);
    const least = Math.min(height, Math.max(80, region * 0.3));
    return {
      height: height + extra,
      least: least + extra,
      wide: false,
      make: (y, total) => {
        const h = Math.max(8, Math.min(height, total - extra));
        const caps = captions(h);
        const slots = list.map((_, k) => Math.max(h * aspect[k]!, list.length > 1 ? (caps[k]?.w ?? 0) : 0));
        const out: SlideBox[] = [];
        let at = x + (w - sum(slots) - gap * (list.length - 1)) / 2;
        list.forEach((p, k) => {
          const pw = h * aspect[k]!;
          const alt = p.alt || (p.caption ? p.caption.runs.map((r) => r.text).join("") : "");
          const box: ImageBox = { kind: "image", id: "", role: "media", x: at + (slots[k]! - pw) / 2, y, w: pw, h, bytes: p.bytes, mime: p.mime, natural: p.natural, alt, ...(p.chart ? { chart: p.chart } : {}), ...(p.pos ? { pos: p.pos } : {}) };
          out.push(box);
          const cap = caps[k];
          if (cap) out.push({ ...cap, x: Math.max(x, Math.min(x + w - cap.w, at + (slots[k]! - cap.w) / 2)), y: y + h + 6 });
          at += slots[k]! + gap;
        });
        if (shared) out.push({ ...shared, y: y + h + extra - shared.h });
        return out;
      },
    };
  }

  /** Column widths as a browser finds them: every column its longest word, then the rest by how much more each wants. */
  private table(item: TableItem, x: number, w: number, scale: Scale): TableBox {
    const size = this.size(item.rel, scale);
    const pad: [number, number] = [Math.max(3, (item.rel > 0.8 ? 10 : 8) * scale.space * scale.text), 10];
    const cellParas = (c: CellSpec): SlidePara[] => [{ runs: c.runs.map((r) => this.run(r, size)), level: 0, size, indent: 0, hanging: 0, align: c.align, lineSpacing: 1.25, spaceBefore: 0, spaceAfter: 0 }];
    const rows = [...item.head.map((cells) => ({ cells, header: true })), ...item.body.map((cells) => ({ cells, header: false }))];
    const box: TableBox = {
      kind: "table", id: "", role: "media", x, y: 0, w, h: 0, columns: [], padding: pad, rule: { color: this.colors.rule, width: 0.75 },
      rows: rows.map((r) => ({
        height: 0,
        header: r.header,
        cells: r.cells.map((c) => ({ paras: cellParas(c), ...(c.colspan > 1 ? { colspan: c.colspan } : {}), ...(c.rowspan > 1 ? { rowspan: c.rowspan } : {}), ...(r.header ? { fill: this.colors.primary, color: this.colors.onPrimary, valign: "bottom" as const } : { valign: "top" as const, ...(this.colors.text === this.usualText ? {} : { color: this.colors.text }) }) })),
      })),
      ...(item.pos ? { pos: item.pos } : {}),
    };
    const n = item.columns;
    const natural = new Array<number>(n).fill(size);
    const word = new Array<number>(n).fill(size * 0.6);
    // sx: PowerPoint wraps at its own reckoning, so every column gets the same slack its text is measured with.
    const slack = (v: number) => v / (1 - WRAP_SAFETY) + 0.5 + 2 * pad[1];
    for (const c of this.measurer.cells({ columns: natural.map(() => 1e5), padding: pad, rows: box.rows.slice(0, WIDTH_ROWS) })) {
      if ((c.cell.colspan ?? 1) > 1 || c.col >= n) continue;
      natural[c.col] = Math.max(natural[c.col]!, c.text.widest);
      word[c.col] = Math.max(word[c.col]!, c.text.widest > size * 4 ? this.measurer.longest(c.cell.paras, "body") : c.text.widest);
    }
    const want = natural.map(slack);
    const least = word.map(slack);
    const total = sum(want);
    const floor = sum(least);
    let widths: number[];
    if (item.shares?.some((s) => s > 0)) {
      const shares = item.shares;
      const rest = sum(want.map((v, k) => (shares[k]! > 0 ? 0 : v)));
      const free = Math.max(w * 0.25, w - rest);
      const given = sum(shares);
      widths = want.map((v, k) => (shares[k]! > 0 ? (shares[k]! / given) * free : v));
      const all = sum(widths);
      widths = widths.map((v) => (v * w) / all);
    } else if (total <= w) {
      // sx: a table fills the slide's width, except a narrow one, whose cells would drift apart.
      const target = total > w * 0.3 || n >= 4 ? w : Math.min(w, Math.max(total * 1.5, w * 0.6));
      widths = want.map((v) => v + (target - total) / n);
    } else if (floor < w) {
      const more = want.map((v, k) => v - least[k]!);
      const all = sum(more);
      widths = least.map((v, k) => v + ((w - floor) * more[k]!) / all);
    } else widths = least.map((v) => (v * w) / floor);
    box.columns = widths;
    box.w = sum(widths);
    const heights = this.measurer.rowHeights(box);
    box.rows.forEach((r, k) => (r.height = heights[k]!));
    box.h = sum(heights);
    box.contentHeight = box.h;
    let over = 0;
    for (const c of this.measurer.cells(box)) over = Math.max(over, c.text.widest - (c.w - 2 * pad[1]));
    box.contentWidth = box.w + Math.max(0, over);
    return box;
  }

  private panel(item: PanelItem, x: number, w: number, region: number, scale: Scale): Sized {
    const v = PANEL_PAD[0] * (0.5 + scale.space / 2);
    const h = PANEL_PAD[1];
    const pos = item.pos ? { pos: item.pos } : {};
    const all: Item[] = [...(item.title ? [{ k: "text" as const, paras: [item.title], indent: 0, anchors: [] }] : []), ...item.items];
    if (all.every((i) => i.k === "text")) {
      // Text alone is one filled box, so it stays one thing to edit.
      const paras = all.flatMap((i) => (i as TextItem).paras).map((p) => this.para(p, scale));
      if (!paras.length) paras.push(this.para({ runs: [], level: 0, rel: 1, indent: 0, hanging: 0, before: 0 }, scale));
      const box = this.textBox(paras, x, 0, w, { insets: [v, h, v, h], fill: item.fill, ...pos, scale: scale.text });
      return { height: box.h, least: box.h, wide: box.contentWidth! > w + 0.5, make: (y) => [{ ...box, y }] };
    }
    const inner = this.stack(all, w - 2 * h, region, scale);
    const height = inner.height + 2 * v;
    return {
      height, least: height, wide: inner.wide,
      make: (y) => {
        const back: ShapeBox = { kind: "shape", id: "", role: "decoration", shape: "rect", x, y, w, h: height, fill: item.fill, overlapOk: true, ...pos };
        return [back, ...inner.boxes.map((b) => ({ ...b, x: b.x + x + h, y: b.y + y + v }))];
      },
    };
  }

  /** Cards in rows of one height; steps with their number in a square and a line from each to the next. */
  private cards(item: CardsItem, x: number, w: number, region: number, scale: Scale): Sized {
    const { look, cards } = item;
    const steps = look === "steps";
    const n = perRow(cards.length, look, Math.floor((w + CARD_GAP) / (CARD_LEAST + CARD_GAP)));
    const gap = steps ? 24 : CARD_GAP;
    const cw = (w - gap * (n - 1)) / n;
    const pos = item.pos ? { pos: item.pos } : {};
    const badge = steps ? Math.round(this.size(1, scale) * 1.7) : 0;
    // One step to a line stands beside its number, several stand under theirs.
    const aside = steps && n === 1 ? badge + 14 : 0;
    const v = steps ? 0 : CARD_PAD[0] * (0.5 + scale.space / 2);
    const h = steps ? 0 : CARD_PAD[1];
    const inner = cw - aside - 2 * h;
    let rel = look === "stats" ? 2 : 1.05;
    const headOf = (spec: ParaSpec): SlidePara => ({ ...this.para({ ...spec, rel }, scale), lineSpacing: look === "stats" ? 1.1 : 1.25 });
    // Figures are one size on all their cards: the largest at which each stays on one line.
    if (look === "stats") while (rel > 1.05 && cards.some((c) => c.head && this.measurer.text([headOf(c.head)], inner, "body").lines > 1)) rel -= 0.1;
    const boxes = cards.map((c) => {
      const paras = [...(c.head ? [headOf(c.head)] : []), ...c.paras.map((p, k) => this.para({ ...p, rel: p.rel * (look === "stats" ? 0.85 : 0.9), before: k || c.head ? Math.min(p.before, 0.3) : 0 }, scale))];
      if (!paras.length) paras.push(this.para({ runs: [], level: 0, rel: 1, indent: 0, hanging: 0, before: 0 }, scale));
      return this.textBox(paras, 0, 0, cw - aside, { role: "card", insets: [v, h, v, h], ...(steps ? {} : { fill: item.fill }), ...pos, scale: Math.min(1, scale.text) });
    });
    const rows: TextBox[][] = [];
    for (let k = 0; k < boxes.length; k += n) rows.push(boxes.slice(k, k + n));
    const over = steps && !aside ? badge + 10 : 0;
    const least = rows.map((r) => Math.max(aside ? badge : 0, ...r.map((b) => b.h)) + over);
    const between = (steps ? 1.4 : 0) * CARD_GAP * scale.space + (steps ? 0 : CARD_GAP);
    const low = sum(least) + between * (rows.length - 1);
    const tall = Math.max(low, Math.min(region, sum(least.map((r) => Math.max(r, CARD_TALL[look]!))) + between * (rows.length - 1)));
    const mark = this.colors.primary;
    return {
      height: tall, least: low, wide: boxes.some((b) => b.contentWidth! > b.w + 0.5),
      make: (y, total) => {
        const out: SlideBox[] = [];
        const extra = Math.max(0, total - low) / rows.length;
        let at = y;
        rows.forEach((row, r) => {
          const height = least[r]! + extra;
          // The tallest figure card is centred, and the others start level with it.
          const down = look === "stats" ? (height - Math.max(...row.map((b) => b.h))) / 2 : 0;
          row.forEach((b, k) => {
            const left = x + k * (cw + gap);
            if (steps) {
              const size = this.size(1, scale);
              const last = r * n + k === boxes.length - 1;
              const line = aside ? { x: left + badge / 2, y: at + badge, w: 0, h: height + between - badge } : { x: left + badge, y: at + badge / 2, w: cw + gap - badge, h: 0 };
              if (!last && (aside || k < n - 1)) out.push({ kind: "shape", id: "", role: "decoration", shape: "line", ...line, stroke: { color: this.colors.rule, width: 1.5 }, overlapOk: true });
              const number: SlidePara = { runs: [{ text: String(item.start + r * n + k), bold: true }], level: 0, size, indent: 0, hanging: 0, align: "center", lineSpacing: 1.2, spaceBefore: 0, spaceAfter: 0 };
              out.push(this.textBox([number], left, at, badge, { role: "card", h: badge, valign: "middle", fill: mark, color: readable(this.colors.onPrimary, mark) }));
            }
            out.push({ ...b, x: left + aside, y: at + over, h: height - over, insets: [v + down, h, v, h], contentHeight: b.contentHeight! + down });
          });
          at += height + between;
        });
        return out;
      },
    };
  }

  columnWidths(item: ColumnsItem, w: number): number[] {
    const n = item.columns.length;
    const room = w - COLUMN_GAP * (n - 1);
    const given = item.columns.map((c) => c.share ?? 0);
    const missing = given.filter((s) => !s).length;
    // Columns without a width share what the others leave.
    const each = missing ? Math.max(0.1, (1 - Math.min(0.9, sum(given))) / missing) : 0;
    const shares = given.map((s) => s || each);
    const total = sum(shares);
    return shares.map((s) => (s / total) * room);
  }

  private columns(item: ColumnsItem, x: number, w: number, region: number, scale: Scale): Sized {
    const widths = this.columnWidths(item, w);
    const end = item.columns.length - 1;
    const titles = item.columns.map((c, k) => (c.title ? this.textBox([this.para(c.title, scale)], 0, 0, widths[k]!, {}) : undefined));
    const lead = Math.max(0, ...titles.map((t) => (t ? t.h + 8 : 0)));
    const stacks = item.columns.map((c, k) => this.stack(c.items, widths[k]!, region - lead, scale));
    const height = lead + Math.max(0, ...stacks.map((s) => s.height));
    return {
      height, least: height, wide: stacks.some((s) => s.wide) || titles.some((t) => !!t && t.contentWidth! > t.w + 0.5),
      make: (y) => {
        let at = x;
        const out: SlideBox[] = [];
        stacks.forEach((s, k) => {
          const role: BoxRole = k === 0 ? "left" : k === end ? "right" : "body";
          const t = titles[k];
          // Column titles stand on one line above the columns.
          if (t) out.push({ ...t, x: at, y: y + lead - 8 - t.h, role: k === 0 ? "left-title" : k === end ? "right-title" : "body" });
          for (const b of s.boxes) out.push({ ...b, x: b.x + at, y: b.y + y + lead, role: b.role === "body" ? role : b.role });
          at += widths[k]! + COLUMN_GAP;
        });
        return out;
      },
    };
  }

  // ---------------------------------------------------------------- stacking

  private gapBefore(prev: Item | undefined, item: Item, scale: Scale): number {
    if (!prev) return 0;
    const em = this.body * scale.text * scale.space;
    const first = item.k === "text" ? item.paras[0] : undefined;
    // What a heading or an "as follows:" leads into stands closer to it.
    if (prev.k === "text" && prev.paras[prev.paras.length - 1]?.keep) return (item.k === "text" ? 0.35 : 0.5) * em;
    return Math.max(ITEM_GAP, first?.before ?? 0) * em;
  }

  /** Items under each other. Pictures give way to the rest, down to their least height. */
  stack(items: readonly Item[], width: number, region: number, scale: Scale): Stack {
    const sized = items.map((i) => this.sized(i, width, region, scale));
    const gaps = items.map((i, k) => this.gapBefore(items[k - 1], i, scale));
    const flexible = sized.filter((s) => s.height !== s.least);
    const fixed = sum(gaps) + sum(sized.filter((s) => s.height === s.least).map((s) => s.height));
    const want = sum(flexible.map((s) => s.height));
    const least = sum(flexible.map((s) => s.least));
    const room = Math.max(least, Math.min(want, region - fixed));
    const share = want > least ? (room - least) / (want - least) : 1;
    const boxes: SlideBox[] = [];
    let y = 0;
    sized.forEach((s, k) => {
      y += gaps[k]!;
      const h = s.least + (s.height - s.least) * share;
      for (const b of s.make(y, h)) boxes.push(b);
      y += h;
    });
    return { boxes, height: y, wide: sized.some((s) => s.wide), notes: notesIn(items) };
  }

  /** Room the footnotes marked in some items take at the foot of the slide. */
  notesHeight(notes: readonly number[]): number {
    return notes.length ? sum(notes.map((n) => this.noteHeight(n))) + 10 : 0;
  }

  /** The scales tried, largest first. */
  scales(): Scale[] {
    const out: Scale[] = [FULL, { text: 1, space: TIGHT_SPACE }];
    const least = this.min / this.body;
    for (let k = 1; 1 - k * 0.05 > least + 0.001; k++) out.push({ text: 1 - k * 0.05, space: TIGHT_SPACE });
    if (least < 0.999) out.push({ text: least, space: TIGHT_SPACE });
    return out;
  }

  /**
   * The items set larger, when they leave much of the region empty: more space first, then text up to
   * a fifth larger. What already fills the slide stays as it is.
   */
  roomier(items: readonly Item[], width: number, height: number, now: Stack): Stack {
    let best = now;
    const limit = Math.max(height * FULL_ENOUGH, now.height + 1);
    for (const scale of ROOMY) {
      const stack = this.stack(items, width, height, scale);
      if (stack.wide || stack.height + this.notesHeight(stack.notes) > limit) break;
      best = stack;
    }
    return best;
  }

  /** A height the items cannot be under at any scale: spares laying out a book to learn it does not fit a slide. */
  private atLeast(items: readonly Item[], width: number): number {
    const line = this.min * 1.25;
    let h = 0;
    const count = (runs: readonly Span[]) => runs.reduce((a, r) => a + r.text.length, 0);
    for (const i of items) {
      if (i.k === "text") for (const p of i.paras) h += Math.max(1, Math.floor((count(p.runs) * this.min * 0.2) / width)) * line;
      else if (i.k === "code") h += i.lines.length * line;
      else if (i.k === "table") {
        const rows = [...i.head, ...i.body];
        const letters = rows.reduce((a, r) => a + r.reduce((b, c) => b + count(c.runs), 0), 0);
        h += Math.max(rows.length, Math.floor((letters * this.min * 0.2) / width)) * line;
      } else if (i.k === "panel") h += this.atLeast(i.items, width);
      else if (i.k === "columns") h += Math.max(0, ...i.columns.map((c) => this.atLeast(c.items, width)));
    }
    return h;
  }

  /** The largest scale at which the items fit, or undefined when none does. `floor` stops the search early. */
  fit(items: readonly Item[], width: number, height: number, floor = 0): { stack: Stack; scale: Scale } | undefined {
    if (this.atLeast(items, width) > height) return undefined;
    let narrow: { stack: Stack; scale: Scale } | undefined;
    for (const scale of this.scales()) {
      if (scale.text < floor - 0.001) break;
      const stack = this.stack(items, width, height, scale);
      if (stack.height + this.notesHeight(stack.notes) > height + 0.5) continue;
      if (!stack.wide) return { stack, scale };
      // Something is too wide here: smaller text may still bring it in. If none does, small text gains nothing.
      narrow ??= { stack, scale };
    }
    return narrow;
  }

  /**
   * One long list of short items in two columns, when that reads well: at least eight items at the
   * top level, hardly any longer than one line in the narrower column.
   */
  twoColumns(items: readonly Item[], width: number, height: number, floor = 0): { item: ColumnsItem; stack: Stack; scale: Scale } | undefined {
    const list = items.length === 1 && items[0]!.k === "text" ? (items[0] as TextItem) : undefined;
    if (!list || list.paras.length < 8 || list.paras.length > 80 || !list.paras.every((p) => p.bullet)) return undefined;
    if (list.paras.filter((p) => p.level === 0).length < 8 || notesIn(items).length) return undefined;
    const w = (width - COLUMN_GAP) / 2;
    for (const scale of this.scales()) {
      if (scale.text < floor - 0.001) break;
      const layout = this.measurer.text(list.paras.map((p) => this.para(p, scale)), w, "body");
      if (layout.widest > w || layout.lines > list.paras.length * 1.5 || layout.height > height * 2) continue;
      // The break nearest the middle that starts a top-level item, with the first column the longer.
      const cut = list.paras.findIndex((p, k) => k > 0 && p.level === 0 && layout.paras[k]!.top >= layout.height / 2 - 1);
      if (cut < 0) continue;
      const column = (paras: ParaSpec[]) => ({ items: [{ ...list, paras }] as Item[] });
      const item: ColumnsItem = { k: "columns", indent: 0, anchors: [], columns: [column(list.paras.slice(0, cut)), column(list.paras.slice(cut))], ...(list.pos ? { pos: list.pos } : {}) };
      const stack = this.stack([item], width, height, scale);
      if (stack.height <= height + 0.5 && !stack.wide) return { item, stack, scale };
    }
    return undefined;
  }

  // ---------------------------------------------------------------- cutting into pages

  /** A table in columns whose words are wider than its columns even at the smallest size, though the slide could hold it. */
  cramped(items: readonly Item[], width: number): boolean {
    if (!items.some((i) => i.k === "columns")) return false;
    const scale = this.scales().pop()!;
    const tooWide = (t: Item, w: number) => t.k === "table" && this.table(t, 0, w, scale).contentWidth! > w + 0.5;
    return items.some((i) => {
      if (i.k !== "columns") return false;
      const widths = this.columnWidths(i, width);
      return i.columns.some((c, k) => c.items.some((t) => tooWide(t, widths[k]!) && !tooWide(t, width)));
    });
  }

  /** Columns put under each other. */
  uncolumned(items: readonly Item[]): Item[] {
    return items.flatMap((i): Item[] => {
      if (i.k !== "columns") return [i];
      const out = i.columns.flatMap((c): Item[] => [...(c.title ? [{ k: "text" as const, paras: [{ ...c.title, kind: "heading" as const, before: 0.8, keep: true }], indent: 0, anchors: [] as string[] }] : []), ...c.items]);
      if (out[0]) out[0] = { ...out[0], anchors: [...i.anchors, ...out[0].anchors] };
      return this.uncolumned(out);
    });
  }

  /** Panels and columns too tall for a slide become plain content, so that they can be cut. */
  private opened(items: readonly Item[], width: number, height: number, scale: Scale, depth = 0): Item[] {
    return items.flatMap((i): Item[] => {
      if (i.k === "cards") return this.stack([i], width, height, scale).height <= height ? [i] : [uncarded(i)];
      if (depth > 12 || (i.k !== "panel" && i.k !== "columns")) return [i];
      if (this.atLeast([i], width) <= height && this.stack([i], width, height, scale).height <= height) return [i];
      const parts = i.k === "panel" ? [{ title: i.title, items: i.items }] : i.columns;
      const out = parts.flatMap((p): Item[] => [...(p.title ? [{ k: "text" as const, paras: [{ ...p.title, kind: "heading" as const, before: 0.8, keep: true }], indent: 0, anchors: [] as string[] }] : []), ...p.items]);
      if (out[0]) out[0] = { ...out[0], anchors: [...i.anchors, ...out[0].anchors] };
      return this.opened(out, width, height, scale, depth + 1);
    });
  }

  private chunks(items: readonly Item[], width: number, height: number, scale: Scale): Chunk[] {
    const out: Chunk[] = [];
    items.forEach((item, at) => {
      const prev = items[at - 1];
      const gap = this.gapBefore(prev, item, scale);
      const held = !!prev && (prev.keep || (prev.k === "text" && !!prev.paras[prev.paras.length - 1]?.keep));
      const start = held ? Infinity : 0;
      const step = item.indent * this.step(scale);
      const captionHeight = (c: ParaSpec | undefined) => (c ? this.textBox([this.para(c, scale)], 0, 0, width).h + 5 : 0);
      if (item.k === "text") {
        item.paras.forEach((spec, k) => {
          const p = this.para(spec, scale);
          const before = item.paras[k - 1];
          const layout = this.measurer.para(p, width, "body");
          // Best before a new top-level item or paragraph, worse before a nested one, worst inside an item.
          const cost = k === 0 ? start : before!.keep ? Infinity : spec.bullet ? (spec.level > before!.level ? 0.3 : spec.level * 0.05) : spec.indent > 0 && before!.indent >= spec.indent ? 0.6 : 0;
          const base = { item, gap: k ? p.spaceBefore : gap, lead: 0, index: k, notes: notesOf(spec.runs) };
          if (layout.lines.length <= 5 && layout.height < height * 0.5) {
            out.push({ ...base, height: layout.height, cost, first: true });
            return;
          }
          // A long paragraph may be cut between lines, never leaving one line alone.
          const last = layout.lines.length - 1;
          layout.lines.forEach((line, j) => {
            const sentence = /[.!?]["')\u201d\u2019]?$/.test(layout.lines[j - 1]?.pieces.map((q) => q.text).join("") ?? "");
            const marks = base.notes.filter((n) => line.pieces.some((q) => q.run.script && q.text === String(n)));
            out.push({ ...base, gap: j ? 0 : base.gap, height: line.height, cost: j === 0 ? cost : j === 1 || j === last ? Infinity : sentence ? 1 : 2, line, first: j === 0, notes: marks });
          });
        });
        return;
      }
      if (item.k === "code") {
        const size = this.size(0.8, scale);
        const caption = captionHeight(item.caption);
        const n = item.lines.length;
        const blank = (k: number) => item.lines[k]!.every((r) => !r.text.trim());
        const text = (k: number) => item.lines[k]!.map((r) => r.text).join("");
        // A cut at a blank line is worth a slide more. Inside a block it is better where little is nested, not before a closing bracket,
        // and not right after a block's first line.
        const awkward = (k: number) => 14 + Math.min(3, /^ */.exec(text(k))![0].length * 0.4) + (/^\s*[)}\]]/.test(text(k)) ? 2 : 0) + (k > 1 && blank(k - 2) ? 3 : 0);
        item.lines.forEach((runs, k) => {
          const h = this.measurer.para(this.codeLine(runs, size), width - step - 2 * CODE_PAD[1], "mono").height;
          const cost = k === 0 ? start : n > 4 && (k === 1 || k === n - 1) ? Infinity : blank(k - 1) ? 0 : blank(k) ? 1 : awkward(k);
          out.push({ item, index: k, height: h + (k ? 0 : caption), gap: k ? 0 : gap, lead: 2 * CODE_PAD[0], cost, notes: [], first: k === 0, ...(blank(k) ? { blank: true } : {}) });
        });
        return;
      }
      if (item.k === "table") {
        const box = this.table(item, step, width - step, scale);
        const head = item.head.length;
        const lead = sum(box.rows.slice(0, head).map((r) => r.height));
        const caption = captionHeight(item.caption);
        const notes = item.head.flatMap((r) => r.flatMap((c) => notesOf(c.runs)));
        if (!item.body.length) out.push({ item, index: -1, height: caption, gap, lead, cost: start, notes, first: true });
        let covered = 0;
        const n = item.body.length;
        item.body.forEach((row, k) => {
          // Rows a cell spans stay together, unless the span is taller than a slide could show.
          const free = covered <= 0;
          const span = Math.max(1, ...row.map((c) => c.rowspan));
          const tall = sum(box.rows.slice(head + k, head + k + span).map((r) => r.height)) > (height - lead) * 0.9;
          out.push({ item, index: k, height: box.rows[head + k]!.height + (k ? 0 : caption), gap: k ? 0 : gap, lead, cost: k === 0 ? start : !free ? Infinity : n > 3 && (k === 1 || k === n - 1) ? 4 : 0.02, notes: [...(k ? [] : notes), ...row.flatMap((c) => notesOf(c.runs))], first: k === 0 });
          covered = Math.max(covered - 1, tall ? 0 : span - 1);
        });
        return;
      }
      const s = this.sized(item, width, height, scale);
      out.push({ item, index: 0, height: s.height === s.least ? s.height : Math.max(s.least, Math.min(s.height, height * 0.55)), gap, lead: 0, cost: start, notes: notesIn([item]), first: true });
    });
    return out;
  }

  /** Where to cut: the fewest pages, then the evenest and the least awkward cuts. Gives each page's first chunk. */
  private cuts(chunks: readonly Chunk[], height: number): number[] {
    const n = chunks.length;
    const best = new Array<number>(n + 1).fill(Infinity);
    const from = new Array<number>(n + 1).fill(-1);
    best[0] = 0;
    for (let i = 0; i < n; i++) {
      if (best[i] === Infinity) continue;
      let h = 0;
      let notes = 0;
      let foot = 0;
      for (let j = i; j < n; j++) {
        const c = chunks[j]!;
        const opens = j === i || chunks[j - 1]!.item !== c.item;
        h += (j === i ? 0 : c.gap) + (opens ? c.lead : 0) + c.height;
        if (c.notes.length) notes += sum(c.notes.map((k) => this.noteHeight(k))) + (notes ? 0 : 10);
        foot = c.blank ? foot + c.height : 0;
        const over = h - foot + notes - height;
        const at = j + 1;
        const cost = at === n ? 0 : chunks[at]!.cost;
        if (cost === Infinity) continue;
        if (over > 0.5) {
          // Too tall: allowed as the shortest page that can start here, for what cannot be cut.
          const total = best[i]! + 1000 * (1 + over / height);
          if (total < best[at]!) {
            best[at] = total;
            from[at] = i;
          }
          break;
        }
        const slack = -over / height;
        const total = best[i]! + 10 + slack * slack + cost;
        if (total < best[at]!) {
          best[at] = total;
          from[at] = i;
        }
      }
    }
    const out: number[] = [];
    for (let at = n; at > 0; at = from[at]!) out.push(from[at]!);
    return out.reverse();
  }

  /** The items of one page, put back together from its chunks. */
  private rebuilt(chunks: readonly Chunk[]): Item[] {
    const out: Item[] = [];
    for (let a = 0; a < chunks.length; ) {
      const item = chunks[a]!.item;
      let b = a;
      while (b < chunks.length && chunks[b]!.item === item) b++;
      const part = chunks.slice(a, b);
      a = b;
      const opening = part[0]!.first && part[0]!.index <= 0;
      const base = { ...item, anchors: opening ? item.anchors : [] };
      if (item.k === "text") {
        const paras: ParaSpec[] = [];
        for (let k = 0; k < part.length; k++) {
          const c = part[k]!;
          const spec = item.paras[c.index]!;
          if (!c.line) {
            paras.push(spec);
            continue;
          }
          const lines: Line[] = [];
          for (; k < part.length && part[k]!.index === c.index; k++) lines.push(part[k]!.line!);
          k--;
          const { bullet: _b, label: _l, anchors: _a, ...rest } = spec;
          const runs = joined(lines, spec.runs);
          paras.push(c.first ? { ...spec, runs } : { ...rest, runs, hanging: spec.indent });
        }
        out.push({ ...(base as TextItem), paras });
      } else if (item.k === "code") {
        let lines = part.map((c) => item.lines[c.index]!);
        const blank = (l: Span[]) => l.every((r) => !r.text.trim());
        while (lines.length > 1 && blank(lines[0]!)) lines = lines.slice(1);
        while (lines.length > 1 && blank(lines[lines.length - 1]!)) lines = lines.slice(0, -1);
        const { caption, ...rest } = base as CodeItem;
        out.push({ ...rest, lines, ...(opening && caption ? { caption } : {}) });
      } else if (item.k === "table" && part[0]!.index >= 0) {
        const { caption, ...rest } = base as TableItem;
        out.push({ ...rest, body: rowsOf(item, part[0]!.index, part[part.length - 1]!.index + 1), ...(opening && caption ? { caption } : {}) });
      } else out.push(item);
    }
    return out;
  }

  /** The items cut into pages of `height`: how many, page k, and everything from page k on. */
  private cutUp(items: readonly Item[], width: number, height: number, scale: Scale): { count: number; page: (k: number) => Item[]; rest: (k: number) => Item[] } {
    const chunks = this.chunks(this.opened(items, width, height, scale), width, height, scale);
    const cuts = this.cuts(chunks, height);
    return {
      count: cuts.length,
      page: (k) => (k < cuts.length ? this.rebuilt(chunks.slice(cuts[k], cuts[k + 1] ?? chunks.length)) : []),
      rest: (k) => (k < cuts.length ? this.rebuilt(chunks.slice(cuts[k])) : []),
    };
  }

  /** The items on as many pages as they need, at most `limit`; `more` says some were left out. */
  pages(items: readonly Item[], width: number, height: number, scale: Scale, limit: number): { pages: Item[][]; more: boolean } {
    const only = items.length === 1 ? items[0]! : undefined;
    if (only?.k === "columns") return this.columnPages(only, width, height, scale, limit);
    const cut = this.cutUp(items, width, height, scale);
    return { pages: Array.from({ length: Math.min(limit, cut.count) }, (_, k) => cut.page(k)), more: cut.count > limit };
  }

  /**
   * Columns stay side by side for as long as two of them have something left; what the last one
   * has over goes on across the whole width. So a picture stays beside the start of its text.
   */
  private columnPages(item: ColumnsItem, width: number, height: number, scale: Scale, limit: number): { pages: Item[][]; more: boolean } {
    const widths = this.columnWidths(item, width);
    const lead = Math.max(0, ...item.columns.map((c, k) => (c.title ? this.textBox([this.para(c.title, scale)], 0, 0, widths[k]!, {}).h + 8 : 0)));
    const cuts = item.columns.map((c, k) => this.cutUp(c.items, widths[k]!, height - lead, scale));
    const pages: Item[][] = [];
    for (let k = 0; pages.length < limit; k++) {
      const open = cuts.map((_, c) => c).filter((c) => cuts[c]!.count > k);
      if (!open.length) return { pages, more: false };
      if (k > 0 && open.length === 1) {
        const last = item.columns[open[0]!]!;
        const title: Item[] = last.title ? [{ k: "text", paras: [{ ...last.title, kind: "heading", keep: true, anchors: [] }], indent: 0, anchors: [] }] : [];
        const rest = this.pages([...title, ...cuts[open[0]!]!.rest(k)], width, height, scale, limit - pages.length);
        return { pages: [...pages, ...rest.pages], more: rest.more };
      }
      pages.push([{ ...item, anchors: k ? [] : item.anchors, columns: item.columns.map((c, n) => ({ ...c, items: cuts[n]!.page(k) })) }]);
    }
    return { pages, more: cuts.some((c) => c.count > pages.length) };
  }
}

/** Runs of a cut paragraph, from the lines kept of it. */
function joined(lines: readonly Line[], source: readonly Span[]): Span[] {
  const out: Span[] = [];
  // The final runs carry only a footnote mark's text, so its number is put back.
  const marks = new Set(source.filter((r) => r.note !== undefined).map((r) => r.text));
  lines.forEach((line, k) => {
    for (const p of line.pieces) {
      const { size: _, ...look } = p.run;
      out.push({ ...look, text: p.text, ...(p.run.script === "super" && marks.has(p.text) ? { note: Number(p.text) } : {}) });
    }
    if (k < lines.length - 1 && !line.glued && line.pieces.length) out.push({ text: " " });
  });
  return out;
}

/** Table rows a to b, with cells that span the cut repeated on both sides of it. */
function rowsOf(item: TableItem, a: number, b: number): CellSpec[][] {
  if (item.body.every((r) => r.every((c) => c.rowspan <= 1))) return item.body.slice(a, b);
  const open = new Map<number, { cell: CellSpec; left: number }>();
  const out: CellSpec[][] = [];
  item.body.slice(0, b).forEach((row, k) => {
    let col = 0;
    const cells: CellSpec[] = [];
    // Cells from rows above that reach into this one: shown again on a page that starts here.
    const carry = () => {
      for (let o = open.get(col); o && o.left > 0; o = open.get(col)) {
        if (k === a) cells.push({ ...o.cell, rowspan: Math.min(o.left, b - a) });
        col += o.cell.colspan;
      }
    };
    const fresh: [number, CellSpec][] = [];
    for (const c of row) {
      carry();
      cells.push({ ...c, rowspan: Math.min(c.rowspan, b - k) });
      if (c.rowspan > 1) fresh.push([col, c]);
      col += c.colspan;
    }
    carry();
    for (const o of open.values()) o.left--;
    for (const [at, cell] of fresh) open.set(at, { cell, left: cell.rowspan - 1 });
    if (k >= a) out.push(cells);
  });
  return out;
}

/** Cards too tall for a slide, as headlines with their text under them. */
function uncarded(i: CardsItem): TextItem {
  const paras = i.cards.flatMap((c, k): ParaSpec[] => {
    const number: Span[] = i.look === "steps" ? [{ text: `${i.start + k}. `, bold: true }] : [];
    return [...(c.head ? [{ ...c.head, runs: [...number, ...c.head.runs], before: 0.8 }] : []), ...c.paras];
  });
  return { k: "text", paras, indent: i.indent, anchors: i.anchors, ...(i.pos ? { pos: i.pos } : {}) };
}

function notesOf(runs: readonly Span[]): number[] {
  return runs.flatMap((r) => (r.note !== undefined ? [r.note] : []));
}

/** Footnotes marked anywhere in some items, in order. */
export function notesIn(items: readonly Item[]): number[] {
  const out: number[] = [];
  for (const i of items) {
    if (i.k === "text") for (const p of i.paras) out.push(...notesOf(p.runs));
    else if (i.k === "table") for (const r of [...i.head, ...i.body]) for (const c of r) out.push(...notesOf(c.runs));
    else if (i.k === "panel") out.push(...notesOf(i.title?.runs ?? []), ...notesIn(i.items));
    else if (i.k === "columns") for (const c of i.columns) out.push(...notesOf(c.title?.runs ?? []), ...notesIn(c.items));
    else if (i.k === "cards") for (const c of i.cards) for (const p of [...(c.head ? [c.head] : []), ...c.paras]) out.push(...notesOf(p.runs));
    else if (i.k === "picture") for (const p of i.pictures) out.push(...notesOf(p.caption?.runs ?? []));
    if ("caption" in i && i.caption) out.push(...notesOf(i.caption.runs));
  }
  return out;
}

/** Ids that links can point at, in some items. */
export function anchorsIn(items: readonly Item[]): string[] {
  const out: string[] = [];
  for (const i of items) {
    out.push(...i.anchors);
    if (i.k === "text") for (const p of i.paras) out.push(...(p.anchors ?? []));
    else if (i.k === "cards") for (const c of i.cards) for (const p of c.paras) out.push(...(p.anchors ?? []));
    else if (i.k === "panel") out.push(...anchorsIn(i.items));
    else if (i.k === "columns") for (const c of i.columns) out.push(...(c.title?.anchors ?? []), ...anchorsIn(c.items));
  }
  return out;
}
