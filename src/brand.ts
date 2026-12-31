/**
 * Brands: one file with an organization's colors, typefaces, logo and page
 * furniture, applied the same way to PDF, HTML, Word and PowerPoint.
 *
 *   ---
 *   brand: acme            # acme.yaml beside the document or in its brands/ folder, or a bundled brand
 *   brand: styles/acme.yaml
 *   brand: {colors: {primary: "#0a5c36"}}
 *   ---
 *
 * A Brand always has every color and size filled in: what the file leaves out is worked out from
 * what it gives (a panel tint from the main color, say), then taken from DEFAULT_BRAND, so writers
 * never need defaults of their own. Problems are BRAND001 and BRAND002 at the line in the brand
 * file; a brand never stops a document. Logos and font files are read only from the brand file's
 * folder and the folders the document may read from.
 *
 * What it doesn't do: it never changes what a document says, and a document's own front matter
 * (and options) win over it.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from "node:path";
import type { Meta, Pos } from "./ast.js";
import type { Diagnostics, FixSpec } from "./diagnostics.js";
import { closestFix } from "./fixes.js";
import { type LayoutOptions, documentLayout } from "./layoutopts.js";
import { contrast } from "./lint.js";
import type { Color } from "./layout/types.js";
import { rasterSize } from "./svg/image.js";
import { cssColor } from "./util/color.js";
import { documentFamily } from "./typeset/brandfonts.js";
import { type Family, lengthPt } from "./typeset/style.js";
import { noteRead } from "./util/reads.js";
import { parseYaml } from "./util/yaml.js";
import { type ImagePolicy, isInside, isInsideLexically, isNetworkPath, packageRoot } from "./write/assets.js";

export interface BrandColors {
  /** Main colour: headings, rules, table heads. */
  primary: string;
  secondary: string;
  /** Used sparingly: bullets, key figures. */
  accent: string;
  /** Body text and what it sits on. */
  text: string;
  background: string;
  /** Captions, footers. */
  muted: string;
  /** Panels, code, banded rows. */
  surface: string;
  /** Hairlines and table rules. */
  rule: string;
  link: string;
  /** Text on `primary`. */
  onPrimary: string;
  /** Series colours, in order. */
  chart: string[];
}

export interface BrandLogo {
  /** As written in the brand file. */
  src: string;
  /** Resolved and read by the loader. */
  bytes: Uint8Array;
  mime: string;
  natural?: [number, number];
  alt: string;
  /** Width in points. */
  width: number;
}

export interface Brand {
  name: string;
  colors: BrandColors;
  /**
   * Typefaces: values as `mainfont` takes them (a family name, a font file, or a map of files).
   * `names` are the family names Office files refer to.
   */
  fonts: {
    heading?: unknown;
    body?: unknown;
    mono?: unknown;
    names: { heading: string; body: string; mono: string };
    /** The faces themselves, for those that were found: what PDF, HTML and slide measuring use. */
    families?: { heading?: Family; body?: Family; mono?: Family };
  };
  logo?: BrandLogo;
  /** For dark backgrounds; `logo` when absent. */
  logoOnDark?: BrandLogo;
  /** Page setup for documents that don't set their own. */
  document: LayoutOptions;
  /** The colors that were written, before the others were worked out from them. */
  given?: Partial<BrandColors>;
  slides: {
    size: "16:9" | "4:3";
    /** Points. Body text is never shrunk below `minSize`. */
    titleSize: number;
    bodySize: number;
    minSize: number;
    /** The brand sets the body size itself: text is never made larger to fill a slide. */
    bodyGiven?: boolean;
    footer?: string;
    numbers: boolean;
    /** Title and section slides: text on `primary` ("dark") or on `background` ("light"). */
    titleStyle: "dark" | "light";
  };
  /** Where it was read from; absent for the built-in default. */
  file?: string;
}

