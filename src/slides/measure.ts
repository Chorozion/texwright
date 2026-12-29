/**
 * Measuring slide text with the real fonts: paragraphs broken into lines, tables into cells.
 *
 * The same lines are what the slides are fitted with (build.ts), checked with (check.ts) and drawn
 * from (draw.ts), so a height measured here is the height on the page. Lines are filled greedily,
 * as PowerPoint fills them, not with the paragraph optimizer the PDF pages use.
 *
 * sx: text wraps at 98% of its box's width (WRAP_SAFETY). PowerPoint's own shaping differs by a
 * fraction of a percent per line, and a line it breaks earlier than we did would add a line.
 *
 * It places nothing on a slide and decides no sizes.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import { listLabel } from "../ast.js";
import { Diagnostics } from "../diagnostics.js";
import { shapeText } from "../layout/index.js";
import type { HBox } from "../layout/types.js";
import { typesetMath } from "../math/index.js";
import { displaySource } from "../transform/math.js";
import { type FaceRole, type Faces, faceStyle } from "./faces.js";
import type { Bullet, MathBox, Run, SlidePara, TableBox, TableCellBox, TextBox } from "./types.js";

/** Share of a box's width kept free at the end of every line. */
export const WRAP_SAFETY = 0.02;
/** Where the baseline sits in a line's pitch, as PowerPoint places it for exact line spacing. */
const BASELINE = 0.8;
/** Fake small capitals are drawn at this share of the size, as in the PDF pages. */
const SMALL_CAPS = 0.8;

/** Consecutive text of one run on one line. */
export interface Piece {
  run: Run;
  text: string;
  /** From the line's start. */
  x: number;
  width: number;
  size: number;
  role: FaceRole;
  /** The formula set, when the run is one. */
  math?: HBox;
}

export interface Line {
  pieces: Piece[];
  /** From the box's inner left edge, before alignment. */
  x: number;
  width: number;
  /** From the paragraph's top. */
  top: number;
  height: number;
  /** From the line's top. */
  baseline: number;
  /** The next line goes on inside the same word (after a hyphen or a slash), with no space between. */
  glued?: boolean;
}

export interface ParaLayout {
  lines: Line[];
  height: number;
  /** The widest line with its indent, or the widest word that had to be broken where no break belongs. */
  widest: number;
}

export interface TextLayout {
  paras: { para: SlidePara; layout: ParaLayout; top: number }[];
  height: number;
  widest: number;
  lines: number;
}

interface Part {
  run: Run;
  text: string;
  w: number;
  size: number;
  role: FaceRole;
  math?: HBox;
}
type Atom = { t: "word"; parts: Part[]; w: number } | { t: "space"; part: Part } | { t: "break" };

const CJK = /[\u2e80-\u303f\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uffef]/;
/** Marks that may not start a line. */
const CJK_CLOSE = /[\u3001\u3002\uff0c\uff0e\uff1a\uff1b\uff01\uff1f\u300d\u300f\u3011\uff09\u3009\u300b]/;

/** Pieces of a word between which a line may break: after hyphens and dashes, at zero-width spaces, between ideographs. */
function breakable(word: string): string[] {
  if (/^[\w.,;:'"()]*$/.test(word)) return [word];
  const out: string[] = [];
  let cur = "";
  const chars = [...word];
  for (let k = 0; k < chars.length; k++) {
    const c = chars[k]!;
    const next = chars[k + 1];
    if (c === "\u200b") {
      if (cur) out.push(cur);
      cur = "";
      continue;
    }
    cur += c;
    if (next === undefined) break;
    const dash = /[-\u2010\u2013\u2014]/.test(c) && k > 0 && !/[-\u2010\u2013\u2014]/.test(next) && !/[-\u2010\u2013\u2014]/.test(chars[k - 1]!) && !/^[)\].,;:]/.test(next);
    const ideograph = (CJK.test(c) || CJK.test(next)) && !CJK_CLOSE.test(next);
    if (dash || ideograph) {
      out.push(cur);
      cur = "";
    }
  }
  if (cur) out.push(cur);
  return out.length ? out : [word];
}

export function bulletText(b: Bullet): string {
  return b.kind === "char" ? (b.char ?? "\u2022") : listLabel(b.value ?? 1, b.style, b.delim);
}

