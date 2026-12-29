/**
 * Office equations (OMML, ECMA-376 part 1 chapter 22) back to TeX: the way
 * back of src/math/omml.ts, so what that writes for a formula and what it
 * writes for this module's TeX are the same equation.
 *
 * Parentheses around something of one line are written "(x)", not
 * \left(x\right): Word puts every pair in an element of its own, and nobody
 * wants to edit that. What OMML does not record is not guessed at: \dfrac
 * comes back as \frac, \smallmatrix as a matrix.
 *
 * It throws nothing. An element it doesn't know gives its content and a word
 * in `lost`.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */
import { NEGATED } from "../../math/mathml.js";
import { MATH_SYMBOLS, NAMED_OPS } from "../../math/symbols.js";
import { attr, deep, kid, kids, local } from "../../ooxml/package.js";
import type { XmlElement } from "../../svg/xml.js";

export interface MathReading {
  tex: string;
  /** Set for a display of several rows: the environment `tex` is the inside of. */
  env?: "align*" | "gather*";
  /** The number Word keeps inside the formula ("#(3)"), without its parentheses. */
  number?: string;
}

export interface MathReadOptions {
  /** Every pair of delimiters as \left ... \right, as the file has them. */
  fences?: boolean;
  /** Told the name of each element that has no TeX here. */
  lost?(what: string): void;
}

interface Ctx {
  /** Display style: a sum's limits stand above and below without \limits. */
  disp: boolean;
  /** Inside an equation array, where & is an alignment mark. */
  arr: boolean;
}

/** A formula's content: an m:oMath, or an m:oMathPara (its formulas become rows). */
export function ommlToTex(e: XmlElement, display: boolean, o: MathReadOptions = {}): MathReading {
  const r = new Reader(o);
  const maths = local(e) === "oMathPara" ? kids(e, "oMath") : [e];
  const c: Ctx = { disp: display, arr: false };
  if (display && maths.length === 1) {
    const only = kids(maths[0]!).filter((k) => local(k) !== "ctrlPr");
    if (only.length === 1 && local(only[0]!) === "eqArr") {
      const rows = r.rows(only[0]!, c);
      const last = rows[rows.length - 1] ?? "";
      const n = /^(.*?)\s*\\#\s*(?:\\left)?\(\s*([^()]*?)\s*(?:\\right)?\)\s*$/s.exec(last);
      if (rows.length === 1) return { tex: (n ? n[1]! : last).replace(/&/g, "").trim(), ...(n ? { number: n[2]! } : {}) };
      return { tex: rows.join(" \\\\\n"), env: rows.some((x) => /(?:^|[^\\])&/.test(x)) ? "align*" : "gather*", ...(n ? { number: n[2]! } : {}) };
    }
  }
  if (maths.length > 1) return { tex: maths.map((m) => r.list(m, { ...c, arr: true })).join(" \\\\\n"), env: "gather*" };
  const tex = maths.length ? r.list(maths[0]!, c) : "";
  // A line break inside the formula (Shift+Enter) starts a row.
  if (tex.includes("\\\\\n") && !/\\begin/.test(tex)) return { tex, env: "gather*" };
  return { tex };
}

// ------------------------------------------------------------------ characters

/** Names to use where the symbol table has several for one character, or none that is typed. */
const PREFERRED: Record<string, string> = {
  "→": "\\to",
  "←": "\\leftarrow",
  "≠": "\\ne",
  "≤": "\\le",
  "≥": "\\ge",
  "∅": "\\emptyset",
  "…": "\\dots",
  "⋯": "\\cdots",
  "⋅": "\\cdot",
  "·": "\\cdot",
  "∗": "*",
  "−": "-",
  "-": "-",
  "′": "'",
  "'": "'",
  "∣": "\\mid",
  "∥": "\\|",
  "‖": "\\|",
  "|": "|",
  "∧": "\\land",
  "∨": "\\lor",
  "¬": "\\neg",
  "∋": "\\ni",
  "⟨": "\\langle",
  "⟩": "\\rangle",
  "〈": "\\langle",
  "〉": "\\rangle",
  "∙": "\\bullet",
  "\\": "\\backslash",
  "{": "\\{",
  "}": "\\}",
  "%": "\\%",
  "#": "\\#",
  $: "\\$",
  _: "\\_",
  "&": "\\&",
  "\uff06": "\\&",
  "~": "\\sim",
  "^": "\\wedge",
  '"': "''",
  "\u2032\u2032": "''",
  "ϕ": "\\phi",
  "φ": "\\varphi",
  "ϵ": "\\epsilon",
  "ε": "\\varepsilon",
  "µ": "\\mu",
  "∆": "\\Delta",
  "Ω": "\\Omega",
  "ℏ": "\\hbar",
  "≔": "\\coloneqq",
  "\u2003": "\\quad",
  "\u2002": "\\enspace",
  "\u2004": "\\ ",
  "\u2005": "\\;",
  "\u205f": "\\:",
  "\u2006": "\\,",
  "\u2009": "\\,",
  "\u200a": "\\mkern2mu",
  "\u00a0": "~",
};

/** Characters that print nothing and mean nothing in a formula (invisible times, joiners). */
const NOTHING = /[\u200b-\u200f\u2060-\u2064\ufeff\u00ad]/g;

