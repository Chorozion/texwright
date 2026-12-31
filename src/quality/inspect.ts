/**
 * Reads finished pages back: walks every box as the PDF writer will, notes
 * where each element of the document was drawn, and measures what sticks out
 * of the text area, of the page or of its own container, and what lies on
 * top of something else.
 *
 * It trusts the boxes' own positions, not what the layout meant to do; the
 * check on drawn pixels (visual.ts) trusts neither. It changes nothing.
 *
 * Boxes are given in points from the page's top-left corner, y downward.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import type { Pos } from "../ast.js";
import type { Page } from "../layout/pagebuilder.js";
import { type ElementKind, type ElementTag, overfullOf, tagOf } from "../layout/tags.js";
import type { HBox, VBox } from "../layout/types.js";
import { Walker } from "../layout/walk.js";

/** x, y, width, height. */
export type Bounds = [number, number, number, number];

export interface PageGeometry {
  pageWidth: number;
  pageHeight: number;
  margins: { top: number; left: number; right: number; bottom: number };
  /** How far the running head reaches up from the text, when a logo makes it taller than a line. */
  head?: number;
  /** The page before ran on into this one; no page break stands between them. */
  leftover?: boolean;
  /** Where a border around the page runs: how far in from the paper's edge it starts and ends. */
  border?: [number, number];
}

export interface PlacedElement {
  kind: ElementKind;
  page: number;
  box: Bounds;
  line?: number;
  id?: string;
  /** Largest text size in it, when it has text. */
  size?: number;
}

export interface LayoutProblem {
  code: "LAY001" | "LAY006" | "LAY008";
  message: string;
  hint: string;
  pos?: Pos;
  page: number;
  element: ElementKind;
  box: Bounds;
  measured: Record<string, number | string>;
}

export interface Inspection {
  problems: LayoutProblem[];
  /** The first page and place each element landed on. */
  where: Map<ElementTag, PlacedElement>;
  /** Everything placed, when asked for. */
  elements: PlacedElement[];
  /** Characters set at each text size, to a tenth of a point. */
  sizes: Map<number, number>;
}

/** Points past the column before a table, image or display counts as wider: under about 2 mm into the margin is hard to see. */
export const WIDTH_FUZZ = 6;
/** Two elements share this much in both directions before they count as overlapping: accents and italics overhang by less. */
const OVERLAP_MIN = 1.5;
/** Past its cell or callout by this much, content is outside it. */
const CONTAINER_FUZZ = 1;
/** Ink atoms compared on one page; a page with more (a drawn map) is compared by its first ones. */
const MAX_ATOMS = 20_000;

const NAMES: Record<ElementKind, string> = {
  text: "A line",
  title: "The title block",
  heading: "A heading",
  caption: "A caption",
  contents: "A line of the contents",
  bibliography: "A reference",
  display: "A displayed formula",
  code: "A code block",
  table: "A table",
  cell: "A table cell",
  image: "An image",
  callout: "A callout",
  footnote: "A footnote",
  header: "The running head",
  footer: "The page foot",
};

const LINES = new Set<ElementKind>(["text", "title", "heading", "caption", "contents", "bibliography", "footnote"]);

/** One element on one page: its frame, and the extent of its ink. */
interface Placed {
  tag: ElementTag;
  parent: Placed | undefined;
  /** Left edge the element's `inner` limits count from. */
  x: number;
  frame: [number, number, number, number];
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  over: number;
  size: number;
  text: string;
}

interface Atom {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  el: Placed;
  picture: boolean;
}

/** The part of a wide run that is ink: a run's advance includes the space microtype hangs in the margin. */
function grow(p: Placed | undefined, x0: number, y0: number, x1: number, y1: number): void {
  for (let e = p; e; e = e.parent) {
    e.x0 = Math.min(e.x0, x0);
    e.y0 = Math.min(e.y0, y0);
    e.x1 = Math.max(e.x1, x1);
    e.y1 = Math.max(e.y1, y1);
  }
}

function inside(a: Placed, b: Placed): boolean {
  for (let e: Placed | undefined = a; e; e = e.parent) if (e === b) return true;
  return false;
}

