/**
 * Reads the body of a ```chart block into nodes that remember where they stood in the text, so
 * every mistake can be reported at its line and column.
 *
 * Two shapes: the small YAML people and language models write (mappings, lists, [a, b] and {a: b},
 * quoted and plain text, | blocks), and tables (CSV with commas, semicolons or tabs, or a Markdown
 * table). JSON is read as the YAML it nearly is.
 *
 * It does not say what the keys mean (parse.ts does), and it is not a YAML parser for anything else:
 * src/util/yaml.ts is, but that one drops positions, stops at the first mistake, and hands back
 * objects, whose keys JavaScript reorders when they look like numbers (a series called 2024).
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import type { DiagramError } from "../diagram/types.js";

export interface At {
  /** 0-based, within the chart's body. */
  line: number;
  col: number;
}

export interface ScalarNode extends At {
  t: "scalar";
  text: string;
  /** As written, quotes included: what a fix replaces. */
  raw: string;
  quoted?: boolean;
  /** A | or > block: the text starts on the line after. */
  block?: boolean;
}
export interface ListNode extends At {
  t: "list";
  items: Node[];
}
export interface MapEntry extends At {
  key: string;
  value: Node;
}
export interface MapNode extends At {
  t: "map";
  entries: MapEntry[];
}
export type Node = ScalarNode | ListNode | MapNode;

/** Nesting past this is not a chart. */
const MAX_DEPTH = 12;

