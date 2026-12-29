/**
 * How a paragraph looks at each outline level, as the master and the layouts state it. A slide
 * then writes only what is different, so that changing the master changes the slides.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import type { Bullet, SlidePara, TextBox } from "../../slides/types.js";
import type { Brand } from "../../brand.js";
import { el } from "../xml.js";
import { type ColorMap, type DeckColors, color, hex6, solidFill } from "./colors.js";
import { emu, hundredths } from "./units.js";

export type FontRole = TextBox["font"];

/** DrawingML has nine outline levels. */
export const LEVELS = 9;

/** One level's look, in points. `text` starts at `left`, the first line (or the bullet) at `first`. */
export interface LevelStyle {
  size: number;
  color: string;
  bold: boolean;
  italic: boolean;
  font: FontRole;
  align: SlidePara["align"];
  left: number;
  first: number;
  bullet: Bullet | undefined;
  before: number;
  after: number;
  /** Line pitch as a fraction of the typeface's own line height, which is what PowerPoint counts in. */
  lines: number;
}

/**
 * Height of a line at single spacing, as a multiple of the type size: ascent, descent and line gap
 * of the typeface. The scene says line pitch as a multiple of the size and PowerPoint as a multiple
 * of this. sx: a table, and not the installed font, so that a deck is the same file on any machine.
 */
const LINE_HEIGHT: Record<string, number> = {
  "segoe ui": 1.33, "segoe ui semibold": 1.33, "segoe ui light": 1.33, calibri: 1.221, "calibri light": 1.221, arial: 1.15, helvetica: 1.15, "times new roman": 1.15,
  georgia: 1.136, verdana: 1.215, tahoma: 1.207, "trebuchet ms": 1.161, cambria: 1.172, consolas: 1.171, "courier new": 1.133, "franklin gothic medium": 1.134, candara: 1.221,
  corbel: 1.208, constantia: 1.221, "palatino linotype": 1.349, bahnschrift: 1.2, impact: 1.22, "lucida console": 1, "comic sans ms": 1.394,
};

export function lineHeight(face: string): number {
  return LINE_HEIGHT[face.trim().toLowerCase()] ?? 1.2;
}

/** Text outside a placeholder, as the master's `otherStyle` has it. */
export function plainLevels(textColor: string): LevelStyle[] {
  return Array.from({ length: LEVELS }, (_, i) => ({ size: 18, color: textColor, bold: false, italic: false, font: "body", align: "left", left: 36 * i, first: 36 * i, bullet: undefined, before: 0, after: 0, lines: 1 }));
}

/** What a paragraph asks for, before the runs' own changes. `scale` is undone: PowerPoint applies it again (`fontScale`). */
export function paraStyle(p: SlidePara, box: { color: string; font: FontRole; scale?: number }, brand: Brand): LevelStyle {
  const font: FontRole = p.kind === "code" ? "mono" : box.font;
  const spoken = p.runs.filter((r) => !r.lineBreak && r.text.trim());
  const all = (f: (r: SlidePara["runs"][number]) => boolean): boolean => spoken.length > 0 && spoken.every(f);
  const first = spoken[0];
  const same = first?.color && spoken.every((r) => r.color === first.color && !r.link) ? first.color : undefined;
  return {
    size: hundredths(p.size / scaleOf(box)) / 100,
    color: hex6(same ?? box.color),
    bold: all((r) => !!r.bold),
    italic: all((r) => !!r.italic),
    font,
    align: p.align,
    left: p.indent,
    first: p.hanging,
    bullet: p.bullet,
    before: p.spaceBefore,
    after: p.spaceAfter,
    lines: Number.isFinite(p.lineSpacing) && p.lineSpacing > 0 ? p.lineSpacing / lineHeight(brand.fonts.names[font]) : 1,
  };
}

export function scaleOf(box: { scale?: number }): number {
  return box.scale !== undefined && box.scale > 0.05 && box.scale < 1 ? box.scale : 1;
}

const FACE: Record<FontRole, [string, string, string]> = { heading: ["+mj-lt", "+mj-ea", "+mj-cs"], body: ["+mn-lt", "+mn-ea", "+mn-cs"], mono: ["", "", ""] };

/** The typeface elements: the theme's fonts by role, or the monospace face by name (a theme has no slot for one). */
export function face(font: FontRole, brand: Brand): string {
  if (font === "mono") {
    const name = brand.fonts.names.mono;
    return el("a:latin", { typeface: name }) + el("a:cs", { typeface: name });
  }
  const [lt, ea, cs] = FACE[font];
  return el("a:latin", { typeface: lt }) + el("a:ea", { typeface: ea }) + el("a:cs", { typeface: cs });
}

