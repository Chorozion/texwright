/**
 * From runs to a tree of inlines. Word gives every run its whole look; the
 * tree nests (bold with italic in it). A paragraph is first a flat list of
 * pieces, each with its marks, and `inlinesOf` makes the nesting: at each
 * place the mark that lasts longest goes outside.
 *
 * Runs that look the same are joined, however Word split them, and blanks at
 * the edge of bold or italic text move out of it.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import type { Attr, Block, Inline } from "../../ast.js";

/**
 * One property of a run: "bold", "italic", "underline", "strike", "smallCaps", "superscript",
 * "subscript", "code", "mark", "color:#ff0000", "size:small", "size:28pt", "lang:de".
 */
export type Mark = string;

export type Piece =
  | { k: "text"; text: string; marks: Mark[]; role?: string }
  | { k: "break"; marks: Mark[] }
  | { k: "tab"; marks: Mark[] }
  /** A formula, a picture, a footnote, a reference. */
  | { k: "node"; node: Inline; marks: Mark[] }
  /** A link: `node` gets the inlines of `pieces`. */
  | { k: "group"; node: Extract<Inline, { t: "Link" | "Span" }>; pieces: Piece[] }
  /** A number counted by Word (a SEQ field) and the name of what it counts. */
  | { k: "count"; id: string; number: string; within: boolean; marks: Mark[]; role?: string }
  | { k: "check"; on: boolean }
  | { k: "bookmark"; name: string; id: string; start: boolean }
  /** A formula on lines of its own. */
  | { k: "display"; tex: string; env?: string; number?: string }
  | { k: "page" }
  /** Blocks that were anchored in the paragraph; they go after it. */
  | { k: "blocks"; blocks: Block[] };

interface Atom {
  marks: Mark[];
  text?: string;
  node?: Inline;
}

/** Marks that blanks don't show. */
const INVISIBLE = new Set(["bold", "italic", "strike", "superscript", "subscript", "smallCaps"]);
/** Which mark goes outside when two last equally long. */
const ORDER = ["lang", "size", "color", "mark", "strike", "underline", "bold", "italic", "smallCaps", "superscript", "subscript", "code"];
const rank = (m: Mark): number => ORDER.indexOf(m.split(":")[0]!);

const same = (a: Mark[], b: Mark[]): boolean => a.length === b.length && a.every((m) => b.includes(m));

function wrap(mark: Mark, content: Inline[]): Inline {
  const [name, value = ""] = mark.split(/:(.*)/s) as [string, string?];
  const span = (attr: Attr): Inline => ({ t: "Span", attr, content });
  switch (name) {
    case "bold":
      return { t: "Strong", content };
    case "italic":
      return { t: "Emph", content };
    case "underline":
      return { t: "Underline", content };
    case "strike":
      return { t: "Strike", content };
    case "smallCaps":
      return { t: "SmallCaps", content };
    case "superscript":
      return { t: "Superscript", content };
    case "subscript":
      return { t: "Subscript", content };
    case "color":
      return span({ classes: ["color"], attrs: { color: value } });
    case "size":
      return span({ classes: [`size-${value}`] });
    case "mark":
      return span({ classes: ["mark"] });
    default:
      return span({ attrs: { lang: value } });
  }
}

/** The marks everything in a list of pieces has. */
function shared(pieces: Piece[]): Mark[] {
  let out: Mark[] | undefined;
  for (const p of pieces) {
    if (!("marks" in p) && p.k !== "group") continue;
    if (p.k === "text" && !p.text.trim()) continue;
    const marks = p.k === "group" ? shared(p.pieces) : p.marks;
    out = out ? out.filter((m) => marks.includes(m)) : marks;
  }
  return (out ?? []).filter((m) => m !== "code");
}

const without = (pieces: Piece[], marks: Mark[]): Piece[] =>
  marks.length ? pieces.map((p) => (p.k === "group" ? { ...p, pieces: without(p.pieces, marks) } : "marks" in p ? { ...p, marks: p.marks.filter((m) => !marks.includes(m)) } : p)) : pieces;

export interface InlineOptions {
  /** What a tab stands for; the n-th tab of the paragraph, from 0. */
  tab?(n: number): Inline | undefined;
  /** Exactly as written: blanks are not joined. */
  exact?: boolean;
}

export function inlinesOf(pieces: Piece[], o: InlineOptions = {}): Inline[] {
  const atoms: Atom[] = [];
  let tabs = 0;
  const add = (a: Atom) => {
    const last = atoms[atoms.length - 1];
    if (a.text !== undefined && last?.text !== undefined && same(last.marks, a.marks)) last.text += a.text;
    else if (a.node?.t === "Math" && last?.node?.t === "Math" && same(last.marks, a.marks)) last.node = { t: "Math", tex: `${last.node.tex} ${a.node.tex}` };
    else atoms.push(a);
  };
  for (const p of pieces) {
    switch (p.k) {
      case "text":
        if (p.text) add({ text: p.text, marks: p.marks });
        break;
      case "count":
        add({ text: p.number, marks: p.marks });
        break;
      case "check":
        add({ text: p.on ? "\u2611" : "\u2610", marks: [] });
        break;
      case "break":
        add({ node: { t: "LineBreak" }, marks: p.marks });
        break;
      case "tab": {
        const node = o.tab?.(tabs++);
        add(node ? { node, marks: p.marks } : { text: " ", marks: p.marks });
        break;
      }
      case "node":
        add({ node: p.node, marks: p.marks });
        break;
      case "group": {
        const marks = shared(p.pieces);
        p.node.content = inlinesOf(without(p.pieces, marks), o);
        if (p.node.content.length || p.node.t === "Span") add({ node: p.node, marks });
        break;
      }
      case "display":
        add({ node: { t: "Math", tex: p.tex }, marks: [] });
        break;
      default:
        break;
    }
  }
  return trim(nest(edges(atoms, !!o.exact), 0));
}

