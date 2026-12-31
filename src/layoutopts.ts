/**
 * Page layout chosen by the document itself, so one file carries everything
 * an agent needs to change: front matter keys in pandoc's spelling, or the
 * LaTeX reader's \documentclass and geometry options (kept in meta.extra).
 * Options given to convert() (the CLI's flags, the MCP tool's arguments) win.
 *
 *   theme: modern            papersize: a4        fontsize: 12pt
 *   geometry: margin=2cm     margin: 1in          landscape: true
 *   page-numbers: right      header: Draft        footer: Internal
 *   title-align: center      heading-align: center      heading-rule: true
 *   frame: double            (a border around every page: single, double, or a color)
 *   max-pages: 1             (the layout is tightened to fit; see src/fit.ts)
 *   layout-repair: false     (tables, long tokens and page breaks are left as they come)
 */

import type { Meta, Pos } from "./ast.js";
import type { Diagnostics } from "./diagnostics.js";
import { closestFix } from "./fixes.js";
import { cssColor } from "./util/color.js";
import { listThemes } from "./write/assets.js";
import { PAPER, lengthPt } from "./typeset/style.js";
import { parseMicrotype } from "./layout/microtype.js";

export type PaperName = "letter" | "a4" | "a5" | "legal" | "b5";
export type PageNumbers = "center" | "right" | "none";

/** How a page is dressed, over its theme. */
export interface Dress {
  titleAlign?: "left" | "center";
  headingAlign?: "left" | "center";
  /** A rule under top-level headings. */
  headingRule?: boolean;
  /** A border around every page; in the headings' color unless it names its own ("#rrggbb"). */
  frame?: { double: boolean; color?: string } | false;
}

/** Only what was set, so a theme's own look stays where nothing was asked for. */
export function dressOf(l: LayoutOptions): Dress {
  const { titleAlign, headingAlign, headingRule, frame } = l;
  return Object.fromEntries(Object.entries({ titleAlign, headingAlign, headingRule, frame }).filter(([, v]) => v !== undefined));
}

export interface LayoutOptions extends Dress {
  theme?: string;
  paper?: PaperName;
  landscape?: boolean;
  margin?: string;
  pageNumbers?: PageNumbers;
  header?: string;
  footer?: string;
  /** Body size in points (10, 11, 12 ...). */
  fontSize?: number;
  /** Page limit the PDF is fitted to (src/fit.ts). */
  maxPages?: number;
  /** Fit what does not fit without changing the text (default on). */
  layoutRepair?: boolean;
  tagged?: boolean;
  /** Used where neither the options nor the document set them: what the repair loop tries (src/repair.ts). */
  suggested?: { margin?: string; fontSize?: number };
}

const LENGTH = /^\s*\d+(?:\.\d+)?\s*(?:in|cm|mm|pt|px|pc)\s*$/i;

function text(v: unknown): string | undefined {
  if (typeof v === "string") return v.trim();
  if (typeof v === "number") return String(v);
  return undefined;
}

function flag(v: unknown): boolean | undefined {
  if (typeof v === "boolean") return v;
  const s = text(v)?.toLowerCase();
  if (s === "true" || s === "yes" || s === "on") return true;
  if (s === "false" || s === "no" || s === "off") return false;
  return undefined;
}

/** "a4", "a4paper", "A4", "letterpaper", "US Letter" -> a paper name. */
export function paperName(v: string): PaperName | undefined {
  const s = v.toLowerCase().replace(/paper$/, "").replace(/^us\s*/, "").trim();
  return s in PAPER ? (s as PaperName) : undefined;
}

/**
 * LaTeX geometry options ("margin=1in", "top=2cm,bottom=2cm,hmargin=1.5in", "a4paper, landscape") as a
 * margin string (top,right,bottom,left), a paper and an orientation. Unknown keys are ignored.
 */
export function parseGeometry(spec: string): { margin?: string; paper?: PaperName; landscape?: boolean; bad?: string } {
  const sides: Record<"top" | "right" | "bottom" | "left", string | undefined> = { top: undefined, right: undefined, bottom: undefined, left: undefined };
  let paper: PaperName | undefined;
  let landscape: boolean | undefined;
  let bad: string | undefined;
  for (const part of spec.split(",").map((s) => s.trim()).filter(Boolean)) {
    const [rawKey, rawValue] = part.split("=").map((s) => s.trim()) as [string, string | undefined];
    const key = rawKey.toLowerCase();
    if (rawValue === undefined) {
      const p = paperName(key);
      if (p) paper = p;
      else if (key === "landscape") landscape = true;
      else if (key === "portrait") landscape = false;
      continue;
    }
    if (key === "paper" || key === "papername") {
      paper = paperName(rawValue) ?? paper;
      continue;
    }
    const set = (names: (keyof typeof sides)[]) => {
      if (!LENGTH.test(rawValue)) {
        bad ??= `${rawKey}=${rawValue}`;
        return;
      }
      for (const n of names) sides[n] = rawValue;
    };
    if (key === "margin") set(["top", "right", "bottom", "left"]);
    else if (key === "hmargin" || key === "lrmargin") set(["left", "right"]);
    else if (key === "vmargin" || key === "tbmargin") set(["top", "bottom"]);
    else if (key === "top" || key === "tmargin") set(["top"]);
    else if (key === "bottom" || key === "bmargin") set(["bottom"]);
    else if (key === "left" || key === "lmargin" || key === "inner") set(["left"]);
    else if (key === "right" || key === "rmargin" || key === "outer") set(["right"]);
  }
  const any = Object.values(sides).some(Boolean);
  const margin = any ? [sides.top, sides.right, sides.bottom, sides.left].map((v) => v ?? "1in").join(",") : undefined;
  return { margin, paper, landscape, bad };
}

