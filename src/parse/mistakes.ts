/**
 * Mistakes that are no syntax error in the format they appear in, so the parsers pass them as text
 * and the reader finds them on the page: text escaped twice or once too few on its way through JSON,
 * a document wrapped in a code fence, Markdown in a LaTeX file, a table without its delimiter row,
 * `#Heading` without the space. Language models make every one of these.
 *
 * It only reports. The document tree is not changed, and what is inside code is never looked at.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import { type Block, type Document, type Inline, type Pos, walkBlocks } from "../ast.js";
import type { Diagnostics, FixSpec } from "../diagnostics.js";
import { MATH_SYMBOLS } from "../math/symbols.js";
import { allInlines } from "../transform/numbering.js";

type Format = "markdown" | "latex";

/** Reports of one kind, at most: the first few show the pattern. */
const MAX_REPORTS = 20;

/** Commands that are not symbols but are as common in formulas. */
const STRUCTURE = new Set("frac dfrac tfrac sqrt text textbf textit mathbb mathbf mathcal mathrm mathit mathsf operatorname left right begin end hat bar vec tilde dot ddot overline underline binom label tag quad qquad".split(" "));
const isMathCommand = (name: string): boolean => STRUCTURE.has(name) || (name.length > 1 && MATH_SYMBOLS.has(`\\${name}`));

/**
 * What is left of a command whose backslash and first letter a string literal turned into a control
 * character: "\frac" in JSON or Python source is a form feed and "rac".
 */
