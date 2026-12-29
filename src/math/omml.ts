/**
 * LaTeX math to Office Math Markup (OMML), so formulas in Word and PowerPoint are native
 * equations that can be edited. It reads the same parsed tree the MathML writer reads and follows
 * ECMA-376 part 1, section 22.1; text is left to Word's own conventions (letters italic, digits
 * and operators upright, spacing round operators), so an edited formula behaves like a typed one.
 *
 * It does not lay anything out, and it does not place equation numbers at the margin: `omml`
 * appends them, `ommlDisplay` hands them to the writer. What OMML cannot say (rules inside an
 * array, a raised box, a background) is written in its nearest form and reported as OFF002.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import type { Color } from "../layout/types.js";
import { el, xmlText } from "../ooxml/xml.js";
import type { MathOptions } from "./api.js";
import type { ArrayNode, Dim, Formula, MathList, MathNode, SymNode, TagSpec, TextItem } from "./ast.js";
import { parseMath } from "./index.js";
import { NEGATED } from "./mathml.js";
import type { SymDef } from "./symbols.js";

/** What a run of a formula needs beyond OMML's own properties, for the format it goes into. */
export interface OmmlRun {
  /** "RRGGBB". */
  color?: string;
  /** Set for \text{...}: words in the paragraph's own face. */
  text?: boolean;
  bold?: boolean;
  italic?: boolean;
}

export interface OmmlOptions extends Pick<MathOptions, "display" | "macros" | "diagnostics" | "pos" | "tags"> {
  /**
   * The run properties of the host format (`<w:rPr>` in Word, `<a:rPr>` in PowerPoint) for a run, or "".
   * Without it colours are left out, since OMML has none of its own.
   */
  run?: (r: OmmlRun) => string;
}

/** One row of a display whose rows are numbered one by one. */
export interface OmmlLine {
  /** The content of an `<m:oMath>` for each column. */
  cells: string[];
  tag?: string;
  /** \intertext before the row. */
  before?: string;
  /** Rough width of each cell in ems, for sizing columns. */
  widths: number[];
}

export interface OmmlDisplay {
  /** The content of one `<m:oMath>` holding the whole display. */
  math: string;
  /** The number of the whole display, with its parentheses. */
  tag?: string;
  /** Rows with numbers of their own, when there are any; `aligns` has the alignment of each column. */
  lines?: OmmlLine[];
  aligns?: ("left" | "center" | "right")[];
}

/** An empty argument shows as a dotted box in Word; a zero-width space does not. */
const EMPTY = "<m:r><m:t>\u200b</m:t></m:r>";
/** Operands taken into the operator before them are nested; past this depth they follow it instead. */
const MAX_NEST = 24;

/** Spacing accents for MathML to the combining marks OMML's accents take. */
const ACCENT: Record<string, string> = {
  "^": "\u0302",
  "ˇ": "\u030c",
  "~": "\u0303",
  "´": "\u0301",
  "`": "\u0300",
  "˙": "\u0307",
  "¨": "\u0308",
  "˘": "\u0306",
  "¯": "\u0305",
  "→": "\u20d7",
  "˚": "\u030a",
};
const ARROW_ACCENT: Record<string, string> = { "→": "\u20d7", "←": "\u20d6", "↔": "\u20e1", "⇀": "\u20d1", "↼": "\u20d0" };

/** Unicode spaces by width in ems, widest first. */
const SPACES: [number, string][] = [[1, "\u2003"], [0.5, "\u2002"], [1 / 3, "\u2004"], [0.25, "\u2005"], [2 / 9, "\u205f"], [1 / 6, "\u2006"], [0.1, "\u200a"]];

interface Ctx {
  /** Display style: big operators take their limits above and below. */
  disp: boolean;
  /** Inside an equation array, where "&" is an alignment mark. */
  arr: boolean;
  color?: Color;
  nest: number;
}

interface Style {
  scr?: "script" | "fraktur" | "double-struck" | "sans-serif" | "monospace";
  sty?: "p" | "b" | "i" | "bi";
  nor?: boolean;
  bold?: boolean;
  italic?: boolean;
}

const hex = (c: Color): string => c.map((x) => Math.round(Math.max(0, Math.min(1, x)) * 255).toString(16).padStart(2, "0")).join("").toUpperCase();

/** Collects elements, joining neighbouring runs that look the same, as Word keeps them. */
class Out {
  private parts: string[] = [];
  private style: Style | undefined;
  private key = "";
  private buf = "";

  constructor(
    private readonly w: OmmlWriter,
    private readonly ctx: Ctx,
  ) {}

  text(s: string, style: Style = {}, color = this.ctx.color): void {
    if (!s) return;
    const key = JSON.stringify([style, color]);
    if (key !== this.key) this.flush();
    this.key = key;
    this.style = style;
    this.color = color;
    this.buf += this.ctx.arr ? s.replace(/&/g, "\uff06") : s;
  }

  private color: Color | undefined;

