/**
 * Cards: `::: stats`, `::: cards` and `::: steps` around a list, or around headings with text under
 * them. This file takes the container apart into cards, a short headline and what is under it, and
 * says how many go in a row. Slides, HTML, PDF and Word each draw them in their own way; a program
 * that knows nothing of them still sees an ordinary list.
 *
 * It draws nothing and changes nothing in the document it reads.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import { type Block, type Inline, plainText } from "../ast.js";

type DivBlock = Extract<Block, { t: "Div" }>;

export type CardLook = "stats" | "cards" | "steps";

export interface Card {
  head: Inline[];
  blocks: Block[];
}

export interface Cards {
  look: CardLook;
  cards: Card[];
  /** The first step's number. */
  start: number;
}

/** More than this and it reads better as the list it was written as. */
const MOST = 12;
const LOOKS: Readonly<Record<string, CardLook>> = { stats: "stats", metrics: "stats", kpis: "stats", cards: "cards", steps: "steps", timeline: "steps" };

/** The cards of a container, or undefined when it is not one or holds something else. */
export function cardsOf(b: Block): Cards | undefined {
  if (b.t !== "Div") return undefined;
  const name = b.attr.classes?.find((c) => Object.hasOwn(LOOKS, c));
  if (!name) return undefined;
  const look = LOOKS[name]!;
  const only = b.blocks.length === 1 ? b.blocks[0]! : undefined;
  const parts = only?.t === "List" && !only.task?.some((t) => t !== null) ? only.items.map((blocks) => cardOf(blocks, look)) : headed(b.blocks);
  if (!parts || !parts.length || parts.length > MOST) return undefined;
  return { look, cards: parts, start: only?.t === "List" ? (only.start ?? 1) : 1 };
}

/** Headings with text under them, a card each; undefined when anything stands before the first heading. */
function headed(blocks: readonly Block[]): Card[] | undefined {
  if (blocks[0]?.t !== "Heading") return undefined;
  const out: Card[] = [];
  for (const b of blocks) {
    if (b.t === "Heading") out.push({ head: b.content, blocks: [] });
    else out[out.length - 1]!.blocks.push(b);
  }
  return out;
}

const blank = (i: Inline | undefined): boolean => !!i && (i.t === "SoftBreak" || i.t === "LineBreak" || (i.t === "Text" && !i.text.trim()));

/** Without what joined it to the headline: a colon, a dash, a line break. */
function rest(content: readonly Inline[]): Inline[] {
  let list = [...content];
  while (blank(list[0])) list = list.slice(1);
  const first = list[0];
  if (first?.t === "Text") {
    const text = first.text.replace(/^\s*(?:[:.;,]|\u2014|\u2013|-(?=\s))?\s*/, "");
    list = text ? [{ ...first, text }, ...list.slice(1)] : list.slice(1);
  }
  while (blank(list[0])) list = list.slice(1);
  while (blank(list[list.length - 1])) list.pop();
  return list;
}

/** Without the colon or full stop it ends in; the stop of "a.m." is part of the word. */
function headline(content: readonly Inline[]): Inline[] {
  const last = content[content.length - 1];
  return last?.t === "Text" ? [...content.slice(0, -1), { ...last, text: last.text.replace(/\s*:\s*$/, "").replace(/([\p{L}\d]{3,})\.\s*$/u, "$1") }] : [...content];
}

/** One list item: the bold words it starts with are its headline. A figure is found wherever it is bold, or as the first word. */
function cardOf(blocks: Block[], look: CardLook): Card {
  const first = blocks[0];
  if (first?.t === "Heading") return { head: first.content, blocks: blocks.slice(1) };
  if (first?.t !== "Para" && first?.t !== "Plain") return { head: [], blocks };
  const { content } = first;
  const under = (left: Inline[]): Block[] => [...(left.length ? [{ ...first, content: left }] : []), ...blocks.slice(1)];
  const start = content.findIndex((i) => !blank(i));
  let at = content[start]?.t === "Strong" ? start : -1;
  if (at < 0 && look === "stats") at = content.findIndex((i) => i.t === "Strong" && /\d/.test(plainText(i.content)));
  const bold = content[at];
  if (bold?.t === "Strong") {
    const before = content.slice(0, at);
    const label = before.length ? headline(rest(before)) : [];
    const after = rest(content.slice(at + 1));
    return { head: headline(bold.content), blocks: under([...label, ...(label.length && after.length ? [{ t: "Text", text: " " } as Inline] : []), ...after]) };
  }
  const lead = content[start];
  if (look === "stats" && lead?.t === "Text") {
    const m = /^\s*(\S*\d\S*)\s+/.exec(lead.text);
    if (m) return { head: [{ t: "Text", text: m[1]!.replace(/:$/, "") }], blocks: under(rest([{ ...lead, text: lead.text.slice(m[0].length) }, ...content.slice(start + 1)])) };
  }
  // Nothing under it: the whole of a short item is its headline.
  if (blocks.length > 1 && plainText(content).length <= 60) return { head: headline(content), blocks: blocks.slice(1) };
  return { head: [], blocks };
}

