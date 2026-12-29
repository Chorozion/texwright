/**
 * Text bodies: paragraphs, bullets and numbers, runs, links, line breaks and inline formulas,
 * written as differences from the placeholder (or from the master's plain text) they sit in.
 *
 * PowerPoint breaks the lines itself; nothing here positions a line.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import type { Brand } from "../../brand.js";
import { Diagnostics } from "../../diagnostics.js";
import { omml } from "../../math/omml.js";
import type { Run, SlidePara, TextBox } from "../../slides/types.js";
import { type AttrValue, el, xmlText } from "../xml.js";
import { hex6, solidFill } from "./colors.js";
import { drawingMath } from "./equation.js";
import type { Rels } from "./package.js";
import { type FontRole, type LevelStyle, type StyleColors, LEVELS, face, numberScheme, paraProps, paraStyle, sameBullet, scaleOf } from "./style.js";
import { emu, hundredths, pct } from "./units.js";

/** What every part of a slide needs to be written. */
export interface SlideEnv extends StyleColors {
  brand: Brand;
  lang: string;
  rels: Rels;
  /** The part name of a slide by its number, for links between slides. */
  slidePart(n: number): string | undefined;
  macros: Record<string, string>;
  diagnostics: Diagnostics;
  /** The number of the slide being written. */
  slideNumber?: number;
}

/** Link targets a slide may carry. Others (javascript:, file:) are dropped, as the PDF writer does. */
const SCHEMES = /^(https?|mailto|tel|ftp):/i;

/**
 * A link's target as PowerPoint accepts it. sx! One target that is not a valid URI and PowerPoint
 * offers to repair the whole file, so what cannot be made valid is left out.
 */
export function linkTarget(url: string): string | undefined {
  const s = url.trim();
  if (!SCHEMES.test(s) || s.length > 2000) return undefined;
  let href: string;
  try {
    href = new URL(s).href;
  } catch {
    return undefined;
  }
  return href.replace(/%(?![0-9A-Fa-f]{2})/g, "%25").replace(/[^A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]/g, (c) => encodeURIComponent(c));
}

const COMMON_REGION: Record<string, string> = {
  en: "en-US", de: "de-DE", fr: "fr-FR", es: "es-ES", it: "it-IT", pt: "pt-PT", nl: "nl-NL", sv: "sv-SE", da: "da-DK", nb: "nb-NO", no: "nb-NO", nn: "nn-NO", fi: "fi-FI", pl: "pl-PL",
  cs: "cs-CZ", sk: "sk-SK", hu: "hu-HU", ro: "ro-RO", bg: "bg-BG", el: "el-GR", tr: "tr-TR", ru: "ru-RU", uk: "uk-UA", he: "he-IL", ar: "ar-SA", hi: "hi-IN", ja: "ja-JP", ko: "ko-KR", zh: "zh-CN",
  vi: "vi-VN", th: "th-TH", id: "id-ID", ca: "ca-ES", hr: "hr-HR", sl: "sl-SI", et: "et-EE", lv: "lv-LV", lt: "lt-LT", ga: "ga-IE", is: "is-IS",
};

/** The language tag Office proofs with: "de" is de-DE. */
export function languageTag(lang: string | undefined): string {
  const s = (lang ?? "").trim().replace(/_/g, "-");
  if (!/^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(s)) return "en-US";
  return COMMON_REGION[s.toLowerCase()] ?? s;
}

/** Formulas inside text: as equations, or as their plain reading for readers without `a14:m`. */
export type MathMode = "native" | "plain";

/** Counts what a body used, so that the caller knows whether a fallback is needed. */
export interface Used {
  equations: number;
}

interface RunLook {
  size: number;
  color: string;
  bold: boolean;
  italic: boolean;
  font: FontRole;
}

/** The hyperlink of a run, or undefined when it has none that may be written. */
function hyperlink(r: Run, env: SlideEnv, own: boolean): string | undefined {
  if (!r.link) return undefined;
  if ("slide" in r.link) {
    const part = r.link.slide === env.slideNumber ? undefined : env.slidePart(r.link.slide);
    return part && el("a:hlinkClick", { "r:id": env.rels.id("slide", part), action: "ppaction://hlinksldjump" }, own && keepColor());
  }
  const target = linkTarget(r.link.url);
  if (!target) {
    if (!r.link.url.startsWith("#")) env.diagnostics.add("OFF002", `Link to "${r.link.url.slice(0, 80)}" left out: PowerPoint slides can only hold web, mail and phone links`, undefined, { hint: "Write the full address, for example https://example.com" });
    return undefined;
  }
  return el("a:hlinkClick", { "r:id": env.rels.external("hyperlink", target) }, own && keepColor());
}

