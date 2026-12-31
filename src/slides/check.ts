/**
 * Checks on a finished scene: text and pictures past their box or the slide (SLD001), boxes that
 * collide (SLD002), text too small to read (SLD003), slides with too much on them (SLD006) and
 * text that hardly differs from what is behind it (A11Y002).
 *
 * They read the scene alone and measure it again, trusting none of the heights it claims, so a
 * scene made or changed by other code is checked as strictly as our own. They change nothing.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import { place } from "../quality/findings.js";
import type { Pos } from "../ast.js";
import type { Diagnostics } from "../diagnostics.js";
import { inkWidth } from "../lint.js";
import { contrastOf } from "./color.js";
import { facesOf } from "./faces.js";
import { type Line, Measurer } from "./measure.js";
import { SVG, drawingOf, smallestText } from "./picture.js";
import type { DeckScene, MathBox, SlideBox, SlidePara, SlideScene, TableBox, TextBox } from "./types.js";

/** Points a box may be over before anyone could see it. */
const TOLERANCE = 1;
/** Points two boxes must share in both directions to count as colliding. */
const COLLISION = 2;
/** More lines or words than this and an audience reads instead of listening. */
const MANY_LINES = 14;
const MANY_WORDS = 120;
/** Labels in a picture may be smaller than the text, but not than this. */
const LEAST_LABEL = 8;
/** Reports of one kind on one slide; the rest say nothing new. */
const PER_SLIDE = 6;

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Ink of a line of text on the slide. */
interface Mark extends Rect {
  color: string;
  size: number;
  bold: boolean;
  highlight?: string;
  /** What is behind it by its own cell or box, when that is filled. */
  fill?: string;
  text: string;
  pos?: Pos;
}

const pt = (v: number): string => `${v >= 10 ? Math.round(v) : Math.round(v * 10) / 10} pt`;

/** Roles that may be set smaller than the brand's minimum. */
const SMALL_ROLES = new Set(["footer", "slide-number", "logo", "decoration"]);

const NAMES: Record<string, string> = { title: "the title", subtitle: "the subtitle", body: "the body text", left: "the left column", right: "the right column", "left-title": "the left column's title", "right-title": "the right column's title", media: "the picture or table", caption: "the caption", quote: "the quotation", attribution: "the quotation's source", card: "a card", footer: "the footer", "slide-number": "the slide number", logo: "the logo", decoration: "a shape" };

function nameOf(b: SlideBox): string {
  const what = b.kind === "table" ? "the table" : b.kind === "image" && b.role !== "logo" ? "the picture" : b.kind === "math" ? "the formula" : b.kind === "text" && b.font === "mono" ? "the code" : (NAMES[b.role] ?? "a box");
  return b.id && b.id !== b.role ? `${what} (${b.id})` : what;
}

const capital = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

class Checker {
  private readonly measurer: Measurer;
  /** The box being looked at: where the next report stands. */
  private focus: SlideBox | undefined;

  constructor(
    private readonly scene: DeckScene,
    private readonly diagnostics: Diagnostics,
  ) {
    this.measurer = new Measurer(facesOf(scene.brand), scene.macros);
  }

  private at(s: SlideScene): string {
    const t = s.title.length > 50 ? `${s.title.slice(0, 47).trimEnd()}...` : s.title;
    return `Slide ${s.number}${t ? ` "${t}"` : ""}`;
  }

  slide(s: SlideScene): void {
    const count = new Map<string, number>();
    const report = (code: string, message: string, pos: Pos | undefined, hint: string) => {
      const n = (count.get(code) ?? 0) + 1;
      count.set(code, n);
      if (n > PER_SLIDE) return;
      const b = this.focus;
      const box = b && Number.isFinite(b.x + b.y + b.w + b.h) ? ([b.x, b.y, b.w, b.h].map((v) => Math.round(v * 10) / 10) as [number, number, number, number]) : undefined;
      place(this.diagnostics.add(code as "SLD001", `${this.at(s)}: ${message}`, pos ?? s.pos, { hint }), { slide: s.number, ...(b && box ? { box, element: b.role } : {}) });
    };
    const marks = new Map<SlideBox, Mark[]>();
    let lines = 0;
    let words = 0;
    for (const b of s.boxes) {
      this.focus = b;
      if (!(Number.isFinite(b.x) && Number.isFinite(b.y) && Number.isFinite(b.w) && Number.isFinite(b.h))) {
        report("SLD001", `${nameOf(b)} has no usable place`, b.pos, "Give the box finite x, y, w and h values in points");
        continue;
      }
      const m = this.marks(b);
      marks.set(b, m.marks);
      if (!SMALL_ROLES.has(b.role) && b.role !== "title") {
        // Code is read by its shape, and cards at a glance: two lines weigh what one line of text does.
        lines += b.kind === "text" && (b.font === "mono" || b.role === "card") ? Math.ceil(m.lines / 2) : m.lines;
        words += m.words;
      }
      this.overflow(b, m, report);
      this.small(b, report);
    }
    this.collisions(s, report);
    this.contrast(s, marks, report);
    this.focus = undefined;
    if (lines > MANY_LINES || words > MANY_WORDS) {
      report("SLD006", `${lines} lines and ${words} words to read`, s.pos, `Aim for ${MANY_LINES} lines and ${MANY_WORDS} words at most: keep the point on the slide and move the detail to ::: notes`);
    }
  }

