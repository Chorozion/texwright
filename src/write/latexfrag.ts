/**
 * Pieces of a document as LaTeX, for the Markdown writer: what texwright
 * Markdown has no syntax of its own for (underline, small caps, tables with
 * merged cells, lettered lists) is written as raw LaTeX, which its reader
 * takes (src/transform/rawlatex.ts) and turns into the same nodes.
 *
 * It writes what src/parse/latex reads, not a file for a TeX installation:
 * no preamble, and no commands texwright does not know. It draws nothing and
 * decides nothing about looks. What LaTeX cannot say either is left out and
 * reported through `lost`.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */
import { type Align, type Block, type Inline, type TableCell, verticalSpace } from "../ast.js";

export interface TexOptions {
  /** Told about each thing that has no LaTeX form here, in a few words. */
  lost?(what: string): void;
  /** Everything on one line: inside a Markdown paragraph or a table cell. */
  flat?: boolean;
}

type TableBlock = Extract<Block, { t: "Table" }>;
type ListBlock = Extract<Block, { t: "List" }>;

const SPECIALS: Record<string, string> = {
  "\\": "\\textbackslash{}",
  "{": "\\{",
  "}": "\\}",
  $: "\\$",
  "&": "\\&",
  "#": "\\#",
  "%": "\\%",
  _: "\\_",
  "^": "\\textasciicircum{}",
  "~": "\\textasciitilde{}",
  "'": "\\textquotesingle{}",
  "`": "\\textasciigrave{}",
  "\u00a0": "~",
  "\u202f": "\\,",
};