  /** The alignment mark of an equation array. */
  mark(): void {
    this.flush();
    this.parts.push("<m:r><m:t>&amp;</m:t></m:r>");
  }

  xml(s: string): void {
    this.flush();
    this.parts.push(s);
  }

  private flush(): void {
    if (this.buf) this.parts.push(this.w.run(this.buf, this.style!, this.color));
    this.buf = this.key = "";
  }

  get length(): number {
    return this.parts.length + (this.buf ? 1 : 0);
  }

  done(): string {
    this.flush();
    return this.parts.join("");
  }
}

class OmmlWriter {
  private readonly noted = new Set<string>();

  constructor(private readonly o: OmmlOptions) {}

  /** Reports a construct that OMML has no equivalent for, once per formula. */
  private note(what: string, instead: string): void {
    if (this.noted.has(what)) return;
    this.noted.add(what);
    this.o.diagnostics.add("OFF002", `Formula: ${what} cannot be written as an Office equation; ${instead}`, this.o.pos);
  }

  run(s: string, st: Style, color: Color | undefined): string {
    const props = [
      st.nor ? "<m:nor/>" : "",
      st.scr ? el("m:scr", { "m:val": st.scr }) : "",
      st.sty ? el("m:sty", { "m:val": st.sty }) : "",
    ].join("");
    const host = this.o.run?.({ color: color && hex(color), text: st.nor, bold: st.bold, italic: st.italic }) ?? "";
    const space = /^\s|\s$/.test(s) ? ' xml:space="preserve"' : "";
    return `<m:r>${props ? `<m:rPr>${props}</m:rPr>` : ""}${host}<m:t${space}>${xmlText(s)}</m:t></m:r>`;
  }

  /** `<m:xPr>` with its parts, and the colour of what the structure itself draws (bars, delimiters). */
  private pr(name: string, props: string, c: Ctx): string {
    const host = c.color && this.o.run ? this.o.run({ color: hex(c.color) }) : "";
    const body = props + (host ? `<m:ctrlPr>${host}</m:ctrlPr>` : "");
    return body ? `<m:${name}>${body}</m:${name}>` : "";
  }

  /** An argument: `<m:e>`, `<m:sub>` ... never left empty. */
  private arg(name: string, content: string): string {
    return `<m:${name}>${content || EMPTY}</m:${name}>`;
  }

  // ------------------------------------------------------------ lists

  list(list: MathList, c: Ctx): string {
    const out = new Out(this, c);
    this.items(list, 0, list.length, c, out);
    return out.done();
  }

  /** Script-size arguments: limits go beside their operators there. */
  private small(list: MathList | null, c: Ctx): string {
    return list ? this.list(list, { ...c, disp: false }) : "";
  }

  private items(list: MathList, from: number, to: number, ctx: Ctx, out: Out): void {
    let c = ctx;
    for (let i = from; i < to; i++) {
      const n = list[i]!;
      if (n.type === "style") {
        c = { ...c, disp: n.style === "display" };
        continue;
      }
      const op = closedSurface(n.type === "op" ? n : n.type === "supsub" && n.base?.type === "op" ? n.base : undefined);
      if (op && (op.sym?.big || op.name !== undefined || op.body)) {
        // What the operator applies to goes inside its element, as when a formula is typed in Word.
        const end = c.nest < MAX_NEST ? operandEnd(list, i + 1, to, !op.sym) : i + 1;
        const scripts = n.type === "supsub" ? n : undefined;
        const oc: Ctx = { ...c, color: n.color ?? op.color ?? c.color };
        let start = i + 1;
        while (start < end && list[start]!.type === "space") start++;
        const operand = () => {
          const inner = new Out(this, { ...c, nest: c.nest + 1 });
          this.items(list, start, end, { ...c, nest: c.nest + 1 }, inner);
          return inner.done();
        };
        if (op.sym?.big) {
          out.xml(this.nary(op.sym, op.limits, scripts?.sub ?? null, scripts?.sup ?? null, start < end ? operand() : "", oc));
        } else {
          const name = this.opName(op, scripts, oc);
          if (start < end) out.xml(`<m:func>${this.pr("funcPr", "", oc)}<m:fName>${name}</m:fName>${this.arg("e", operand())}</m:func>`);
          else {
            out.xml(name);
            continue;
          }
        }
        i = Math.max(i, end - 1);
        continue;
      }
      if (n.type === "supsub" && (!n.base || (n.base.type === "group" && !n.base.body.length)) && i + 1 < to && list[i + 1]!.type !== "space") {
        const next = list[i + 1]!;
        if (next.type === "sym" ? next.cls === "ord" : next.type === "group" || next.type === "supsub") {
          // {}^{14}_{6}C: scripts in front of what follows.
          const e = new Out(this, c);
          this.items(list, i + 1, i + 2, c, e);
          out.xml(`<m:sPre>${this.pr("sPrePr", "", c)}${this.arg("sub", this.small(n.sub, c))}${this.arg("sup", this.small(n.sup, c))}${this.arg("e", e.done())}</m:sPre>`);
          i++;
          continue;
        }
      }
      this.node(n, c, out);
    }
  }