const EATEN: [control: string, letter: string, name: string, rest: RegExp][] = [
  ["\f", "f", "a form feed", /\f(?:rac|orall|loor|box|ootnote|lat|rown|igure)(?![a-z])/g],
  ["\b", "b", "a backspace", /\x08(?:eta|egin|ar|inom|f|m|oldsymbol|mathbb|ig[lrg]?|igl|igr|igcup|igcap|ot|ullet|ibliography|ibitem|oxed|oxtimes|ackslash|race|rack)(?![a-z])/g],
  ["\v", "v", "a vertical tab", /\v(?:ec|arepsilon|arphi|artheta|dots|ee|ert|erb|space|fill)(?![a-z])/g],
  ["\x07", "a", "a bell character", /\x07(?:lpha|pprox|ngle|st|symp|leph|uthor|bstract|cute|rray|rccos|rcsin|rctan)(?![a-z])/g],
  ["\t", "t", "a tab", /\t(?:imes|heta|ext(?:bf|it|tt|rm|sf|sc|color)?(?=\{)|ilde(?=\{)|riangle|frac(?=\{)|binom(?=\{)|itle(?=\{)|able(?=\{))(?![a-z])/g],
  ["\r", "r", "a carriage return", /\r(?:ho|ight(?:arrow)?|angle|ceil|floor|vert|ef(?=\{)|enewcommand)(?![a-z])/g],
  ["\n", "n", "a line break", /\n(?:abla|otin|eq|eg|ewcommand|oindent|onumber|ewpage)(?![a-z])/g],
];

/** Everything this module looks for in a document that has been parsed. `text` is its source. */
export function reportMistakes(text: string, from: Format, doc: Document, diagnostics: Diagnostics, file: string | undefined): void {
  const src = new Source(text, from, file);
  eatenBackslashes(src, diagnostics);
  literalNewlines(src, diagnostics);
  doubledBackslashes(src, doc, diagnostics);
  if (from === "latex") markdownInLatex(src, diagnostics);
  else {
    wrappedInFence(src, doc, diagnostics);
    lateFrontMatter(src, doc, diagnostics);
    markdownBlocks(src, doc, diagnostics);
  }
}

/** The source with its line starts, and what in it is code; both are found out only when something asks. */
class Source {
  private starts: number[] | undefined;
  private code: [number, number][] | undefined;

  constructor(
    readonly text: string,
    readonly from: Format,
    readonly file: string | undefined,
  ) {}

  private lineStarts(): number[] {
    if (!this.starts) {
      this.starts = [0];
      for (let i = this.text.indexOf("\n"); i >= 0; i = this.text.indexOf("\n", i + 1)) this.starts.push(i + 1);
    }
    return this.starts;
  }

  pos(offset: number): Pos {
    const s = this.lineStarts();
    let lo = 0;
    let hi = s.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (s[mid]! <= offset) lo = mid;
      else hi = mid - 1;
    }
    return { line: lo + 1, col: offset - s[lo]! + 1, ...(this.file ? { file: this.file } : {}) };
  }

  /** Offset of a 1-based line's start; -1 past the end. */
  lineAt(line: number): number {
    return this.lineStarts()[line - 1] ?? -1;
  }

  line(line: number): string {
    const at = this.lineAt(line);
    if (at < 0) return "";
    const end = this.text.indexOf("\n", at);
    return this.text.slice(at, end < 0 ? undefined : end).replace(/\r$/, "");
  }

  inCode(offset: number): boolean {
    if (!this.code) {
      this.code = [];
      const re =
        this.from === "latex"
          ? /\\begin\{(verbatim\*?|Verbatim|lstlisting|minted|comment|filecontents\*?)\}[\s\S]*?(?:\\end\{\1\}|$(?![\s\S]))|\\(?:verb|lstinline|mintinline\{[^}]*\})\*?([^\sA-Za-z{])[^\n]*?\2|(?<!\\)%[^\n]*/g
          : /^[ >\t]*(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^[ >\t]*\1|$(?![\s\S]))|(?<!`)(`+)(?!`)[^`][\s\S]*?(?<!`)\2(?!`)|<!--[\s\S]*?-->/gm;
      for (const m of this.text.matchAll(re)) this.code.push([m.index, m.index + m[0].length]);
    }
    let lo = 0;
    let hi = this.code.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const [a, b] = this.code[mid]!;
      if (offset < a) hi = mid - 1;
      else if (offset >= b) lo = mid + 1;
      else return true;
    }
    return false;
  }
}

/** "\frac" that arrived as a form feed and "rac". */
function eatenBackslashes(src: Source, d: Diagnostics): void {
  let n = 0;
  for (const [control, letter, name, rest] of EATEN) {
    if (!src.text.includes(control)) continue;
    for (const m of src.text.matchAll(rest)) {
      if (n >= MAX_REPORTS) return;
      const i = m.index;
      const left = m[0].slice(1);
      // A tab or line break is ordinary white space, so there it takes a formula around it.
      if (/[\t\r\n]/.test(control) && !nearMath(src, i)) continue;
      if (src.inCode(i)) continue;
      n++;
      const command = `\\${letter}${left}`;
      const line = control === "\n" || control === "\r";
      d.add("SRC001", `${command} arrived as ${name} followed by "${left}": its backslash was lost`, src.pos(i), {
        severity: "error",
        hint: `In a JSON or program string, "\\${letter}" is ${name}. Write the backslash twice there (\\\\${letter}${left}), or write the document to a file`,
        ...(line ? {} : { fix: { old: m[0], new: command, safe: true } }),
      });
    }
  }
}

/** Whether a $ or a command stands within the same paragraph, close by. */
function nearMath(src: Source, at: number): boolean {
  const from = Math.max(0, at - 200);
  const around = src.text.slice(from, at + 200);
  const cut = around.lastIndexOf("\n\n", at - from);
  return /[$\\]/.test(around.slice(cut < 0 ? 0 : cut));
}

/** A whole document on one line, with \n written out. */
function literalNewlines(src: Source, d: Diagnostics): void {
  const first = src.text.indexOf("\\n");
  if (first < 0) return;
  // \n before a small letter may begin a command (\nu); before anything else, twice, it cannot.
  const literal = src.text.match(/\\n(?=\\n|[^a-z]|$)/g)?.length ?? 0;
  if (literal < 2 || !/\\n(?:\\n|#|- |\\\\)/.test(src.text)) return;
  const real = src.text.match(/\n/g)?.length ?? 0;
  if (real >= literal) return;
  d.add("SRC001", `The text has "\\n" written out ${src.text.match(/\\n/g)!.length} times where line breaks belong: it was escaped twice`, src.pos(first), {
    severity: "error",
    hint: "Pass the text itself, not its JSON-escaped form, or write the document to a file and give its path",
  });
}

/** \\frac for \frac: a backslash doubled once too often. */
function doubledBackslashes(src: Source, doc: Document, d: Diagnostics): void {
  if (!src.text.includes("\\\\")) return;
  let n = 0;
  const report = (what: string, pos: Pos | undefined, fix: FixSpec | undefined, error = false): void => {
    if (++n > MAX_REPORTS) return;
    d.add("SRC001", `The backslash of ${what.slice(1)} is doubled, which is a line break followed by "${what.slice(2)}"`, pos, {
      hint: `Write ${what.slice(1)}. Text escaped twice for JSON looks like this`,
      ...(error ? { severity: "error" as const } : {}),
      ...(fix ? { fix } : {}),
    });
  };
  if (src.from === "latex") {
    const re = /(?<!\\)\\\\(documentclass|usepackage|begin|end|title|author|maketitle|section|subsection|subsubsection|textbf|textit|emph|item|cite|ref|label|caption|includegraphics)(?![A-Za-z])/g;
    let last = 0;
    for (const m of src.text.matchAll(re)) {
      const pos = src.pos(m.index);
      if (pos.line === last || src.inCode(m.index)) continue;
      last = pos.line;
      const line = src.line(pos.line);
      const all = !src.text.includes("\\documentclass") || /\\\\documentclass/.test(src.text);
      const mended = all ? line.replace(/\\\\/g, "\\") : line.replace(re, "\\$1");
      report(m[0], pos, { old: line, new: mended, safe: true, line: pos.line, col: 1 }, m[1] === "documentclass" || m[1] === "begin");
    }
  }
  const formula = (tex: string, pos: Pos | undefined): void => {
    if (!pos || !tex.includes("\\\\")) return;
    for (const m of tex.matchAll(/(?<!\\)\\\\([A-Za-z]{2,})/g)) {
      if (!isMathCommand(m[1]!)) continue;
      // Every break glued to a command (or doubled itself) means the whole formula was escaped twice.
      const whole = !/(?<!\\)\\\\(?![A-Za-z\\{},;:!|])/.test(tex);
      const mended = whole ? tex.replace(/\\\\/g, "\\") : tex.replace(/(?<!\\)\\\\([A-Za-z]{2,})/g, (s, name: string) => (isMathCommand(name) ? `\\${name}` : s));
      const from = src.lineAt(pos.line);
      const at = from < 0 ? -1 : src.text.indexOf(tex, from);
      const where = at >= 0 && at - from < 2000 ? src.pos(at) : undefined;
      report(m[0], where ? src.pos(at + m.index) : pos, where && { old: tex, new: mended, safe: whole, line: where.line, col: where.col });
      return;
    }
  };
  allInlines(doc, (i) => {
    if (i.t === "Math") formula(i.tex, i.pos);
  });
  walkBlocks(doc.blocks, (b) => {
    if (b.t === "MathBlock") formula(b.tex, b.pos);
  });
}

/** **bold**, # headings and code fences in the body of a LaTeX document. */
function markdownInLatex(src: Source, d: Diagnostics): void {
  const text = src.text;
  const begin = Math.max(0, text.indexOf("\\begin{document}"));
  const end = text.indexOf("\\end{document}");
  let n = 0;
  const report = (at: number, what: string, hint: string, fix?: FixSpec): void => {
    if (at < begin || (end >= 0 && at > end) || src.inCode(at) || ++n > MAX_REPORTS) return;
    d.add("SRC001", `Markdown in a LaTeX document: ${what}`, src.pos(at), { hint, ...(fix ? { fix } : {}) });
  };
  if (text.includes("**")) {
    for (const m of text.matchAll(/(?<![\w)*\\^$])\*\*(?=[^\s*])([^*\n$]{0,200}?[^\s*])\*\*(?![\w*])/g)) {
      report(m.index, `"${short(m[0])}" is shown with its asterisks`, "Write \\textbf{...}", { old: m[0], new: `\\textbf{${m[1]}}`, safe: true });
    }
  }
  if (/^#{1,6} /m.test(text)) {
    for (const m of text.matchAll(/^(#{1,6}) +(\S[^\n]*?)[ \t#]*$/gm)) {
      const command = ["section", "subsection", "subsubsection", "paragraph", "paragraph", "paragraph"][m[1]!.length - 1]!;
      report(m.index, `"${short(m[0])}" is shown as text, not as a heading`, `Write \\${command}{...}`, { old: m[0].trimEnd(), new: `\\${command}{${m[2]}}`, safe: true });
    }
  }
  // A reply's fence around the document is outside \begin{document} and harmless.
  const fence = /^```/m.exec(text.slice(begin));
  if (fence) report(begin + fence.index, "a ``` line does not begin a code block", "Use \\begin{verbatim} ... \\end{verbatim} or lstlisting");
}

const short = (s: string): string => {
  const one = s.split("\n")[0]!.trim();
  return one.length > 40 ? `${one.slice(0, 39)}…` : one;
};

/** The whole document inside ```markdown ... ```, as a chat reply gives it. */
function wrappedInFence(src: Source, doc: Document, d: Diagnostics): void {
  const blocks = doc.blocks;
  if (blocks.length > 4) return;
  const code = blocks.find((b): b is Extract<Block, { t: "CodeBlock" }> => b.t === "CodeBlock" && /^(markdown|md|latex|tex)$/i.test(b.lang ?? ""));
  if (!code || code.text.length < (src.text.length - 25) * 0.7 || !/^(#{1,6} |---$|\\(documentclass|section)\b)/m.test(code.text)) return;
  d.add("SRC001", `The document is inside a \`\`\`${code.lang} code block, so it is shown as source, not typeset`, code.pos, {
    severity: "error",
    hint: "Remove the ``` line before the document and the one after it, with any chat text around them",
  });
}

/** Front matter that something stands in front of: it is then a rule and a heading. */
function lateFrontMatter(src: Source, doc: Document, d: Diagnostics): void {
  if (doc.blocks[0]?.t === "RawBlock") return;
  const m = /^---[ \t]*\r?\n(?=(?:[ \t]*[\w-]+[ \t]*:.*\r?\n|[ \t]+.*\r?\n|- .*\r?\n)+?---[ \t]*\r?$)[ \t]*(title|subtitle|author|authors|date|theme|bibliography|abstract|keywords|lang|toc)[ \t]*:/m.exec(src.text.slice(0, 20_000));
  if (!m || m.index === 0 || src.text.startsWith("\ufeff---") || src.text.startsWith("---") || src.inCode(m.index)) return;
  d.add("MD001", "Front matter counts only at the very top of the file; here it is shown as text", src.pos(m.index), {
    severity: "error",
    hint: src.text.slice(0, m.index).trim() ? "Remove the text before the --- line" : "Remove the empty lines before the --- line",
  });
}

/** What the block structure of a Markdown document shows. */
function markdownBlocks(src: Source, doc: Document, d: Diagnostics): void {
  walkBlocks(doc.blocks, (b) => {
    if (b.t === "CodeBlock" && b.pos && /^ {0,3}(?:```|~~~)/m.test(b.text)) swallowedFence(src, b.pos, b.text, b.lang, d);
    if (b.t !== "Para" || !b.pos) return;
    const first = textOf(b.content[0]);
    if (first === undefined) return;
    if (first[0] === "|") missingDelimiterRow(src, b.pos, d);
    else if (first[0] === "#") headingWithoutSpace(src, b.pos, d);
    if (b.content.some((i) => i.t === "Text" && i.text.includes("]("))) addressWithSpaces(src, b.pos, d);
  });
  const last = doc.blocks[doc.blocks.length - 1];
  if (last?.t === "CodeBlock" && last.pos) unclosedFence(src, last.pos, d);
}

const textOf = (i: Inline | undefined): string | undefined => (i?.t === "Text" ? i.text : undefined);

/** Lines of the paragraph that begins at `pos`. */
function paragraph(src: Source, pos: Pos): string[] {
  const out: string[] = [];
  for (let k = pos.line; out.length < 200; k++) {
    const l = src.line(k);
    if (!l.trim()) break;
    out.push(l);
  }
  return out;
}

function missingDelimiterRow(src: Source, pos: Pos, d: Diagnostics): void {
  const lines = paragraph(src, pos);
  const row = /^\s*\|.*\|\s*$/;
  if (lines.length < 2 || !row.test(lines[0]!) || !row.test(lines[1]!) || /^[\s|:-]+$/.test(lines[1]!)) return;
  const cells = lines[0]!.trim().slice(1, -1).split(/(?<!\\)\|/).length;
  const rule = `|${" --- |".repeat(cells)}`;
  d.add("TBL001", "Not read as a table: the row of dashes under the header is missing", { ...pos, col: 1 }, {
    hint: `Add ${rule} under the first row`,
    fix: { old: lines[0]!, new: `${lines[0]}\n${/^\s*/.exec(lines[0]!)![0]}${rule}`, safe: true },
  });
}

function headingWithoutSpace(src: Source, pos: Pos, d: Diagnostics): void {
  const lines = paragraph(src, pos);
  const m = /^( {0,3})(#{1,6})([^\s#].*)$/.exec(lines[0]!);
  if (!m || lines.length > 1) return;
  // "#hashtag" and "#1" are not headings; "##Results" can be nothing else.
  const sure = m[2]!.length > 1 || /^[A-Z][^\s]*(\s|$)/.test(m[3]!);
  if (!sure) return;
  d.add("MD001", `"${short(lines[0]!)}" is shown as text: a heading needs a space after the #`, { ...pos, col: 1 }, {
    hint: `Write "${m[2]} ${short(m[3]!)}"`,
    fix: { old: lines[0]!, new: `${m[1]}${m[2]} ${m[3]}`, safe: m[2]!.length > 1 },
  });
}

function addressWithSpaces(src: Source, pos: Pos, d: Diagnostics): void {
  const lines = paragraph(src, pos);
  for (let k = 0; k < lines.length; k++) {
    for (const m of lines[k]!.matchAll(/(!?)\[([^\]\n]*)\]\((?!<)([^()<>"'\n]*\S[ ]+[^()<>"'\n]*?\.[A-Za-z0-9]{2,5})\)/g)) {
      const at = src.lineAt(pos.line + k) + m.index;
      if (src.inCode(at)) continue;
      d.add("MD001", `"${short(m[0])}" is shown as text: an address with spaces ends at the first one`, src.pos(at), {
        hint: `Put the address in angle brackets: ](<${m[3]}>)`,
        severity: m[1] ? "error" : "warning",
        fix: { old: m[0], new: `${m[1]}[${m[2]}](<${m[3]!.trim()}>)`, safe: true },
      });
    }
  }
}

/**
 * A code block that holds the opening line of another one: the first was never closed, so the text
 * between them is shown as code and the second block's end closes both.
 */
function swallowedFence(src: Source, pos: Pos, text: string, lang: string | undefined, d: Diagnostics): void {
  const open = /^[\s>]*(`{3,}|~{3,})/.exec(src.line(pos.line));
  if (!open) return;
  const fence = open[1]!;
  const lines = text.split("\n");
  // sx: only a fence with a language counts. A bare one would have closed the block, and a shorter one is what a longer fence is for.
  const k = lines.findIndex((l) => {
    const m = /^ {0,3}(`{3,}|~{3,})[ \t]*\{?\.?[A-Za-z][\w+#.-]*[^`]*$/.exec(l);
    return !!m && m[1]![0] === fence[0] && m[1]!.length >= fence.length;
  });
  if (k < 0) return;
  const inner = `the ${short(lines[k]!.trim())} on line ${pos.line + 1 + k}`;
  if (/^(markdown|md)$/i.test(lang ?? "")) {
    d.add("MD001", `This code block ends too early: ${inner} is inside it, and its end closes both`, pos, { hint: `Open and close the outer block with ${fence[0]!.repeat(fence.length + 1)}` });
  } else d.add("MD001", `This code block is not closed before ${inner}, so the text between them is shown as code`, pos, { hint: `Add a line with ${fence} where the code ends` });
}

/** A fence that runs to the end of the document because nothing closes it. */
function unclosedFence(src: Source, pos: Pos, d: Diagnostics): void {
  const open = /^\s*(`{3,}|~{3,})/.exec(src.line(pos.line));
  if (!open) return;
  const lines = src.text.trimEnd().split("\n");
  const end = /^\s*(`{3,}|~{3,})\s*$/.exec(lines[lines.length - 1]!);
  if (lines.length > pos.line && end && end[1]![0] === open[1]![0] && end[1]!.length >= open[1]!.length) return;
  d.add("MD001", "This code block is never closed, so everything after it is shown as code", pos, { hint: `Add a line with ${open[1]} where the code ends` });
}