/** Without this PowerPoint paints every link in the theme's link colour, whatever the run says. */
function keepColor(): string {
  return '<a:extLst><a:ext uri="{A12FA001-AC4F-418D-AE19-62706E023703}"><ahyp:hlinkClr xmlns:ahyp="http://schemas.microsoft.com/office/drawing/2018/hyperlinkcolor" val="tx"/></a:ext></a:extLst>';
}

/** `<a:rPr>` (or `endParaRPr`): only what differs from the level the paragraph is on. */
function runProps(tag: string, r: Run, p: SlidePara, box: BoxLook, base: LevelStyle, env: SlideEnv): string {
  const font: FontRole = r.mono || p.kind === "code" ? "mono" : box.font;
  const scale = scaleOf(box);
  const paraSize = hundredths(p.size / scale) / 100;
  let size = r.size !== undefined ? hundredths(r.size / scale) / 100 : paraSize;
  // PowerPoint itself draws raised and lowered text at two thirds of its size; the scene's size is the drawn one.
  if (r.script) size = Math.abs(size * 1.5 - paraSize) < paraSize * 0.12 || r.size === undefined ? paraSize : size * 1.5;
  const look: RunLook = { size, color: hex6(r.color ?? box.color), bold: !!r.bold, italic: !!r.italic, font };
  const link = tag === "a:rPr" ? hyperlink(r, env, look.color !== hex6(env.brand.colors.link)) : undefined;
  const attrs: Record<string, AttrValue> = {
    lang: env.lang,
    sz: Math.abs(look.size - base.size) > 0.005 ? hundredths(look.size) : undefined,
    b: look.bold !== base.bold ? look.bold : undefined,
    i: look.italic !== base.italic ? look.italic : undefined,
    u: r.underline ? "sng" : undefined,
    strike: r.strike ? "sngStrike" : undefined,
    cap: r.smallCaps ? "small" : undefined,
    baseline: r.script ? (r.script === "super" ? 30000 : -25000) : undefined,
    // Code isn't prose: no red underlines from the spelling checker.
    noProof: font === "mono" ? true : undefined,
  };
  return el(
    tag,
    attrs,
    look.color !== base.color && solidFill(env.colors, env.map, look.color),
    r.highlight && el("a:highlight", null, solidFill(env.colors, env.map, r.highlight).replace(/^<a:solidFill>|<\/a:solidFill>$/g, "")),
    look.font !== base.font && face(look.font, env.brand),
    link,
  );
}

export interface BoxLook {
  color: string;
  font: FontRole;
  scale?: number;
  /** The box shows the slide's number. */
  numberField?: boolean;
}

/** One id for the same field everywhere, as PowerPoint writes it. */
export const SLIDE_NUMBER_FIELD = "{B6F15528-21DE-4FAA-801E-634DDDAF4B2B}";

/** An inline formula as an equation, or undefined when it has none. */
function inlineEquation(r: Run, p: SlidePara, box: BoxLook, env: SlideEnv): string | undefined {
  const xml = equation(r.math!, false, env, p.pos);
  if (!xml) return undefined;
  return drawingMath(xml, { size: (r.size ?? p.size) / scaleOf(box), fill: solidFill(env.colors, env.map, r.color ?? box.color), lang: env.lang });
}

/** OMML for a formula. Its errors were reported when the slide was measured, so they are kept to one report. */
export function equation(tex: string, display: boolean, env: Pick<SlideEnv, "macros" | "diagnostics">, pos: SlidePara["pos"], tags?: (string | null)[]): string | undefined {
  try {
    const found = new Diagnostics();
    const xml = omml(tex, { display, macros: { ...env.macros }, diagnostics: found, ...(pos ? { pos } : {}), ...(tags ? { tags } : {}) });
    if (!env.diagnostics.items.some((d) => d.code === "MATH001")) for (const d of found.errors) env.diagnostics.add("MATH001", d.message, pos, d.hint ? { hint: d.hint } : undefined);
    return xml;
  } catch {
    // sx: a formula the converter trips over is shown the other way, not a reason to lose the deck.
    return undefined;
  }
}