  private nary(sym: SymDef, limits: "display" | "limits" | "nolimits", sub: MathList | null, sup: MathList | null, e: string, c: Ctx): string {
    const over = limits === "limits" || (limits === "display" && c.disp);
    const pr = this.pr(
      "naryPr",
      el("m:chr", { "m:val": sym.text }) + el("m:limLoc", { "m:val": over ? "undOvr" : "subSup" }) + (sub ? "" : '<m:subHide m:val="1"/>') + (sup ? "" : '<m:supHide m:val="1"/>'),
      c,
    );
    return `<m:nary>${pr}<m:sub>${sub ? this.small(sub, c) || EMPTY : ""}</m:sub><m:sup>${sup ? this.small(sup, c) || EMPTY : ""}</m:sup>${this.arg("e", e)}</m:nary>`;
  }

  /** \sin, \lim_{x \to 0}, \operatorname{...}: the name with its scripts or limits. */
  private opName(op: Extract<MathNode, { type: "op" }>, s: Extract<MathNode, { type: "supsub" }> | undefined, c: Ctx): string {
    const out = new Out(this, c);
    if (op.name !== undefined) out.text(op.name, { sty: "p" });
    else if (op.sym) out.text(op.sym.text);
    else this.items(op.body ?? [], 0, op.body?.length ?? 0, c, out);
    const base = out.done();
    if (!s) return base;
    const limits = op.limits === "limits" || (op.limits === "display" && c.disp);
    return limits ? this.limits(base, s.sub, s.sup, c) : this.scripts(base, s.sub, s.sup, c);
  }

  private limits(base: string, sub: MathList | null, sup: MathList | null, c: Ctx): string {
    let s = base || EMPTY;
    if (sub) s = `<m:limLow>${this.pr("limLowPr", "", c)}<m:e>${s}</m:e>${this.arg("lim", this.small(sub, c))}</m:limLow>`;
    if (sup) s = `<m:limUpp>${this.pr("limUppPr", "", c)}<m:e>${s}</m:e>${this.arg("lim", this.small(sup, c))}</m:limUpp>`;
    return s;
  }

  private scripts(base: string, sub: MathList | null, sup: MathList | null, c: Ctx): string {
    const e = this.arg("e", base);
    if (sub && sup) return `<m:sSubSup>${this.pr("sSubSupPr", "", c)}${e}${this.arg("sub", this.small(sub, c))}${this.arg("sup", this.small(sup, c))}</m:sSubSup>`;
    if (sup) return `<m:sSup>${this.pr("sSupPr", "", c)}${e}${this.arg("sup", this.small(sup, c))}</m:sSup>`;
    if (sub) return `<m:sSub>${this.pr("sSubPr", "", c)}${e}${this.arg("sub", this.small(sub, c))}</m:sSub>`;
    return base;
  }

  // ------------------------------------------------------------ nodes

  private one(n: MathNode, c: Ctx): string {
    const out = new Out(this, c);
    this.items([n], 0, 1, c, out);
    return out.done();
  }

  private sym(n: SymNode, c: Ctx, out: Out): void {
    const s = n.sym;
    const latin = /^[A-Za-z]$/.test(s.text);
    const letter = latin || /^[Α-Ωα-ω\u03d1\u03d5\u03d6\u03f0\u03f1\u03f5]$/.test(s.text);
    let st: Style = {};
    switch (n.font) {
      case undefined:
        // TeX sets capital Greek upright; Word would slant it.
        if (s.fam === "main" && /^[Α-Ω]$/.test(s.text)) st = { sty: "p" };
        break;
      case "rm":
        if (s.variable || letter) st = { sty: "p" };
        break;
      case "it":
        break;
      case "bf":
        if (s.variable || letter) st = { sty: "b" };
        break;
      case "sf":
        if (s.variable) st = { scr: "sans-serif", sty: "p" };
        break;
      case "tt":
        if (s.variable) st = { scr: "monospace", sty: "p" };
        break;
      case "cal":
      case "scr":
        if (latin) st = { scr: "script", sty: "p" };
        break;
      case "frak":
        if (latin) st = { scr: "fraktur", sty: "p" };
        break;
      case "bb":
        if (latin || /^\d$/.test(s.text)) st = { scr: "double-struck", sty: "p" };
        break;
      case "bsym":
        st = { sty: latin || (letter && s.fam === "mathI") ? "bi" : "b" };
        break;
    }
    out.text(s.text, st, c.color);
  }