const lead = (s: string): number => {
  let i = 0;
  while (i < s.length && (s[i] === " " || s[i] === "\t")) i++;
  return i;
};
const ignorable = (s: string): boolean => /^\s*(#(\s|$)|$)/.test(s) || /^#!/.test(s);

/** A key at the start of `s`: its text, its length as written, and where the value begins. */
function keyAt(s: string): { key: string; rawLen: number; valueAt: number } | undefined {
  const q = s[0];
  if (q === '"' || q === "'") {
    const end = closingQuote(s, 0);
    if (end < 0) return undefined;
    const m = /^\s*:(\s+|$)/.exec(s.slice(end + 1));
    return m ? { key: unquoteText(s.slice(0, end + 1)), rawLen: end + 1, valueAt: end + 1 + m[0].length } : undefined;
  }
  if (!q || "[]{},#|>-".includes(q) && !/^-\d/.test(s)) return undefined;
  const colon = /:(\s+|$)/.exec(s);
  if (colon) {
    const key = s.slice(0, colon.index).trimEnd();
    return key ? { key, rawLen: key.length, valueAt: colon.index + colon[0].length } : undefined;
  }
  // sx: "type:bar" is text to YAML, and plainly an option here.
  const tight = /^([A-Za-z_][\w-]*):(?=[^\s/])/.exec(s);
  return tight ? { key: tight[1], rawLen: tight[1].length, valueAt: tight[0].length } : undefined;
}

function closingQuote(s: string, at: number): number {
  const q = s[at];
  for (let i = at + 1; i < s.length; i++) {
    if (q === '"' && s[i] === "\\") i++;
    else if (s[i] === q) {
      if (q === "'" && s[i + 1] === "'") i++;
      else return i;
    }
  }
  return -1;
}

function unquoteText(raw: string): string {
  const inner = raw.slice(1, -1);
  if (raw[0] === "'") return inner.replace(/''/g, "'");
  return inner.replace(/\\(u[0-9a-fA-F]{4}|.)/g, (_m, e: string) => (e.length === 5 ? String.fromCharCode(parseInt(e.slice(1), 16)) : e === "n" ? "\n" : e === "t" ? " " : e));
}

/** A comment starts at " # "; "#4" and "#1f5a94" are text, which is what people mean by them. */
function withoutComment(s: string): string {
  const m = /(^|\s)#(\s|$)/.exec(s);
  return (m ? s.slice(0, m.index) : s).trimEnd();
}

class Reader {
  constructor(
    readonly lines: string[],
    readonly errors: DiagramError[],
  ) {}

  next(i: number): number {
    while (i < this.lines.length && ignorable(this.lines[i])) i++;
    return i;
  }

  fail(at: At, message: string, hint: string, fix?: DiagramError["fix"]): void {
    if (this.errors.length < 200) this.errors.push({ line: at.line, col: at.col, message, hint, ...(fix ? { fix } : {}) });
  }

  /** The node whose first line is `i`, indented by `indent`; returns the line after it. */
  block(i: number, indent: number, depth: number): [Node, number] {
    const s = this.lines[i].slice(indent);
    if (depth > MAX_DEPTH) {
      this.fail({ line: i, col: indent }, "The chart nests too deeply", "A chart needs a type, a list of categories and series of numbers");
      return [{ t: "list", items: [], line: i, col: indent }, this.lines.length];
    }
    if (/^-(\s|$)/.test(s)) return this.sequence(i, indent, depth);
    if (keyAt(s)) return this.mapping(i, indent, depth);
    return this.value(i, indent, indent - 1, depth);
  }

  private sequence(i: number, indent: number, depth: number): [Node, number] {
    const node: ListNode = { t: "list", items: [], line: i, col: indent };
    while (i < this.lines.length) {
      const line = this.lines[i];
      const ind = lead(line);
      if (ind < indent || !/^-(\s|$)/.test(line.slice(ind))) {
        if (ind > indent) {
          this.fail({ line: i, col: ind }, "This line does not belong to the list above it", "Indent the lines of one item alike, or start a new item with -");
          i = this.next(i + 1);
          continue;
        }
        break;
      }
      const at = ind + 1 + lead(line.slice(ind + 1));
      if (at >= line.length || ignorable(line.slice(at))) {
        const j = this.next(i + 1);
        if (j < this.lines.length && lead(this.lines[j]) > ind) {
          const [v, k] = this.block(j, lead(this.lines[j]), depth + 1);
          node.items.push(v);
          i = this.next(k);
        } else {
          node.items.push({ t: "scalar", text: "", raw: "", line: i, col: ind });
          i = j;
        }
        continue;
      }
      // "- name: A" opens a mapping whose other keys line up with "name".
      const [v, k] = keyAt(line.slice(at)) ? this.mapping(i, at, depth + 1) : this.value(i, at, ind, depth + 1);
      node.items.push(v);
      i = this.next(k);
    }
    return [node, i];
  }

  private mapping(i: number, indent: number, depth: number): [Node, number] {
    const node: MapNode = { t: "map", entries: [], line: i, col: indent };
    let first = true;
    while (i < this.lines.length) {
      const ind = first ? indent : lead(this.lines[i]);
      first = false;
      if (ind < indent) break;
      const s = this.lines[i].slice(ind);
      const k = keyAt(s);
      if (ind > indent || !k) {
        if (ind === indent && /^-(\s|$)/.test(s)) break;
        this.fail({ line: i, col: ind }, `Cannot read "${s.length > 40 ? `${s.slice(0, 40)}...` : s.trim()}"`, ind > indent ? "Indent the keys of one level alike" : 'Write "key: value", for example  type: column');
        i = this.next(i + 1);
        continue;
      }
      const at = ind + k.valueAt;
      const entry = { key: k.key, line: i, col: ind };
      const rest = this.lines[i].slice(at);
      // sx: "format: #,##0" would be a comment to YAML; here it is a number format.
      if (!rest.trim() || (/^#(\s|$)/.test(rest) && !/^#\s*[,#0]/.test(rest))) {
        const j = this.next(i + 1);
        const jnd = j < this.lines.length ? lead(this.lines[j]) : -1;
        if (jnd > ind || (jnd === ind && /^-(\s|$)/.test(this.lines[j].slice(jnd)))) {
          const [v, n] = this.block(j, jnd, depth + 1);
          node.entries.push({ ...entry, value: v });
          i = this.next(n);
        } else {
          node.entries.push({ ...entry, value: { t: "scalar", text: "", raw: "", line: i, col: Math.min(at, this.lines[i].length) } });
          i = j;
        }
        continue;
      }
      const [v, n] = this.value(i, at, ind, depth + 1);
      node.entries.push({ ...entry, value: v });
      i = this.next(n);
    }
    return [node, i];
  }

  /** A value that starts at (i, col), below a key or item indented by `owner`. */
  private value(i: number, col: number, owner: number, depth: number): [Node, number] {
    const s = this.lines[i].slice(col);
    const c = s[0];
    if (/^[|>][+-]?\d*\s*$/.test(s)) {
      let j = i + 1;
      while (j < this.lines.length && (!this.lines[j].trim() || lead(this.lines[j]) > owner)) j++;
      const text = this.lines.slice(i + 1, j).join("\n");
      return [{ t: "scalar", text, raw: s, block: true, line: i + 1, col: 0 }, j];
    }
    if (c === "[" || c === "{") {
      const flow = new Flow(this, i, col, owner);
      const node = flow.node(depth);
      const rest = this.lines[flow.i]?.slice(flow.c) ?? "";
      if (rest.trim() && !ignorable(rest)) this.fail({ line: flow.i, col: flow.c + lead(rest) }, `Unexpected "${rest.trim().slice(0, 30)}" after the ${c === "[" ? "list" : "mapping"}`, "Put one key and its value on each line");
      return [node, flow.i + 1];
    }
    if (c === '"' || c === "'") {
      const end = closingQuote(s, 0);
      if (end > 0 && !withoutComment(s.slice(end + 1)).trim()) return [{ t: "scalar", text: unquoteText(s.slice(0, end + 1)), raw: s.slice(0, end + 1), quoted: true, line: i, col }, i + 1];
    }
    const raw = withoutComment(s);
    let text = raw;
    let j = i + 1;
    // Longer text may go on, indented further.
    while (j < this.lines.length && this.lines[j].trim() && lead(this.lines[j]) > owner && owner >= 0 && !keyAt(this.lines[j].trim()) && !/^\s*-(\s|$)/.test(this.lines[j])) {
      text += ` ${withoutComment(this.lines[j]).trim()}`;
      j++;
    }
    return [{ t: "scalar", text, raw, line: i, col }, j];
  }
}

/** [a, b] and {a: b}, over as many lines as they take. */
class Flow {
  constructor(
    private readonly r: Reader,
    public i: number,
    public c: number,
    private readonly owner: number,
  ) {}

  private get line(): string {
    return this.r.lines[this.i] ?? "";
  }

  private get done(): boolean {
    return this.i >= this.r.lines.length;
  }

  /** To the next character that matters; true when the bracket was plainly forgotten. */
  private space(): boolean {
    for (;;) {
      if (this.done) return true;
      while (this.c < this.line.length && /\s/.test(this.line[this.c])) this.c++;
      if (this.c < this.line.length && !/^#(\s|$)/.test(this.line.slice(this.c))) return false;
      const j = this.r.next(this.i + 1);
      const l = this.r.lines[j];
      // The next option starts here, so the bracket above was never closed.
      if (l === undefined || (this.owner >= 0 && lead(l) <= this.owner && keyAt(l.slice(lead(l))) && !/^\s*["'{]/.test(l))) return true;
      this.i = j;
      this.c = 0;
    }
  }

  node(depth: number): Node {
    const at: At = { line: this.i, col: this.c };
    const map = this.line[this.c] === "{";
    const close = map ? "}" : "]";
    const out: Node = map ? { t: "map", entries: [], ...at } : { t: "list", items: [], ...at };
    this.c++;
    for (;;) {
      if (this.space() || depth > MAX_DEPTH) return this.unclosed(out, at, close);
      const ch = this.line[this.c];
      if (ch === close) {
        this.c++;
        return out;
      }
      if (ch === "," || ch === "]" || ch === "}") {
        // [1, , 3]: a gap. A bracket of the other kind is dropped.
        if (ch === "," && out.t === "list") out.items.push({ t: "scalar", text: "", raw: "", line: this.i, col: this.c });
        this.c++;
        continue;
      }
      const start: At = { line: this.i, col: this.c };
      let v = this.item(depth, map);
      let key: string | undefined;
      if (!this.space() && this.line[this.c] === ":") {
        key = v.t === "scalar" ? v.text : "";
        this.c++;
        if (this.space()) return this.unclosed(out, at, close);
        const e = this.line[this.c];
        v = e === "," || e === close ? { t: "scalar", text: "", raw: "", line: this.i, col: this.c } : this.item(depth, false);
      }
      if (out.t === "map") out.entries.push({ key: key ?? (v.t === "scalar" ? v.text : ""), value: v, ...start });
      else out.items.push(key === undefined ? v : { t: "map", entries: [{ key, value: v, ...start }], ...start });
      if (!this.space() && this.line[this.c] === ",") this.c++;
    }
  }

  private unclosed(out: Node, at: At, close: string): Node {
    const line = this.r.lines[at.line].slice(at.col).trimEnd();
    this.r.fail(at, `This ${close === "]" ? "list" : "mapping"} is never closed`, `Add ${close} at its end`, this.i === at.line && line.length < 200 ? { old: line, new: line + close } : undefined);
    this.i = Math.min(this.i, this.r.lines.length - 1);
    this.c = this.line.length;
    return out;
  }

  private item(depth: number, key: boolean): Node {
    const ch = this.line[this.c];
    if (ch === "[" || ch === "{") return this.node(depth + 1);
    const at: At = { line: this.i, col: this.c };
    if (ch === '"' || ch === "'") {
      const end = closingQuote(this.line, this.c);
      if (end > 0) {
        const raw = this.line.slice(this.c, end + 1);
        this.c = end + 1;
        return { t: "scalar", text: unquoteText(raw), raw, quoted: true, ...at };
      }
    }
    let e = this.c;
    while (e < this.line.length && !",]}".includes(this.line[e]) && !(this.line[e] === ":" && (key || /\s|$/.test(this.line[e + 1] ?? " ")))) e++;
    if (e === this.c) e++;
    const raw = withoutComment(this.line.slice(this.c, e));
    this.c = e;
    return { t: "scalar", text: raw.trim(), raw, ...at };
  }
}

/** The body as nodes, or undefined when it is empty. What cannot be read is reported and skipped. */
export function readNodes(lines: string[], errors: DiagramError[]): Node | undefined {
  const r = new Reader(lines, errors);
  let i = r.next(0);
  if (/^---\s*$/.test(lines[i] ?? "")) i = r.next(i + 1);
  if (i >= lines.length) return undefined;
  const [node, end] = r.block(i, lead(lines[i]), 0);
  let j = r.next(end);
  if (j < lines.length && /^(---|\.\.\.)\s*$/.test(lines[j])) j = r.next(j + 1);
  if (j < lines.length) r.fail({ line: j, col: lead(lines[j]) }, `Cannot read "${lines[j].trim().slice(0, 40)}"`, 'Write "key: value" lines, or a table with a header row');
  return node;
}

// ---------------------------------------------------------------- tables

export interface Table {
  /** Rows of cells; the header is the first. Rows may differ in length. */
  rows: ScalarNode[][];
}

const cell = (raw: string, line: number, col: number): ScalarNode => {
  const l = lead(raw);
  const text = raw.trim();
  return { t: "scalar", text, raw: text, line, col: col + l };
};

function pipeCells(s: string, line: number): ScalarNode[] {
  const out: ScalarNode[] = [];
  const from = lead(s);
  let start = s[from] === "|" ? from + 1 : from;
  for (let i = start; i <= s.length; i++) {
    if (i < s.length && s[i] === "\\") i++;
    else if (i === s.length || s[i] === "|") {
      if (i < s.length || s.slice(start).trim()) {
        const c = cell(s.slice(start, i), line, start);
        // Emphasis marks around a cell are typography, not data.
        c.text = c.text.replace(/\\\|/g, "|").replace(/^(\*\*|__|`)(.+)\1$/, "$2");
        out.push(c);
      }
      start = i + 1;
    }
  }
  return out;
}

function csvCells(s: string, line: number, sep: string): ScalarNode[] {
  const out: ScalarNode[] = [];
  let i = 0;
  for (;;) {
    const l = i + (sep === "\t" ? 0 : lead(s.slice(i)));
    if (s[l] === '"') {
      let e = l + 1;
      while (e < s.length && !(s[e] === '"' && s[e + 1] !== '"')) e += s[e] === '"' ? 2 : 1;
      out.push({ t: "scalar", text: s.slice(l + 1, e).replace(/""/g, '"').trim(), raw: s.slice(l, e + 1), quoted: true, line, col: l });
      i = s.indexOf(sep, e + 1);
    } else {
      const e = s.indexOf(sep, i);
      out.push(cell(s.slice(i, e < 0 ? s.length : e), line, i));
      i = e;
    }
    if (i < 0) return out;
    i++;
  }
}

const DELIMITER_ROW = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;

/** The separator a CSV line uses, by what it has most of. */
function separator(s: string): string | undefined {
  // Outside quotes only: "Smith, Jones" is one cell.
  const bare = s.replace(/"[^"]*"/g, "");
  const count = (c: string) => bare.split(c).length - 1;
  if (count("\t")) return "\t";
  if (count(";") && count(";") >= count(",")) return ";";
  return count(",") ? "," : undefined;
}

/** The table in `lines` from `first` on. */
export function readTable(lines: string[], first: number): Table {
  const rows: ScalarNode[][] = [];
  const pipes = lines[first].includes("|");
  const sep = pipes ? "|" : (separator(lines[first]) ?? ",");
  for (let i = first; i < lines.length; i++) {
    const s = lines[i];
    if (ignorable(s) || /^\s*(```|---\s*$)/.test(s)) continue;
    if (pipes && DELIMITER_ROW.test(s)) continue;
    rows.push(pipes ? pipeCells(s, i) : csvCells(s, i, sep));
  }
  return { rows };
}

/**
 * Where a table starts in a body, if it holds one: at the top, or after whole "key: value" lines
 * (the last of which may be a bare "data:"). -1 when the body is all nodes.
 */
export function tableStart(lines: string[]): number {
  for (let i = 0; i < lines.length; i++) {
    const s = lines[i];
    if (ignorable(s) || /^---\s*$/.test(s)) continue;
    if (/^\s*\|/.test(s)) return i;
    const ind = lead(s);
    const k = keyAt(s.slice(ind));
    if (!k) {
      let j = i + 1;
      while (j < lines.length && ignorable(lines[j])) j++;
      if (j < lines.length && s.includes("|") && DELIMITER_ROW.test(lines[j])) return i;
      const sep = /^\s*([[\]{}]|-\s)/.test(s) ? undefined : separator(s);
      return sep && j < lines.length && separator(lines[j]) === sep ? i : -1;
    }
    if (ind) return -1;
    const v = withoutComment(s.slice(k.valueAt)).trim();
    if (/^[[{]/.test(v) && !/[\]}]$/.test(v)) return -1;
    if (!v || /^[|>][+-]?$/.test(v)) {
      if (!/^(data|csv|table|values|rows)$/i.test(k.key)) return -1;
      let j = i + 1;
      while (j < lines.length && ignorable(lines[j])) j++;
      const l = lines[j];
      if (l === undefined || /^\s*([[{]|-\s)/.test(l) || keyAt(l.slice(lead(l)))) return -1;
      // Whatever follows belongs to this key, so it is a table or nothing we know.
      return /\|/.test(l) || separator(l) ? j : -1;
    }
  }
  return -1;
}
