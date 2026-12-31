/**
 * Word tables: rows and cells with their spans, which rows are the header,
 * alignment by column. Also the tables that are none: texwright's callouts and
 * side-by-side layouts, a formula with its number, a single cell used as a box.
 *
 * A cell of the tree holds a line of text, so paragraphs in a cell become
 * lines and what else stands in one becomes text (counted as lost).
 *
 * sx! Spans are the file's word: they are cut to what a table can have before
 * anything is sized by them.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import { type Align, type Attr, type Block, type Inline, type TableCell, listLabel } from "../../ast.js";
import { attr, kid, kids, local } from "../../ooxml/package.js";
import { labelOfBookmark } from "../../ooxml/docx/styles.js";
import type { XmlElement } from "../../svg/xml.js";
import { rawText } from "./pieces.js";
import type { BoxItem, DocxReader, Item, ParaItem } from "./reader.js";
import { onOff, twips } from "./styles.js";

const MAX_CELLS = 200_000;
const MAX_SPAN = 1000;
/** Columns a table can have in Word; a cell that says it covers more is a slip or a trap. */
const WORD_COLUMNS = 63;

/** Children of a kind, through content controls and insertions; deleted ones are left out. */
function through(e: XmlElement, name: string, r: DocxReader, depth = 0): XmlElement[] {
  const out: XmlElement[] = [];
  for (const k of kids(e)) {
    const n = local(k);
    if (n === name) out.push(k);
    else if (depth < 32 && /^(sdt|sdtContent|ins|moveTo|customXml|smartTag)$/.test(n)) for (const x of through(k, name, r, depth + 1)) out.push(x);
  }
  return out;
}

interface Cell {
  items: Item[];
  col: number;
  span: number;
  rows: number;
  align: Align;
  xml: XmlElement;
}