  private node(n: MathNode, outer: Ctx, out: Out): void {
    const c: Ctx = n.color ? { ...outer, color: n.color } : outer;
    switch (n.type) {
      case "sym":
        this.sym(n, c, out);
        return;
      case "group": {
        // An operator made of several symbols keeps an operator's spacing in a box of its own.
        if ((n.cls === "bin" || n.cls === "rel") && n.body.length) {
          out.xml(`<m:box>${this.pr("boxPr", '<m:opEmu m:val="1"/>', c)}<m:e>${this.list(n.body, c) || EMPTY}</m:e></m:box>`);
          return;
        }
        if (c.color === outer.color) this.items(n.body, 0, n.body.length, c, out);
        else out.xml(this.list(n.body, c));
        return;
      }
      case "op":
        out.xml(this.opName(n, undefined, c));
        return;
      case "supsub":
        out.xml(this.supsub(n, c));
        return;
      case "frac": {
        const inner: Ctx = { ...c, disp: n.style === "display" };
        const f = `<m:f>${this.pr("fPr", n.thickness?.v === 0 ? '<m:type m:val="noBar"/>' : "", c)}${this.arg("num", this.list(n.num, inner))}${this.arg("den", this.list(n.den, inner))}</m:f>`;
        out.xml(n.left || n.right ? this.delimited(n.left, n.right, [f], "", c) : f);
        return;
      }
      case "sqrt":
        out.xml(
          n.index?.length
            ? `<m:rad>${this.pr("radPr", "", c)}<m:deg>${this.small(n.index, c)}</m:deg>${this.arg("e", this.list(n.body, c))}</m:rad>`
            : `<m:rad>${this.pr("radPr", '<m:degHide m:val="1"/>', c)}<m:deg/>${this.arg("e", this.list(n.body, c))}</m:rad>`,
        );
        return;
      case "accent":
        out.xml(this.accent(ACCENT[n.accent.mml] ?? n.accent.mml, this.list(n.body, c), c));
        return;
      case "overline":
      case "underline":
        out.xml(`<m:bar>${this.pr("barPr", el("m:pos", { "m:val": n.type === "overline" ? "top" : "bot" }), c)}${this.arg("e", this.list(n.body, c))}</m:bar>`);
        return;
      case "brace":
        out.xml(this.groupChr(n.over ? "⏞" : "⏟", n.over, this.list(n.body, c), c));
        return;
      case "arrowacc": {
        const e = this.list(n.body, c);
        const chr = ARROW_ACCENT[n.arrow.text];
        out.xml(n.over && chr ? this.accent(chr, e, c) : this.groupChr(n.arrow.text, n.over, e, c));
        return;
      }
      case "leftright": {
        // \middle delimiters of one kind are OMML's separators; mixed ones are plain characters.
        const parts: MathList[] = [[]];
        const seps = new Set<string>();
        for (const x of n.body) {
          if (x.type === "middle") {
            seps.add(x.delim?.text ?? "");
            parts.push([]);
          } else parts[parts.length - 1]!.push(x);
        }
        if (seps.size > 1) out.xml(this.delimited(n.left, n.right, [this.list(n.body, c)], "", c));
        else out.xml(this.delimited(n.left, n.right, parts.map((p) => this.list(p, c)), [...seps][0] ?? "", c, seps.size > 0));
        return;
      }
      case "middle":
      case "big":
        if (n.delim) out.text(n.delim.text, {}, c.color);
        return;
      case "text":
        this.text(n.body, c, out);
        return;
      case "space":
        out.text(spaces(n.dim), {}, undefined);
        return;
      case "style":
      case "penalty":
        return;
      case "phantom":
        out.xml(`<m:phant>${this.pr("phantPr", `<m:show m:val="0"/>${n.h ? "" : '<m:zeroWid m:val="1"/>'}${n.v ? "" : '<m:zeroAsc m:val="1"/><m:zeroDesc m:val="1"/>'}`, c)}${this.arg("e", this.list(n.body, c))}</m:phant>`);
        return;
      case "smash":
        out.xml(`<m:phant>${this.pr("phantPr", `<m:show m:val="1"/>${n.top ? '<m:zeroAsc m:val="1"/>' : ""}${n.bottom ? '<m:zeroDesc m:val="1"/>' : ""}`, c)}${this.arg("e", this.list(n.body, c))}</m:phant>`);
        return;
      case "lap":
        out.xml(`<m:phant>${this.pr("phantPr", '<m:show m:val="1"/><m:zeroWid m:val="1"/>', c)}${this.arg("e", this.list(n.body, c))}</m:phant>`);
        return;
      case "cancel":
        out.xml(this.border(`${n.strike !== "\\" ? '<m:strikeBLTR m:val="1"/>' : ""}${n.strike !== "/" ? '<m:strikeTLBR m:val="1"/>' : ""}`, false, this.list(n.body, c), c));
        return;
      case "boxed":
        if (n.fill) this.note("a background color behind part of a formula", "the part is shown without it");
        out.xml(n.frameless ? this.list(n.body, c) : this.border("", true, this.list(n.body, c), c));
        return;
      case "array":
        out.xml(this.array(n, c));
        return;
      case "not": {
        const b = n.body;
        if (b?.type === "sym") out.text(NEGATED[b.sym.text] ?? `${b.sym.text}\u0338`, {}, c.color);
        else if (b) out.xml(this.border('<m:strikeBLTR m:val="1"/>', false, this.one(b, c), c));
        else out.text("\u29f8", {}, c.color);
        return;
      }
      case "xarrow": {
        const arrow = (over: boolean, e: string) => this.groupChr(n.arrow.text, over, e, c, over ? "top" : "bot");
        let s: string;
        // The arrow is a character stretched under the text above it (or over the text below).
        if (n.above) {
          s = arrow(false, this.small(n.above, c));
          if (n.below) s = `<m:limLow><m:e>${s}</m:e>${this.arg("lim", this.small(n.below, c))}</m:limLow>`;
        } else if (n.below) s = arrow(true, this.small(n.below, c));
        else s = this.run(n.arrow.text, {}, c.color);
        out.xml(`<m:box><m:boxPr><m:opEmu m:val="1"/></m:boxPr><m:e>${s}</m:e></m:box>`);
        return;
      }
      case "stack": {
        const dots = n.over?.every((x) => x.type === "sym" && x.sym.text === ".") ? n.over.length : 0;
        if (!n.under && (dots === 3 || dots === 4)) {
          out.xml(this.accent(dots === 3 ? "\u20db" : "\u20dc", this.list(n.base, c), c));
          return;
        }
        const s = this.limits(this.list(n.base, c), n.under, n.over, c);
        out.xml(n.cls === "rel" || n.cls === "bin" ? `<m:box><m:boxPr><m:opEmu m:val="1"/></m:boxPr><m:e>${s}</m:e></m:box>` : s);
        return;
      }
      case "rule":
        // A rule of no width is a strut: it only holds height.
        if (n.width.v > 0 && n.height.v > 0) {
          this.note("a rule (\\rule)", "a dash stands for it");
          out.text("\u2015", {}, c.color);
        }
        return;
      case "raise":
        this.note("text raised or lowered by a length (\\raisebox)", "it is shown on the baseline");
        out.xml(this.list(n.body, c));
        return;
    }
  }