  // ---------------------------------------------------------------- what is where

  private lineMarks(paras: readonly { para: SlidePara; layout: { lines: Line[] }; top: number }[], x: number, y: number, width: number, color: string, fill: string | undefined, pos: Pos | undefined): Mark[] {
    const out: Mark[] = [];
    for (const { para: p, layout, top } of paras) {
      for (const line of layout.lines) {
        const shift = p.align === "right" ? width - line.x - line.width : p.align === "center" ? (width - line.width) / 2 - line.x : 0;
        for (const q of line.pieces) {
          if (!q.text.trim() && !q.math) continue;
          out.push({ x: x + line.x + shift + q.x, y: y + top + line.top, w: q.width, h: line.height, color: q.run.color ?? color, size: q.size, bold: !!q.run.bold || p.kind === "heading", text: q.text.trim(), ...(q.run.highlight ? { highlight: q.run.highlight } : {}), ...(fill ? { fill } : {}), ...((p.pos ?? pos) ? { pos: p.pos ?? pos } : {}) });
        }
      }
    }
    return out;
  }

  /** Measured content of a box: its text's place, and how far past the box it reaches on each side. */
  private marks(b: SlideBox): { marks: Mark[]; lines: number; words: number; right: number; bottom: number; what?: string } {
    const none = { marks: [], lines: 0, words: 0, right: 0, bottom: 0 };
    const wordsIn = (paras: readonly SlidePara[]) => paras.reduce((n, p) => n + (p.kind === "code" ? 0 : (p.runs.map((r) => (r.lineBreak ? " " : r.text)).join("").match(/\S+/g)?.length ?? 0)), 0);
    if (b.kind === "text") {
      const m = this.measurer.textBox(b as TextBox);
      const [t, , bt, l] = b.insets;
      const spare = b.h - t - bt - m.height;
      const down = b.valign === "top" || spare < 0 ? 0 : b.valign === "middle" ? spare / 2 : spare;
      const long = b.paras.reduce((w, p) => p.runs.reduce((v, r) => (r.text.match(/\S+/g) ?? []).reduce((u, x) => (x.length > u.length ? x : u), v), w), "");
      return { marks: this.lineMarks(m.paras, b.x + l, b.y + t + down, m.inner, b.color, b.fill, b.pos), lines: m.lines, words: wordsIn(b.paras), right: m.widest - m.inner, bottom: m.full - b.h, what: long };
    }
    if (b.kind === "table") return this.tableMarks(b, wordsIn);
    if (b.kind === "math") {
      const set = this.measurer.display(b as MathBox, b.w);
      return { ...none, lines: 1, right: inkWidth(set) - b.w, bottom: set.height + set.depth - b.h };
    }
    return none;
  }

  private tableMarks(b: TableBox, wordsIn: (p: readonly SlidePara[]) => number): { marks: Mark[]; lines: number; words: number; right: number; bottom: number; what?: string } {
    const [pv, ph] = b.padding;
    const out: Mark[] = [];
    let words = 0;
    let right = b.columns.reduce((a, v) => a + v, 0) - b.w;
    let bottom = b.rows.reduce((a, r) => a + r.height, 0) - b.h;
    let what = "";
    for (const c of this.measurer.cells(b)) {
      const inner = Math.max(1, c.w - 2 * ph);
      const spare = c.h - 2 * pv - c.text.height;
      const down = spare <= 0 || (c.cell.valign ?? "top") === "top" ? 0 : c.cell.valign === "middle" ? spare / 2 : spare;
      out.push(...this.lineMarks(c.text.paras, b.x + c.x + ph, b.y + c.y + pv + down, inner, c.cell.color ?? this.scene.brand.colors.text, c.cell.fill, b.pos));
      words += wordsIn(c.cell.paras);
      const over = c.text.widest - inner;
      if (over > Math.max(right, TOLERANCE) || -spare > Math.max(bottom, TOLERANCE)) what = `row ${c.row + 1}, column ${c.col + 1}`;
      right = Math.max(right, over);
      bottom = Math.max(bottom, -spare);
    }
    // A table is scanned, not read line by line: a row counts as a line.
    return { marks: out, lines: b.rows.length, words: Math.round(words / 2), right, bottom, what };
  }