const COMMANDS = new Map<string, string>();
/** Functions whose subscript goes below them in a display. */
const LIMITED = new Set([...NAMED_OPS].filter(([, [, where]]) => where === "display").map(([, [text]]) => text));
const OPERATORS = new Set([...NAMED_OPS].map(([, [text]]) => text));
for (const [name, sym] of MATH_SYMBOLS) {
  const had = COMMANDS.get(sym.text);
  // Printable ASCII is typed as it is; \varGamma is the slanted \Gamma, which Word has no word for.
  if (name.startsWith("\\") && sym.text && !/^[\x20-\x7e]+$/.test(sym.text) && (!had || (had.startsWith("\\var") && /^\\[A-Z]/.test(name)))) COMMANDS.set(sym.text, name);
}
for (const [plain, neg] of Object.entries(NEGATED)) {
  const name = COMMANDS.get(plain) ?? plain;
  if (!COMMANDS.has(neg)) COMMANDS.set(neg, `\\not${name}`);
}
for (const [c, name] of Object.entries(PREFERRED)) COMMANDS.set(c, name);

const SPACED = new Map<string, "bin" | "rel" | "punct">();
for (const [, sym] of MATH_SYMBOLS) if ((sym.cls === "bin" || sym.cls === "rel" || sym.cls === "punct") && !SPACED.has(sym.text)) SPACED.set(sym.text, sym.cls);
SPACED.set("-", "bin").set("*", "bin").set("|", "punct").delete("|");
for (const c of ["/", ".", "!", "?"]) SPACED.delete(c);

type Alphabet = "bf" | "it" | "bi" | "cal" | "frak" | "bb" | "sf" | "tt";
const ALPHABETS: Record<Alphabet, string> = { bf: "\\mathbf", it: "", bi: "\\boldsymbol", cal: "\\mathcal", frak: "\\mathfrak", bb: "\\mathbb", sf: "\\mathsf", tt: "\\mathtt" };

/** A letter of the Mathematical Alphanumeric Symbols, or of the older Letterlike ones, as a plain letter and its alphabet. */
function plainLetter(c: string): { c: string; font?: Alphabet } {
  const cp = c.codePointAt(0)!;
  if (cp >= 0x1d400 && cp <= 0x1d7ff) {
    const at = (list: [number, Alphabet][]): Alphabet => list.filter(([from]) => cp >= from).pop()![1];
    const font =
      cp < 0x1d6a8
        ? at([[0x1d400, "bf"], [0x1d434, "it"], [0x1d468, "bi"], [0x1d49c, "cal"], [0x1d504, "frak"], [0x1d538, "bb"], [0x1d56c, "frak"], [0x1d5a0, "sf"], [0x1d670, "tt"], [0x1d6a4, "it"]])
        : at([[0x1d6a8, "bf"], [0x1d6e2, "it"], [0x1d71c, "bi"], [0x1d756, "bf"], [0x1d790, "bi"], [0x1d7ce, "bf"], [0x1d7d8, "bb"], [0x1d7e2, "sf"], [0x1d7f6, "tt"]]);
    return { c: c.normalize("NFKC"), font };
  }
  if (/[ℂℍℕℙℚℝℤ]/.test(c)) return { c: c.normalize("NFKC"), font: "bb" };
  if (/[ℬℰℱℋℐℒℳℛ]/.test(c)) return { c: c.normalize("NFKC"), font: "cal" };
  if (/[ℭℨ]/.test(c)) return { c: c.normalize("NFKC"), font: "frak" };
  if (c === "ℎ") return { c: "h" };
  return { c };
}