function runs(p: SlidePara, box: BoxLook, base: LevelStyle, env: SlideEnv, mode: MathMode, used: Used): string {
  let out = "";
  let number = box.numberField ? String(env.slideNumber) : "";
  for (const r of p.runs) {
    if (r.lineBreak) {
      out += el("a:br", null, runProps("a:rPr", { ...r, link: undefined }, p, box, base, env));
      continue;
    }
    if (r.math !== undefined) {
      const eq = inlineEquation(r, p, box, env);
      if (eq) used.equations++;
      if (eq && mode === "native") {
        out += eq;
        continue;
      }
    }
    // A line feed inside a run is a line break; other control characters have no place in a slide.
    r.text.split(/\r\n|[\n\r\u000b\u2028]/).forEach((text, i) => {
      if (i) out += el("a:br", null, runProps("a:rPr", { ...r, link: undefined }, p, box, base, env));
      if (!text) return;
      const rPr = runProps("a:rPr", r, p, box, base, env);
      const plain = (t: string): string => (t ? el("a:r", null, rPr, `<a:t>${xmlText(t)}</a:t>`) : "");
      const at = number ? text.search(new RegExp(`(?<!\\d)${number}(?!\\d)`)) : -1;
      if (at < 0) out += plain(text);
      else {
        // The slide's own number is a field, so it stays right when slides are moved.
        out += plain(text.slice(0, at)) + el("a:fld", { id: SLIDE_NUMBER_FIELD, type: "slidenum" }, rPr, `<a:t>${number}</a:t>`) + plain(text.slice(at + number.length));
        number = "";
      }
    });
  }
  return out;
}

/** Counts automatic numbers the way PowerPoint does, to know when a start value has to be written. */
class Numbering {
  private readonly at: ({ scheme: string; start: number; count: number } | undefined)[] = [];

  /** The start value for a paragraph, or undefined when it has no number. */
  next(p: SlidePara, level: number): number | undefined {
    this.at.length = level + 1;
    const b = p.bullet;
    if (b?.kind !== "number") {
      this.at[level] = undefined;
      return undefined;
    }
    const value = Math.max(1, Math.min(32767, Math.round(b.value ?? 1)));
    const scheme = numberScheme(b);
    const s = this.at[level];
    if (s && s.scheme === scheme && s.start + s.count === value) s.count++;
    else this.at[level] = { scheme, start: value, count: 1 };
    return this.at[level]!.start;
  }
}

/** The `<a:p>` elements of a text body. `levels` is what the text inherits. */
export function paragraphs(paras: readonly SlidePara[], box: BoxLook, levels: readonly LevelStyle[], env: SlideEnv, mode: MathMode, used: Used): string {
  const numbers = new Numbering();
  let out = "";
  for (const p of paras) {
    const level = Math.max(0, Math.min(LEVELS - 1, Math.round(p.level) || 0));
    const base = levels[level]!;
    const own = paraStyle(p, box, env.brand);
    const start = numbers.next(p, level);
    const props = paraProps(own, base, env, start !== undefined && (start !== 1 || !sameBullet(own.bullet, base.bullet)) ? start : undefined);
    const pPr = Object.keys(props.attrs).length || props.children || level ? el("a:pPr", { ...(level ? { lvl: level } : {}), ...props.attrs }, props.children) : "";
    const body = runs(p, box, base, env, mode, used);
    // An empty line keeps its height only through the properties at its end.
    const end = body ? "" : runProps("a:endParaRPr", { text: "", bold: base.bold, italic: base.italic }, p, box, base, env);
    out += el("a:p", null, pPr, body, end);
  }
  // sx! A text body without a paragraph is a file PowerPoint repairs.
  return out || el("a:p", null, el("a:endParaRPr", { lang: env.lang }));
}

export interface BodyLook {
  /** Top, right, bottom, left. */
  insets: TextBox["insets"];
  valign: TextBox["valign"];
}

const ANCHOR = { top: "t", middle: "ctr", bottom: "b" } as const;

/**
 * `<a:bodyPr>`: what differs from the placeholder's. Text is always allowed to shrink, so a typeface
 * that runs a little wider than the one measured with doesn't push the last line out of the box.
 */
export function bodyProps(b: BodyLook & { scale?: number; wrap?: boolean }, base: BodyLook | undefined): string {
  const [t, r, bt, l] = b.insets;
  const inset = (i: number, v: number): number | undefined => (base && Math.abs(base.insets[i]! - v) < 0.005 ? undefined : Math.max(0, emu(v)));
  const scale = scaleOf(b);
  return el(
    "a:bodyPr",
    {
      ...(base ? {} : { vert: "horz" }),
      wrap: b.wrap === false ? "none" : base ? undefined : "square",
      lIns: inset(3, l),
      tIns: inset(0, t),
      rIns: inset(1, r),
      bIns: inset(2, bt),
      ...(base ? {} : { rtlCol: 0 }),
      anchor: base && base.valign === b.valign ? undefined : ANCHOR[b.valign],
    },
    el("a:normAutofit", { fontScale: scale < 1 ? pct(scale) : undefined }),
  );
}