export function readTable(e: XmlElement, r: DocxReader): Item[] {
  const pr = kid(e, "tblPr");
  const style = r.styles.table(attr(kid(pr, "tblStyle"), "val"));
  const left = twips(attr(kid(pr, "tblInd"), "w")) ?? 0;
  const inCell = r.inCell;

  const callout = r.own ? /^callout \((.+)\)$/.exec(style.name) : null;
  const layout = r.own && style.name === "layout grid";
  r.inCell = !callout && !layout;
  const rows: { cells: Cell[]; xml: XmlElement; pr: XmlElement | undefined }[] = [];
  let count = 0;
  let ncol = 1;
  let cut = false;
  /** The cell each column is still covered by. */
  const over = new Map<number, Cell>();
  for (const tr of through(e, "tr", r)) {
    const trPr = kid(tr, "trPr");
    if (kid(trPr, "del")) {
      r.losses.add("tracked");
      continue;
    }
    if (kid(trPr, "ins")) r.losses.add("tracked");
    const span = (v: string | undefined, least: number) => {
      const n = Math.floor(Number(v));
      return n >= least ? Math.min(n, WORD_COLUMNS) : least;
    };
    const cells: Cell[] = [];
    let col = span(attr(kid(trPr, "gridBefore"), "val"), 0);
    if (col) cells.push({ items: [], col: 0, span: col, rows: 1, align: null, xml: tr });
    for (const tc of through(tr, "tc", r)) {
      if (++count > MAX_CELLS) {
        cut = true;
        break;
      }
      const tcPr = kid(tc, "tcPr");
      const wide = span(attr(kid(tcPr, "gridSpan"), "val"), 1);
      const merge = kid(tcPr, "vMerge");
      const across = kid(tcPr, "hMerge");
      const before = cells[cells.length - 1];
      if (across && attr(across, "val") !== "restart" && before) {
        before.span = Math.min(MAX_SPAN, before.span + wide);
        col += wide;
        continue;
      }
      const above = over.get(col);
      if (merge && attr(merge, "val") !== "restart" && above) {
        above.rows++;
        const more = r.inside(() => r.items(kids(tc)));
        if (more.some((x) => x.t !== "para" || rawText(x.pieces).trim())) above.items.push(...more);
        col += above.span;
        continue;
      }
      const items = r.inside(() => r.items(kids(tc)));
      if (col >= MAX_SPAN && before) {
        before.items.push(...items);
        r.losses.add("cell");
        continue;
      }
      const first = items.find((x): x is ParaItem => x.t === "para");
      const jc = first?.p.align;
      const cell: Cell = { items, col, span: wide, rows: 1, align: jc === "center" || jc === "right" ? jc : null, xml: tc };
      cells.push(cell);
      if (merge) over.set(col, cell);
      else over.delete(col);
      col += wide;
    }
    ncol = Math.max(ncol, Math.min(col, MAX_SPAN));
    rows.push({ cells, xml: tr, pr: trPr });
    if (cut) break;
  }
  r.inCell = inCell;
  if (cut) r.losses.add("cells");
  if (!rows.length) return [];
  const all = rows.flatMap((x) => x.cells);

  if (callout) {
    const only = all[0];
    const tcPr = only && kid(only.xml, "tcPr");
    const hex = (v: string | undefined) => (v && /^[0-9a-f]{6}$/i.test(v) ? `#${v.toLowerCase()}` : undefined);
    const background = hex(attr(kid(tcPr, "shd"), "fill"));
    const frame = hex(attr(kid(tcPr, "tcBorders", "left"), "color"));
    return [{ t: "box", tag: `callout:${callout[1]}`, items: only?.items ?? [], left, attrs: { ...(background ? { background } : {}), ...(frame ? { frame } : {}) } }];
  }
  const formula = equation(rows.map((x) => x.cells), layout);
  if (formula) return [{ t: "block", block: formula.block, left, ...(formula.names.length ? { bookmarks: formula.names } : {}) }];
  if (layout) {
    // Cells of different widths say so, for columns that were asked for with one.
    const wide = all.map((c) => twips(attr(kid(c.xml, "tcPr", "tcW"), "w")) ?? 0);
    const sum = wide.reduce((a, w) => a + w, 0);
    const even = !sum || Math.max(...wide) - Math.min(...wide) <= sum * 0.02;
    return [{ t: "box", tag: "row", items: all.map((c, k): BoxItem => ({ t: "box", tag: "cell", items: c.items, ...(even ? {} : { attrs: { width: `${Math.round((100 * wide[k]!) / sum)}%` } }) })), left }];
  }
  if (all.length === 1 && !inCell) {
    r.losses.add("box");
    return [{ t: "box", tag: "callout:box", items: all[0]!.items, left, attrs: { plain: "1" } }];
  }

  // ---- which rows are the header
  const tblLook = kid(pr, "tblLook");
  const bits = parseInt(attr(tblLook, "val") ?? "0", 16) || 0;
  const flag = (name: string, bit: number) => onOffAttr(attr(tblLook, name)) ?? !!(bits & bit);
  const marked = (k: number) => onOff(kid(rows[k]!.pr, "tblHeader")) === true;
  let head = 0;
  while (head < rows.length && marked(head)) head++;
  if (!head && !r.own && rows.length > 1) {
    const cells = rows[0]!.cells;
    const words = cells.map((c) => c.items.map((x) => (x.t === "para" ? rawText(x.pieces) : "")).join(" ").trim());
    const named = words.filter(Boolean).length >= Math.max(1, words.length - 1) && !words.some((w) => /^[-+$€£]?[\d.,\s]+%?$/.test(w));
    if (named && flag("firstRow", 0x20)) head = 1;
    else if (named && allBold(cells) && !allBold(rows[1]!.cells)) head = 1;
  }
  // A cell that reaches down from the header takes its rows along.
  for (let k = 0; k < head; k++) for (const c of rows[k]!.cells) head = Math.min(rows.length, Math.max(head, k + c.rows));
  if (head === rows.length && !r.own) head = rows.length > 1 ? 1 : 0;
  let foot = 0;
  if (flag("lastRow", 0x40) && style.lastRow && rows.length > head + 1) {
    foot = r.own ? footRows(rows.map((x) => x.xml), head) : 1;
    const at = rows.length - foot;
    if (rows.slice(0, at).some((x, k) => x.cells.some((c) => k + c.rows > at))) foot = 0;
  }

  // ---- alignment: a column's is what its body cells agree on
  const align: Align[] = [];
  const votes = Array.from({ length: ncol }, () => ({ center: 0, right: 0, none: 0 }));
  rows.forEach((x, k) => {
    for (const c of x.cells) if (c.span === 1 && c.col < ncol && (k >= head || head === rows.length) && (r.own || c.items.length)) votes[c.col]![c.align === "center" || c.align === "right" ? c.align : "none"]++;
  });
  for (const v of votes) align.push(v.right > v.none && v.right >= v.center ? "right" : v.center > v.none ? "center" : null);

  const plainHead = r.own && style.name === "document table plain";
  const strip = head > 0 && !plainHead;
  const cellOf = (c: Cell, k: number): TableCell => {
    let content = cellText(c.items, r);
    if (k < head && strip) content = unbold(content, r.own && k > 0);
    const usual = align[c.col] ?? null;
    return {
      content,
      ...(c.span > 1 ? { colspan: Math.min(c.span, ncol - c.col) } : {}),
      ...(c.rows > 1 ? { rowspan: c.rows } : {}),
      ...(c.align !== usual && c.span === 1 && k >= head ? { align: c.align ?? "left" } : c.span > 1 && c.align && c.align !== usual ? { align: c.align } : {}),
    };
  };
  const made = rows.map((x, k) => x.cells.map((c) => cellOf(c, k)));
  const rules: number[] = [];
  if (r.own)
    for (let k = head; k < rows.length - foot; k++) {
      const borders = rows[k]!.cells.length ? rows[k]!.cells.every((c) => !!kid(c.xml, "tcPr", "tcBorders", "top")) : false;
      if (borders) rules.push(k - head);
    }
  // Our own tables say their share of the line in percent, and stand to a side when asked.
  const pct = r.own && attr(kid(pr, "tblW"), "type") === "pct" ? Math.round(Number(attr(kid(pr, "tblW"), "w")) / 50) : 0;
  const jc = r.own ? attr(kid(pr, "jc"), "val") : undefined;
  const place = jc === "left" || jc === "right" ? jc : undefined;
  const given: Attr = { ...(place ? { classes: [place] } : {}), ...(pct > 0 && pct <= 100 ? { attrs: { width: `${pct}%` } } : {}) };
  const block: Block = {
    t: "Table",
    align,
    ...(place || given.attrs ? { attr: given } : {}),
    ...(given.attrs ? {} : widthsOf(e, pr, ncol, r)),
    head: made.slice(0, head),
    body: made.slice(head, rows.length - foot),
    ...(foot ? { foot: made.slice(rows.length - foot) } : {}),
    ...(plainHead ? { plainHead: true } : {}),
    ...(rules.length ? { rules } : {}),
  };
  return [{ t: "block", block, left }];
}