/** Blanks at the edges of marked text move out of it: "**bold **x" is not how anyone writes it. */
function edges(atoms: Atom[], exact: boolean): Atom[] {
  const out: Atom[] = [];
  for (const a of atoms) {
    if (a.text === undefined || a.marks.includes("code")) {
      out.push(a);
      continue;
    }
    // People line things up with blanks; a run of them is one.
    const text = exact ? a.text : a.text.replace(/ {2,}/g, " ");
    const [from, to] = inside(text);
    if (from === to || !a.marks.some((x) => INVISIBLE.has(x))) out.push({ ...a, text });
    else for (const t of [text.slice(0, from), text.slice(from, to), text.slice(to)]) if (t) out.push({ marks: a.marks, text: t });
  }
  // A blank keeps a mark only between two that have it.
  const blank = (a: Atom | undefined) => a?.text !== undefined && /^ *$/.test(a.text);
  let before: Mark[] = [];
  const after: Mark[][] = [];
  let next: Mark[] = [];
  for (let k = out.length - 1; k >= 0; k--) {
    after[k] = next;
    if (!blank(out[k])) next = out[k]!.marks;
  }
  const done: Atom[] = [];
  out.forEach((a, k) => {
    let x = a;
    if (blank(a)) x = { text: a.text, marks: a.marks.filter((m) => !INVISIBLE.has(m) || (before.includes(m) && after[k]!.includes(m))) };
    else before = a.marks;
    const last = done[done.length - 1];
    if (x.text !== undefined && last?.text !== undefined && same(last.marks, x.marks)) {
      last.text += x.text;
      if (!exact && !x.marks.includes("code")) last.text = last.text.replace(/ {2,}/g, " ");
    } else done.push({ ...x });
  });
  return done;
}

function nest(atoms: Atom[], depth: number): Inline[] {
  const out: Inline[] = [];
  for (let i = 0; i < atoms.length; ) {
    const a = atoms[i]!;
    const marks = a.marks.filter((m) => m !== "code");
    if (!marks.length || depth > 16) {
      if (a.node) out.push(a.node);
      else out.push(a.marks.includes("code") ? { t: "Code", text: a.text! } : { t: "Text", text: a.text! });
      i++;
      continue;
    }
    let best = marks[0]!;
    let end = 0;
    for (const m of marks) {
      let j = i;
      while (j < atoms.length && atoms[j]!.marks.includes(m)) j++;
      if (j > end || (j === end && rank(m) < rank(best))) {
        best = m;
        end = j;
      }
    }
    out.push(wrap(best, nest(atoms.slice(i, end).map((x) => ({ ...x, marks: x.marks.filter((m) => m !== best) })), depth + 1)));
    i = end;
  }
  return out;
}

/** Where a text starts and ends without its blanks. (By hand: a pattern would try every blank of a long run.) */
function inside(s: string): [number, number] {
  let from = 0;
  let to = s.length;
  while (to > 0 && (s[to - 1] === " " || s[to - 1] === "\n")) to--;
  while (from < to && (s[from] === " " || s[from] === "\n")) from++;
  return [from, to];
}

/** Without blanks and line breaks at the ends. */
export function trim(list: Inline[]): Inline[] {
  let from = 0;
  let to = list.length;
  const blank = (i: Inline) => i.t === "LineBreak" || (i.t === "Text" && inside(i.text)[0] === inside(i.text)[1]);
  while (from < to && blank(list[from]!)) from++;
  while (to > from && blank(list[to - 1]!)) to--;
  const out = list.slice(from, to);
  const first = out[0];
  if (first?.t === "Text") out[0] = { ...first, text: first.text.slice(inside(first.text)[0]) };
  const last = out[out.length - 1];
  if (last?.t === "Text") out[out.length - 1] = { ...last, text: last.text.slice(0, inside(last.text)[1]) };
  return out;
}

/** The characters of a paragraph as they stand, for code and for recognizing what a paragraph says. */
export function rawText(pieces: Piece[]): string {
  let s = "";
  for (const p of pieces) {
    if (p.k === "text") s += p.text;
    else if (p.k === "count") s += p.number;
    else if (p.k === "tab") s += "\t";
    else if (p.k === "break") s += "\n";
    else if (p.k === "group") s += rawText(p.pieces);
    else if (p.k === "check") s += p.on ? "\u2611" : "\u2610";
    else if (p.k === "node" && p.node.t === "Code") s += p.node.text;
  }
  return s;
}