/** Without a brand: neutral, readable, and what every missing key falls back to. */
export const DEFAULT_BRAND: Brand = {
  name: "default",
  colors: {
    primary: "#1f3a5f",
    secondary: "#3d6a94",
    accent: "#c2571a",
    text: "#1d232a",
    background: "#ffffff",
    muted: "#56606b",
    surface: "#f1f4f7",
    rule: "#c9d1d9",
    link: "#0b57d0",
    onPrimary: "#ffffff",
    chart: ["#1f5a94", "#c2571a", "#2e7d5b", "#7a4fa3", "#b08a00", "#5b6b7a"],
  },
  fonts: { names: { heading: "Segoe UI", body: "Segoe UI", mono: "Consolas" } },
  document: {},
  slides: { size: "16:9", titleSize: 32, bodySize: 20, minSize: 14, numbers: true, titleStyle: "dark" },
};

// ------------------------------------------------------------------ colors

const hex = (c: Color): string => `#${c.map((v) => Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16).padStart(2, "0")).join("")}`;

/** "#rrggbb" as components 0..1. */
export function brandRgb(color: string): Color {
  return [1, 3, 5].map((k) => parseInt(color.slice(k, k + 2), 16) / 255) as Color;
}

/** `share` of a in b. */
function mix(a: string, b: string, share: number): string {
  const [x, y] = [brandRgb(a), brandRgb(b)];
  return hex([0, 1, 2].map((k) => x[k]! * share + y[k]! * (1 - share)) as Color);
}

const ratio = (a: string, b: string): number => contrast(brandRgb(a), brandRgb(b));

/** The color moved toward the text color until it can be read on the background. */
function readable(color: string, background: string, text: string, least: number): string {
  for (let k = 0; k <= 10; k++) {
    const c = mix(text, color, k / 10);
    if (ratio(c, background) >= least) return c;
  }
  return text;
}

/** Every color, from the ones given. */
function fillColors(given: Partial<BrandColors>): BrandColors {
  const d = DEFAULT_BRAND.colors;
  if (!Object.keys(given).length) return d;
  const background = given.background ?? d.background;
  const dark = ratio("#ffffff", background) > ratio("#000000", background);
  const text = given.text ?? (dark ? "#f2f5f8" : d.text);
  const primary = given.primary ?? readable(d.primary, background, text, 3);
  // Only the main color: one hue throughout reads better than the default's orange next to it.
  const accent = given.accent ?? (given.primary ? readable(primary, background, text, 3) : d.accent);
  const secondary = given.secondary ?? mix(primary, background, 0.72);
  const chart = given.chart ?? [...new Set([primary, accent, secondary, ...d.chart])].slice(0, 6);
  return {
    primary,
    secondary,
    accent,
    text,
    background,
    muted: given.muted ?? readable(mix(text, background, 0.65), background, text, 4.5),
    surface: given.surface ?? mix(primary, background, dark ? 0.18 : 0.06),
    rule: given.rule ?? mix(text, background, 0.22),
    link: given.link ?? readable(given.primary ?? d.link, background, text, 4.5),
    onPrimary: given.onPrimary ?? (ratio("#ffffff", primary) >= Math.min(4.5, ratio("#111111", primary)) ? "#ffffff" : "#111111"),
    chart,
  };
}

// ------------------------------------------------------------------ reading