const onOffAttr = (v: string | undefined): boolean | undefined => (v === undefined ? undefined : /^(1|true|on)$/i.test(v));

/** How many rows at the end are texwright's foot: a rule above the first of several. */
function footRows(rows: XmlElement[], head: number): number {
  for (let k = rows.length - 2; k > head; k--) {
    const cells = kids(rows[k], "tc");
    if (cells.length && cells.every((c) => !!kid(c, "tcPr", "tcBorders", "top"))) return rows.length - k;
  }
  return 1;
}

const allBold = (cells: Cell[]): boolean => {
  let any = false;
  for (const c of cells)
    for (const x of c.items) {
      if (x.t !== "para") return false;
      for (const p of x.pieces) {
        if (p.k !== "text" || !p.text.trim()) continue;
        if (!p.marks.includes("bold") && !x.style.r.bold) return false;
        any = true;
      }
    }
  return any;
};

/** Header cells are bold anyway; so is what texwright colors in further header rows. */
function unbold(content: Inline[], colored: boolean): Inline[] {
  const only = content[0];
  if (!only) return content;
  if (content.length > 1) {
    // Bold in pieces: what stands between them is a formula, which is never bold, or a space.
    if (!content.every((i) => i.t === "Strong" || i.t === "Math" || i.t === "Note" || i.t === "LineBreak" || (i.t === "Text" && !i.text.trim()))) return content;
    const out: Inline[] = [];
    for (const i of content.flatMap((x) => (x.t === "Strong" ? x.content : [x]))) {
      const last = out[out.length - 1];
      if (i.t === "Text" && last?.t === "Text") out[out.length - 1] = { t: "Text", text: last.text + i.text };
      else out.push(i);
    }
    return out;
  }
  if (only.t === "Strong") return unbold(only.content, colored);
  if (colored && only.t === "Span" && only.attr.classes?.[0] === "color") return unbold(only.content, colored);
  return content;
}

/** Column widths as shares of the line, when the table is laid out by them. */
function widthsOf(e: XmlElement, pr: XmlElement | undefined, ncol: number, r: DocxReader): { widths?: number[] } {
  if (attr(kid(pr, "tblLayout"), "type") !== "fixed") return {};
  const grid = kids(kid(e, "tblGrid"), "gridCol")
    .slice(0, ncol)
    .map((c) => twips(attr(c, "w")) ?? 0);
  const total = grid.reduce((a, b) => a + b, 0);
  if (grid.length !== ncol || total <= 0 || grid.some((w) => w <= 0)) return {};
  if (!r.own && Math.max(...grid) - Math.min(...grid) < total * 0.02) return {};
  const line = Math.max(total, r.textWidth * 20);
  return { widths: grid.map((w) => Number((w / line).toFixed(3))) };
}