  // ---------------------------------------------------------------- checks

  private overflow(b: SlideBox, m: { right: number; bottom: number; what?: string }, report: Report): void {
    const name = capital(nameOf(b));
    // The size it claims to have, when a scene was laid out by other means.
    const claimed = b.kind === "image" || b.kind === "shape" ? { bottom: 0, right: 0 } : { bottom: (b.contentHeight ?? 0) - b.h, right: (b.contentWidth ?? 0) - b.w };
    const bottom = m.bottom;
    const right = Math.max(m.right, b.kind === "text" ? 0 : claimed.right);
    if (bottom > TOLERANCE) {
      const table = b.kind === "table";
      report("SLD001", `${name} is ${pt(bottom)} too tall for its place${table && m.what ? ` (${m.what})` : ""}`, b.pos, b.kind === "table" ? "Shorten the text in that cell, or spread it over several rows, so the table can continue on another slide" : b.kind === "math" ? "Break the formula into two, or put it on a slide of its own" : "Cut some of the text, or split the slide with another ## heading");
    }
    if (right > TOLERANCE) {
      const word = b.kind === "text" && m.what ? `; "${m.what.length > 40 ? `${m.what.slice(0, 37)}...` : m.what}" is broken across lines` : b.kind === "table" && m.what ? ` (${m.what})` : "";
      report("SLD001", `${name} ${b.kind === "text" ? `has a word ${pt(right)} too long` : `is ${pt(right)} too wide`} for its place${word}`, b.pos, b.kind === "table" ? "Use fewer columns or shorter words, or split the table in two" : b.kind === "math" ? "Break the formula over lines with \\\\ in an aligned environment" : "Shorten the word, or allow a break in it with a hyphen");
    }
    if (b.overlapOk) return;
    const { width, height } = this.scene;
    // Broken words stay inside; a formula or a table runs on.
    const w = b.w + (b.kind === "text" ? 0 : Math.max(0, right));
    const h = b.h + Math.max(0, bottom);
    const sides = [
      { side: "left", by: -b.x },
      { side: "right", by: b.x + w - width },
      { side: "top", by: -b.y },
      { side: "bottom", by: b.y + h - height },
    ].filter((x) => x.by > TOLERANCE);
    for (const x of sides) report("SLD001", `${nameOf(b)} runs ${pt(x.by)} off the ${x.side} of the slide`, b.pos, b.kind === "image" ? "Give the picture a smaller width, such as {width=60%}" : "Move or shrink it so that it ends inside the slide");
  }

  private small(b: SlideBox, report: Report): void {
    if (SMALL_ROLES.has(b.role)) return;
    if (b.kind === "image") {
      if (b.mime !== SVG || !b.bytes.length) return;
      const d = drawingOf(b.bytes);
      const label = d.width > 0 ? smallestText(d.ops) : undefined;
      const size = label !== undefined ? (label * b.w) / d.width : undefined;
      if (size !== undefined && size > 0 && size < LEAST_LABEL) report("SLD003", `${nameOf(b)} has labels at ${pt(size)}, too small to read from a seat`, b.pos, "Use fewer parts or shorter labels, turn the diagram (LR or TB) to suit the slide, or give the picture a slide of its own");
      return;
    }
    const min = this.scene.brand.slides.minSize;
    let least = Infinity;
    let text = "";
    let pos: Pos | undefined;
    const see = (paras: readonly SlidePara[]) => {
      for (const p of paras) {
        for (const r of p.runs) {
          // Raised and lowered marks are small by nature; formulas scale with their text.
          if (r.script || r.lineBreak || !r.text.trim()) continue;
          const size = r.size ?? p.size;
          if (size < least) {
            least = size;
            text = r.text.trim();
            pos = p.pos;
          }
        }
      }
    };
    if (b.kind === "text") see(b.paras);
    else if (b.kind === "table") for (const r of b.rows) for (const c of r.cells) see(c.paras);
    else if (b.kind === "math" && b.size < least) least = b.size;
    if (least < min - 0.01) report("SLD003", `${nameOf(b)} has text at ${pt(least)}${text ? ` ("${text.length > 30 ? `${text.slice(0, 27)}...` : text}")` : ""}, under the readable minimum of ${pt(min)}`, pos ?? b.pos, `Use at least ${pt(min)}, or cut the text so it fits at that size`);
  }

