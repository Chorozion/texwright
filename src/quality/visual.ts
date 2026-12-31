/**
 * Looks at the drawn pages. A document writer that draws every page into
 * pixels at low resolution and keeps notes as it goes: which pixels text
 * covered, where pictures lie, what color text got and what was under it.
 * From that it reports ink in the margins, blank and nearly empty pages,
 * text over text or over a picture, characters that came out as nothing,
 * and text too small or too faint to read.
 *
 * It asks the layout nothing but the page size and margins, so it also sees
 * mistakes the layout does not know it made. It reads no words (no OCR) and
 * cannot tell ugly from intended.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import type { Font } from "../font/index.js";
import type { Color, ImageRef, PathCommand } from "../layout/types.js";
import { contrast } from "../lint.js";
import type { GroupOptions, PathStyle, PdfDocumentWriter, PdfPage } from "../pdf/api.js";
import type { RasterPage } from "../raster/page.js";
import { type RasterWriter, createRasterWriter } from "../raster/writer.js";
import type { Finding } from "./findings.js";
import type { Bounds, PageGeometry } from "./inspect.js";

/** Pixels per inch: ten-point text is eight pixels high, enough to see where it is and quick to draw. */
export const VISUAL_DPI = 60;
/** Pages looked at in a long document: the first and last ones and an even spread between. */
export const MAX_VISUAL_PAGES = 60;
/** Text under this size in points cannot be read on paper. */
export const UNREADABLE = 4.5;
/** Contrast under this is hard to see at any size. */
const FAINT = 2;
/** Points into the side margins before ink counts: the layout's own allowance. */
const MARGIN_FUZZ = 7;
/** Bands above and below the text area that belong to the running head and foot. */
const HEAD_BAND = 42;
const FOOT_BAND = 42;
/** A page inside the document with less of its height used than this is nearly empty. */
const NEARLY_EMPTY = 0.12;
/** With less than this it holds a line or two. Left over from the page before, nobody planned them: a warning, not a note. */
const A_LINE_OR_TWO = 0.05;
/** Findings of one kind kept per page. */
const PER_PAGE = 4;
/** An overlap this many points across and pixels in all is letters on letters, not a slash through a symbol. */
const OVERLAP_WIDTH = 8;
const OVERLAP_PIXELS = 9;
// sx: a fifth of a pixel covered counts as ink. Strokes of 10pt text are thinner than a pixel here; at two
// fifths, sentences printed over each other shared three pixels. Over the benchmark, clean pages share up to 6
// and the one figure with a label on its title shares 11.
const INK = 205;
/** A row carries letters when it has this share of the fullest row's ink. */
const CORE_ROW = 0.45;
/** Share of the smaller run's letter rows that must lie on the other's. */
const CROSSED = 0.5;
/** Runs compared per page; a page with more is a figure made of labels. */
const MAX_CORES = 4000;

type Matrix = [number, number, number, number, number, number];

export interface VisualPage {
  page: number;
  /** Share of the page's pixels that are not background. */
  ink: number;
  /** Share of the text area's height from its top to the last ink in it. */
  filled: number;
}

export interface VisualResult {
  dpi: number;
  /** Pages in the document, and the ones drawn. */
  pageCount: number;
  pages: VisualPage[];
  findings: Finding[];
}

/** The pages to look at when there are more than the limit. */
export function samplePages(count: number, limit = MAX_VISUAL_PAGES): number[] {
  if (count <= limit) return Array.from({ length: count }, (_, k) => k + 1);
  const ends = Math.floor(limit / 6);
  const middle = limit - 2 * ends;
  const out = new Set<number>();
  for (let k = 1; k <= ends; k++) out.add(k).add(count - k + 1);
  for (let k = 0; k < middle; k++) out.add(Math.round(ends + 1 + (k * (count - 2 * ends - 1)) / Math.max(1, middle - 1)));
  return [...out].sort((a, b) => a - b);
}