  private supsub(n: Extract<MathNode, { type: "supsub" }>, c: Ctx): string {
    const b = n.base;
    if (b?.type === "op") return this.opName(b, n, c);
    const base = b ? this.one(b, c) : "";
    if (b && (b.type === "brace" || b.type === "stack" || b.type === "xarrow")) return this.limits(base, n.sub, n.sup, c);
    return this.scripts(base, n.sub, n.sup, c);
  }

  private accent(chr: string, e: string, c: Ctx): string {
    return `<m:acc>${this.pr("accPr", el("m:chr", { "m:val": chr }), c)}${this.arg("e", e)}</m:acc>`;
  }

  private groupChr(chr: string, over: boolean, e: string, c: Ctx, vert: "top" | "bot" = over ? "bot" : "top"): string {
    return `<m:groupChr>${this.pr("groupChrPr", el("m:chr", { "m:val": chr }) + el("m:pos", { "m:val": over ? "top" : "bot" }) + el("m:vertJc", { "m:val": vert }), c)}${this.arg("e", e)}</m:groupChr>`;
  }

  private border(strikes: string, frame: boolean, e: string, c: Ctx): string {
    const hide = frame ? "" : ["Top", "Bot", "Left", "Right"].map((s) => `<m:hide${s} m:val="1"/>`).join("");
    return `<m:borderBox>${this.pr("borderBoxPr", hide + strikes, c)}${this.arg("e", e)}</m:borderBox>`;
  }

  private delimited(l: SymDef | null, r: SymDef | null, parts: string[], sep: string, c: Ctx, hasSep = false): string {
    const pr = el("m:begChr", { "m:val": l?.text ?? "" }) + (hasSep ? el("m:sepChr", { "m:val": sep }) : "") + el("m:endChr", { "m:val": r?.text ?? "" });
    return `<m:d>${this.pr("dPr", pr, c)}${parts.map((p) => this.arg("e", p)).join("")}</m:d>`;
  }

  text(items: readonly TextItem[], c: Ctx, out: Out): void {
    for (const it of items) {
      const color = it.color ?? c.color;
      switch (it.k) {
        case "chars": {
          const f = it.font;
          // Bold and italic words use OMML's own styles, so they hold in any host format.
          if (f.family !== "rm") out.text(it.s, { scr: f.family === "sf" ? "sans-serif" : "monospace", sty: f.bold ? "b" : "p" }, color);
          else if (f.bold || f.italic) out.text(it.s, { sty: f.bold ? (f.italic ? "bi" : "b") : "i", bold: f.bold, italic: f.italic }, color);
          else out.text(it.s, { nor: true }, color);
          break;
        }
        case "space":
          if (it.dim) out.text(spaces(it.dim), { nor: true }, color);
          else out.text(" ", { nor: true }, color);
          break;
        case "math":
          out.xml(this.list(it.body, { ...c, disp: false, color }));
          break;
        case "accent":
          out.text((it.base + it.mark).normalize("NFC"), { nor: true }, color);
          break;
      }
    }
  }