/** The layout for a document: options first, then what the document asks for. Bad values are OPT001 (a brand file's page setup is read the same way, and reported as its own). */
export function documentLayout(opts: LayoutOptions, meta: Meta, diagnostics: Diagnostics, locate?: (key: string) => Pos | undefined, source: { code: "OPT001" | "BRAND002"; what: string } = { code: "OPT001", what: "Front matter" }): LayoutOptions {
  const x = meta.extra ?? {};
  // With the key's line known, a near miss of an accepted value comes with a fix ("modren" to "modern").
  const bad = (key: string, value: unknown, hint: string, accepted?: readonly string[]) => {
    const at = locate?.(key);
    const near = at && typeof value === "string" && accepted ? closestFix(value.trim(), accepted) : undefined;
    diagnostics.add(source.code, `${source.what} "${key}" has an unusable value ${JSON.stringify(value)}`, at, {
      hint: near ? `Did you mean "${near.replacement}"? ${hint}` : hint,
      fix: near && { old: (value as string).trim(), new: near.replacement, safe: near.safe },
    });
  };
  const out: LayoutOptions = { ...opts };
  if (opts.margin !== undefined && !opts.margin.split(/[,\s]+/).filter(Boolean).every((p) => LENGTH.test(p))) {
    diagnostics.add("OPT001", `The margin ${JSON.stringify(opts.margin)} is not a length`, undefined, { hint: 'Give one length with its unit ("1in") or two to four, e.g. "1in,0.8in"' });
    out.margin = undefined;
  }

  const theme = text(x.theme);
  if (out.theme === undefined && theme) {
    if (listThemes().includes(theme)) out.theme = theme;
    else bad("theme", theme, `Themes: ${listThemes().join(", ")}; article is used`, listThemes());
  }

  if (out.paper === undefined) {
    for (const key of ["papersize", "paper"]) {
      const v = text(x[key]);
      if (!v) continue;
      const p = paperName(v);
      if (p) out.paper = p;
      else bad(key, v, `Use one of ${Object.keys(PAPER).join(", ")}`, Object.keys(PAPER));
      break;
    }
  }

  const geometry = Array.isArray(x.geometry) ? x.geometry.map((g) => text(g) ?? "").join(",") : text(x.geometry);
  const g = geometry ? parseGeometry(geometry) : undefined;
  if (g?.bad) bad("geometry", g.bad, 'Lengths need a unit, e.g. "margin=1in" or "top=2cm,left=1.5cm"');
  if (out.margin === undefined) {
    const m = text(x.margin);
    if (m) {
      if (m.split(/[,\s]+/).filter(Boolean).every((p) => LENGTH.test(p))) out.margin = m;
      else bad("margin", m, 'Give one length ("1in") or two to four, e.g. "1in, 0.8in"');
    } else if (g?.margin) out.margin = g.margin;
  }
  if (out.paper === undefined && g?.paper) out.paper = g.paper;

  if (out.landscape === undefined) {
    const l = x.landscape !== undefined ? flag(x.landscape) : undefined;
    if (x.landscape !== undefined && l === undefined) bad("landscape", x.landscape, "Use true or false");
    const classLandscape = text(x.classoption)?.split(",").some((o) => o.trim() === "landscape");
    out.landscape = l ?? g?.landscape ?? (classLandscape || undefined);
  }

  if (out.margin !== undefined) {
    // top, right, bottom, left as in CSS; at least an inch of text has to remain each way.
    const v = out.margin.split(/[,\s]+/).filter(Boolean).map((p) => lengthPt(p, 72));
    const [w, h] = PAPER[out.paper ?? "letter"] ?? PAPER.letter!;
    const [width, height] = out.landscape ? [h, w] : [w, h];
    const across = (v[1] ?? v[0]!) + (v[3] ?? v[1] ?? v[0]!);
    const down = v[0]! + (v[2] ?? v[0]!);
    if (width - across < 72 || height - down < 72) {
      diagnostics.add("OPT001", `The margin ${JSON.stringify(out.margin)} leaves no room for text on the page; the default is used`, locate?.("margin") ?? locate?.("geometry"), { hint: `The page is ${(width / 72).toFixed(1)}in by ${(height / 72).toFixed(1)}in` });
      out.margin = undefined;
    }
  }

  if (out.pageNumbers === undefined) {
    const raw = x["page-numbers"] ?? x.pageNumbers;
    if (raw !== undefined) {
      const v = raw === false ? "none" : text(raw)?.toLowerCase();
      if (v === "center" || v === "right" || v === "none") out.pageNumbers = v;
      else bad("page-numbers", raw, 'Use "center", "right" or "none"', ["center", "right", "none"]);
    }
  }
  for (const [key, to] of [["title-align", "titleAlign"], ["heading-align", "headingAlign"]] as const) {
    const v = text(x[key])?.toLowerCase();
    if (v === undefined || out[to] !== undefined) continue;
    if (v === "left" || v === "center") out[to] = v;
    else bad(key, x[key], 'Use "left" or "center"', ["left", "center"]);
  }
  if (out.headingRule === undefined && x["heading-rule"] !== undefined) {
    const v = flag(x["heading-rule"]);
    if (v === undefined) bad("heading-rule", x["heading-rule"], "Use true or false", ["true", "false"]);
    else out.headingRule = v;
  }
  if (out.frame === undefined && x.frame !== undefined && x.frame !== null) {
    const v = pageFrame(x.frame);
    if (v === undefined) bad("frame", x.frame, 'Use "single", "double", "none" or a color in quotes, e.g. "double #8b1e1e"', ["single", "double", "none"]);
    else out.frame = v;
  }
  for (const key of ["header", "footer"] as const) {
    const v = text(x[key]);
    if (out[key] === undefined && v) out[key] = v;
  }

  if (out.maxPages === undefined) {
    const raw = x["max-pages"] ?? x.maxPages;
    if (raw !== undefined) {
      const n = Number(raw);
      if (Number.isInteger(n) && n >= 1 && n <= 10000) out.maxPages = n;
      else bad("max-pages", raw, "Use a whole number of pages, e.g. 1");
    }
  }

  if (out.layoutRepair === undefined) {
    const raw = x["layout-repair"] ?? x.layoutRepair;
    const v = raw === undefined ? undefined : flag(raw);
    if (raw !== undefined && v === undefined) bad("layout-repair", raw, "Use true or false", ["true", "false"]);
    out.layoutRepair = v;
  }

  if (out.tagged === undefined) {
    const v = x.tagged === undefined ? undefined : flag(x.tagged);
    if (x.tagged !== undefined && v === undefined) bad("tagged", x.tagged, "Use true or false", ["true", "false"]);
    out.tagged = v;
  }

  // Read by the typesetter (src/typeset/index.ts); only checked here.
  if (x.microtype !== undefined && parseMicrotype(x.microtype, undefined) === undefined) {
    bad("microtype", x.microtype, 'Use true or false, or options such as "protrusion=true, expansion=false"');
  }

  if (out.fontSize === undefined) {
    const raw = x.fontsize ?? x["font-size"];
    if (raw !== undefined) {
      const m = /^\s*(\d+(?:\.\d+)?)\s*(pt)?\s*$/i.exec(String(raw));
      const size = m ? Number(m[1]) : NaN;
      if (size >= 6 && size <= 24) out.fontSize = size;
      else bad("fontsize", raw, 'Use a size in points from 6 to 24, e.g. "12pt"');
    }
  }
  out.margin ??= opts.suggested?.margin;
  out.fontSize ??= opts.suggested?.fontSize;
  return out;
}