function concat(a: Matrix, b: Matrix): Matrix {
  return [a[0] * b[0] + a[1] * b[2], a[0] * b[1] + a[1] * b[3], a[2] * b[0] + a[3] * b[2], a[2] * b[1] + a[3] * b[3], a[4] * b[0] + a[5] * b[2] + b[4], a[4] * b[1] + a[5] * b[3] + b[5]];
}

interface Cluster {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  n: number;
}

/** Notes on one page while it is drawn. */
class Notes {
  /** Which run of text covered each pixel last (0: none). */
  readonly owner: Uint32Array;
  /** 1 where a picture (image or drawing) put ink. */
  readonly picture: Uint8Array;
  runs = 0;
  textOverText: Cluster[] = [];
  /** The rows of each run that carry most of its ink. */
  cores: Cluster[] = [];
  textOverPicture: Cluster[] = [];
  small: { box: Bounds; size: number; text: string }[] = [];
  faint: { box: Bounds; ratio: number; text: string }[] = [];
  missing = new Map<string, Bounds>();
  constructor(readonly w: number, readonly h: number) {
    this.owner = new Uint32Array(w * h);
    this.picture = new Uint8Array(w * h);
  }
}

function touches(a: Cluster, b: Cluster, gap: number): boolean {
  return a.x0 - gap <= b.x1 && b.x0 - gap <= a.x1 && a.y0 <= b.y1 && b.y0 <= a.y1;
}

/** Adds a pixel to the cluster it is near, or starts one. */
function cluster(list: Cluster[], x: number, y: number): void {
  for (const c of list) {
    if (x >= c.x0 - 8 && x <= c.x1 + 8 && y >= c.y0 - 3 && y <= c.y1 + 3) {
      c.x0 = Math.min(c.x0, x);
      c.x1 = Math.max(c.x1, x);
      c.y0 = Math.min(c.y0, y);
      c.y1 = Math.max(c.y1, y);
      c.n++;
      return;
    }
  }
  if (list.length < 200) list.push({ x0: x, y0: y, x1: x, y1: y, n: 1 });
}

/** Characters with nothing to draw: spaces, joiners, marks that combine with their neighbor. */
const INVISIBLE = /^[\s\p{Z}\p{C}\p{M}\u00ad\u2061-\u2064\u3164\ufe00-\ufe0f]*$/u;

class WatchedPage implements PdfPage {
  private ctm: Matrix;
  private stack: Matrix[] = [];
  private readonly scale: number;
  /** The probe's pixels, one number each. */
  private readonly probed: Int32Array;

  constructor(
    private readonly page: PdfPage & { rgba(): Uint8Array | undefined },
    private readonly probe: PdfPage & { rgba(): Uint8Array | undefined },
    readonly notes: Notes,
  ) {
    const { w, h } = notes;
    this.scale = w / page.width;
    this.probed = whole(probe.rgba()!);
    this.ctm = [w / page.width, 0, 0, -h / page.height, 0, h];
  }

  get width(): number {
    return this.page.width;
  }
  get height(): number {
    return this.page.height;
  }

  /** The pixel box round a rectangle in the current space, or null when it is off the page. */
  private area(x0: number, y0: number, x1: number, y1: number): [number, number, number, number] | null {
    const m = this.ctm;
    let ax = Infinity;
    let ay = Infinity;
    let bx = -Infinity;
    let by = -Infinity;
    for (const [x, y] of [[x0, y0], [x1, y0], [x0, y1], [x1, y1]] as const) {
      const X = x * m[0] + y * m[2] + m[4];
      const Y = x * m[1] + y * m[3] + m[5];
      ax = Math.min(ax, X);
      ay = Math.min(ay, Y);
      bx = Math.max(bx, X);
      by = Math.max(by, Y);
    }
    const r: [number, number, number, number] = [Math.max(0, Math.floor(ax) - 1), Math.max(0, Math.floor(ay) - 1), Math.min(this.notes.w, Math.ceil(bx) + 1), Math.min(this.notes.h, Math.ceil(by) + 1)];
    return r[0] < r[2] && r[1] < r[3] ? r : null;
  }