  // ------------------------------------------------------------ arrays

  /** `ends` is text put after each row: equation numbers, when they go into the formula itself. */
  array(n: ArrayNode, c: Ctx, ends: string[] = []): string {
    const ncols = columns(n);
    if (n.kind === "matrix" || n.kind === "array" || n.kind === "cases" || n.kind === "smallmatrix") {
      const rules = n.cols?.some((x) => x.lines) || n.trailingLines || n.hlinesBelow || n.rows.some((r) => r.hlines);
      if (rules) this.note("lines between the columns or rows of an array", "the array is shown without them");
      const inner: Ctx = { ...c, disp: n.style === "display", arr: false };
      // Runs of columns with one alignment share an <m:mc>.
      const mcs: string[] = [];
      const aligns = columnAligns(n, ncols);
      for (let i = 0; i < ncols; ) {
        let j = i;
        while (j < ncols && aligns[j] === aligns[i]) j++;
        // sx: Word takes at most 64 columns; wider ones are cut into groups that still add up.
        mcs.push(`<m:mc><m:mcPr>${el("m:count", { "m:val": j - i })}${el("m:mcJc", { "m:val": aligns[i]! })}</m:mcPr></m:mc>`);
        i = j;
      }
      const base = n.vpos === "t" ? '<m:baseJc m:val="top"/>' : n.vpos === "b" ? '<m:baseJc m:val="bot"/>' : "";
      const rows = n.rows.map((r) => `<m:mr>${Array.from({ length: ncols }, (_, j) => this.arg("e", this.list(r.cells[j] ?? [], inner))).join("")}</m:mr>`);
      return `<m:m>${this.pr("mPr", `${base}<m:plcHide m:val="1"/><m:mcs>${mcs.join("")}</m:mcs>`, c)}${rows.join("") || `<m:mr>${this.arg("e", "")}</m:mr>`}</m:m>`;
    }
    const inner: Ctx = { ...c, disp: n.style === "display", arr: true };
    const rows: string[] = [];
    for (const [i, r] of n.rows.entries()) {
      if (r.intertext) {
        const t = new Out(this, inner);
        this.text(r.intertext, inner, t);
        rows.push(t.done());
      }
      rows.push(this.arrayRow(n, r.cells, inner) + (ends[i] ?? ""));
    }
    if (rows.length === 1) return rows[0]!;
    return `<m:eqArr>${this.pr("eqArrPr", "", c)}${rows.map((r) => this.arg("e", r)).join("")}</m:eqArr>`;
  }

  /** One row of an equation array: "&" marks where the rows line up, then the gap to the next pair. */
  private arrayRow(n: ArrayNode, cells: MathList[], c: Ctx): string {
    const out = new Out(this, c);
    const single = n.rows.length === 1;
    cells.forEach((cell, j) => {
      if (j && !single) {
        // eqnarray's third column follows its relation directly.
        if (n.kind !== "eqnarray" || j === 1) out.mark();
      }
      if (j && single && j % 2 === 0) out.text("\u2003");
      const body = this.list(cell, c);
      if (body) out.xml(body);
    });
    return out.done();
  }

  // ------------------------------------------------------------ whole formulas

  /** An equation number set after its formula. */
  number(t: string | undefined): string {
    return t ? this.run(`\u2003\u2003${t}`, { nor: true }, undefined) : "";
  }

  private tag(t: TagSpec | string): string {
    if (typeof t === "string") return `(${t})`;
    const s = t.body.map(textOf).join("");
    return t.star ? s : `(${s})`;
  }