const TOP = ["name", "description", "colors", "fonts", "logo", "document", "slides"] as const;
const COLOR_KEYS = ["primary", "secondary", "accent", "text", "background", "muted", "surface", "rule", "link", "on-primary", "chart"] as const;
const FONT_KEYS = ["heading", "body", "mono"] as const;
const LOGO_KEYS = ["file", "dark", "alt", "width"] as const;
const DOCUMENT_KEYS = ["theme", "papersize", "landscape", "margin", "fontsize", "header", "footer", "page-numbers", "title-align", "heading-align", "heading-rule", "frame"] as const;
const SLIDE_KEYS = ["size", "title-size", "body-size", "min-size", "footer", "numbers", "title-style"] as const;
/** Other spellings people (and models) reach for. */
const ALIASES: Record<string, string> = {
  colours: "colors", color: "colors", palette: "colors", typography: "fonts", font: "fonts", pages: "document", page: "document", presentation: "slides",
  onprimary: "on-primary", foreground: "text", ink: "text", paper: "papersize", "paper-size": "papersize", "font-size": "fontsize", pagenumbers: "page-numbers",
  headings: "heading", title: "heading", monospace: "mono", code: "mono", src: "file", path: "file", light: "file", "aspect-ratio": "size", aspect: "size",
  titlesize: "title-size", bodysize: "body-size", minsize: "min-size", "min-font-size": "min-size", "slide-numbers": "numbers", titlestyle: "title-style",
};
const MAX_BRAND_BYTES = 1_000_000;
const MAX_LOGO_BYTES = 20 * 1024 * 1024;
const LOGO_TYPES: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".svg": "image/svg+xml" };

type Map_ = Record<string, unknown>;
const isMap = (v: unknown): v is Map_ => !!v && typeof v === "object" && !Array.isArray(v);

/** Where keys are in a brand file, by indentation: good for the block style people write, the parent's line otherwise. */
class KeyFinder {
  constructor(
    private readonly file: string | undefined,
    private readonly lines: readonly string[],
    private readonly fallback: Pos | undefined,
  ) {}

  at(path: readonly string[]): Pos | undefined {
    if (!this.file) return this.fallback;
    let from = 0;
    let indent = -1;
    let pos: Pos = { file: this.file, line: 1, col: 1 };
    for (const key of path) {
      const re = new RegExp(`^(\\s*)["']?${key.replace(/[^\w-]/g, "\\$&")}["']?\\s*:\\s*`, "i");
      let found = false;
      for (let i = from; i < this.lines.length && i < 5000; i++) {
        const line = this.lines[i]!;
        const own = /^\s*/.exec(line)![0].length;
        if (i > from && line.trim() && !line.trim().startsWith("#") && own <= indent) break;
        const m = re.exec(line);
        if (!m || own <= indent) continue;
        pos = { file: this.file, line: i + 1, col: m[0].length + 1 };
        from = i + 1;
        indent = own;
        found = true;
        break;
      }
      if (!found) break;
    }
    return pos;
  }
}

class BrandReader {
  constructor(
    private readonly images: ImagePolicy,
    private readonly diagnostics: Diagnostics,
    private readonly keys: KeyFinder,
  ) {}

  private bad(path: string[], message: string, hint: string, value?: unknown, accepted?: readonly string[]): void {
    const near = typeof value === "string" && accepted ? closestFix(value.trim(), accepted) : undefined;
    const fix: FixSpec | undefined = near && { old: (value as string).trim(), new: near.replacement, safe: near.safe };
    this.diagnostics.add("BRAND002", message, this.keys.at(path), { hint: near ? `Did you mean "${near.replacement}"? ${hint}` : hint, fix });
  }

  /** A section's keys in their standard spelling; ones we don't know are reported and dropped. */
  section(value: unknown, path: string[], known: readonly string[]): Map_ {
    const out: Map_ = {};
    if (value === undefined || value === null) return out;
    const where = path.length ? `"${path.join(".")}"` : "A brand";
    if (!isMap(value)) {
      this.bad(path, `${where} must be a list of settings, not ${JSON.stringify(value).slice(0, 60)}`, `Write its keys on indented lines below it: ${known.join(", ")}`);
      return out;
    }
    for (const [raw, v] of Object.entries(value)) {
      let key = raw.trim().replace(/_/g, "-").replace(/([a-z])([A-Z])/g, "$1-$2").toLowerCase();
      if (!known.includes(key)) key = ALIASES[key] ?? key;
      if (!known.includes(key)) {
        const near = closestFix(raw, known);
        const at = this.keys.at([...path, raw]);
        // The fix is to the key, which sits before the value KeyFinder points at.
        this.diagnostics.add("BRAND002", `Unknown brand setting "${[...path, raw].join(".")}"; it is ignored`, at && { ...at, col: 1 }, {
          hint: near ? `Did you mean "${near.replacement}"?` : `Known here: ${known.join(", ")}`,
          fix: near && { old: raw, new: near.replacement, safe: near.safe },
        });
        continue;
      }
      if (v !== null && v !== "") out[key] = v;
    }
    return out;
  }