  private points(r: readonly [number, number, number, number]): Bounds {
    const k = 1 / this.scale;
    return [round(r[0] * k), round(r[1] * k), round((r[2] - r[0]) * k), round((r[3] - r[1]) * k)];
  }

  glyphs(font: Font, size: number, x: number, y: number, gids: number[], advances: number[], text: string[], color?: Color, yOffsets?: number[], alpha?: number, hscale?: number, wordSpace?: boolean): void {
    const { notes } = this;
    const run = advances.reduce((a, w) => a + w, 0);
    const box = this.area(x - 0.3 * size, y - 0.6 * size, x + run + 0.3 * size, y + 1.1 * size);
    const words = text.join("");
    if (!box || alpha === 0 || !words.trim()) {
      this.page.glyphs(font, size, x, y, gids, advances, text, color, yOffsets, alpha, hscale, wordSpace);
      return;
    }
    const [x0, y0, x1, y1] = box;
    const draws = drawing(font);
    for (let k = 0; k < gids.length; k++) {
      const gid = gids[k]!;
      if (gid !== 0 && (draws.get(gid) ?? drawsSomething(font, gid, draws))) continue;
      const c = text[k] ?? "";
      if (c && !INVISIBLE.test(c)) notes.missing.set(c, this.points(box));
    }
    const m = this.ctm;
    // On the page itself short small runs are scripts of formulas; in a figure they are labels.
    const drawn = (size * Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]))) / this.scale;
    if (drawn < UNREADABLE && (this.stack.length ? /[\p{L}\p{N}]{2}/u : /\p{L}{5}/u).test(words) && notes.small.length < 200) notes.small.push({ box: this.points(box), size: round(drawn), text: words });
    // What the text is drawn on: the commonest corner color of its box, before it is drawn.
    const px = this.page.rgba()!;
    const W = notes.w;
    const at = (X: number, Y: number): Color => {
      const i = (Y * W + X) * 4;
      return [px[i]! / 255, px[i + 1]! / 255, px[i + 2]! / 255];
    };
    const mid = Math.min(y1 - 1, Math.max(y0, (y0 + y1) >> 1));
    const under = [at(x0, mid)];
    for (const c of [at(x1 - 1, mid), at((x0 + x1) >> 1, mid)]) if (!under.some((u) => u[0] === c[0] && u[1] === c[1] && u[2] === c[2])) under.push(c);
    const fg = color ?? [0, 0, 0];
    const a = alpha ?? 1;
    const ratio = Math.max(...under.map((bg) => contrast([0, 1, 2].map((k) => fg[k]! * a + bg[k]! * (1 - a)) as Color, bg)));
    if (ratio < FAINT && /[\p{L}\p{N}]/u.test(words) && notes.faint.length < 200) notes.faint.push({ box: this.points(box), ratio: round(ratio), text: words });

    this.page.glyphs(font, size, x, y, gids, advances, text, color, yOffsets, alpha, hscale, wordSpace);
    // The run alone, black on white: exactly the pixels its letters cover.
    this.probe.glyphs(font, size, x, y, gids, advances, text, [0, 0, 0], yOffsets, 1, hscale);
    const pr = this.probed;
    const id = ++notes.runs;
    const rows = rowsOf(y1 - y0);
    let ix0 = x1;
    let ix1 = x0;
    for (let Y = y0; Y < y1; Y++) {
      const row = Y * W;
      for (let X = x0; X < x1; X++) {
        const p = row + X;
        const v = pr[p]!;
        if (v === BLANK) continue;
        pr[p] = BLANK;
        // Black on white is grey, so any color byte will do; the second is one in either byte order.
        if (((v >>> 8) & 255) > INK) continue;
        rows[Y - y0]!++;
        if (X < ix0) ix0 = X;
        if (X > ix1) ix1 = X;
        if (notes.owner[p]) cluster(notes.textOverText, X, Y);
        else if (notes.picture[p] && !this.stack.length) cluster(notes.textOverPicture, X, Y);
        notes.owner[p] = id;
      }
    }
    // Signs of a formula lie over its letters on purpose (roots, accents, tall brackets); words never do.
    if (ix1 >= ix0 && /[\p{L}\p{N}]{2}/u.test(words) && Math.abs(m[1]) + Math.abs(m[2]) < 1e-6) this.crossing(rows, y1 - y0, y0, ix0, ix1);
  }

  /**
   * Thin letters can miss each other's strokes and still be unreadable, so the rows that carry most
   * of a run's ink (its small letters) are compared as well: two runs may not share them.
   */
  private crossing(rows: Uint32Array, count: number, top: number, x0: number, x1: number): void {
    const { notes } = this;
    let most = 0;
    for (let k = 0; k < count; k++) if (rows[k]! > most) most = rows[k]!;
    let y0 = 0;
    let y1 = count - 1;
    while (rows[y0]! < most * CORE_ROW) y0++;
    while (rows[y1]! < most * CORE_ROW) y1--;
    const b = { x0, x1, y0: top + y0, y1: top + y1, n: OVERLAP_PIXELS };
    for (const a of notes.cores) {
      if (a.y1 < b.y0 || a.y0 > b.y1 || a.x1 < x0 || a.x0 > x1) continue;
      const c = { x0: Math.max(a.x0, b.x0), x1: Math.min(a.x1, b.x1), y0: Math.max(a.y0, b.y0), y1: Math.min(a.y1, b.y1), n: OVERLAP_PIXELS };
      if (c.y1 - c.y0 + 1 < Math.max(1, CROSSED * (Math.min(a.y1 - a.y0, b.y1 - b.y0) + 1)) || c.x1 - c.x0 + 1 < OVERLAP_WIDTH * this.scale) continue;
      const t = notes.textOverText.find((u) => touches(u, c, 8));
      if (!t) notes.textOverText.push(c);
      else Object.assign(t, { x0: Math.min(t.x0, c.x0), x1: Math.max(t.x1, c.x1), y0: Math.min(t.y0, c.y0), y1: Math.max(t.y1, c.y1), n: Math.max(t.n, OVERLAP_PIXELS) });
    }
    if (notes.cores.length < MAX_CORES) notes.cores.push(b);
  }

  /** Runs a drawing call and marks the pixels it changed as picture; at the page's own level, text under it counts as covered. */
  private marked(box: [number, number, number, number] | null, draw: () => void): void {
    if (!box) return draw();
    const { notes } = this;
    const px = this.page.rgba()!;
    const [x0, y0, x1, y1] = box;
    const w = x1 - x0;
    const before = new Uint8Array(w * (y1 - y0) * 3);
    let k = 0;
    for (let Y = y0; Y < y1; Y++) for (let X = x0, i = (Y * notes.w + x0) * 4; X < x1; X++, i += 4) {
      before[k++] = px[i]!;
      before[k++] = px[i + 1]!;
      before[k++] = px[i + 2]!;
    }
    draw();
    k = 0;
    for (let Y = y0; Y < y1; Y++) for (let X = x0, i = (Y * notes.w + x0) * 4; X < x1; X++, i += 4, k += 3) {
      const change = Math.abs(before[k]! - px[i]!) + Math.abs(before[k + 1]! - px[i + 1]!) + Math.abs(before[k + 2]! - px[i + 2]!);
      if (change > 60) notes.picture[Y * notes.w + X] = 1;
    }
  }

  path(d: PathCommand[], style: PathStyle): void {
    const draw = () => this.page.path(d, style);
    // sx: paths at the page's own level are rules of formulas and frames; inside a transform they are a figure.
    if (!this.stack.length || d.length > 20_000) return draw();
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    for (const c of d) {
      for (let k = 1; k + 1 < c.length; k += 2) {
        x0 = Math.min(x0, c[k] as number);
        x1 = Math.max(x1, c[k] as number);
        y0 = Math.min(y0, c[k + 1] as number);
        y1 = Math.max(y1, c[k + 1] as number);
      }
    }
    const half = style.stroke ? (style.lineWidth ?? 1) / 2 : 0;
    this.marked(x0 <= x1 ? this.area(x0 - half, y0 - half, x1 + half, y1 + half) : null, draw);
  }

  rect(x: number, y: number, width: number, height: number, fill: Color): void {
    this.page.rect(x, y, width, height, fill);
  }

  image(image: ImageRef, x: number, y: number, width: number, height: number, alpha?: number, pixelated?: boolean): void {
    const box = this.area(x, y, x + width, y + height);
    if (box && !this.stack.length) {
      // A picture laid over text hides it.
      const { notes } = this;
      for (let Y = box[1] + 1; Y < box[3] - 1; Y++) for (let X = box[0] + 1; X < box[2] - 1; X++) if (notes.owner[Y * notes.w + X]) cluster(notes.textOverPicture, X, Y);
    }
    this.marked(box, () => this.page.image(image, x, y, width, height, alpha, pixelated));
  }

  group(opts: GroupOptions, draw: () => void): void {
    // A layer is composited when it ends, so its pixels are not on the page while it is drawn: it is one picture.
    const quiet = () => {
      const saved = this.ctm;
      draw();
      this.ctm = saved;
    };
    this.marked(this.area(...opts.bbox), () => this.page.group(opts, quiet));
  }

  save(): void {
    this.stack.push(this.ctm);
    this.page.save();
    this.probe.save();
  }

  restore(): void {
    this.ctm = this.stack.pop() ?? this.ctm;
    this.page.restore();
    this.probe.restore();
  }

  transform(m: Matrix): void {
    this.ctm = concat(m, this.ctm);
    this.page.transform(m);
    this.probe.transform(m);
  }

  clip(d: PathCommand[], evenOdd?: boolean): void {
    this.page.clip(d, evenOdd);
    this.probe.clip(d, evenOdd);
  }

  link(): void {}
  destination(): void {}
}