/** Words inside \text. */
const words = (s: string): string =>
  s.replace(/[\\{}$&#%_^~]/g, (c) => (c === "\\" ? "\\textbackslash{}" : c === "^" ? "\\textasciicircum{}" : c === "~" ? "\\textasciitilde{}" : `\\${c}`)).replace(/\u00a0/g, "~");

// ------------------------------------------------------------------ structures

const ACCENTS: Record<string, [one: string, wide?: string]> = {
  "\u0302": ["\\hat", "\\widehat"],
  "\u030c": ["\\check"],
  "\u0303": ["\\tilde", "\\widetilde"],
  "\u0301": ["\\acute"],
  "\u0300": ["\\grave"],
  "\u0307": ["\\dot"],
  "\u0308": ["\\ddot"],
  "\u0306": ["\\breve"],
  "\u0305": ["\\bar", "\\overline"],
  "\u0304": ["\\bar", "\\overline"],
  "\u030a": ["\\mathring"],
  "\u20d7": ["\\vec", "\\overrightarrow"],
  "\u20d6": ["\\overleftarrow"],
  "\u20e1": ["\\overleftrightarrow"],
  "\u20d1": ["\\overrightharpoon"],
  "\u20d0": ["\\overleftharpoon"],
  "\u20db": ["\\dddot"],
  "\u20dc": ["\\ddddot"],
};

const XARROWS: Record<string, string> = {
  "→": "\\xrightarrow",
  "←": "\\xleftarrow",
  "↔": "\\xleftrightarrow",
  "⇒": "\\xRightarrow",
  "⇐": "\\xLeftarrow",
  "⇔": "\\xLeftrightarrow",
  "↦": "\\xmapsto",
  "↪": "\\xhookrightarrow",
  "↩": "\\xhookleftarrow",
  "⇀": "\\xrightharpoonup",
  "⇁": "\\xrightharpoondown",
  "↼": "\\xleftharpoonup",
  "↽": "\\xleftharpoondown",
};

const MATRICES: Record<string, string> = { "()": "pmatrix", "[]": "bmatrix", "{}": "Bmatrix", "||": "vmatrix", "‖‖": "Vmatrix", "∥∥": "Vmatrix" };
const FENCES: Record<string, string> = { "(": "(", ")": ")", "[": "[", "]": "]", "{": "\\{", "}": "\\}", "|": "|", "∣": "|", "‖": "\\|", "∥": "\\|", "⟨": "\\langle", "⟩": "\\rangle", "〈": "\\langle", "〉": "\\rangle", "⌊": "\\lfloor", "⌋": "\\rfloor", "⌈": "\\lceil", "⌉": "\\rceil", "/": "/", "\\": "\\backslash", "↑": "\\uparrow", "↓": "\\downarrow", "↕": "\\updownarrow", "⟮": "\\lgroup", "⟯": "\\rgroup", "⎰": "\\lmoustache", "⎱": "\\rmoustache", "┌": "\\ulcorner", "┐": "\\urcorner", "└": "\\llcorner", "┘": "\\lrcorner", "⌜": "\\ulcorner", "⌝": "\\urcorner", "⌞": "\\llcorner", "⌟": "\\lrcorner", "⟦": "[", "⟧": "]" };

/** Whether TeX takes `s` as one argument without braces around it. */
const single = (s: string): boolean => /^(?:\\[A-Za-z]+|\\[^A-Za-z]|[^\\{}^_&~'\s])$/.test(s);
const braced = (s: string): string => `{${s}}`;
/** A base for scripts: one symbol, or a single command with its argument. */
function base(s: string): string {
  if (single(s) || !s) return s || "{}";
  const m = /^\\(?:math[a-z]+|hat|bar|vec|tilde|dot|ddot|boldsymbol|text|widehat|widetilde|overline|operatorname|check|mathring|acute|grave|breve)\{/.exec(s);
  if (m) {
    let depth = 1;
    let k = m[0].length;
    for (; k < s.length && depth; k++) depth += s[k] === "\\" ? (k++, 0) : s[k] === "{" ? 1 : s[k] === "}" ? -1 : 0;
    if (k === s.length && !depth) return s;
  }
  return braced(s);
}
const script = (s: string): string => (/^[^\\{}^_&~'\s]$/.test(s) ? s : braced(s.replace(/ ([-+=<>]) /g, "$1")));

/** An on/off property: present and not said to be off. */
const on = (e: XmlElement | undefined): boolean => e !== undefined && !/^(?:0|off|false)$/i.test(attr(e, "val") ?? "1");

/** TeX in pieces; a space goes between a command and a letter after it. */
function glue(parts: string[]): string {
  let out = "";
  for (const p of parts) {
    if (!p) continue;
    if (/\\[A-Za-z]+$/.test(out) && /^[A-Za-z]/.test(p)) out += " ";
    // A word cut by its script ("mi" and "n" with a power) is one word.
    const word = /^\\mathrm\{(?=[A-Za-z]+\}[_^])/.exec(p);
    if (word && /\\mathrm\{[A-Za-z]+\}$/.test(out)) out = out.slice(0, -1) + p.slice(word[0].length);
    else out += p;
  }
  // "\ " at the end is a space of its own, not a blank to trim.
  return out.replace(/ {2,}/g, " ").trimStart().replace(/(\\)? +$/, (_, slash: string | undefined) => (slash ? "\\ " : ""));
}

class Reader {
  constructor(private readonly o: MathReadOptions) {}

  private lose(what: string): void {
    this.o.lost?.(what);
  }

  /** The content of an element that holds a run of formula pieces. */
  list(e: XmlElement | undefined, c: Ctx): string {
    return glue(this.pieces(e, c));
  }

  /** What stands before the piece being read, for telling a sign from an operator. */
  private prev = "";

  private pieces(e: XmlElement | undefined, c: Ctx): string[] {
    const out: string[] = [];
    for (const k of kids(e)) {
      this.prev = out[out.length - 1] ?? "";
      out.push(...this.piece(k, c));
    }
    return out;
  }

  /** The base of a script: delimiters and what they hold are one already. */
  private base(e: XmlElement, c: Ctx): string {
    const s = this.arg(e, "e", c);
    const inner = kids(kid(e, "e")).filter((k) => local(k) !== "ctrlPr");
    return inner.length === 1 && local(inner[0]!) === "d" && /[)\]}|.a-z]$/.test(s) ? s : base(s);
  }

  /** The rows of an equation array. */
  rows(e: XmlElement, c: Ctx): string[] {
    return kids(e, "e").map((r) => this.list(r, { ...c, arr: true }).replace(/& /g, "&"));
  }

  private arg(e: XmlElement, name: string, c: Ctx): string {
    return this.list(kid(e, name), c);
  }

  private piece(e: XmlElement, c: Ctx): string[] {
    const small: Ctx = { ...c, disp: false };
    const pr = kid(e, `${local(e)}Pr`);
    switch (local(e)) {
      case "r":
        return this.run(e, c);
      case "oMath":
      case "ins":
      case "moveTo":
      case "smartTag":
      case "hyperlink":
        return this.pieces(e, c);
      case "sdt":
        return this.pieces(kid(e, "sdtContent"), c);
      case "f":
        return [this.fraction(e, pr, c)];
      case "sSup":
        return [`${this.base(e, c)}${this.sup(this.arg(e, "sup", small))}`];
      case "sSub":
        return [`${this.base(e, c)}_${script(this.arg(e, "sub", small))}`];
      case "sSubSup":
        return [`${this.base(e, c)}_${script(this.arg(e, "sub", small))}${this.sup(this.arg(e, "sup", small))}`];
      case "sPre":
        return [`{}_${script(this.arg(e, "sub", small))}^${script(this.arg(e, "sup", small))}${base(this.arg(e, "e", c))}`];
      case "rad": {
        const deg = on(kid(pr, "degHide")) ? "" : this.arg(e, "deg", small);
        return [`\\sqrt${deg ? `[${/\]/.test(deg) ? braced(deg) : deg}]` : ""}{${this.arg(e, "e", c)}}`];
      }
      case "nary":
        return this.nary(e, pr, c);
      case "func":
        return this.func(e, c);
      case "limLow":
      case "limUpp":
        return [this.limits(e, c)];
      case "acc": {
        const chr = attr(kid(pr, "chr"), "val") ?? "\u0302";
        const inner = this.arg(e, "e", c);
        const names = ACCENTS[chr];
        if (!names) {
          this.lose(`the accent "${chr}" over part of a formula`);
          return [inner];
        }
        return [`${names[1] && !single(inner) && !/^\\(?:math[a-z]+|boldsymbol)\{\\?\w+\}$/.test(inner) ? names[1] : names[0]}{${inner}}`];
      }
      case "bar":
        return [`${attr(kid(pr, "pos"), "val") === "top" ? "\\overline" : "\\underline"}{${this.arg(e, "e", c)}}`];
      case "groupChr": {
        const chr = attr(kid(pr, "chr"), "val") ?? "\u23df";
        const top = attr(kid(pr, "pos"), "val") === "top";
        const inner = this.arg(e, "e", c);
        const arrow = { "→": "rightarrow", "←": "leftarrow", "↔": "leftrightarrow", "⇀": "rightharpoon", "↼": "leftharpoon" }[chr];
        if (arrow) return [`\\${top ? "over" : "under"}${arrow}{${inner}}`];
        if (chr !== "\u23df" && chr !== "\u23de" && chr !== "︸" && chr !== "︷") this.lose(`the sign "${chr}" stretched over part of a formula`);
        return [`${top ? "\\overbrace" : "\\underbrace"}{${inner}}`];
      }
      case "box": {
        const only = kids(kid(e, "e"));
        const op = on(kid(pr, "opEmu"));
        if (op && only.length === 1) {
          const x = this.arrow(only[0]!, small);
          if (x) return [x];
          if (/^lim(?:Low|Upp)$/.test(local(only[0]!))) return [` ${this.limits(only[0]!, c)} `];
        }
        const inner = this.arg(e, "e", c);
        return op ? [single(inner) ? inner : ` \\mathrel{${inner}} `] : [inner];
      }
      case "borderBox": {
        const inner = this.arg(e, "e", c);
        const framed = ["Top", "Bot", "Left", "Right"].some((s) => !on(kid(pr, `hide${s}`)));
        const up = on(kid(pr, "strikeBLTR"));
        const down = on(kid(pr, "strikeTLBR"));
        if (on(kid(pr, "strikeH")) || on(kid(pr, "strikeV"))) this.lose("a straight line through part of a formula");
        const struck = up || down ? `${up && down ? "\\xcancel" : up ? "\\cancel" : "\\bcancel"}{${inner}}` : inner;
        return [framed ? `\\boxed{${struck}}` : struck];
      }
      case "phant": {
        const inner = this.arg(e, "e", c);
        const wid = on(kid(pr, "zeroWid"));
        const asc = on(kid(pr, "zeroAsc"));
        const desc = on(kid(pr, "zeroDesc"));
        const shown = kid(pr, "show") === undefined || on(kid(pr, "show"));
        if (!shown) return [`${wid ? "\\vphantom" : asc && desc ? "\\hphantom" : "\\phantom"}{${inner}}`];
        const smash = asc || desc ? `\\smash${asc && desc ? "" : asc ? "[t]" : "[b]"}{${inner}}` : inner;
        return [wid ? `\\mathrlap{${smash}}` : smash];
      }
      case "d":
        return this.delimited(e, pr, c);
      case "m":
        return [this.matrix(e, pr, "matrix", c)];
      case "eqArr": {
        const rows = this.rows(e, c);
        const env = rows.some((r) => /(?:^|[^\\])&/.test(r)) ? "aligned" : "gathered";
        return [`\\begin{${env}}${rows.join(" \\\\ ")}\\end{${env}}`];
      }
      // Properties, and what a tracked change took out.
      case "ctrlPr":
      case "argPr":
      case "del":
      case "moveFrom":
      case "bookmarkStart":
      case "bookmarkEnd":
      case "proofErr":
        return [];
      default:
        if (/Pr$|^comment/.test(local(e))) return [];
        this.lose(`the element ${local(e).slice(0, 30)} in a formula`);
        return this.pieces(e, c);
    }
  }

  private sup(s: string): string {
    return /^'+$/.test(s) ? s : `^${script(s)}`;
  }

  // ---------------------------------------------------------------- runs

  private run(r: XmlElement, c: Ctx): string[] {
    const pr = kids(r, "rPr").find((x) => kid(x, "sty") || kid(x, "scr") || kid(x, "nor") || kid(x, "lit") || kid(x, "brk"));
    let s = "";
    const out: string[] = [];
    if (kid(pr, "brk")) out.push(" \\\\\n");
    for (const k of kids(r)) {
      if (local(k) === "t" || local(k) === "delText") s += k.children.map((x) => (x.type === "text" ? x.value : "")).join("");
      else if (local(k) === "br") s += "\n";
      else if (local(k) === "tab") s += "\u2003";
      else if (local(k) === "sym") s += symbolChar(k);
    }
    // sx! A character put together from two (a letter and its accent) must not be taken apart below.
    s = s.normalize("NFC").replace(NOTHING, "");
    if (!s) return out;
    const sty = attr(kid(pr, "sty"), "val");
    const scr = attr(kid(pr, "scr"), "val");
    const color = kids(r, "rPr").map((x) => attr(kid(x, "color"), "val")).find((v) => v && /^[0-9a-f]{6}$/i.test(v) && !/^0{6}$/.test(v));
    let parts: string[];
    if (on(kid(pr, "nor"))) parts = this.plainText(s);
    else parts = this.letters(s, sty, scr, c);
    if (color) parts = [`\\textcolor[HTML]{${color.toUpperCase()}}{${glue(parts)}}`];
    return [...out, ...parts];
  }

  /** Words in the text's own face; spaces of its own around them are kept inside. */
  private plainText(s: string): string[] {
    if (/^[\u2002-\u200a\u205f]+$/.test(s)) return this.letters(s, undefined, undefined, { disp: false, arr: false });
    return [`\\text{${words(s.replace(/[\u2002-\u200a\u205f\n]/g, " "))}}`];
  }

  private letters(s: string, sty: string | undefined, scr: string | undefined, c: Ctx): string[] {
    const out: string[] = [];
    const face = { fraktur: "\\mathfrak", script: "\\mathcal", "double-struck": "\\mathbb", "sans-serif": "\\mathsf", monospace: "\\mathtt" }[scr ?? ""] ?? (sty === "b" ? "\\mathbf" : sty === "bi" ? "\\boldsymbol" : sty === "p" ? "\\mathrm" : "");
    // A name of a function on its own: \sin, \lim.
    const name = s.trim();
    if (face === "\\mathrm" && OPERATORS.has(name)) return [operator(name, false)];
    // Words typed in an upright run ("if x is even") are text.
    if (face === "\\mathrm" && /[A-Za-z]{2,}\s+[A-Za-z]|^\s+[A-Za-z]{2,}\s+$/.test(s)) return [`\\text{${words(s)}}`];
    const chars = [...s];
    for (let k = 0; k < chars.length; ) {
      const ch = chars[k]!;
      const { c: plain, font } = plainLetter(ch);
      const own = font ? ALPHABETS[font] : face;
      if (/^[A-Za-z0-9]$/.test(plain) || /^[\u0391-\u03c9\u03d1\u03d5\u03d6\u03f0\u03f1\u03f5]$/.test(plain)) {
        // Letters of one alphabet share its command.
        let run = "";
        const greek = !/^[A-Za-z0-9]$/.test(plain);
        const parts: string[] = [];
        for (; k < chars.length; k++) {
          const p = plainLetter(chars[k]!);
          if ((p.font ? ALPHABETS[p.font] : face) !== own || !(/^[A-Za-z0-9]$/.test(p.c) || (greek && COMMANDS.has(p.c) && /^[\u0391-\u03f5]$/.test(p.c)))) break;
          const t = /^[A-Za-z0-9]$/.test(p.c) ? p.c : (COMMANDS.get(p.c) ?? p.c);
          parts.push(t);
          run += p.c;
        }
        if (!parts.length) {
          out.push(`\\text{${plain}}`);
          k++;
          continue;
        }
        const tex = glue(parts);
        // Upright digits and capital Greek are what TeX does anyway.
        const usual = !own || (own === "\\mathrm" && /^[0-9\u0391-\u03a9]+$/.test(run)) || (own === "\\boldsymbol" && !run);
        out.push(usual ? tex : `${greek && own === "\\mathbf" ? "\\boldsymbol" : own}{${tex}}`);
        continue;
      }
      k++;
      if (chars[k] === "\u0338") {
        k++;
        out.push(` \\not${symbol(plain)} `);
        continue;
      }
      if (plain === "\n") out.push(" \\\\\n");
      else if (/\s/.test(plain) && !COMMANDS.has(plain)) continue;
      else if (plain === "&" && c.arr) out.push(" &");
      else if (plain === "\u2003" && chars[k] === "\u2003") {
        k++;
        out.push(" \\qquad ");
      } else {
        const bold = own === "\\mathbf" || own === "\\boldsymbol";
        const t = bold ? `\\boldsymbol{${symbol(plain)}}` : symbol(plain);
        const cls = SPACED.get(plain);
        if (cls === "punct") out.push(/[0-9]/.test(chars[k] ?? "") ? t : `${t} `);
        else if (cls) {
          // A sign at the start, or after another one, belongs to what follows it.
          const before = out.length ? out[out.length - 1]! : this.prev;
          out.push(cls === "bin" && (!before || /[=<>(,&+\-]\s*$|\\(?:[lg]e|to|in|cdot|times)\s*$/.test(before)) ? t : ` ${t} `);
        } else out.push(t);
      }
    }
    return out;
  }

  // ---------------------------------------------------------------- structures

  private fraction(e: XmlElement, pr: XmlElement | undefined, c: Ctx): string {
    const inner: Ctx = { ...c, disp: false, arr: false };
    const num = this.arg(e, "num", inner);
    const den = this.arg(e, "den", inner);
    switch (attr(kid(pr, "type"), "val")) {
      case "noBar":
        return `\\genfrac{}{}{0pt}{}{${num}}{${den}}`;
      case "lin":
      case "skw":
        return `${base(num)}/${base(den)}`;
      default:
        return `\\frac{${num}}{${den}}`;
    }
  }

  private nary(e: XmlElement, pr: XmlElement | undefined, c: Ctx): string[] {
    const chr = attr(kid(pr, "chr"), "val") ?? "∫";
    const name = COMMANDS.get(chr) ?? chr;
    const big = [...MATH_SYMBOLS].find(([n, s]) => s.big && s.text === chr && n.startsWith("\\"));
    // The ring over \oiint is drawn in TeX, so its sign is not in the table of symbols.
    const op = big ? big[0] : chr === "\u222f" ? "\\oiint" : `\\mathop{${name}}`;
    const integral = big ? big[1].limits !== "display" : /[∫-∳]/.test(chr);
    const over = attr(kid(pr, "limLoc"), "val") === "undOvr" || (kid(pr, "limLoc") === undefined && !integral && c.disp);
    const small: Ctx = { ...c, disp: false };
    const sub = on(kid(pr, "subHide")) ? "" : this.arg(e, "sub", small);
    const sup = on(kid(pr, "supHide")) ? "" : this.arg(e, "sup", small);
    const usual = !integral && c.disp;
    const where = !sub && !sup ? "" : over === usual ? "" : over ? "\\limits" : "\\nolimits";
    const scripts = `${sub ? `_${script(sub)}` : ""}${sup ? `^${script(sup)}` : ""}`;
    return [`${op}${where}${scripts}`, " ", this.arg(e, "e", c)];
  }

  private func(e: XmlElement, c: Ctx): string[] {
    const inner = this.arg(e, "e", c);
    return [this.functionName(kid(e, "fName"), c), /^[A-Za-z\\]/.test(inner) ? " " : "", inner];
  }

  /** \sin, \lim_{x \to 0}, \operatorname{...}. */
  private functionName(e: XmlElement | undefined, c: Ctx): string {
    const only = kids(e).filter((k) => local(k) !== "ctrlPr");
    const first = only[0];
    if (only.length === 1 && first) {
      const small: Ctx = { ...c, disp: false };
      const name = local(first);
      if (name === "limLow" || name === "limUpp") {
        const f = this.functionName(kid(first, "e"), c);
        return `${f}${c.disp || /[_^]|\\limits/.test(f) ? "" : "\\limits"}${name === "limLow" ? "_" : "^"}${script(this.arg(first, "lim", small))}`;
      }
      if (name === "sSub" || name === "sSup" || name === "sSubSup")
        return `${this.functionName(kid(first, "e"), c)}${c.disp && LIMITED.has(rawText(kid(first, "e"))) ? "\\nolimits" : ""}${name === "sSup" ? "" : `_${script(this.arg(first, "sub", small))}`}${name === "sSub" ? "" : this.sup(this.arg(first, "sup", small))}`;
    }
    if (only.length && only.every((k) => local(k) === "r")) {
      const text = only.flatMap((r) => kids(r, "t")).flatMap((t) => t.children.map((x) => (x.type === "text" ? x.value : ""))).join("").replace(NOTHING, "").replace(/[\u2006\u2009\u00a0]/g, " ").trim();
      if (OPERATORS.has(text)) return operator(text, false);
      const under = e?.parent && /^lim/.test(local(e.parent));
      if (/^[A-Za-z][A-Za-z ]*$/.test(text)) return operator(text, !!under);
    }
    return this.list(e, c);
  }

  /** Something above or below a base: a function's limits, a brace's label, \underset. */
  private limits(e: XmlElement, c: Ctx): string {
    const low = local(e) === "limLow";
    const small: Ctx = { ...c, disp: false };
    const lim = this.arg(e, "lim", small);
    const at = kids(kid(e, "e")).filter((k) => local(k) !== "ctrlPr");
    let b = at[0];
    // The base may carry the other limit.
    while (at.length === 1 && b && /^lim(?:Low|Upp)$/.test(local(b))) b = kids(kid(b, "e"))[0];
    const inner = at.length === 1 && b && b !== at[0] ? this.limits(at[0]!, c) : this.arg(e, "e", c);
    if (at.length === 1 && b) {
      const chr = attr(kid(b, "groupChrPr", "chr"), "val") ?? "\u23df";
      if (local(b) === "groupChr" && /[\u23de\u23df︷︸]/.test(chr)) return `${inner}${low ? "_" : "^"}${script(lim)}`;
      if (local(b) === "r" && /^\\(?:[a-z]+|operatorname\*\{[^}]*\})(?:[_^](?:\{.*\}|.))?$/i.test(inner) && (OPERATORS.has(rawText(b)) || inner.startsWith("\\operatorname*"))) return `${inner}${low ? "_" : "^"}${script(lim)}`;
    }
    return `${low ? "\\underset" : "\\overset"}{${lim}}{${inner}}`;
  }

  /** \xrightarrow[below]{above}: an arrow stretched along its text. */
  private arrow(e: XmlElement, c: Ctx): string | undefined {
    const below = local(e) === "limLow" ? this.arg(e, "lim", c) : undefined;
    const g = below === undefined ? e : kids(kid(e, "e"))[0];
    if (!g || local(g) !== "groupChr") return undefined;
    const pr = kid(g, "groupChrPr");
    const name = XARROWS[attr(kid(pr, "chr"), "val") ?? ""];
    if (!name) return undefined;
    const text = this.arg(g, "e", c);
    // The text stands above the arrow when the arrow is at the bottom.
    if (attr(kid(pr, "pos"), "val") === "top") return ` ${name}[${text}]{} `;
    return ` ${name}${below ? `[${below}]` : ""}{${text}} `;
  }

  private delimited(e: XmlElement, pr: XmlElement | undefined, c: Ctx): string[] {
    const mark = (name: string, usual: string): string => (kid(pr, name) ? (attr(kid(pr, name), "val") ?? "") : usual);
    const l = mark("begChr", "(");
    const r = mark("endChr", ")");
    const args = kids(e, "e");
    const only = args.length === 1 ? kids(args[0]).filter((k) => local(k) !== "ctrlPr") : [];
    if (only.length === 1) {
      const x = only[0]!;
      if (local(x) === "m") {
        if (MATRICES[l + r]) return [this.matrix(x, kid(x, "mPr"), MATRICES[l + r]!, c)];
        if (l === "{" && !r && this.aligns(kid(x, "mPr"), 1).every((a) => a === "l")) return [this.matrix(x, kid(x, "mPr"), "cases", c)];
      }
      if (local(x) === "eqArr" && l === "{" && !r) return [`\\begin{cases}${this.rows(x, { ...c, disp: false }).join(" \\\\ ")}\\end{cases}`];
      if (local(x) === "f" && attr(kid(x, "fPr", "type"), "val") === "noBar" && l === "(" && r === ")") {
        const inner: Ctx = { ...c, disp: false, arr: false };
        return [`\\binom{${this.arg(x, "num", inner)}}{${this.arg(x, "den", inner)}}`];
      }
    }
    const inner = args.map((a) => this.list(a, { ...c, arr: false }));
    const sep = mark("sepChr", "|");
    const fence = (s: string): string | undefined => (s === "" ? "." : (FENCES[s] ?? (COMMANDS.has(s) || s.length > 2 ? undefined : undefined)));
    const L = fence(l);
    const R = fence(r);
    // A delimiter TeX cannot stretch is written as a character.
    const low = !this.o.fences && inner.every((s) => !/\\(?:d?frac|binom|genfrac|begin|sqrt|sum|prod|int|overset|underset|(?:over|under)brace|left|bigcup|bigcap|lim)\b|[\^_]\{?[^{}]*[\^_]/.test(s)) && l !== "" && r !== "";
    if (low || L === undefined || R === undefined) return [`${symbol(l, true)}`, inner.join(sep === "|" ? " \\mid " : sep ? `${symbol(sep)} ` : ""), `${symbol(r, true)}`].filter(Boolean);
    const between = fence(sep);
    return [glue([`\\left${L}`, inner.join(!sep ? "" : between ? ` \\middle${between}${/[a-z]$/.test(between) ? " " : ""} ` : symbol(sep)), `\\right${R}`])];
  }

  private aligns(pr: XmlElement | undefined, least: number): string[] {
    const out: string[] = [];
    for (const mc of kids(kid(pr, "mcs"), "mc")) {
      const n = Math.min(64, Math.max(1, Math.floor(Number(attr(kid(mc, "mcPr", "count"), "val") ?? 1)) || 1));
      const jc = attr(kid(mc, "mcPr", "mcJc"), "val");
      for (let k = 0; k < n && out.length < 256; k++) out.push(jc === "left" ? "l" : jc === "right" ? "r" : "c");
    }
    while (out.length < least) out.push("c");
    return out;
  }

  private matrix(e: XmlElement, pr: XmlElement | undefined, env: string, c: Ctx): string {
    const inner: Ctx = { ...c, disp: false, arr: false };
    const rows = kids(e, "mr").map((r) => kids(r, "e").map((x) => this.list(x, inner)));
    const cols = Math.max(1, ...rows.map((r) => r.length));
    const aligns = this.aligns(pr, cols).slice(0, cols);
    const body = rows.map((r) => r.join(" & ")).join(" \\\\ ");
    const at = attr(kid(pr, "baseJc"), "val");
    const opt = at === "top" ? "[t]" : at === "bot" || at === "bottom" ? "[b]" : "";
    if (env === "cases" || (!opt && aligns.every((a) => a === "c"))) return `\\begin{${env}}${body}\\end{${env}}`;
    const [l, r] = Object.entries(MATRICES).find(([, n]) => n === env)?.[0] ?? ["", ""];
    const array = `\\begin{array}${opt}{${aligns.join("")}}${body}\\end{array}`;
    return l ? `\\left${FENCES[l]}${array}\\right${FENCES[r!]}` : array;
  }
}

const rawText = (e: XmlElement | undefined): string => deep(e, "t").flatMap((t) => t.children.map((x) => (x.type === "text" ? x.value : ""))).join("").trim();

/** \name for the functions TeX knows, \operatorname for the others. */
function operator(name: string, limits: boolean): string {
  for (const [command, [text]] of NAMED_OPS) if (text === name) return command;
  return `\\operatorname${limits ? "*" : ""}{${name.replace(/ /g, "\\,")}}`;
}

/** One character as TeX. */
function symbol(c: string, fence = false): string {
  if (!c) return "";
  if (fence && FENCES[c]) return FENCES[c]!;
  const name = COMMANDS.get(c);
  if (name) return name;
  if (/^[\x21-\x7e]$/.test(c)) return c;
  // Letters TeX's formulas don't have (é, ж, 数) are words.
  return /\p{L}|\p{M}|\p{N}/u.test(c) || !/\p{S}|\p{P}/u.test(c) ? `\\text{${words(c)}}` : c;
}

/** The character of a w:sym in the Symbol font (its private-use code is the code in that font). */
export function symbolChar(e: XmlElement): string {
  const code = parseInt(attr(e, "char") ?? "", 16);
  if (!Number.isFinite(code)) return "";
  const low = code & 0xff;
  if (/^symbol$/i.test(attr(e, "font") ?? "")) return SYMBOL_FONT[low] ?? "";
  if (/wingdings/i.test(attr(e, "font") ?? "")) return { 0xfc: "\u2713", 0xfe: "\u2612", 0xa8: "\u2610", 0x6f: "\u2610", 0xe0: "\u2192", 0xa7: "\u25aa", 0xfb: "\u2717", 0x4a: "\u263a" }[low] ?? "";
  return code >= 0xe000 && code <= 0xf8ff ? "" : code > 31 && code <= 0xffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCharCode(code) : "";
}

const SYMBOL_FONT: Record<number, string> = Object.fromEntries(
  (
    [
      [0x22, "∀"], [0x24, "∃"], [0x27, "∋"], [0x2a, "∗"], [0x2d, "−"], [0x40, "≅"],
      [0x5c, "∴"], [0x5e, "⊥"], [0xa1, "ϒ"], [0xa2, "′"], [0xa3, "≤"], [0xa4, "/"], [0xa5, "∞"], [0xa6, "ƒ"], [0xab, "↔"], [0xac, "←"], [0xad, "↑"], [0xae, "→"], [0xaf, "↓"],
      [0xb0, "°"], [0xb1, "±"], [0xb2, "″"], [0xb3, "≥"], [0xb4, "×"], [0xb5, "∝"], [0xb6, "∂"], [0xb7, "•"], [0xb8, "÷"], [0xb9, "≠"], [0xba, "≡"], [0xbb, "≈"], [0xbc, "…"],
      [0xc0, "ℵ"], [0xc4, "⊗"], [0xc5, "⊕"], [0xc6, "∅"], [0xc7, "∩"], [0xc8, "∪"], [0xc9, "⊃"], [0xca, "⊇"], [0xcb, "⊄"], [0xcc, "⊂"], [0xcd, "⊆"], [0xce, "∈"], [0xcf, "∉"],
      [0xd0, "∠"], [0xd1, "∇"], [0xd5, "∏"], [0xd6, "√"], [0xd7, "⋅"], [0xd8, "¬"], [0xd9, "∧"], [0xda, "∨"], [0xdb, "⇔"], [0xdc, "⇐"], [0xdd, "⇑"], [0xde, "⇒"], [0xdf, "⇓"], [0xe5, "∑"], [0xf2, "∫"],
    ] as [number, string][]
  ).concat(
    [..."ΑΒΧΔΕΦΓΗΙϑΚΛΜΝΟΠΘΡΣΤΥςΩΞΨΖ"].map((c, k): [number, string] => [0x41 + k, c]),
    [..."αβχδεφγηιϕκλμνοπθρστυϖωξψζ"].map((c, k): [number, string] => [0x61 + k, c]),
    [...Array(10).keys()].map((k): [number, string] => [0x30 + k, String(k)]),
    [..." !#%&()+,./:;<=>?[]{|}_"].map((c): [number, string] => [c.charCodeAt(0), c]),
  ),
);