  color(value: unknown, path: string[]): string | undefined {
    const c = typeof value === "string" || typeof value === "number" ? cssColor(String(value).trim()) : undefined;
    if (c) return c;
    const isComment = value === undefined || value === null;
    this.bad(path, `"${path.join(".")}" is not a color: ${JSON.stringify(value)}`, isComment ? 'Put the color in quotes: "#0a5c36" (YAML reads an unquoted # as a comment)' : 'Use "#rrggbb", "rgb(10, 92, 54)" or a color name');
    return undefined;
  }

  private number(value: unknown, path: string[], min: number, max: number): number | undefined {
    if (value === undefined) return undefined;
    const m = /^\s*(\d+(?:\.\d+)?)\s*(?:pt)?\s*$/i.exec(String(value));
    const n = m ? Number(m[1]) : Number.NaN;
    if (n >= min && n <= max) return n;
    this.bad(path, `"${path.join(".")}" has an unusable value ${JSON.stringify(value)}`, `Use a size in points from ${min} to ${max}`);
    return undefined;
  }

  private text(value: unknown, path: string[]): string | undefined {
    if (value === undefined) return undefined;
    if (typeof value === "string" || typeof value === "number") return String(value).trim() || undefined;
    this.bad(path, `"${path.join(".")}" must be text, not ${JSON.stringify(value).slice(0, 60)}`, "Write it in quotes on the same line");
    return undefined;
  }

  private choice<T extends string>(value: unknown, path: string[], accepted: readonly T[]): T | undefined {
    if (value === undefined) return undefined;
    const v = String(value).trim().toLowerCase().replace(/^(\d+)[x/](\d+)$/, "$1:$2");
    if (accepted.includes(v as T)) return v as T;
    this.bad(path, `"${path.join(".")}" has an unusable value ${JSON.stringify(value)}`, `Use one of ${accepted.join(", ")}`, value, accepted);
    return undefined;
  }

  private logo(src: string, path: string[], alt: string, width: number): BrandLogo | undefined {
    if (/^(https?|data|file):/i.test(src) || isNetworkPath(src)) {
      this.bad(path, `Logo ${src.slice(0, 80)} was not read`, "Save the logo next to the brand file and give its file name");
      return undefined;
    }
    const abs = isAbsolute(src) ? src : resolve(this.images.baseDir, src);
    const mime = LOGO_TYPES[extname(abs).toLowerCase()];
    if (!mime) {
      this.bad(path, `Logo ${src} is not a type every output can show`, "Use an SVG, PNG or JPEG file");
      return undefined;
    }
    const roots = [this.images.baseDir, ...this.images.allowPaths];
    // On the path's text first, so nothing outside is even looked at; symlinks are resolved below.
    if (!isInsideLexically(abs, roots) || (existsSync(abs) && !isInside(abs, roots))) {
      this.bad(path, `Logo ${src} is outside the brand's folder and was not read`, "Copy it next to the brand file, or pass --allow-path <folder>");
      return undefined;
    }
    try {
      noteRead(abs);
      const st = statSync(abs);
      if (!st.isFile()) throw new Error("not a file");
      if (st.size > MAX_LOGO_BYTES) throw new Error("too large");
      const bytes = new Uint8Array(readFileSync(abs));
      const natural = mime === "image/svg+xml" ? svgSize(Buffer.from(bytes).toString("utf8")) : rasterSize(bytes, mime === "image/png" ? "png" : "jpeg");
      if (!natural) {
        this.bad(path, `Logo ${src} could not be read as ${mime.replace("image/", "").replace("+xml", "").toUpperCase()}`, "Open it in an image program and save it again");
        return undefined;
      }
      return { src, bytes, mime, natural: [natural.width, natural.height], alt, width };
    } catch {
      let near: ReturnType<typeof closestFix>;
      try {
        near = closestFix(basename(src), readdirSync(dirname(abs)).filter((n) => LOGO_TYPES[extname(n).toLowerCase()]).slice(0, 2000), 3);
      } catch {
        near = undefined;
      }
      this.diagnostics.add("BRAND002", `Logo not found: ${src}`, this.keys.at(path), {
        hint: near ? `There is ${near.replacement} in the same folder` : "Give its path relative to the brand file",
        fix: near && { old: basename(src), new: near.replacement, safe: near.safe },
      });
      return undefined;
    }
  }