  /** The area a box really covers: its rectangle, and what runs over it. */
  private collisions(s: SlideScene, report: Report): void {
    const list = s.boxes.filter((b) => !b.overlapOk && b.role !== "decoration" && Number.isFinite(b.x + b.y + b.w + b.h));
    // Boxes sorted by their top edge, so only neighbours are compared.
    const sorted = [...list].sort((a, b) => a.y - b.y);
    sorted.forEach((a, k) => {
      for (let j = k + 1; j < sorted.length; j++) {
        const b = sorted[j]!;
        if (b.y >= a.y + a.h - COLLISION) break;
        const across = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
        const down = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
        this.focus = b;
        if (across > COLLISION && down > COLLISION) report("SLD002", `${nameOf(a)} and ${nameOf(b)} overlap by ${pt(across)} by ${pt(down)}`, b.pos ?? a.pos, across < down ? `Move them ${pt(across)} apart sideways, or make one narrower` : `Move them ${pt(down)} apart, or make the upper one shorter`);
      }
    });
  }

  /** What is behind a point just under box `k`: the topmost filled thing, or undefined over a picture. */
  private behind(s: SlideScene, k: number, x: number, y: number): string | undefined {
    for (let j = k - 1; j >= 0; j--) {
      const b = s.boxes[j]!;
      if (x < b.x || x > b.x + b.w || y < b.y || y > b.y + b.h) continue;
      if (b.kind === "image") return undefined;
      if ((b.kind === "shape" || b.kind === "text") && b.fill) return b.fill;
      if (b.kind === "table") {
        const c = this.measurer.cells(b).find((q) => x >= b.x + q.x && x <= b.x + q.x + q.w && y >= b.y + q.y && y <= b.y + q.y + q.h);
        if (c?.cell.fill) return c.cell.fill;
      }
    }
    return s.background;
  }

  private contrast(s: SlideScene, marks: ReadonlyMap<SlideBox, Mark[]>, report: Report): void {
    s.boxes.forEach((b, k) => {
      const list: Mark[] = b.kind === "math" ? [{ x: b.x + b.w / 4, y: b.y, w: b.w / 2, h: b.h, color: b.color, size: b.size, bold: false, text: "the formula" }] : (marks.get(b) ?? []);
      const seen = new Set<string>();
      this.focus = b;
      for (const m of list) {
        // The line's ends and middle: a box can stand half on a shape.
        for (const x of m.highlight || m.fill ? [m.x] : [m.x + 1, m.x + m.w / 2, m.x + m.w - 1]) {
          const back = m.highlight ?? m.fill ?? this.behind(s, k, x, m.y + m.h / 2);
          if (!back) continue;
          const large = m.size >= 18 || (m.bold && m.size >= 14);
          const need = large ? 3 : 4.5;
          const have = contrastOf(m.color, back);
          const key = `${m.color}|${back}|${large}`;
          if (have >= need - 0.005 || seen.has(key)) continue;
          seen.add(key);
          report("A11Y002", `${nameOf(b)} has text in ${m.color} on ${back} ("${m.text.length > 30 ? `${m.text.slice(0, 27)}...` : m.text}"), a contrast of ${have.toFixed(1)}:1 where ${need}:1 is needed`, m.pos ?? b.pos, contrastOf("#000000", back) > contrastOf("#ffffff", back) ? "Use a darker color for the text, or a lighter one behind it" : "Use a lighter color for the text, or a darker one behind it");
        }
      }
    });
  }
}

type Report = (code: string, message: string, pos: Pos | undefined, hint: string) => void;

/** Reports everything on the deck's slides that a reader would see as broken. */
export function checkScene(scene: DeckScene, diagnostics: Diagnostics): void {
  const c = new Checker(scene, diagnostics);
  for (const s of scene.slides) c.slide(s);
}