/** `frame: double`, `frame: "#8b1e1e"`, `frame: "double darkred"`; undefined when it is none of these. */
function pageFrame(value: unknown): LayoutOptions["frame"] {
  const on = flag(value);
  if (on !== undefined) return on && { double: false };
  const words = text(value)?.toLowerCase().split(/\s+/).filter(Boolean) ?? [];
  if (words.length === 1 && words[0] === "none") return false;
  let color: string | undefined;
  let double: boolean | undefined;
  for (const w of words) {
    if (double === undefined && (w === "single" || w === "double")) double = w === "double";
    else if (color === undefined && (color = cssColor(w))) continue;
    else return undefined;
  }
  return words.length ? { double: !!double, ...(color ? { color } : {}) } : undefined;
}

/** The position of a top-level front-matter key in a Markdown file's source, for fixes to its value. */
export function frontMatterLocator(diagnostics: Diagnostics, file: string | undefined): (key: string) => Pos | undefined {
  return (key) => {
    const lines = diagnostics.sourceLines(file);
    if (!lines || lines[0]?.trim() !== "---") return undefined;
    for (let i = 1; i < lines.length && i < 1000; i++) {
      const l = lines[i]!;
      if (/^(---|\.\.\.)\s*$/.test(l)) return undefined;
      if (l.startsWith(key) && /^\s*:/.test(l.slice(key.length))) return { ...(file ? { file } : {}), line: i + 1, col: 1 };
    }
    return undefined;
  };
}

/** What neither the options nor the document set, from the brand. */
export function withBrandLayout(layout: LayoutOptions, brand: LayoutOptions): LayoutOptions {
  const out: LayoutOptions = { ...layout };
  for (const [k, v] of Object.entries(brand)) if (v !== undefined && out[k as keyof LayoutOptions] === undefined) (out as Record<string, unknown>)[k] = v;
  return out;
}