  read(value: unknown, fallbackName: string): Brand {
    const d = DEFAULT_BRAND;
    const top = this.section(value, [], TOP);

    const { full, given } = this.palette(top.colors, {});

    const fontMap = this.section(typeof top.fonts === "string" ? { heading: top.fonts, body: top.fonts } : top.fonts, ["fonts"], FONT_KEYS);
    const names = { ...d.fonts.names };
    const families: NonNullable<Brand["fonts"]["families"]> = {};
    if (fontMap.body !== undefined) fontMap.heading ??= fontMap.body;
    for (const key of FONT_KEYS) {
      const v = fontMap[key];
      if (v === undefined) continue;
      const same = key === "body" && fontMap.heading === v;
      const family = same ? families.heading : documentFamily(`the brand's ${key} font`, v, this.images, this.diagnostics);
      if (family) families[key] = family;
      if (typeof v === "string" && !/\.\w{3,5}$/.test(v)) names[key] = v.trim();
      else if (family) names[key] = family.regular.familyName;
    }

    const logoMap = this.section(typeof top.logo === "string" ? { file: top.logo } : top.logo, ["logo"], LOGO_KEYS);
    const alt = this.text(logoMap.alt, ["logo", "alt"]) ?? `${String(top.name ?? fallbackName)} logo`;
    let width = 90;
    if (logoMap.width !== undefined) {
      const w = lengthPt(String(logoMap.width), Number.NaN);
      if (w >= 8 && w <= 400) width = w;
      else this.bad(["logo", "width"], `"logo.width" has an unusable value ${JSON.stringify(logoMap.width)}`, 'Use a length such as "1.2in" or "30mm"');
    }
    const logoAt = (key: "file" | "dark") => {
      const src = this.text(logoMap[key], ["logo", key]);
      return src ? this.logo(src, typeof top.logo === "string" ? ["logo"] : ["logo", key], alt, width) : undefined;
    };
    const logo = logoAt("file");
    const logoOnDark = logoAt("dark");

    const pages = this.section(top.document, ["document"], DOCUMENT_KEYS);
    const document = documentLayout({}, { extra: pages } as Meta, this.diagnostics, (key) => this.keys.at(["document", key]), { code: "BRAND002", what: "Brand setting" });

    const sl = this.section(top.slides, ["slides"], SLIDE_KEYS);
    const bodySize = this.number(sl["body-size"], ["slides", "body-size"], 8, 60) ?? d.slides.bodySize;
    let minSize = this.number(sl["min-size"], ["slides", "min-size"], 6, 40) ?? Math.min(d.slides.minSize, bodySize);
    if (minSize > bodySize) {
      this.bad(["slides", "min-size"], `"slides.min-size" (${minSize}) is larger than the body size (${bodySize})`, "The body size is used for both");
      minSize = bodySize;
    }
    const numbers = sl.numbers === undefined ? d.slides.numbers : !/^(false|no|off|none)$/i.test(String(sl.numbers));
    const slides: Brand["slides"] = {
      size: this.choice(sl.size, ["slides", "size"], ["16:9", "4:3"]) ?? d.slides.size,
      titleSize: this.number(sl["title-size"], ["slides", "title-size"], 10, 96) ?? d.slides.titleSize,
      bodySize,
      minSize,
      numbers,
      titleStyle: this.choice(sl["title-style"], ["slides", "title-style"], ["dark", "light"]) ?? d.slides.titleStyle,
      ...(sl["body-size"] === undefined ? {} : { bodyGiven: true }),
    };
    const footer = this.text(sl.footer, ["slides", "footer"]) ?? document.footer;
    if (footer) slides.footer = footer;

    const brand: Brand = { name: this.text(top.name, ["name"]) ?? fallbackName, colors: full, fonts: { ...fontMap, names, families }, document, slides, given };
    if (logo) brand.logo = logo;
    if (logoOnDark) brand.logoOnDark = logoOnDark;
    return brand;
  }

