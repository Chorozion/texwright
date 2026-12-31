/**
 * Paragraph and run properties for WordprocessingML. Their children come in a fixed order in the
 * schema and Word refuses a file that has them in another, so every `<w:pPr>` and `<w:rPr>` this
 * writer makes is built here from named fields, in that order. It knows nothing of styles.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import { el, xmlText } from "../xml.js";

/** Points to twentieths of a point. */
export const tw = (pt: number): number => Math.round(pt * 20);

/** "#1f3a5f" to "1F3A5F". */
export const hex6 = (c: string): string => (/^#?[0-9a-f]{6}$/i.test(c) ? c.replace("#", "").toUpperCase() : "000000");

/** A colour, with the theme slot that holds it when there is one. */
export interface Ink {
  hex: string;
  theme?: string;
}

export const colorEl = (c: Ink): string => el("w:color", { "w:val": c.hex, "w:themeColor": c.theme });
export const shdEl = (c: Ink): string => el("w:shd", { "w:val": "clear", "w:color": "auto", "w:fill": c.hex, "w:themeFill": c.theme });
/** A border side; `size` in points. */
export const side = (name: string, c: Ink | undefined, size = 0.5, space = 0): string =>
  c ? el(`w:${name}`, { "w:val": "single", "w:sz": Math.max(2, Math.round(size * 8)), "w:space": space, "w:color": c.hex, "w:themeColor": c.theme }) : el(`w:${name}`, { "w:val": "nil" });

export interface RunProps {
  style?: string;
  /** A theme face ("minor", "major") or a family name. */
  font?: string;
  bold?: boolean;
  italic?: boolean;
  caps?: boolean;
  smallCaps?: boolean;
  strike?: boolean;
  noProof?: boolean;
  color?: Ink;
  /** Space between letters, in twentieths of a point. */
  spacing?: number;
  /** Points. */
  size?: number;
  underline?: boolean;
  shade?: Ink;
  vert?: "superscript" | "subscript";
  rtl?: boolean;
  lang?: string;
}

const toggle = (name: string, v: boolean | undefined): string => (v === undefined ? "" : v ? `<w:${name}/>` : `<w:${name} w:val="0"/>`);

export function fontEl(font: string): string {
  if (font === "minor" || font === "major") {
    return el("w:rFonts", { "w:asciiTheme": `${font}HAnsi`, "w:eastAsiaTheme": `${font}EastAsia`, "w:hAnsiTheme": `${font}HAnsi`, "w:cstheme": `${font}Bidi` });
  }
  return el("w:rFonts", { "w:ascii": font, "w:hAnsi": font, "w:cs": font });
}

/** The children of `<w:rPr>`. */
export function runProps(p: RunProps): string {
  return [
    p.style && el("w:rStyle", { "w:val": p.style }),
    p.font && fontEl(p.font),
    toggle("b", p.bold),
    toggle("bCs", p.bold),
    toggle("i", p.italic),
    toggle("iCs", p.italic),
    toggle("caps", p.caps),
    toggle("smallCaps", p.smallCaps),
    toggle("strike", p.strike),
    toggle("noProof", p.noProof),
    p.color && colorEl(p.color),
    p.spacing && el("w:spacing", { "w:val": Math.round(p.spacing) }),
    p.size && el("w:sz", { "w:val": Math.max(2, Math.round(p.size * 2)) }),
    p.size && el("w:szCs", { "w:val": Math.max(2, Math.round(p.size * 2)) }),
    p.underline !== undefined && el("w:u", { "w:val": p.underline ? "single" : "none" }),
    p.shade && shdEl(p.shade),
    p.vert && el("w:vertAlign", { "w:val": p.vert }),
    toggle("rtl", p.rtl),
    p.lang && el("w:lang", { "w:val": p.lang, "w:eastAsia": /^(zh|ja|ko)/.test(p.lang) ? p.lang : undefined, "w:bidi": /^(ar|he|fa|ur)/.test(p.lang) ? p.lang : undefined }),
  ]
    .filter(Boolean)
    .join("");
}

export const rPr = (p: RunProps): string => {
  const s = runProps(p);
  return s ? `<w:rPr>${s}</w:rPr>` : "";
};

export interface Tab {
  at: number;
  kind: "left" | "center" | "right";
  leader?: "dot" | "underscore";
}

/** Lengths in twentieths of a point. */
export interface ParaProps {
  style?: string;
  keepNext?: boolean;
  keepLines?: boolean;
  pageBreakBefore?: boolean;
  /** [numId, level]; numId 0 takes a numbered style's number away. */
  num?: [number, number];
  /** Sides already as XML, in the order top, left, bottom, right. */
  border?: string;
  shade?: Ink;
  tabs?: Tab[];
  bidi?: boolean;
  before?: number;
  after?: number;
  /** Line spacing: a factor, or exact twentieths of a point when over 20. */
  line?: number;
  left?: number;
  right?: number;
  hanging?: number;
  firstLine?: number;
  contextual?: boolean;
  align?: "left" | "center" | "right" | "both";
  outline?: number;
}

/** The children of `<w:pPr>`. */
export function paraProps(p: ParaProps): string {
  const spacing = p.before !== undefined || p.after !== undefined || p.line !== undefined;
  const indent = p.left !== undefined || p.right !== undefined || p.hanging !== undefined || p.firstLine !== undefined;
  const exact = p.line !== undefined && p.line > 20;
  const whole = (v: number | undefined) => (v === undefined ? undefined : Math.round(v));
  return [
    p.style && el("w:pStyle", { "w:val": p.style }),
    toggle("keepNext", p.keepNext),
    toggle("keepLines", p.keepLines),
    toggle("pageBreakBefore", p.pageBreakBefore),
    p.num && `<w:numPr>${el("w:ilvl", { "w:val": p.num[1] })}${el("w:numId", { "w:val": p.num[0] })}</w:numPr>`,
    p.border && `<w:pBdr>${p.border}</w:pBdr>`,
    p.shade && shdEl(p.shade),
    p.tabs?.length && `<w:tabs>${[...p.tabs].sort((a, b) => a.at - b.at).map((t) => el("w:tab", { "w:val": t.kind, "w:leader": t.leader, "w:pos": Math.round(t.at) })).join("")}</w:tabs>`,
    toggle("bidi", p.bidi),
    spacing &&
      el("w:spacing", {
        "w:before": whole(p.before),
        "w:after": whole(p.after),
        "w:line": p.line === undefined ? undefined : Math.round(exact ? p.line : p.line * 240),
        "w:lineRule": p.line === undefined ? undefined : exact ? "exact" : "auto",
      }),
    indent && el("w:ind", { "w:left": whole(p.left), "w:right": whole(p.right), "w:hanging": whole(p.hanging), "w:firstLine": whole(p.firstLine) }),
    toggle("contextualSpacing", p.contextual),
    p.align && el("w:jc", { "w:val": p.align }),
    p.outline !== undefined && el("w:outlineLvl", { "w:val": p.outline }),
  ]
    .filter(Boolean)
    .join("");
}

export const pPr = (p: ParaProps): string => {
  const s = paraProps(p);
  return s ? `<w:pPr>${s}</w:pPr>` : "";
};

/** The text of a run: tabs, line breaks and the hyphens Word has elements for, the rest as `<w:t>`. */
export function runText(s: string): string {
  let out = "";
  for (const m of s.matchAll(/[^\t\n\u00ad\u2011]+|[\t\n\u00ad\u2011]/g)) {
    const t = m[0];
    if (t === "\t") out += "<w:tab/>";
    else if (t === "\n") out += "<w:br/>";
    else if (t === "\u00ad") out += "<w:softHyphen/>";
    else if (t === "\u2011") out += "<w:noBreakHyphen/>";
    else {
      const x = xmlText(t);
      if (x) out += /^\s|\s$|\s\s/.test(t) ? `<w:t xml:space="preserve">${x}</w:t>` : `<w:t>${x}</w:t>`;
    }
  }
  return out;
}

/** A field with the result shown until Word recomputes it. `result` is runs. */
export function field(code: string, result: string, props = ""): string {
  const ch = (t: string) => `<w:r>${props}<w:fldChar w:fldCharType="${t}"/></w:r>`;
  return `${ch("begin")}<w:r>${props}<w:instrText xml:space="preserve"> ${xmlText(code)} </w:instrText></w:r>${ch("separate")}${result}${ch("end")}`;
}