/** Whether a run holds more than spaces. */
function hasInk(text: readonly string[]): boolean {
  for (const t of text) if (t.charCodeAt(0) > 32 && t.charCodeAt(0) < 127) return true;
  return text.some((t) => t.trim() !== "");
}

function snippet(s: string): string {
  const t = s.replace(/[\u00ad\u200b]/g, "").replace(/\s+/g, " ").trim();
  return t.length > 32 ? `${t.slice(0, 31)}…` : t;
}

/** Walks the pages one by one; only what is returned is kept. `geometry` gives each page's size and margins. */
export function inspectPages(pages: readonly Page[], geometry: (p: Page) => PageGeometry, opts: { elements?: boolean } = {}): Inspection {
  const out: Inspection = { problems: [], where: new Map(), elements: [], sizes: new Map() };
  for (const page of pages) inspectPage(page, geometry(page), out, !!opts.elements);
  return out;
}

function inspectPage(page: Page, g: PageGeometry, out: Inspection, keep: boolean): void {
  const placed = new Map<ElementTag, Placed>();
  const atoms: Atom[] = [];
  const stack: { box: HBox | VBox; el: Placed }[] = [];
  let current: Placed | undefined;
  // Runs of one size follow each other, so their glyphs are counted together.
  let size = 0;
  let glyphs = 0;
  const counted = () => {
    const at = Math.round(size * 10) / 10;
    if (glyphs) out.sizes.set(at, (out.sizes.get(at) ?? 0) + glyphs);
    glyphs = 0;
  };
  const atom = (x0: number, y0: number, x1: number, y1: number, picture: boolean) => {
    grow(current, x0, y0, x1, y1);
    if (current && atoms.length < MAX_ATOMS && x1 > x0 && y1 > y0) atoms.push({ x0, y0, x1, y1, el: current, picture });
  };
  new Walker({
    enter: (box, x, top) => {
      const tag = tagOf(box);
      if (!tag) return;
      let el = placed.get(tag);
      const frame: Placed["frame"] = [x, top, x + box.width, top + box.height + box.depth];
      if (!el) {
        el = { tag, parent: current, x, frame, x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity, over: 0, size: 0, text: "" };
        placed.set(tag, el);
      } else {
        el.frame = [Math.min(el.frame[0], frame[0]), Math.min(el.frame[1], frame[1]), Math.max(el.frame[2], frame[2]), Math.max(el.frame[3], frame[3])];
      }
      el.over = Math.max(el.over, overfullOf(box));
      stack.push({ box, el });
      current = el;
    },
    leave: (box) => {
      if (stack[stack.length - 1]?.box !== box) return;
      stack.pop();
      current = stack[stack.length - 1]?.el;
    },
    glyphs: (run, x, baseline, space) => {
      if (!run.width || !hasInk(run.text)) return;
      atom(x, baseline - run.height, x + run.width, baseline + run.depth, false);
      if (run.size !== size) {
        counted();
        size = run.size;
      }
      glyphs += run.gids.length;
      if (current) {
        current.size = Math.max(current.size, run.size);
        if (current.text.length < 48) current.text += (space ? " " : "") + run.text.join("");
      }
    },
    // Rules are frames, backgrounds and table lines: they are meant to lie under things.
    rule: (x, top, width, height) => grow(current, x, top, x + width, top + height),
    image: (n, x, baseline) => atom(x, baseline - n.height, x + n.width, baseline, true),
    drawing: (n, x, baseline) => atom(x, baseline - n.height, x + n.width, baseline + n.depth, true),
  }).vbox(page.box, 0, 0);
  counted();

  const { left, right, top } = g.margins;
  const textWidth = g.pageWidth - left - right;
  const bounds = (x0: number, y0: number, x1: number, y1: number): Bounds => [round(x0 + left), round(y0 + top), round(x1 - x0), round(y1 - y0)];
  const problem = (p: Omit<LayoutProblem, "page">) => out.problems.push({ ...p, page: page.number });

  for (const el of placed.values()) {
    if (el.x1 === -Infinity) continue;
    const { tag } = el;
    const box = bounds(el.x0, el.y0, el.x1, el.y1);
    const here: PlacedElement = { kind: tag.kind, page: page.number, box, ...(tag.pos ? { line: tag.pos.line } : {}), ...(tag.id ? { id: tag.id } : {}), ...(el.size ? { size: round(el.size) } : {}) };
    if (!out.where.has(tag)) out.where.set(tag, here);
    if (keep) out.elements.push(here);

    const name = NAMES[tag.kind];
    const past = Math.max(0, el.x1 - textWidth);
    const before = Math.max(0, -el.x0);
    const off = Math.max(0, el.x1 + left - g.pageWidth, -(el.x0 + left));
    const offPage = off > 0.5 ? `, ${off.toFixed(1)}pt of it past the edge of the page` : "";
    const cut: Record<string, number> = off > 0.5 ? { cutOff: round(off) } : {};
    const container = holder(el);
    if (container) {
      // Inside a cell or callout, that is the limit.
      const limit = container.x + container.tag.inner!.right;
      const over = Math.max(el.x1 - limit, container.x + container.tag.inner!.left - el.x0);
      if (over > CONTAINER_FUZZ && !(container !== el && holderOver(container) >= over - 0.01 && container.tag.kind === "cell")) {
        const text = snippet(el.text);
        const what = container.tag.kind === "cell" ? "its table cell" : "its callout";
        problem({
          code: LINES.has(tag.kind) || tag.kind === "cell" ? "LAY001" : "LAY006",
          message: `${tag.kind === "cell" ? "The content of a table cell" : name} on page ${page.number} sticks out of ${what} by ${over.toFixed(1)}pt${text ? ` ("${text}")` : ""}${offPage}`,
          hint: container.tag.kind === "cell" ? "Give the column more width, or shorten what is in the cell" : "Make it narrower, or move it out of the callout",
          pos: tag.pos ?? container.tag.pos,
          element: tag.kind,
          box,
          measured: { over: round(over), side: el.x1 - limit >= over - 0.01 ? "right" : "left", container: container.tag.kind, ...cut },
        });
      }
      continue;
    }
    if (tag.kind === "header" || tag.kind === "footer") {
      const over = Math.max(past, before);
      if (over > 1) {
        problem({
          code: "LAY001",
          message: `${name} on page ${page.number} is ${over.toFixed(1)}pt wider than the text area${offPage}`,
          hint: `Shorten the ${tag.kind} text`,
          element: tag.kind,
          box,
          measured: { over: round(over), side: past >= before ? "right" : "left", ...cut },
        });
      }
    } else if (LINES.has(tag.kind)) {
      // The line breaker's own measure: a character hung in the margin on purpose is not overflow.
      if (el.over > 1) {
        const text = snippet(el.text);
        problem({
          code: "LAY001",
          message: `${name} sticks out of the text area by ${el.over.toFixed(1)}pt on page ${page.number}${offPage}`,
          hint: "A long word, URL, code run or formula cannot be broken here; rephrase or shorten it",
          pos: tag.pos,
          element: tag.kind,
          box,
          measured: { over: round(el.over), side: "right", ...(text ? { text, ...cut } : {}) },
        });
      }
    } else if (Math.max(past, before) > WIDTH_FUZZ) {
      const over = past + (before > WIDTH_FUZZ ? before : 0);
      problem({
        code: "LAY006",
        message: `${name} on page ${page.number} is ${over.toFixed(1)}pt wider than the text column${offPage}`,
        hint: tag.kind === "table" ? "Use fewer or narrower columns, or split the table" : tag.kind === "display" ? "Break the formula over lines (aligned, split) or make the matrix smaller" : "Give it a width (width=100%)",
        pos: tag.pos,
        element: tag.kind,
        box,
        measured: { over: round(over), side: past >= before ? "right" : "left", ...cut },
      });
    }
  }
  overlaps(atoms, bounds, problem, page.number);
}