  /** The colors written, over `under`, with the rest worked out from them. */
  palette(value: unknown, under: Partial<BrandColors>): { full: BrandColors; given: Partial<BrandColors> } {
    const colors: Partial<BrandColors> = {};
    for (const [key, v] of Object.entries(this.section(value, ["colors"], COLOR_KEYS))) {
      if (key === "chart") {
        const list = (Array.isArray(v) ? v : [v]).slice(0, 24).map((c) => this.color(c, ["colors", "chart"])).filter((c): c is string => !!c);
        if (list.length) colors.chart = list;
      } else {
        const c = this.color(v, ["colors", key]);
        if (c) colors[key === "on-primary" ? "onPrimary" : (key as "primary")] = c;
      }
    }
    // `primary: #0a5c36` without quotes is an empty value and a comment.
    if (isMap(value)) for (const [k, v] of Object.entries(value)) if (v === null) this.color(undefined, ["colors", k]);
    const given = { ...under, ...colors };
    const full = fillColors(given);
    this.checkContrast(full, colors);
    return { full, given };
  }

  /** Pairs that carry text, where at least one of the two was chosen by the brand. */
  private checkContrast(c: BrandColors, given: Partial<BrandColors>): void {
    const pairs: ["text" | "muted" | "link" | "primary" | "onPrimary", "background" | "primary", number, string][] = [
      ["text", "background", 4.5, "body text"],
      ["muted", "background", 4.5, "captions and footers"],
      ["link", "background", 4.5, "links"],
      ["primary", "background", 3, "headings"],
      ["onPrimary", "primary", 4.5, "text on the main color"],
    ];
    for (const [fg, bg, least, what] of pairs) {
      const r = ratio(c[fg], c[bg]);
      const key = given[fg] !== undefined ? fg : given[bg] !== undefined ? bg : undefined;
      if (r >= least || !key) continue;
      this.diagnostics.add("A11Y002", `The brand's ${what} would be hard to read: ${c[fg]} on ${c[bg]} has a contrast of ${r.toFixed(1)}:1, and ${least}:1 is the least`, this.keys.at(["colors", key === "onPrimary" ? "on-primary" : key]), {
        hint: ratio("#ffffff", c[bg]) < ratio("#000000", c[bg]) ? "Use a darker color" : "Use a lighter color",
      });
    }
  }
}

/** An SVG's size in user units, from width and height or the viewBox. */
export function svgSize(svg: string): { width: number; height: number } | undefined {
  const tag = /<svg\b[^>]*>/i.exec(svg.slice(0, 200_000))?.[0];
  if (!tag) return undefined;
  const attr = (n: string) => new RegExp(`\\s${n}\\s*=\\s*["']([^"']*)["']`, "i").exec(tag)?.[1];
  const len = (v: string | undefined) => (v && /^\s*\d*\.?\d+\s*(px|pt|cm|mm|in|pc)?\s*$/i.test(v) ? lengthPt(/[a-z]/i.test(v) ? v : `${v}px`, 0) / 0.75 : 0);
  const box = attr("viewBox")?.trim().split(/[\s,]+/).map(Number);
  const [bw, bh] = box?.length === 4 && box[2]! > 0 && box[3]! > 0 ? [box[2]!, box[3]!] : [0, 0];
  let w = len(attr("width"));
  let h = len(attr("height"));
  if (w && !h && bw) h = (w * bh) / bw;
  if (h && !w && bh) w = (h * bw) / bh;
  if (!w || !h) [w, h] = [bw, bh];
  return w > 0 && h > 0 ? { width: w, height: h } : undefined;
}