const DRAWS = new WeakMap<Font, Map<number, boolean>>();

/** Which glyphs of a font have anything to draw, as far as anyone has asked. */
function drawing(font: Font): Map<number, boolean> {
  let known = DRAWS.get(font);
  if (!known) DRAWS.set(font, (known = new Map()));
  return known;
}

function drawsSomething(font: Font, gid: number, known: Map<number, boolean>): boolean {
  let d = false;
  try {
    d = !!font.outline(gid)?.length;
  } catch {
    // A broken glyph draws nothing.
  }
  known.set(gid, d);
  return d;
}

/** Pixels as one number each, for telling at a glance the ones that equal another. */
function whole(px: Uint8Array): Int32Array {
  // sx: signed, because white is then -1, a small integer; as an unsigned number it is one the engine has to box.
  return new Int32Array(px.buffer, px.byteOffset, px.length >> 2);
}
let rowCounts = new Uint32Array(256);
/** Zeroed counters for `n` rows, the same ones each time: a page has thousands of runs, and a new array for each took longer than reading its pixels. */
function rowsOf(n: number): Uint32Array {
  if (n > rowCounts.length) rowCounts = new Uint32Array(n * 2);
  else rowCounts.fill(0, 0, n);
  return rowCounts;
}
/** A white, opaque pixel. */
const BLANK = -1;