/** A formula with its number at the side, set as a table of one row (or one row a line). */
function equation(rows: Cell[][], own: boolean): { block: Extract<Block, { t: "MathBlock" }>; names: string[] } | undefined {
  if (rows.length > (own ? 500 : 1)) return undefined;
  const lines: { math: string[]; tag: string; counted: boolean; names: string[] }[] = [];
  let env: string | undefined;
  for (const cells of rows) {
    const line = { math: [] as string[], tag: "", counted: false, names: [] as string[] };
    if (cells.length < 2 || cells.length > (own ? 64 : 4)) return undefined;
    let formulas = 0;
    for (const c of cells) {
      let tex = "";
      for (const x of c.items) {
        if (x.t !== "para") return undefined;
        const math = x.pieces.filter((p) => p.k === "display" || (p.k === "node" && p.node.t === "Math"));
        const words = rawText(x.pieces).trim();
        if (math.length && words) return undefined;
        for (const m of math) {
          if (m.k === "display") env ??= m.env;
          tex += m.k === "display" ? m.tex : m.k === "node" && m.node.t === "Math" ? m.node.tex : "";
        }
        if (words) {
          const m = /^\(([^()]{1,40})\)$/.exec(words);
          if ((!m && !own) || line.tag) return undefined;
          line.tag = m ? m[1]! : words;
          line.counted = x.pieces.some((p) => p.k === "count") || (!own && /^[\d.]+[a-z]?$/.test(line.tag));
          line.names.push(...x.bookmarks);
        }
        if (x.pieces.some((p) => p.k === "node" && p.node.t !== "Math") || x.pieces.some((p) => p.k === "blocks")) return undefined;
      }
      if (tex) formulas++;
      line.math.push(tex);
    }
    if (!formulas || (!own && (formulas !== 1 || !line.tag))) return undefined;
    lines.push(line);
  }
  const single = lines[0]!;
  const names = lines.flatMap((l) => l.names);
  if (lines.length === 1 && single.math.filter(Boolean).length === 1 && single.math.length <= 4) {
    const tex = single.math.find(Boolean)!;
    const tag = single.tag && !single.counted ? ` \\tag{${single.tag}}` : "";
    return { block: { t: "MathBlock", tex: tex + tag, ...(env ? { env } : {}), numbered: single.counted }, names };
  }
  // The first column only pads, the last holds the numbers.
  const label = (list: string[]) => list.filter((n) => !n.startsWith("_")).map(labelOfBookmark).find((n) => n !== undefined && !/[{}\\]/.test(n));
  const cols = Math.max(...lines.map((l) => l.math.length)) - 2;
  const tex = lines
    .map((l) => {
      const cells = Array.from({ length: cols }, (_, k) => l.math[k + 1] ?? "");
      while (cells.length > 1 && !cells[cells.length - 1]) cells.pop();
      // The writer puts the space before a relation there by hand; TeX sets it after every other "&".
      for (let k = 1; k < cells.length; k += 2) cells[k] = cells[k]!.replace(/^\\ /, "");
      return `${cells.join(" & ")}${l.tag && !l.counted ? ` \\tag{${l.tag}}` : l.counted ? (label(l.names) === undefined ? "" : ` \\label{${label(l.names)}}`) : " \\nonumber"}`;
    })
    .join(" \\\\\n");
  return { block: { t: "MathBlock", tex, env: cols > 1 ? "align" : "gather", numbered: lines.some((l) => l.counted) }, names };
}

/** What a cell holds, as one run of text with line breaks. */
export function cellText(items: Item[], r: DocxReader): Inline[] {
  const lines: Inline[][] = [];
  const push = (line: Inline[]) => {
    if (line.length) lines.push(line);
  };
  const blocks = (list: Block[]) => {
    for (const b of list) {
      if (b.t === "Para" || b.t === "Plain") push(b.content);
      else if (b.t === "MathBlock") push([{ t: "Math", tex: b.tex }]);
      else if (b.t === "List") b.items.forEach((x) => blocks(x));
      else if (b.t === "CodeBlock") {
        r.losses.add("cell");
        for (const l of b.text.split("\n").slice(0, 1000)) if (l.trim()) push([{ t: "Code", text: l }]);
      } else if (b.t === "Table") {
        r.losses.add("nested");
        for (const row of [...b.head, ...b.body, ...(b.foot ?? [])]) push(row.flatMap((c, k): Inline[] => [...(k ? [{ t: "Text", text: " | " } as Inline] : []), ...c.content]));
      }
    }
  };
  for (const x of items) {
    if (x.t === "box") push(cellText(x.items, r));
    else if (x.t === "block") blocks([x.block]);
    else if (x.t === "para") {
      const line = x.style.role === "code" && rawText(x.pieces).trim() ? rawText(x.pieces).split("\n").flatMap((l, k): Inline[] => [...(k ? [{ t: "LineBreak" } as Inline] : []), ...(l.trim() ? [{ t: "Code", text: l } as Inline] : [])]) : r.hooks.inlines(x);
      if (line.length && x.num && x.num.format !== "none" && !r.own) {
        r.losses.add("cell");
        line.unshift({ t: "Text", text: x.num.format === "bullet" ? "\u2022 " : `${listLabel(x.num.value, undefined)} ` });
      }
      push(line);
      for (const p of x.pieces) if (p.k === "blocks") blocks(p.blocks);
    }
  }
  return lines.flatMap((l, k): Inline[] => (k ? [{ t: "LineBreak" }, ...l] : l));
}