// ------------------------------------------------------------------ finding

/** The brands that come with the package. */
export function listBrands(): string[] {
  try {
    return readdirSync(join(packageRoot(), "brands")).filter((n) => /\.ya?ml$/i.test(n)).map((n) => n.replace(/\.ya?ml$/i, "")).sort();
  } catch {
    return [];
  }
}

const NAMES = (name: string) => [`${name}.yaml`, `${name}.yml`, `${name}.json`, `${name}.brand.yaml`, join(name, "brand.yaml"), join(name, "brand.yml"), join(name, "brand.json")];
const isFileName = (s: string) => /\.(ya?ml|json)$/i.test(s);

/** The brand file a name or path means, and whether it is one of the package's own. */
function findBrand(spec: string, images: ImagePolicy): { file: string; bundled?: boolean } | { outside: string } | undefined {
  if (isNetworkPath(spec)) return { outside: spec };
  const roots = [images.baseDir, ...images.allowPaths];
  const candidates = isFileName(spec) ? [spec] : [...NAMES(spec), ...NAMES(spec).map((n) => join("brands", n))];
  let outside: string | undefined;
  for (const root of roots)
    for (const c of candidates) {
      const abs = resolve(root, c);
      if (!isInsideLexically(abs, roots)) {
        outside ??= c;
        continue;
      }
      noteRead(abs);
      if (!existsSync(abs) || !statSync(abs).isFile()) continue;
      if (!isInside(abs, roots)) return { outside: c };
      return { file: abs };
    }
  if (outside && isFileName(spec)) return { outside };
  if (/^[a-z0-9-]+$/i.test(spec)) {
    const own = join(packageRoot(), "brands", `${spec.toLowerCase()}.yaml`);
    if (existsSync(own)) return { file: own, bundled: true };
  }
  return undefined;
}

/** What a theme's own look starts from, when a document changes only some of its colors. */
const THEME_COLORS: Record<string, Partial<BrandColors>> = { elegant: { primary: "#7a4d1f", accent: "#b28e5e", text: "#2d241c" } };

/**
 * The brand a document is set in: the one it asks for (askedBrand), with the document's own `colors`
 * over it. DEFAULT_BRAND itself when it asks for neither.
 */
export function documentBrand(spec: string | undefined, meta: Meta, images: ImagePolicy, diagnostics: Diagnostics, locate?: (key: string) => Pos | undefined, brandPaths: readonly string[] = [], theme?: string): Brand {
  const brand = askedBrand(spec, meta, images, diagnostics, locate, brandPaths);
  const own = meta.extra?.colors;
  if (own === undefined || own === null || own === "") return brand;
  const at = locate?.("colors");
  const lines = at && diagnostics.sourceLines(at.file);
  const reader = new BrandReader(images, diagnostics, new KeyFinder(lines ? at.file : undefined, lines ?? [], at));
  const { full, given } = reader.palette(typeof own === "string" ? { primary: own } : own, brand.given ?? THEME_COLORS[theme ?? ""] ?? {});
  // Nothing in it could be read: the look stays as it was, and the reader has said why.
  return Object.keys(given).length || brand !== DEFAULT_BRAND ? { ...brand, colors: full, given } : brand;
}

/**
 * The brand asked for: `spec` (an option) first, then the document's own `brand`, then the
 * default, which is DEFAULT_BRAND itself, so callers can tell that no brand was asked for.
 * `brandPaths` are more folders a brand file may be in (the caller's own, not the document's).
 * Problems are BRAND001 and BRAND002; the result is always usable.
 */
