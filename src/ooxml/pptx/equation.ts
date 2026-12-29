/**
 * Formulas for slides: Office Math as PowerPoint wants it inside a text body, a picture of the
 * formula for programs that don't read equations, and its reading as plain text (alternative
 * text, speaker notes).
 *
 * The conversion from TeX is src/math/omml.ts; this file only dresses its result for DrawingML.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import { Diagnostics } from "../../diagnostics.js";
import { shipPage, vpack } from "../../layout/index.js";
import type { Color, HBox, HNode } from "../../layout/types.js";
import { mathml, typesetMath } from "../../math/index.js";
import { createRasterWriter } from "../../raster/writer.js";
import { type XmlElement, parseXml } from "../../svg/xml.js";
import { el } from "../xml.js";
import { NS, hundredths } from "./units.js";

export interface MathLook {
  /** Points. */
  size: number;
  /** `<a:solidFill>` for the symbols. */
  fill: string;
  lang: string;
}

/**
 * Wraps OMML in `<a14:m>`, with the run properties PowerPoint keeps inside equations: Cambria Math,
 * the size and the colour. Word's run properties, if any, don't belong here and go.
 */
export function drawingMath(omml: string, look: MathLook): string {
  const props = (italic: boolean, bold: boolean): string =>
    el("a:rPr", { lang: look.lang, sz: hundredths(look.size), b: bold, i: italic }, look.fill, '<a:latin typeface="Cambria Math" panose="02040503050406030204" pitchFamily="18" charset="0"/>');
  const xml = omml
    .replace(/<w:([A-Za-z]+)(?:\s[^>]*)?(?:\/>|>[\s\S]*?<\/w:\1>)/g, "")
    .replace(/<m:r>(\s*(?:<m:rPr>[\s\S]*?<\/m:rPr>|<m:rPr\/>))?/g, (_, rPr: string | undefined) => {
      const style = /<m:sty m:val="(\w+)"/.exec(rPr ?? "")?.[1] ?? (/<m:nor\b/.test(rPr ?? "") ? "p" : "i");
      return `<m:r>${rPr ?? ""}${props(style === "i" || style === "bi", style === "b" || style === "bi")}`;
    })
    .replace(/<m:ctrlPr>\s*<\/m:ctrlPr>|<m:ctrlPr\s*\/>/g, el("m:ctrlPr", null, props(true, false)))
    // The first element declares the prefix, which the converter leaves to its caller.
    .replace(/^\s*<m:(oMathPara|oMath)(?=[\s>/])/, (s) => (omml.includes("xmlns:m=") ? s : `${s} xmlns:m="${NS.m}"`));
  return el("a14:m", null, xml);
}

/** A formula drawn by texwright's own math engine: transparent PNG, and its size in points. */
export interface MathPicture {
  png: Uint8Array;
  width: number;
  height: number;
}

/** `rows` are the numbers of single rows, set at the right end of a line `width` wide. */
export function mathPicture(tex: string, o: { size: number; color: string; macros: Record<string, string>; rows?: { tags: (string | null)[]; width: number } }): MathPicture | undefined {
  try {
    const { box, ok } = typesetMath(tex, { display: true, fontSize: o.size, macros: { ...o.macros }, diagnostics: new Diagnostics(), ...(o.rows ? { tags: o.rows.tags, lineWidth: o.rows.width } : {}) });
    if (!ok || !(box.width > 0) || box.width > 5000 || box.height + box.depth > 5000) return undefined;
    const pad = Math.max(1, o.size * 0.1);
    const width = box.width + 2 * pad;
    const height = box.height + box.depth + 2 * pad;
    const writer = createRasterWriter({ dpi: Math.max(20, Math.min(220, Math.floor(72 * Math.sqrt(4_000_000 / (width * height))))), transparent: true });
    shipPage(writer, vpack([tinted(box, colorOf(o.color)) as HBox]).box, { pageWidth: width, pageHeight: height, margins: { top: pad, left: pad } });
    writer.finish();
    const png = writer.pages[0]?.png();
    return png && { png, width, height };
  } catch {
    return undefined;
  }
}

function colorOf(hex: string): Color {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as Color;
}

/** The box with everything that has no colour of its own in `color`. */
function tinted(n: HNode, color: Color): HNode {
  if (n.t === "glyphs" || n.t === "rule") return n.color ? n : { ...n, color };
  if (n.t === "hbox" || n.t === "vbox") return { ...n, children: (n.children as HNode[]).map((c) => tinted(c, color)) } as HNode;
  if (n.t === "drawing") return { ...n, ops: n.ops.map((op) => (op.op === "path" ? { ...op, ...(isBlack(op.fill) ? { fill: color } : {}), ...(isBlack(op.stroke) ? { stroke: color } : {}) } : op)) };
  return n;
}

function isBlack(p: unknown): boolean {
  return Array.isArray(p) && p.every((v) => v === 0);
}

/**
 * A formula in words of symbols: "x² + 1/2" as "x^2 + 1/2". Read off the MathML, so it says what
 * the engine understood; the TeX source when the formula doesn't parse.
 */
export function mathReading(tex: string, macros: Record<string, string>): string {
  const d = new Diagnostics();
  const root = parseXml(mathml(tex, { display: false, macros: { ...macros }, diagnostics: d })).root;
  if (!root || d.errors.length) return tex.replace(/\s+/g, " ").trim();
  return reading(root).replace(/\s+/g, " ").trim();
}

function reading(e: XmlElement): string {
  const kids = e.children.filter((c): c is XmlElement => c.type === "element");
  const part = (i: number): string => (kids[i] ? reading(kids[i]!).trim() : "");
  /** In brackets when it is more than one symbol, so that a/(b+c) keeps its meaning. */
  const group = (i: number): string => (/^(\d+([.,]\d+)?|[^\s]|\([^()]*\))$/u.test(part(i)) ? part(i) : `(${part(i)})`);
  switch (e.name) {
    case "annotation":
    case "annotation-xml":
      return "";
    case "semantics":
      return part(0);
    case "mfrac":
      return `${group(0)}/${group(1)}`;
    case "msup":
    case "mover":
      return `${part(0)}^${group(1)}`;
    case "msub":
    case "munder":
      return `${part(0)}_${group(1)}`;
    case "msubsup":
    case "munderover":
      return `${part(0)}_${group(1)}^${group(2)}`;
    case "msqrt":
      return `√(${kids.map(reading).join("").trim()})`;
    case "mroot":
      return `${group(1)}√(${part(0)})`;
    case "mspace":
      return " ";
    case "mtr":
      return `${kids.map((k) => reading(k).trim()).join(" ")}; `;
    case "mo": {
      const t = text(e);
      return /^[=<>≤≥≠≈≡∼→⇒⇔↦+−±×⋅∈∉⊂⊆∪∩∧∨]$/u.test(t) ? ` ${t} ` : t === "," ? ", " : t.replace(/[\u2061-\u2064]/g, "");
    }
    default:
      return kids.length ? kids.map(reading).join("") : text(e);
  }
}

function text(e: XmlElement): string {
  return e.children.map((c) => (c.type === "text" ? c.value : text(c))).join("");
}