/** Which column each cell of a table starts in; a cell that spans rows covers its columns in the rows below, which leave it out. */
export function cellColumns(rows: readonly { cells: readonly { colspan?: number; rowspan?: number }[] }[]): number[][] {
  const open = new Map<number, number>();
  return rows.map((row) => {
    const starts: number[] = [];
    const added = new Map<number, number>();
    let col = 0;
    for (const c of row.cells) {
      while ((open.get(col) ?? 0) > 0) col++;
      starts.push(col);
      const span = Math.max(1, c.colspan ?? 1);
      if ((c.rowspan ?? 1) > 1) for (let k = 0; k < span; k++) added.set(col + k, c.rowspan! - 1);
      col += span;
    }
    for (const [k, n] of open) if (n > 0) open.set(k, n - 1);
    for (const [k, n] of added) open.set(k, n);
    return starts;
  });
}

export interface PlacedCell {
  cell: TableCellBox;
  row: number;
  col: number;
  /** From the table's top left corner. */
  x: number;
  y: number;
  w: number;
  h: number;
  text: TextLayout;
}

const CACHE_LIMIT = 200_000;
/** Where a long path or address may be cut. */
const PATH_BREAK = /(?<=[/?&=_.:\\])(?=.)/;

export class Measurer {
  private readonly widths = new Map<string, Map<string, number>>();
  private cached = 0;
  private readonly formulas = new Map<string, HBox>();
  private readonly quiet = new Diagnostics();

  constructor(
    readonly faces: Faces,
    private readonly macros: Record<string, string>,
    private readonly onMissing?: (cp: number) => void,
  ) {}

  /** Width of text set at one point. */
  unit(text: string, role: FaceRole, bold: boolean, italic: boolean): number {
    const key = `${role}${bold ? "b" : ""}${italic ? "i" : ""}`;
    let m = this.widths.get(key);
    if (!m) this.widths.set(key, (m = new Map()));
    let w = m.get(text);
    if (w === undefined) {
      w = 0;
      for (const n of shapeText(text, { ...faceStyle(this.faces, role, bold, italic, 100, this.onMissing), collapseSpaces: false })) if (n.t === "glyphs" || n.t === "glue" || n.t === "kern") w += n.width;
      w /= 100;
      // sx!: hostile text can hold endless distinct words; the cache starts over instead of growing.
      if (++this.cached > CACHE_LIMIT) {
        this.widths.clear();
        this.widths.set(key, (m = new Map()));
        this.cached = 0;
      }
      m.set(text, w);
    }
    return w;
  }

  /** An inline formula, set at a size. Its problems are reported where the deck is built, not here. */
  formula(tex: string, size: number): HBox {
    const key = `${size}|${tex}`;
    let box = this.formulas.get(key);
    if (!box) {
      box = typesetMath(tex, { display: false, fontSize: size, macros: this.macros, diagnostics: this.quiet }).box;
      if (this.formulas.size > 5000) this.formulas.clear();
      this.formulas.set(key, box);
    }
    return box;
  }

  /** A display formula at its box's size; `width` puts its number at the right edge. */
  display(b: Pick<MathBox, "tex" | "env" | "number" | "tags" | "size">, width: number): HBox {
    const { tex, tags } = displaySource({ env: b.env, number: b.number, lineNumbers: b.tags }, b.tex);
    return typesetMath(tex, { display: true, fontSize: b.size, macros: this.macros, diagnostics: this.quiet, tags, lineWidth: width }).box;
  }

  private atoms(p: SlidePara, role: FaceRole): Atom[] {
    const out: Atom[] = [];
    let word: Extract<Atom, { t: "word" }> | undefined;
    const close = () => {
      if (word) out.push(word);
      word = undefined;
    };
    const add = (part: Part) => {
      word ??= { t: "word", parts: [], w: 0 };
      word.parts.push(part);
      word.w += part.w;
    };
    for (const run of p.runs) {
      if (run.lineBreak) {
        close();
        out.push({ t: "break" });
        continue;
      }
      const size = run.size ?? p.size;
      if (run.math !== undefined) {
        const box = this.formula(run.math, size);
        add({ run, text: run.text, w: box.width, size, role, math: box });
        continue;
      }
      const face: FaceRole = run.mono ? "mono" : role;
      const bold = !!run.bold || p.kind === "heading";
      const italic = !!run.italic;
      for (const m of run.text.matchAll(/([ \t\r\n]+)|([^ \t\r\n]+)/g)) {
        if (m[1]) {
          close();
          const text = " ".repeat(m[1].length);
          out.push({ t: "space", part: { run, text, w: this.unit(" ", face, bold, italic) * size * m[1].length, size, role: face } });
          continue;
        }
        breakable(m[2]!).forEach((piece, k) => {
          if (k) close();
          if (!run.smallCaps) {
            add({ run, text: piece, w: this.unit(piece, face, bold, italic) * size, size, role: face });
            return;
          }
          for (const s of piece.matchAll(/(\p{Ll}+)|([^\p{Ll}]+)/gu)) {
            const text = s[1] ? s[1].toUpperCase() : s[2]!;
            const at = s[1] ? size * SMALL_CAPS : size;
            add({ run, text, w: this.unit(text, face, bold, italic) * at, size: at, role: face });
          }
        });
      }
    }
    close();
    return out;
  }