  /** With `inside`, row numbers are written at the ends of their rows as well. */
  display(f: Formula, inside = false): OmmlDisplay {
    const c: Ctx = { disp: true, arr: false, nest: 0 };
    const items = f.body.filter((n) => n.type !== "space" && n.type !== "style");
    const tags = this.o.tags;
    let node: ArrayNode | undefined;
    if (f.rows && f.rows.length > 1) {
      node = {
        type: "array",
        env: "gather*",
        kind: "gathered",
        rows: f.rows.map((r) => ({ cells: [r.body], hlines: 0, pos: r.pos, tag: r.tag, notag: r.notag })),
        hlinesBelow: 0,
        style: "display",
        vpos: "c",
        display: true,
        arrayStretch: 1,
        outerSep: false,
        pos: 0,
      };
    } else if (items.length === 1 && items[0]!.type === "array" && items[0]!.display) node = items[0]!;
    if (!node) {
      const t = f.tag ?? (f.notag ? undefined : Array.isArray(tags) ? tags.find((x) => x !== null) : tags);
      return { math: this.list(f.body, c) || EMPTY, tag: t ? this.tag(t) : undefined };
    }
    const rowTags = node.rows.map((r, i) => (r.tag ? this.tag(r.tag) : r.notag ? undefined : Array.isArray(tags) ? (tags[i] ? `(${tags[i]})` : undefined) : undefined));
    const whole = typeof tags === "string" && !rowTags.some(Boolean) ? `(${tags})` : undefined;
    const math = this.array(node, { ...c, color: node.color }, inside && node.rows.length > 1 ? rowTags.map((t) => this.number(t)) : undefined);
    if (node.rows.length === 1 || !rowTags.some(Boolean)) return { math: math || EMPTY, tag: whole ?? rowTags[0] };
    const ncols = columns(node);
    const inner: Ctx = { ...c, color: node.color, disp: node.style === "display" };
    const lines = node.rows.map((r, i): OmmlLine => {
      const line: OmmlLine = {
        cells: Array.from({ length: ncols }, (_, j) => {
          const cell = r.cells[j] ?? [];
          // In a formula of its own, a relation at the start has nothing to its left to space itself from.
          const first = cell[0];
          const lead = j && ((first?.type === "sym" && first.cls === "rel") || first?.type === "not") ? this.run("\u2004", {}, undefined) : "";
          return lead + this.list(cell, inner);
        }),
        widths: Array.from({ length: ncols }, (_, j) => width(r.cells[j] ?? [])),
      };
      if (rowTags[i]) line.tag = rowTags[i];
      if (r.intertext) line.before = r.intertext.map(textOf).join("");
      return line;
    });
    return { math: math || EMPTY, lines, aligns: columnAligns(node, ncols) };
  }
}

const textOf = (it: TextItem): string => (it.k === "chars" ? it.s : it.k === "space" ? " " : it.k === "accent" ? (it.base + it.mark).normalize("NFC") : it.body.map((n) => (n.type === "sym" ? n.sym.text : "")).join(""));

/** Rough width of a list in ems, on the generous side: a column too narrow would break its formula. */
function width(list: MathList | null): number {
  let w = 0;
  for (const n of list ?? []) {
    switch (n.type) {
      case "sym":
        w += (n.cls === "rel" ? 1.3 : n.cls === "bin" ? 1.2 : n.cls === "op" ? 1.1 : n.cls === "open" || n.cls === "close" || n.cls === "punct" ? 0.45 : 0.6) * Math.max(1, n.sym.text.length * 0.8);
        break;
      case "op":
        w += n.name !== undefined ? n.name.length * 0.5 + 0.2 : n.sym ? 1.1 : width(n.body ?? []) + 0.2;
        break;
      case "supsub": {
        const base = n.base ? width([n.base]) : 0;
        const scripts = Math.max(width(n.sub), width(n.sup)) * 0.72;
        w += n.base?.type === "op" && n.base.limits !== "nolimits" ? Math.max(base, scripts) : base + scripts;
        break;
      }
      case "frac":
        w += Math.max(width(n.num), width(n.den)) + 0.3 + (n.left || n.right ? 0.9 : 0);
        break;
      case "sqrt":
        w += width(n.body) + 0.9;
        break;
      case "leftright":
        w += width(n.body) + 0.9;
        break;
      case "xarrow":
        w += Math.max(1.4, 0.75 * width(n.above), 0.75 * width(n.below)) + 0.8;
        break;
      case "stack":
        w += Math.max(width(n.base), 0.72 * width(n.over), 0.72 * width(n.under));
        break;
      case "array": {
        const cols: number[] = [];
        for (const r of n.rows) r.cells.forEach((c, j) => (cols[j] = Math.max(cols[j] ?? 0, width(c))));
        w += cols.reduce((a, x) => a + x + 0.8, 0);
        break;
      }
      case "text":
        for (const it of n.body) w += it.k === "math" ? width(it.body) : textOf(it).length * 0.5;
        break;
      case "space":
        w += Math.max(0, n.dim.u === "em" ? n.dim.v : n.dim.u === "mu" ? n.dim.v / 18 : n.dim.v / 11);
        break;
      case "not":
        w += n.body ? width([n.body]) : 0.6;
        break;
      case "middle":
      case "big":
        w += 0.6;
        break;
      case "style":
      case "penalty":
      case "rule":
        break;
      default:
        w += width(n.body);
    }
  }
  return w;
}

const columns = (n: ArrayNode): number => n.rows.reduce((m, r) => Math.max(m, r.cells.length), Math.max(1, n.cols?.length ?? 0));

function columnAligns(n: ArrayNode, ncols: number): ("left" | "center" | "right")[] {
  return Array.from({ length: ncols }, (_, j) => {
    switch (n.kind) {
      case "array":
      case "subarray":
      case "matrix":
        return ({ l: "left", c: "center", r: "right" } as const)[n.cols?.[j]?.align ?? "c"];
      case "cases":
        return "left";
      case "aligned":
        return j % 2 === 0 ? "right" : "left";
      case "eqnarray":
        return j === 0 ? "right" : j === 1 ? "center" : "left";
      default:
        return "center";
    }
  });
}

type Operator = Extract<MathNode, { type: "op" }>;