/** Stands in for a page that is not looked at. */
const nothing = (): void => {};
const skipped = (width: number, height: number): PdfPage => ({ width, height, glyphs: nothing, path: nothing, rect: nothing, image: nothing, group: nothing, save: nothing, restore: nothing, transform: nothing, clip: nothing, link: nothing, destination: nothing });

export interface VisualWriter extends PdfDocumentWriter {
  /** Set before shipping: page sizes and margins, and which pages to look at. */
  look(count: number, geometry: (page: number) => PageGeometry, pages?: readonly number[]): void;
  result(): VisualResult;
}

/** A writer to lay a document out with and ship its pages to; each page is judged and dropped before the next is drawn. */
export function createVisualWriter(dpi = VISUAL_DPI): VisualWriter {
  const main: RasterWriter = createRasterWriter({ dpi });
  const findings: Finding[] = [];
  const pages: VisualPage[] = [];
  let count = 0;
  let geometry: ((page: number) => PageGeometry) | undefined;
  let wanted: Set<number> | undefined;
  let n = 0;
  let open: { page: PdfPage & { rgba(): Uint8Array | undefined }; notes: Notes; number: number } | undefined;
  const close = () => {
    if (!open) return;
    judge(open.page.rgba()!, open.notes, open.number, count, geometry!(open.number), dpi, pages, findings);
    open = undefined;
  };
  // The probe is wiped as it is read, so one canvas serves every page of a size; same writer, same glyph masks.
  let probe: RasterPage | undefined;
  return {
    addImage: (bytes) => main.addImage(bytes),
    addPage: (width, height) => {
      close();
      const number = ++n;
      if (!geometry || (wanted && !wanted.has(number))) return skipped(width, height);
      const page = main.canvas(width, height, number);
      if (probe?.width !== width || probe.height !== height) probe = main.canvas(width, height, number);
      const notes = new Notes(page.pixelWidth, page.pixelHeight);
      open = { page, notes, number };
      return new WatchedPage(page, probe, notes);
    },
    outline: nothing,
    setInfo: nothing,
    finish: () => {
      close();
      return new Uint8Array();
    },
    look: (c, g, list) => {
      count = c;
      geometry = g;
      wanted = new Set(list ?? samplePages(c));
    },
    result: () => {
      close();
      return { dpi, pageCount: count, pages, findings };
    },
  };
}