  /**
   * A word wider than a whole line, cut where a reader accepts it: anywhere in code, after
   * / . ? & = _ elsewhere, and failing that between any two characters, as PowerPoint does.
   * `forced` is the width of a part cut in that last way, 0 without one.
   */
  private cut(word: Extract<Atom, { t: "word" }>, room: number, code: boolean, bold: boolean): { atoms: Atom[]; forced: number } {
    let forced = 0;
    const out: Extract<Atom, { t: "word" }>[] = [];
    let cur: Extract<Atom, { t: "word" }> = { t: "word", parts: [], w: 0 };
    for (const part of word.parts) {
      if (part.math) {
        cur.parts.push(part);
        cur.w += part.w;
        continue;
      }
      const widthOf = (text: string) => this.unit(text, part.role, bold || !!part.run.bold, !!part.run.italic) * part.size;
      const pieces = code
        ? [...part.text]
        : part.text.split(PATH_BREAK).flatMap((text) => {
            const w = widthOf(text);
            if (w <= room) return [text];
            forced = Math.max(forced, w);
            return [...text];
          });
      for (const text of pieces) {
        const w = widthOf(text);
        if (cur.parts.length && cur.w + w > room) {
          out.push(cur);
          cur = { t: "word", parts: [], w: 0 };
        }
        const last = cur.parts[cur.parts.length - 1];
        if (last && last.run === part.run && last.size === part.size && !last.math) {
          last.text += text;
          last.w += w;
        } else cur.parts.push({ ...part, text, w });
        cur.w += w;
      }
    }
    if (cur.parts.length) out.push(cur);
    return { atoms: out, forced };
  }

  /** A paragraph's lines in a box `width` points wide inside. */
  para(p: SlidePara, width: number, role: FaceRole): ParaLayout {
    const code = p.kind === "code";
    const right = width * (1 - WRAP_SAFETY);
    // A bullet stands at the first line's edge and its text at the paragraph's.
    const first = p.bullet ? p.indent : p.hanging;
    const lines: Line[] = [];
    let pieces: Piece[] = [];
    let x = 0;
    let start = first;
    let space: Part[] = [];
    let spaceW = 0;
    let widest = 0;
    let top = 0;

    const place = (part: Part) => {
      const last = pieces[pieces.length - 1];
      if (last && last.run === part.run && last.size === part.size && last.role === part.role && !last.math && !part.math) {
        last.text += part.text;
        last.width += part.w;
      } else pieces.push({ run: part.run, text: part.text, x, width: part.w, size: part.size, role: part.role, ...(part.math ? { math: part.math } : {}) });
      x += part.w;
    };
    const end = () => {
      let size = pieces.length ? 0 : p.size;
      for (const q of pieces) if (!q.run.script) size = Math.max(size, q.run.size ?? p.size);
      if (!size) size = p.size;
      const pitch = size * p.lineSpacing;
      let above = pitch * BASELINE;
      let below = pitch - above;
      for (const q of pieces) {
        if (!q.math) continue;
        above = Math.max(above, q.math.height + size * 0.05);
        below = Math.max(below, q.math.depth + size * 0.05);
      }
      lines.push({ pieces, x: start, width: x, top, height: above + below, baseline: above });
      top += above + below;
      widest = Math.max(widest, start + x);
      pieces = [];
      x = 0;
      start = p.indent;
      space = [];
      spaceW = 0;
    };

    // The next piece of text is at the end, so that the parts of a cut word go back in cheaply.
    const queue = this.atoms(p, role).reverse();
    const openEnd = queue[0]?.t === "break";
    for (let a = queue.pop(); a; a = queue.pop()) {
      if (a.t === "break") {
        end();
        continue;
      }
      if (a.t === "space") {
        // Indentation counts in code; elsewhere a line never starts with a space.
        if (pieces.length || (code && !lines.length)) {
          space.push(a.part);
          spaceW += a.part.w;
        }
        continue;
      }
      if (pieces.length && start + x + spaceW + a.w > right + 0.01) {
        const glued = !space.length;
        end();
        if (glued) lines[lines.length - 1]!.glued = true;
      }
      const room = right - start - (pieces.length ? 0 : spaceW);
      if (!pieces.length && a.w > room + 0.01) {
        const { atoms: parts, forced } = this.cut(a, Math.max(room, p.size), code, p.kind === "heading");
        if (forced) widest = Math.max(widest, start + forced);
        if (parts.length > 1) {
          for (let k = parts.length - 1; k >= 0; k--) queue.push(parts[k]!);
          continue;
        }
      }
      for (const s of space) place(s);
      space = [];
      spaceW = 0;
      for (const part of a.parts) place(part);
    }
    if (pieces.length || !lines.length || openEnd) end();
    return { lines, height: top, widest };
  }