/** How many cards stand in a row, for a number of them that a page or a slide is wide enough for. */
export function perRow(n: number, look: CardLook, room = 6): number {
  const best = n <= 4 ? n : n === 5 ? (look === "cards" ? 3 : 5) : n === 6 || n === 9 ? 3 : 4;
  return Math.max(1, Math.min(best, room));
}

/** The list a container of cards was written as, from the rows of columns `cardColumns` made of it. Rows that were changed since stay as they are. */
export function cardList(look: string, rows: readonly Block[]): Block[] {
  const kind = Object.hasOwn(LOOKS, look) ? LOOKS[look] : undefined;
  const cells = rows.flatMap((r) => (r.t === "Div" && r.attr.classes?.includes("columns") ? r.blocks : [undefined]));
  const columns = cells.filter((c) => !c || c.t !== "Div" || c.blocks.some((b) => b.t !== "Para" || b.content.length));
  if (!kind || !columns.length) return [...rows];
  const items: Block[][] = [];
  let start = 1;
  for (const c of columns) {
    if (c?.t !== "Div" || !c.attr.classes?.includes("column")) return [...rows];
    const [first, next, ...more] = c.blocks;
    const head = first?.t === "Para" ? headBack(first.content, kind) : undefined;
    if (!head) {
      // A card without a headline is its text alone; a step always has its number.
      if (kind === "steps" || !c.blocks.length) return [...rows];
      items.push(c.blocks);
      continue;
    }
    if (!items.length) start = head.number ?? 1;
    const joined = next?.t === "Para" || next?.t === "Plain" ? next : undefined;
    const lead: Block = { t: more.length || (next && !joined) ? "Para" : "Plain", content: [...(head.content.length ? [{ t: "Strong", content: head.content } as Inline] : []), ...(joined ? [...(head.content.length ? [{ t: "Text", text: " " } as Inline] : []), ...joined.content] : [])] };
    items.push([lead, ...(next && !joined ? [next] : []), ...more]);
  }
  return [{ t: "List", ordered: kind === "steps", start, style: "decimal", delim: ".", tight: items.every((i) => i.length === 1), items }];
}

/** A headline without what `cardColumns` put around it; undefined when there is none. */
function headBack(content: readonly Inline[], look: CardLook): { content: Inline[]; number?: number } | undefined {
  // Word may give one run back as several, bold inside a colour or the other way round.
  const bare = (list: readonly Inline[]): Inline[] => list.flatMap((i): Inline[] => ((i.t === "Span" && !i.attr.id) || i.t === "Strong" ? bare(i.content) : [i]));
  const bold = (i: Inline): boolean => i.t === "Strong" || (i.t === "Span" && i.content.every(bold)) || blank(i);
  if (!content.length || !content.every(bold)) return undefined;
  const list = bare(content).reduce<Inline[]>((out, i) => {
    const last = out[out.length - 1];
    if (i.t === "Text" && last?.t === "Text") out[out.length - 1] = { ...last, text: last.text + i.text };
    else out.push(i);
    return out;
  }, []);
  if (look !== "steps") return { content: list };
  const first = list[0];
  const m = first?.t === "Text" ? /^(\d+)\.\s*/.exec(first.text) : undefined;
  if (first?.t !== "Text" || !m) return undefined;
  const left = first.text.slice(m[0].length);
  return { content: [...(left ? [{ ...first, text: left }] : []), ...list.slice(1)], number: Number(m[1]) };
}

/** The cards as rows of columns, for a page: the headline over its text. `color` is for the figures and step numbers. */
export function cardColumns(b: DivBlock, color?: string): Block[] | undefined {
  const c = cardsOf(b);
  if (!c || c.cards.length < 2) return undefined;
  const n = perRow(c.cards.length, c.look, c.look === "cards" ? 3 : 4);
  const tint = (content: Inline[], cls?: string): Inline => ({ t: "Span", attr: { classes: [...(cls ? [cls] : []), ...(color ? ["color"] : [])], ...(color ? { attrs: { color } } : {}) }, content: [{ t: "Strong", content }] });
  const columns = c.cards.map((card, k): Block => {
    const head: Inline[] = c.look === "stats" ? [tint(card.head, "size-1.8em")] : c.look === "steps" ? [tint([{ t: "Text", text: `${c.start + k}.\u00a0` }]), { t: "Strong", content: card.head }] : [{ t: "Strong", content: card.head }];
    return { t: "Div", attr: { classes: ["column"] }, blocks: [...(card.head.length || c.look === "steps" ? [{ t: "Para", content: head } as Block] : []), ...card.blocks] };
  });
  const out: Block[] = [];
  for (let k = 0; k < columns.length; k += n) {
    const row = columns.slice(k, k + n);
    // A short last row keeps the width of the ones above it.
    while (row.length < n) row.push({ t: "Div", attr: { classes: ["column"] }, blocks: [] });
    out.push({ t: "Div", attr: { classes: ["columns"] }, blocks: row });
  }
  return out;
}