function judge(px: Uint8Array, notes: Notes, page: number, count: number, g: PageGeometry, dpi: number, pages: VisualPage[], findings: Finding[]): void {
  const { w, h } = notes;
  const k = dpi / 72;
  const bg = [px[0]!, px[1]!, px[2]!];
  const all = whole(px);
  const same = all[0]!;
  const m = g.margins;
  const left = (m.left - MARGIN_FUZZ) * k;
  const right = (g.pageWidth - m.right + MARGIN_FUZZ) * k;
  const top = Math.max(0, m.top - Math.max(HEAD_BAND, (g.head ?? 0) + MARGIN_FUZZ)) * k;
  const bottom = Math.min(g.pageHeight, g.pageHeight - m.bottom + FOOT_BAND) * k;
  const textTop = Math.floor(m.top * k);
  const textBottom = Math.ceil((g.pageHeight - m.bottom) * k);
  let ink = 0;
  let last = -1;
  const out: Record<"left" | "right" | "top" | "bottom", Cluster | undefined> = { left: undefined, right: undefined, top: undefined, bottom: undefined };
  const note = (side: keyof typeof out, x: number, y: number) => {
    const c = out[side];
    if (!c) out[side] = { x0: x, y0: y, x1: x, y1: y, n: 1 };
    else {
      c.x0 = Math.min(c.x0, x);
      c.x1 = Math.max(c.x1, x);
      c.y0 = Math.min(c.y0, y);
      c.y1 = Math.max(c.y1, y);
      c.n++;
    }
  };
  // The border a document asks for is no stray mark, and no text on the lines it passes.
  const [from, to] = g.border ? [Math.floor(g.border[0] * k) - 1, Math.ceil(g.border[1] * k) + 1] : [1, 0];
  const onFrame = (x: number, y: number): boolean => {
    const d = Math.min(x, y, w - 1 - x, h - 1 - y);
    return d >= from && d <= to;
  };
  for (let y = 0, i = 0; y < h; y++) {
    let any = false;
    for (let x = 0; x < w; x++, i += 4) {
      if (all[i >> 2] === same) continue;
      if (g.border && onFrame(x, y)) continue;
      if (Math.abs(px[i]! - bg[0]!) + Math.abs(px[i + 1]! - bg[1]!) + Math.abs(px[i + 2]! - bg[2]!) < 48) continue;
      ink++;
      any = true;
      if (x < left) note("left", x, y);
      else if (x > right) note("right", x, y);
      else if (y < top) note("top", x, y);
      else if (y > bottom) note("bottom", x, y);
    }
    if (any && y >= textTop && y <= textBottom + 2) last = y;
  }
  const filled = last < 0 ? 0 : Math.min(1, (last - textTop + 1) / (textBottom - textTop));
  pages.push({ page, ink: Math.round((ink / (w * h)) * 1000) / 1000, filled: Math.round(filled * 100) / 100 });
  const points = (c: Cluster): Bounds => [round(c.x0 / k), round(c.y0 / k), round((c.x1 - c.x0 + 1) / k), round((c.y1 - c.y0 + 1) / k)];
  const add = (code: string, message: string, hint: string, box: Bounds | undefined, measured: Record<string, number | string>, severity: "warning" | "info" = "warning") =>
    findings.push({ code, severity, message, hint, where: { page, ...(box ? { box } : {}) }, measured });

  for (const side of ["left", "right", "top", "bottom"] as const) {
    const c = out[side];
    if (!c || c.n < 4) continue;
    const box = points(c);
    const depth = side === "left" ? m.left - box[0] : side === "right" ? box[0] + box[2] - (g.pageWidth - m.right) : side === "top" ? m.top - box[1] : box[1] + box[3] - (g.pageHeight - m.bottom);
    const edge = side === "left" ? c.x0 <= 1 : side === "right" ? c.x1 >= w - 2 : side === "top" ? c.y0 <= 1 : c.y1 >= h - 2;
    add("VIS001", `Something is drawn ${depth.toFixed(0)}pt into the ${side} margin of page ${page}${edge ? ", up to the edge of the paper" : ""}`, "Find what is there and give it a width, or break it", box, { into: round(depth), side, ...(edge ? { cutOff: 1 } : {}) });
  }
  if (count > 1) {
    if (filled === 0) add("VIS002", `Page ${page} is blank`, "Remove the extra page break", undefined, { filled: 0 });
    // sx: a first page may be a title page, and a last page ends where the text ends.
    else if (page > 1 && page < count && filled < NEARLY_EMPTY) add("VIS002", `Page ${page} is nearly empty: ${Math.round(filled * 100)}% of its height is used`, "Remove a page break, shorten the page before, or move what follows up", undefined, { filled: Math.round(filled * 100) / 100 }, g.leftover && filled < A_LINE_OR_TWO ? "warning" : "info");
  }
  const big = (c: Cluster) => c.n >= OVERLAP_PIXELS && (c.x1 - c.x0 + 1) / k >= OVERLAP_WIDTH;
  for (const c of notes.textOverText.filter(big).slice(0, PER_PAGE)) add("VIS003", `Text is drawn over other text on page ${page}`, "Move one of them; both are unreadable where they cross", points(c), { pixels: c.n });
  for (const c of notes.textOverPicture.filter(big).slice(0, PER_PAGE)) add("VIS003", `Text and a picture are drawn over each other on page ${page}`, "Move the text beside or below the picture", points(c), { pixels: c.n });
  for (const [c, box] of [...notes.missing].slice(0, PER_PAGE)) {
    const cp = c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0");
    add("VIS004", `The character U+${cp} is not drawn on page ${page}: no font here has it`, "Use another character, or a font that has it (mainfont in the front matter)", box, { character: `U+${cp}` });
  }
  const small = notes.small.sort((a, b) => a.size - b.size);
  if (small.length) add("VIS005", `Text on page ${page} is drawn at ${small[0]!.size}pt, too small to read ("${short(small[0]!.text)}"${small.length > 1 ? ` and ${small.length - 1} more` : ""})`, "Make the figure larger, or its labels bigger", small[0]!.box, { size: small[0]!.size, places: small.length });
  const faint = notes.faint.sort((a, b) => a.ratio - b.ratio);
  if (faint.length) add("VIS005", `Text on page ${page} hardly shows against what is under it (contrast ${faint[0]!.ratio.toFixed(1)}:1, "${short(faint[0]!.text)}"${faint.length > 1 ? ` and ${faint.length - 1} more` : ""})`, "Use a darker color, or a lighter background", faint[0]!.box, { contrast: faint[0]!.ratio, places: faint.length });
}

function short(s: string): string {
  return s.length > 24 ? `${s.slice(0, 23)}…` : s;
}

function round(v: number): number {
  return Math.round(v * 10) / 10;
}