/** The cell or callout whose width limits an element: the cell itself, or the nearest callout around it. */
function holder(el: Placed): Placed | undefined {
  if (el.tag.kind === "cell") return el;
  for (let e = el.parent; e; e = e.parent) if (e.tag.inner) return e;
  return undefined;
}

function holderOver(c: Placed): number {
  return Math.max(c.x1 - (c.x + c.tag.inner!.right), c.x + c.tag.inner!.left - c.x0);
}

/** The elements whose extents cross another's that is not around or inside them: the only ones whose ink can. */
function crossing(els: Placed[]): Set<Placed> {
  els.sort((a, b) => a.y0 - b.y0);
  const out = new Set<Placed>();
  let live: Placed[] = [];
  for (const b of els) {
    live = live.filter((a) => a.y1 - b.y0 >= OVERLAP_MIN);
    for (const a of live) {
      if (Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) < OVERLAP_MIN || Math.min(a.y1, b.y1) - b.y0 < OVERLAP_MIN || inside(a, b) || inside(b, a)) continue;
      out.add(a).add(b);
    }
    live.push(b);
  }
  return out;
}

/** Pairs of elements whose ink lies on top of each other, one report a pair. */
function overlaps(all: Atom[], bounds: (x0: number, y0: number, x1: number, y1: number) => Bounds, problem: (p: Omit<LayoutProblem, "page">) => void, page: number): void {
  // sx: comparing every word with every other took a tenth of a render. On most pages no two elements even touch.
  const near = crossing([...new Set(all.map((a) => a.el))]);
  if (!near.size) return;
  const atoms = all.filter((a) => near.has(a.el)).sort((a, b) => a.y0 - b.y0);
  const worst = new Map<string, { a: Atom; b: Atom; x0: number; y0: number; x1: number; y1: number }>();
  const ids = new Map<Placed, number>();
  const id = (p: Placed) => {
    let n = ids.get(p);
    if (n === undefined) ids.set(p, (n = ids.size));
    return n;
  };
  let live: Atom[] = [];
  for (const b of atoms) {
    live = live.filter((a) => a.y1 - b.y0 >= OVERLAP_MIN);
    for (const a of live) {
      if (a.el === b.el) continue;
      const w = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
      const h = Math.min(a.y1, b.y1) - b.y0;
      if (w < OVERLAP_MIN || h < OVERLAP_MIN || inside(a.el, b.el) || inside(b.el, a.el)) continue;
      const [p, q] = [id(a.el), id(b.el)];
      const key = p < q ? `${p}/${q}` : `${q}/${p}`;
      const at = { x0: Math.max(a.x0, b.x0), y0: b.y0, x1: Math.min(a.x1, b.x1), y1: b.y0 + h };
      const had = worst.get(key);
      // The whole crossing, not only the word where it is widest.
      if (had) worst.set(key, { a: had.a, b: had.b, x0: Math.min(had.x0, at.x0), y0: Math.min(had.y0, at.y0), x1: Math.max(had.x1, at.x1), y1: Math.max(had.y1, at.y1) });
      else worst.set(key, { a, b, ...at });
    }
    live.push(b);
  }
  for (const { a, b, x0, y0, x1, y1 } of worst.values()) {
    const [w, h] = [x1 - x0, y1 - y0];
    const [first, second] = [a.el, b.el];
    const label = (p: Placed) => {
      const t = snippet(p.text);
      return `${NAMES[p.tag.kind].toLowerCase()}${t ? ` ("${t}")` : ""}`;
    };
    const m = `${label(first)} and ${label(second)} overlap on page ${page} by ${w.toFixed(1)} x ${h.toFixed(1)}pt`;
    problem({
      code: "LAY008",
      message: m[0]!.toUpperCase() + m.slice(1),
      hint: "Move one of them, or make it smaller; one covers part of the other",
      pos: second.tag.pos ?? first.tag.pos,
      element: second.tag.kind,
      box: bounds(x0, y0, x1, y1),
      measured: { width: round(w), height: round(h), with: first.tag.kind },
    });
  }
}

function round(v: number): number {
  return Math.round(v * 10) / 10;
}