  /** The widest word: what a column needs for no word to be cut between two letters. */
  longest(paras: readonly SlidePara[], role: FaceRole): number {
    let w = 0;
    for (const p of paras)
      for (const a of this.atoms(p, role)) {
        if (a.t !== "word") continue;
        for (const q of a.parts) for (const text of q.math ? [""] : q.text.split(PATH_BREAK)) w = Math.max(w, q.math ? q.w : this.unit(text, q.role, p.kind === "heading" || !!q.run.bold, !!q.run.italic) * q.size);
      }
    return w;
  }

  /** Paragraphs under each other in a width. Space before the first counts for nothing, as in PowerPoint. */
  text(paras: readonly SlidePara[], width: number, role: FaceRole): TextLayout {
    const out: TextLayout = { paras: [], height: 0, widest: 0, lines: 0 };
    paras.forEach((para, k) => {
      if (k) out.height += paras[k - 1]!.spaceAfter + para.spaceBefore;
      const layout = this.para(para, width, role);
      out.paras.push({ para, layout, top: out.height });
      out.height += layout.height;
      out.widest = Math.max(out.widest, layout.widest);
      out.lines += layout.lines.length;
    });
    return out;
  }

  /** A text box's content, with its insets in the height and width. */
  textBox(b: TextBox): TextLayout & { inner: number; full: number; fullWidth: number } {
    const [t, r, bt, l] = b.insets;
    const inner = Math.max(1, b.w - l - r);
    const text = this.text(b.paras, inner, b.font);
    return { ...text, inner, full: text.height + t + bt, fullWidth: text.widest + l + r };
  }

  /** Every cell of a table with its place and its text. */
  cells(b: Pick<TableBox, "columns" | "rows" | "padding">): PlacedCell[] {
    const padH = b.padding[1];
    const starts = cellColumns(b.rows);
    const xs = [0];
    for (const w of b.columns) xs.push(xs[xs.length - 1]! + w);
    const ys = [0];
    for (const r of b.rows) ys.push(ys[ys.length - 1]! + r.height);
    const out: PlacedCell[] = [];
    b.rows.forEach((r, row) =>
      r.cells.forEach((cell, k) => {
        const col = Math.min(starts[row]![k]!, b.columns.length);
        const x1 = xs[Math.min(b.columns.length, col + Math.max(1, cell.colspan ?? 1))]!;
        const y1 = ys[Math.min(b.rows.length, row + Math.max(1, cell.rowspan ?? 1))]!;
        const w = x1 - xs[col]!;
        out.push({ cell, row, col, x: xs[col]!, y: ys[row]!, w, h: y1 - ys[row]!, text: this.text(cell.paras, Math.max(1, w - 2 * padH), "body") });
      }),
    );
    return out;
  }

  /** Row heights that hold every cell; a cell that spans rows stretches the last of them when it needs more. */
  rowHeights(b: Pick<TableBox, "columns" | "rows" | "padding">): number[] {
    const heights = b.rows.map(() => 0);
    const spans: { row: number; n: number; need: number }[] = [];
    for (const c of this.cells(b)) {
      const need = c.text.height + 2 * b.padding[0];
      const n = Math.min(Math.max(1, c.cell.rowspan ?? 1), b.rows.length - c.row);
      if (n === 1) heights[c.row] = Math.max(heights[c.row]!, need);
      else spans.push({ row: c.row, n, need });
    }
    for (const s of spans) {
      let have = 0;
      for (let k = 0; k < s.n; k++) have += heights[s.row + k]!;
      if (have < s.need) for (let k = 0; k < s.n; k++) heights[s.row + k]! += (s.need - have) / s.n;
    }
    return heights;
  }
}