/** Plain text with TeX's special characters escaped, and hyphens kept from joining into dashes. */
export function texText(text: string): string {
  return text.replace(/[\\{}$&#%_^~'`\u00a0\u202f]/g, (c) => SPECIALS[c]!).replace(/-(?=-)/g, "-{}");
}

/** A URL as the argument of \href or \url. */
const texUrl = (url: string): string => url.replace(/\\/g, "/").replace(/[%#&{}]/g, (c) => `\\${c}`);

/** "60%" as a fraction of the text width; other lengths as they are. */
function texLength(css: string): string {
  const m = /^\s*([0-9.]+)%\s*$/.exec(css);
  return m ? `${Number(m[1]) / 100}\\textwidth` : css.replace(/[%{}[\],]/g, "").trim();
}

/** A label or citation key: braces, backslashes and percent signs would end it early. */
const texKey = (key: string): string => key.replace(/[\\{}%\n]/g, "");

const WRAP: Partial<Record<Inline["t"], string>> = {
  Emph: "\\emph",
  Strong: "\\textbf",
  Underline: "\\underline",
  Strike: "\\sout",
  SmallCaps: "\\textsc",
  Superscript: "\\textsuperscript",
  Subscript: "\\textsubscript",
};

const CITE: Record<Extract<Inline, { t: "Cite" }>["mode"], string> = { paren: "\\citep", text: "\\citet", author: "\\citeauthor", year: "\\citeyear", nocite: "\\nocite" };

/** A citation as \citep[prefix][locator, suffix]{keys}: one prefix and one locator for the group. */
export function texCite(c: Extract<Inline, { t: "Cite" }>, o: TexOptions = {}): string {
  const first = c.items[0];
  const last = c.items[c.items.length - 1];
  const inner = c.items.some((it, k) => (it.prefix && k > 0) || ((it.locator || it.suffix) && k < c.items.length - 1));
  if (inner) o.lost?.("page numbers or prefixes inside a citation of several works");
  const clean = (s: string | undefined): string => (s ?? "").replace(/[\\{}[\]%\n]/g, "");
  const post = [last?.locator, last?.suffix].filter(Boolean).map(clean).join(", ");
  const pre = clean(first?.prefix);
  const opts = c.mode === "nocite" ? "" : pre ? `[${pre}][${post}]` : post ? `[${post}]` : "";
  return `${CITE[c.mode]}${opts}{${c.items.map((it) => texKey(it.key).replace(/,/g, "")).join(",")}}`;
}

/** \includegraphics with the picture's size and, when it says more than nothing, its alternative text. */
export function texImage(i: Extract<Inline, { t: "Image" }>, alt: string): string {
  const opts: string[] = [];
  if (i.width) opts.push(`width=${texLength(i.width)}`);
  if (i.height) opts.push(`height=${texLength(i.height)}`);
  if (alt) opts.push(`alt={${alt.replace(/[\\{}%\n]/g, " ").trim()}}`);
  return `\\includegraphics${opts.length ? `[${opts.join(", ")}]` : ""}{${i.src.replace(/[{}%\n]/g, "")}}`;
}

const WRAPPING = new Set(["Span", "Underline", "SmallCaps", "Superscript", "Subscript"]);

/** Neighbors in the same dress as one node: LaTeX's reader dresses a phrase word by word. */
export function joined(run: Inline[]): Inline[] {
  const out: Inline[] = [];
  for (const i of run) {
    const last = out[out.length - 1];
    if (last && last.t === i.t && WRAPPING.has(i.t) && "content" in last && "content" in i && last.content.length && i.content.length && (i.t !== "Span" || (last.t === "Span" && !i.attr.id && JSON.stringify(last.attr) === JSON.stringify(i.attr)))) {
      out[out.length - 1] = { ...last, content: [...last.content, ...i.content] } as Inline;
    } else out.push(i);
  }
  return out;
}

/** An inline run as LaTeX. */
export function texInlines(run: Inline[], o: TexOptions = {}): string {
  let out = "";
  for (const i of joined(run)) {
    switch (i.t) {
      case "Text":
        out += texText(o.flat ? i.text.replace(/\n/g, " ") : i.text);
        break;
      case "SoftBreak":
        out += o.flat ? " " : "\n";
        break;
      case "LineBreak":
        out += "\\newline ";
        break;
      case "Emph":
      case "Strong":
      case "Underline":
      case "Strike":
      case "SmallCaps":
      case "Superscript":
      case "Subscript":
        if (i.content.length) out += `${WRAP[i.t]}{${texInlines(i.content, o)}}`;
        break;
      case "Code":
        out += `\\texttt{${texText(i.text)}}`;
        break;
      case "Math":
        out += `$${o.flat ? i.tex.replace(/\s*\n\s*/g, " ") : i.tex.replace(/\n\s*\n/g, "\n")}$`;
        break;
      case "Link":
        out += `\\href{${texUrl(i.url)}}{${texInlines(i.content, o)}}`;
        break;
      case "Image":
        out += texImage(i, i.alt.map((x) => (x.t === "Text" ? x.text : " ")).join(""));
        break;
      case "Ref":
        out += `\\${i.style === "number" ? "ref" : i.style === "eq" ? "eqref" : i.style === "page" ? "pageref" : "autoref"}{${texKey(i.label)}}`;
        break;
      case "Cite":
        out += texCite(i, o);
        break;
      case "Note":
        out += `\\footnote{${texBlocks(i.blocks, { ...o, flat: true }).trim()}}`;
        break;
      case "Span":
        out += texSpan(i, o);
        break;
      case "RawInline":
        if (i.format === "latex") out += i.text;
        else if (/^<br\b/i.test(i.text)) out += "\\newline ";
        break;
    }
  }
  return out;
}

const SIZES = new Set(["tiny", "scriptsize", "footnotesize", "small", "large", "Large", "LARGE", "huge", "Huge"]);

/** The spans texwright's LaTeX reader makes, back as their commands; any other span keeps only its content. */
export function texSpan(i: Extract<Inline, { t: "Span" }>, o: TexOptions = {}): string {
  const { id, classes = [], attrs = {} } = i.attr;
  const inner = texInlines(i.content, o);
  if (classes.includes("tw-cref")) {
    const labels = i.content.filter((x) => x.t === "Ref").map((x) => texKey(x.label));
    if (labels.length) return `\\${classes.includes("tw-cref-cap") ? "Cref" : "cref"}{${labels.join(",")}}`;
  }
  if (classes.includes("color") && /^#[0-9a-f]{6}$/i.test(attrs.color ?? "")) return `\\textcolor[HTML]{${attrs.color!.slice(1).toUpperCase()}}{${inner}}`;
  const size = classes.map((c) => /^size-(.+)$/.exec(c)?.[1]).find((s) => s && SIZES.has(s));
  if (size) return `\\mbox{\\${size}${inner.startsWith(" ") ? "{}" : " "}${inner}}`;
  if (classes.includes("rule")) return `\\rule${attrs.raise ? `[${texLength(attrs.raise)}]` : ""}{${texLength(attrs.width ?? "1em")}}{${texLength(attrs.height ?? "0.4pt")}}`;
  if (!i.content.length && classes.length === 1 && /^(hfill|numpages|noindent|dotfill|hrulefill)$/.test(classes[0]!)) return `\\${classes[0]}{}`;
  if (!i.content.length && id) return `\\label{${texKey(id)}}`;
  return inner;
}

/** Blocks as LaTeX, separated by blank lines (or \par when everything stays on one line). */
export function texBlocks(blocks: Block[], o: TexOptions = {}): string {
  const parts = blocks.map((b) => texBlock(b, o)).filter((s) => s !== "");
  return o.flat ? parts.map((p) => p.replace(/\n+/g, " ")).join("\\par ") : parts.join("\n\n");
}

const env = (name: string, body: string, opts = ""): string => `\\begin{${name}}${opts}\n${body}\n\\end{${name}}`;

function texBlock(b: Block, o: TexOptions): string {
  switch (b.t) {
    case "Para":
    case "Plain":
      return texInlines(b.content, o);
    case "Heading": {
      const name = b.level <= 1 ? "section" : b.level === 2 ? "subsection" : b.level === 3 ? "subsubsection" : b.level === 4 ? "paragraph" : "subparagraph";
      return `\\${name}${b.numbered ? "" : "*"}{${texInlines(b.content, { ...o, flat: true })}}${b.label ? `\\label{${texKey(b.label)}}` : ""}`;
    }
    case "CodeBlock": {
      const opts = [b.lang ? `language=${b.lang.replace(/[[\],{}=]/g, "")}` : "", b.attr?.attrs?.caption ? `caption={${texText(b.attr.attrs.caption)}}` : "", b.attr?.id ? `label=${texKey(b.attr.id)}` : ""].filter(Boolean);
      // A listing keeps its own lines, so it cannot be put on one: it becomes code in the text.
      if (o.flat) return `\\texttt{${texText(b.text.replace(/\n/g, " "))}}`;
      return env("lstlisting", b.text, opts.length ? `[${opts.join(", ")}]` : "");
    }
    case "MathBlock": {
      const tex = b.tex.replace(/\n\s*\n/g, "\n").trim();
      if (o.flat) return `$${tex.replace(/\s*\n\s*/g, " ")}$`;
      const label = b.label && !/\\label\s*\{/.test(tex) ? `\\label{${texKey(b.label)}}` : "";
      const name = b.env ?? (b.numbered ? "equation" : "");
      return name ? env(name, `${tex}${label}`) : `\\[\n${tex}\n\\]`;
    }
    case "BlockQuote":
      return env("quote", texBlocks(b.blocks, o));
    case "List":
      return texList(b, o);
    case "DefList":
      return env("description", b.items.map((it) => `\\item[{${texInlines(it.term, { ...o, flat: true })}}] ${it.defs.map((d) => texBlocks(d, o)).join("\n\n")}`).join("\n"));
    case "Table":
      return texTable(b, o);
    case "Figure": {
      const body = b.content.map((c) => texBlock(c, o));
      if (b.caption) body.push(`\\caption${b.numbered ? "" : "*"}{${texInlines(b.caption, { ...o, flat: true })}}`);
      if (b.label) body.push(`\\label{${texKey(b.label)}}`);
      if (b.attr?.classes?.includes("algorithm")) return env("algorithm", body.join("\n"));
      const width = b.attr?.attrs?.width;
      return width ? env("subfigure", body.join("\n"), `{${texLength(width)}}`) : env("figure", body.join("\n"));
    }
    case "Div": {
      const space = verticalSpace(b);
      if (space) return space === "fill" ? "\\vfill" : `\\vspace{${space}pt}`;
      const name = b.attr.classes?.[0] ?? "";
      if (name === "algorithmic" && !o.flat) return algorithmic(b, o);
      const body = texBlocks(b.blocks, o);
      if (name === "minipage" && !o.flat) return env(name, body, `{${texLength(b.attr.attrs?.width ?? "100%")}}`);
      return /^(center|flushleft|flushright)$/.test(name) ? env(name, body) : body;
    }
    case "Theorem":
      return env(b.numbered || b.kind === "proof" ? b.kind : `${b.kind}*`, `${b.label ? `\\label{${texKey(b.label)}}` : ""}${texBlocks(b.blocks, o)}`, b.title?.length ? `[{${texInlines(b.title, { ...o, flat: true })}}]` : "");
    case "RawBlock":
      if (b.format === "latex") return b.text;
      o.lost?.("raw HTML inside LaTeX");
      return "";
    case "HorizontalRule":
      return "\\hrule";
    case "PageBreak":
      return "\\newpage";
    case "TOC":
      return "\\tableofcontents";
    case "Bibliography":
      return b.items ? texBibliography(b.items, o) : "\\printbibliography";
  }
}

/** Pseudocode's line commands by the words they print: [before, after, command, indent before, indent after]. */
const ALG_LINES: [string, string, string, number, number][] = [
  ["if", "then", "If", 0, 1],
  ["else if", "then", "ElsIf", -1, 1],
  ["else", "", "Else", -1, 1],
  ["end if", "", "EndIf", -1, 0],
  ["for", "do", "For", 0, 1],
  ["for all", "do", "ForAll", 0, 1],
  ["end for", "", "EndFor", -1, 0],
  ["while", "do", "While", 0, 1],
  ["end while", "", "EndWhile", -1, 0],
  ["repeat", "", "Repeat", 0, 1],
  ["loop", "", "Loop", 0, 1],
  ["end loop", "", "EndLoop", -1, 0],
  ["Require:", "", "Require", 0, 0],
  ["Ensure:", "", "Ensure", 0, 0],
];

/** Lines of pseudocode as \State, \If and the rest, so that their depth comes back with them. */
function algorithmic(b: Extract<Block, { t: "Div" }>, o: TexOptions): string {
  let level = 0;
  const word = (i: Inline | undefined): string => (i?.t === "Strong" && i.content.length === 1 && i.content[0]!.t === "Text" ? i.content[0].text : "");
  const lines = b.blocks.map((line) => {
    if (line.t !== "Div") return `\\State ${texBlocks([line], { ...o, flat: true })}`;
    const run = line.blocks.flatMap((x) => (x.t === "Plain" || x.t === "Para" ? x.content : []));
    const want = Number(line.attr.attrs?.level ?? 0);
    const tail = run[run.length - 1]?.t === "Text" ? run.length - 2 : run.length - 1;
    for (const [before, after, command, pre, post] of ALG_LINES) {
      if (word(run[0]) !== before || Math.max(0, level + pre) !== want || (after && (tail < 1 || word(run[tail]) !== after))) continue;
      level = want + post;
      const inner = texInlines(after ? run.slice(1, tail) : run.slice(1), { ...o, flat: true }).trim();
      return after ? `\\${command}{${inner}}` : `\\${command} ${inner}`.trimEnd();
    }
    if (want !== level) o.lost?.("the indentation of some pseudocode lines");
    return `${line.attr.classes?.includes("alg-nonum") ? "\\Statex" : "\\State"} ${texInlines(run, { ...o, flat: true })}`;
  });
  return env("algorithmic", lines.join("\n"), b.attr.attrs?.numbered ? `[${b.attr.attrs.numbered}]` : "");
}

/** A reference list written out by hand. */
export function texBibliography(items: { key: string; content: Inline[] }[], o: TexOptions = {}): string {
  return env("thebibliography", items.map((it) => `\\bibitem{${texKey(it.key)}} ${texInlines(it.content, { ...o, flat: true })}`).join("\n"), `{${items.length}}`);
}

const COUNTER: Record<NonNullable<ListBlock["style"]>, string> = {
  decimal: "\\arabic*",
  "lower-alpha": "\\alph*",
  "upper-alpha": "\\Alph*",
  "lower-roman": "\\roman*",
  "upper-roman": "\\Roman*",
};

/** itemize, or enumerate with its label's look and its first number. */
export function texList(b: ListBlock, o: TexOptions = {}): string {
  const opts: string[] = [];
  if (b.ordered) {
    const n = COUNTER[b.style ?? "decimal"];
    if ((b.style && b.style !== "decimal") || (b.delim && b.delim !== ".")) opts.push(`label=${b.delim === "()" ? `(${n})` : b.delim === ")" ? `${n})` : `${n}.`}`);
    if (b.start !== undefined && b.start !== 1) opts.push(`start=${b.start}`);
  }
  const items = b.items.map((blocks, k) => {
    const task = b.task?.[k];
    const box = task === null || task === undefined ? "" : task ? "\u2611 " : "\u2610 ";
    let body = texBlocks(blocks, o);
    // A bracket right after \item would be read as its label.
    if (!box && body.startsWith("[")) body = `{}${body}`;
    return `\\item ${box}${body.replace(/\n/g, "\n  ")}`;
  });
  return env(b.ordered ? "enumerate" : "itemize", items.join(b.tight ? "\n" : "\n\n"), opts.length ? `[${opts.join(", ")}]` : "");
}

const LETTER = (a: Align | undefined): string => (a === "center" ? "c" : a === "right" ? "r" : "l");

/** A tabular (a longtable when there are foot rows) in a table environment when it has a caption or a label. */
export function texTable(b: TableBlock, o: TexOptions = {}): string {
  const cols = Math.min(1000, Math.max(b.align.length, 1));
  const spec = Array.from({ length: cols }, (_, k) => {
    const w = b.widths?.[k];
    return w ? `p{${Math.round(w * 10000) / 10000}\\textwidth}` : LETTER(b.align[k]);
  }).join("");
  const cell = { ...o, flat: true };
  // A header row is bold by itself in Markdown's tables, and not in LaTeX's.
  const headed = (c: TableCell): Inline[] => (!c.content.length || (c.content.length === 1 && c.content[0]!.t === "Strong") ? c.content : [{ t: "Strong", content: c.content }]);
  const rows = (set: TableCell[][], bold = false): string[] => {
    // Columns still under a cell of a row above: LaTeX wants an empty cell there.
    const under = new Array<number>(cols).fill(0);
    return set.map((row) => {
      const out: string[] = [];
      let col = 0;
      const skipCovered = (): void => {
        while (col < cols && under[col]! > 0) {
          under[col]!--;
          out.push("");
          col++;
        }
      };
      for (const c of row) {
        skipCovered();
        if (col >= cols) break;
        const span = Math.min(c.colspan ?? 1, cols - col);
        let text = texInlines(bold ? headed(c) : c.content, cell).trim();
        if (c.rowspan && c.rowspan > 1) {
          if (span > 1) o.lost?.("table cells merged both across and down (kept merged across only)");
          else {
            text = `\\multirow{${c.rowspan}}{*}{${text}}`;
            under[col] = c.rowspan - 1;
          }
        }
        if (span > 1 || (c.align !== undefined && c.align !== null && c.align !== b.align[col] && !(c.rowspan && c.rowspan > 1))) text = `\\multicolumn{${span}}{${LETTER(c.align ?? b.align[col])}}{${text}}`;
        else if (/^[[*]/.test(text)) text = `{}${text}`;
        out.push(text);
        col += span;
      }
      skipCovered();
      return `${out.join(" & ")} \\\\`;
    });
  };
  const body = rows(b.body);
  const lines: string[] = [];
  const caption = b.caption?.length ? `\\caption{${texInlines(b.caption, { ...o, flat: true })}}` : "";
  const label = b.label ? `\\label{${texKey(b.label)}}` : "";
  const long = !!b.foot?.length;
  if (long && (caption || label)) lines.push(`${caption}${label} \\\\`);
  lines.push("\\toprule");
  if (b.head.length) lines.push(...rows(b.head, !b.plainHead), long ? "\\endhead" : "\\midrule");
  if (long) lines.push(...rows(b.foot!), "\\endlastfoot");
  // \specialrule separates rows without making those above it a header, as \midrule would.
  const rules = new Set(b.rules ?? []);
  body.forEach((row, k) => {
    if (rules.has(k) && k > 0) lines.push(b.head.length && !long ? "\\midrule" : "\\specialrule{0.4pt}{0pt}{0pt}");
    lines.push(row);
  });
  lines.push("\\bottomrule");
  const table = env(long ? "longtable" : "tabular", lines.join("\n"), `{${spec}}`);
  return !long && (caption || label) ? env("table", [caption, label, table].filter(Boolean).join("\n")) : table;
}