/** "\oiint" is a double integral with a ring drawn over it for TeX's fonts; Office has the character. */
function closedSurface(op: Operator | undefined): Operator | undefined {
  const lap = op?.body?.length === 3 ? op.body[0]! : undefined;
  const sym = lap?.type === "lap" && lap.body[0]?.type === "op" ? lap.body[0].sym : undefined;
  return op && sym?.text === "\u222c" ? { ...op, body: undefined, sym: { ...sym, text: "\u222f" } } : op;
}

/**
 * Where the operand of an operator ends: at the next relation, sum, comma or closing delimiter of
 * the same level. Only the element's extent depends on it, not what the reader sees.
 */
function operandEnd(list: MathList, from: number, to: number, func: boolean): number {
  let depth = 0;
  let i = from;
  for (; i < to; i++) {
    const n = list[i]!;
    if (n.type === "style") break;
    // "\sin (x) dx" is the sine of x alone, and so is "\sin x\,dx".
    if (func && !depth && i > from && (n.type === "space" ? list[i - 1]!.type !== "space" : closes(list[i - 1]!))) break;
    // The full stop of the sentence.
    if (!depth && n.type === "sym" && n.sym.text === "." && i === to - 1) break;
    if (n.type === "space" && n.dim.v >= (n.dim.u === "mu" ? 18 : 1)) break;
    const cls = n.type === "sym" || n.type === "big" ? n.cls : n.type === "not" ? "rel" : n.type === "group" || n.type === "stack" ? n.cls : n.type === "xarrow" ? "rel" : n.type === "supsub" && n.base?.type === "sym" ? n.base.cls : undefined;
    if (cls === "open") depth++;
    else if (cls === "close") {
      if (!depth) break;
      depth--;
    } else if (!depth && (cls === "rel" || cls === "bin" || cls === "punct")) {
      // "\sum_i a \cdot b" goes on past a product sign.
      const t = n.type === "sym" ? n.sym.text : "";
      if (!/^[⋅·×∗∘⊗]$/.test(t)) break;
    } else if (!depth && func && i > from && (n.type === "op" || (n.type === "supsub" && n.base?.type === "op"))) break;
    else if (n.type === "middle") break;
  }
  // An opening delimiter without its closing one stays outside.
  if (depth) {
    for (let k = from; k < i; k++) {
      const n = list[k]!;
      if ((n.type === "sym" || n.type === "big") && n.cls === "open") return k;
    }
  }
  while (i > from && list[i - 1]!.type === "space") i--;
  return i;
}

function closes(n: MathNode): boolean {
  const base = n.type === "supsub" ? n.base : n;
  return base?.type === "leftright" || ((base?.type === "sym" || base?.type === "big") && base.cls === "close");
}

/** Horizontal space as Unicode spaces; negative space (\!) is left to Word's own spacing. */
function spaces(d: Dim): string {
  let w = d.u === "em" ? d.v : d.u === "mu" ? d.v / 18 : d.u === "ex" ? d.v * 0.43 : d.v / 11;
  if (!(w > 0.05)) return "";
  w = Math.min(w, 20);
  let s = "";
  for (const [size, ch] of SPACES) {
    while (w >= size - 0.02) {
      s += ch;
      w -= size;
    }
  }
  return s;
}

function parsed(tex: string, o: OmmlOptions): Formula | undefined {
  return parseMath(tex, o.macros, o.display, o.diagnostics, o.pos).formula;
}

/** Runs a writer, reporting a formula nested too deeply for the stack. */
function guarded<T>(o: OmmlOptions, fn: () => T): T | undefined {
  try {
    return fn();
  } catch (e) {
    if (!(e instanceof RangeError)) throw e;
    o.diagnostics.add("MATH001", "Formula is too deeply nested to write as an Office equation", o.pos, { hint: "Simplify the formula or check for runaway braces" });
    return undefined;
  }
}

/** A display formula with its numbers kept apart, for a writer that places them itself. */
export function ommlDisplay(tex: string, options: OmmlOptions): OmmlDisplay | undefined {
  const f = parsed(tex, options);
  return f && guarded(options, () => new OmmlWriter(options).display(f));
}

/**
 * `<m:oMath>` for a formula (`<m:oMathPara>` when `display`), with the prefix `m` unbound: the caller
 * declares it. Undefined when the formula does not parse (reported as MATH001) or has no equivalent.
 * Equation numbers follow the formula after a wide space.
 */
export function omml(tex: string, options: OmmlOptions): string | undefined {
  const f = parsed(tex, options);
  if (!f) return undefined;
  return guarded(options, () => {
    const w = new OmmlWriter(options);
    if (!options.display) return `<m:oMath>${w.list(f.body, { disp: false, arr: false, nest: 0 }) || EMPTY}</m:oMath>`;
    const d = w.display(f, true);
    return `<m:oMathPara><m:oMath>${d.math}${w.number(d.tag)}</m:oMath></m:oMathPara>`;
  });
}