function askedBrand(spec: string | undefined, meta: Meta, images: ImagePolicy, diagnostics: Diagnostics, locate?: (key: string) => Pos | undefined, brandPaths: readonly string[] = []): Brand {
  const asked = spec ?? meta.extra?.brand;
  if (asked === undefined || asked === null || asked === "" || asked === false || asked === "default" || asked === "none") return DEFAULT_BRAND;
  const at = spec === undefined ? locate?.("brand") : undefined;
  const policy = { ...images, embed: false };
  if (isMap(asked)) return new BrandReader(policy, diagnostics, new KeyFinder(undefined, [], at)).read(asked, "brand");
  if (typeof asked !== "string") {
    diagnostics.add("BRAND001", `"brand" must be a name or a file, not ${JSON.stringify(asked)}`, at, { hint: "brand: acme (for acme.yaml next to the document) or brand: styles/acme.yaml" });
    return DEFAULT_BRAND;
  }
  const found = findBrand(asked.trim(), { ...images, allowPaths: [...images.allowPaths, ...brandPaths] });
  if (!found || "outside" in found) {
    const near = found ? undefined : closestFix(asked, new Set([...listBrands(), ...nearbyBrands(images)]));
    diagnostics.add("BRAND001", found ? `Brand file outside the document folder was not read: ${asked}` : `Brand not found: ${asked}`, at, {
      hint: found
        ? "Move it next to the document, or pass --allow-path <folder>"
        : near
          ? `Did you mean "${near.replacement}"?`
          : `Looked for ${isFileName(asked) ? asked : `${asked}.yaml`} next to the document${isFileName(asked) ? "" : " and in its brands/ folder"}. Bundled brands: ${listBrands().join(", ")}`,
      fix: near && { old: asked, new: near.replacement, safe: near.safe },
    });
    return DEFAULT_BRAND;
  }
  const rel = relative(resolve(images.baseDir), found.file).replace(/\\/g, "/");
  const shown = rel.startsWith("..") || isAbsolute(rel) ? found.file : rel;
  let text: string;
  try {
    if (statSync(found.file).size > MAX_BRAND_BYTES) throw new Error("it is larger than 1 MB, so it is not a brand file");
    text = readFileSync(found.file, "utf8");
  } catch (e) {
    diagnostics.add("BRAND001", `Brand file ${shown} could not be read: ${(e as Error).message.split("\n")[0]}`, at);
    return DEFAULT_BRAND;
  }
  diagnostics.registerSource(shown, text);
  const parsed = parseYaml(text);
  if (parsed.error || !isMap(parsed.value)) {
    const e = parsed.error;
    diagnostics.add("BRAND001", e ? `Brand file ${shown} is not valid YAML: ${e.message}` : `Brand file ${shown} has no settings in it`, { file: shown, line: e?.line ?? 1, col: e?.col ?? 1 }, {
      hint: e ? "Check the indentation and quotes on that line" : "Start with colors: and an indented primary: \"#rrggbb\"",
    });
    return DEFAULT_BRAND;
  }
  // The brand's own files are found from the brand file's folder.
  const from: ImagePolicy = { ...policy, baseDir: dirname(found.file), allowPaths: found.bundled ? [] : [images.baseDir, ...images.allowPaths] };
  const stem = basename(found.file).replace(/(\.brand)?\.\w+$/i, "");
  const brand = new BrandReader(from, diagnostics, new KeyFinder(shown, text.split(/\r?\n/), at)).read(parsed.value, stem === "brand" ? basename(dirname(found.file)) : stem);
  brand.file = found.file;
  return brand;
}

/** Brand names near the document, for "did you mean". */
function nearbyBrands(images: ImagePolicy): string[] {
  try {
    return readdirSync(join(images.baseDir, "brands")).slice(0, 500).map((n) => n.replace(/(\.brand)?\.(ya?ml|json)$/i, ""));
  } catch {
    return [];
  }
}