const NUMBERS: Record<NonNullable<Bullet["style"]>, string> = { decimal: "arabic", "lower-alpha": "alphaLc", "upper-alpha": "alphaUc", "lower-roman": "romanLc", "upper-roman": "romanUc" };

/** The scheme name for automatic numbers: "arabicPeriod", "alphaLcParenR", "romanUcParenBoth". */
export function numberScheme(b: Bullet): string {
  return NUMBERS[b.style ?? "decimal"] + (b.delim === ")" ? "ParenR" : b.delim === "()" ? "ParenBoth" : "Period");
}

export interface StyleColors {
  colors: DeckColors;
  map: ColorMap;
}

/** The bullet's colour, face and sign; `startAt` is worked out by the caller, who sees the paragraphs around it. */
export function bulletXml(b: Bullet | undefined, c: StyleColors, startAt?: number): string {
  if (!b) return "<a:buNone/>";
  const paint = b.color ? el("a:buClr", null, color(c.colors, c.map, b.color)) : "";
  if (b.kind === "number") return `${paint}<a:buFont typeface="+mj-lt"/>${el("a:buAutoNum", { type: numberScheme(b), startAt: startAt !== undefined && startAt !== 1 ? startAt : undefined })}`;
  return `${paint}<a:buFont typeface="Arial"/>${el("a:buChar", { char: b.char || "•" })}`;
}

export function sameBullet(a: Bullet | undefined, b: Bullet | undefined): boolean {
  if (!a || !b) return !a && !b;
  if (a.kind !== b.kind || (a.color ?? "") !== (b.color ?? "")) return false;
  return a.kind === "char" ? (a.char || "•") === (b.char || "•") : numberScheme(a) === numberScheme(b);
}

export const ALIGN = { left: "l", center: "ctr", right: "r", justify: "just" } as const;

const near = (a: number, b: number, by = 0.005): boolean => Math.abs(a - b) <= by;

/** Paragraph properties that differ from `base` (all of them without one), as attributes and children in the schema's order. */
export function paraProps(s: LevelStyle, base: LevelStyle | undefined, c: StyleColors, startAt?: number): { attrs: Record<string, string | number | undefined>; children: string } {
  const attrs: Record<string, string | number | undefined> = {};
  if (!base || !near(s.left, base.left) || !near(s.first, base.first)) {
    attrs.marL = Math.max(0, Math.min(51206400, emu(s.left)));
    attrs.indent = Math.max(-51206400, Math.min(51206400, emu(s.first - s.left)));
  }
  if (!base || s.align !== base.align) attrs.algn = ALIGN[s.align];
  let children = "";
  // Percent of the line, so that a person who changes the size gets lines that still fit it.
  if (!base || !near(s.lines, base.lines, 0.005)) children += el("a:lnSpc", null, el("a:spcPct", { val: Math.max(0, Math.min(13200000, Math.round(s.lines * 1000) * 100)) }));
  const points = (tag: string, v: number): string => el(tag, null, el("a:spcPts", { val: Math.max(0, Math.min(158400, Math.round(v * 100))) }));
  if (!base || !near(s.before, base.before)) children += points("a:spcBef", s.before);
  if (!base || !near(s.after, base.after)) children += points("a:spcAft", s.after);
  if (!base || !sameBullet(s.bullet, base.bullet) || startAt !== undefined) children += bulletXml(s.bullet, c, startAt);
  return { attrs, children };
}

/** `<a:lvl1pPr>` to `<a:lvl9pPr>` for a level of a list style. */
export function levelXml(level: number, s: LevelStyle, c: StyleColors, brand: Brand): string {
  const p = paraProps(s, undefined, c);
  return el(
    `a:lvl${level + 1}pPr`,
    { ...p.attrs, defTabSz: 914400, rtl: 0, eaLnBrk: 1, latinLnBrk: 0, hangingPunct: 1 },
    p.children,
    el("a:defRPr", { sz: hundredths(s.size), b: s.bold ? 1 : 0, i: s.italic ? 1 : 0, kern: 1200 }, solidFill(c.colors, c.map, s.color), face(s.font, brand)),
  );
}

export function sameLevel(a: LevelStyle, b: LevelStyle): boolean {
  return (
    near(a.size, b.size) && a.color === b.color && a.bold === b.bold && a.italic === b.italic && a.font === b.font && a.align === b.align && near(a.left, b.left) && near(a.first, b.first) &&
    sameBullet(a.bullet, b.bullet) && near(a.before, b.before) && near(a.after, b.after) && near(a.lines, b.lines)
  );
}

