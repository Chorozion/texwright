/**
 * Makes a brand out of a company's PowerPoint or Word template:
 *
 *   texwright brand company.pptx -o brands/company.yaml
 *
 * It reads the theme (colors, typefaces), the slide master or the Word styles (sizes, title color,
 * footer), the page setup, and finds the logo on the master or in the page header. The result is an
 * ordinary brand file that a person can read and change, with a list of what was found and what has to be
 * looked at. A template is a stranger's file: only its own parts are read, and nothing it links to.
 *
 * It takes over the look, not the content: slides and text in the template are left where they are.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import { brandRgb } from "../brand.js";
import type { BrandColors } from "../brand.js";
import { contrast } from "../lint.js";
import type { XmlElement } from "../svg/xml.js";
import { rasterSize } from "../svg/image.js";
import { OfficePackage, attr, deep, kid, kids, local } from "./package.js";
import { ZipError } from "./ziperror.js";

export interface ImportedBrand {
  /** The brand file. */
  yaml: string;
  /** Pictures to put beside it. */
  files: { name: string; bytes: Uint8Array }[];
  /** What a person should know or check, one sentence each. */
  notes: string[];
}

const EMU = 12700; // per point
const ratio = (a: string, b: string) => contrast(brandRgb(a), brandRgb(b));
const saturation = (c: string) => {
  const [r, g, b] = brandRgb(c);
  const [hi, lo] = [Math.max(r!, g!, b!), Math.min(r!, g!, b!)];
  return hi === 0 ? 0 : (hi - lo) / hi;
};
const num = (v: string | undefined) => (v === undefined || !/^-?\d+(\.\d+)?$/.test(v) ? undefined : Number(v));

/** Throws a ZipError when the file is not a Word or PowerPoint package. */
export function brandFromTemplate(bytes: Uint8Array, name: string): ImportedBrand {
  const pkg = new OfficePackage(bytes);
  const main = pkg.target("", { type: "officeDocument" });
  const root = main ? pkg.xml(main) : undefined;
  if (main && root && local(root) === "presentation") return fromSlides(pkg, main, root, name);
  if (main && root && local(root) === "document") return fromWord(pkg, main, root, name);
  throw new ZipError("it is not a Word or PowerPoint file (.docx, .dotx, .pptx, .potx)");
}

// ------------------------------------------------------------------ themes

interface Theme {
  colors: Map<string, string>;
  heading?: string;
  body?: string;
}

/** The theme's twelve colors as "#rrggbb", and its two typefaces. */
function readTheme(pkg: OfficePackage, part: string | undefined): Theme {
  const elements = kid(part ? pkg.xml(part) : undefined, "themeElements");
  const colors = new Map<string, string>();
  for (const slot of kids(kid(elements, "clrScheme"))) {
    const value = kids(slot)[0];
    const hex = value && (local(value) === "sysClr" ? attr(value, "lastClr") ?? (attr(value, "val") === "window" ? "ffffff" : "000000") : attr(value, "val"));
    if (hex && /^[0-9a-f]{6}$/i.test(hex)) colors.set(local(slot), `#${hex.toLowerCase()}`);
  }
  const face = (which: string) => attr(kid(elements, "fontScheme", which, "latin"), "typeface")?.trim() || undefined;
  return { colors, heading: face("majorFont"), body: face("minorFont") };
}

/** A color element (solidFill's child) as "#rrggbb", through the master's color map and the common changes to it. */
function resolveColor(fill: XmlElement | undefined, theme: Theme, map: ReadonlyMap<string, string>): string | undefined {
  const c = kids(fill)[0];
  if (!c) return undefined;
  const val = attr(c, "val") ?? "";
  let hex: string | undefined;
  if (local(c) === "srgbClr") hex = /^[0-9a-f]{6}$/i.test(val) ? `#${val.toLowerCase()}` : undefined;
  else if (local(c) === "schemeClr") hex = theme.colors.get(map.get(val) ?? val);
  if (!hex) return undefined;
  // lumMod and lumOff scale and shift the lightness of the HSL color.
  const share = (n: string) => (num(attr(kid(c, n), "val")) ?? Number.NaN) / 100000;
  const [mod, off] = [share("lumMod"), share("lumOff")];
  if (Number.isNaN(mod) && Number.isNaN(off)) return hex;
  const [r, g, b] = brandRgb(hex) as [number, number, number];
  const [hi, lo] = [Math.max(r, g, b), Math.min(r, g, b)];
  const l = (hi + lo) / 2;
  const to = Math.max(0, Math.min(1, l * (Number.isNaN(mod) ? 1 : mod) + (Number.isNaN(off) ? 0 : off)));
  // Same hue and saturation at the new lightness: chroma scales with 1 - |2l - 1|.
  const room = (x: number) => 1 - Math.abs(2 * x - 1);
  const k = room(l) > 1e-6 ? room(to) / room(l) : 0;
  return `#${[r, g, b].map((v) => Math.round(Math.max(0, Math.min(1, to + (v - l) * k)) * 255).toString(16).padStart(2, "0")).join("")}`;
}

/** The brand's colors, picked from the theme's by what each can do. */
function pickColors(theme: Theme, slots: { text: string; background: string; dark2: string; light2: string }, titleColor: string | undefined, notes: string[]): Partial<BrandColors> {
  const c = theme.colors;
  const background = c.get(slots.background) ?? "#ffffff";
  const text = c.get(slots.text) ?? "#000000";
  const accents = ["accent1", "accent2", "accent3", "accent4", "accent5", "accent6"].map((k) => c.get(k)).filter((x): x is string => !!x);
  const out: Partial<BrandColors> = { background, text };
  // Titles in a color of their own say what the main color is; otherwise the theme's first accents and
  // its dark color are tried for one that can carry headings.
  const candidates = [titleColor && saturation(titleColor) > 0.25 ? titleColor : undefined, accents[0], c.get(slots.dark2), accents[1]].filter((x): x is string => !!x);
  const primary = candidates.find((x) => ratio(x, background) >= 3) ?? candidates[0];
  if (primary) {
    out.primary = primary;
    if (ratio(primary, background) < 3) notes.push(`The main color ${primary} is hard to read on the background; headings may need a darker one.`);
  }
  const accent = accents.find((x) => x !== primary && ratio(x, background) >= 2.5 && saturation(x) > 0.2);
  if (accent) out.accent = accent;
  const second = [c.get(slots.dark2), accents[1], accents[2]].find((x) => x && x !== primary && x !== accent && x !== text && ratio(x, background) >= 3);
  if (second) out.secondary = second;
  const surface = c.get(slots.light2);
  // Panels carry body text, so a strong color in the light slot isn't one.
  if (surface && surface !== background && ratio(surface, background) < 1.6 && ratio(text, surface) >= 7) out.surface = surface;
  const link = c.get("hlink");
  if (link && ratio(link, background) >= 4.5) out.link = link;
  if (accents.length > 1) out.chart = accents;
  return out;
}

// ------------------------------------------------------------------ logos

interface Picture {
  part: string;
  /** Points. */
  width: number;
  height: number;
  x: number;
  y: number;
  label: string;
}

/** The pictures in a part, with the vector original where Office keeps one beside its PNG. */
function pictures(pkg: OfficePackage, part: string): Picture[] {
  const root = pkg.xml(part);
  const out: Picture[] = [];
  for (const blip of deep(root, "blip")) {
    const id = attr(deep(blip, "svgBlip")[0], "embed") ?? attr(blip, "embed");
    const target = id ? pkg.target(part, { id }) : undefined;
    if (!target) continue;
    // The shape around it: up to the element that holds both the picture and its size.
    let at: XmlElement | undefined = blip;
    while (at && !["pic", "inline", "anchor", "sp"].includes(local(at))) at = at.parent;
    const outer = at && local(at) === "pic" && at.parent ? wordFrame(at) ?? at : at;
    const ext = deep(outer, "ext").find((e) => attr(e, "cx") !== undefined) ?? deep(outer, "extent")[0];
    const off = deep(outer, "off")[0];
    const props = deep(outer, "cNvPr")[0] ?? deep(outer, "docPr")[0];
    out.push({
      part: target,
      width: (num(attr(ext, "cx")) ?? 0) / EMU,
      height: (num(attr(ext, "cy")) ?? 0) / EMU,
      x: (num(attr(off, "x")) ?? 0) / EMU,
      y: (num(attr(off, "y")) ?? 0) / EMU,
      label: `${attr(props, "name") ?? ""} ${attr(props, "descr") ?? ""} ${attr(props, "title") ?? ""}`,
    });
  }
  return out;
}

/** In Word, the inline or anchor frame around a picture: it holds the size on the page and the description. */
function wordFrame(pic: XmlElement): XmlElement | undefined {
  let at = pic.parent;
  while (at && !["inline", "anchor"].includes(local(at))) at = at.parent;
  return at;
}

/** The picture most likely to be the logo: named so, else the smallest that isn't a background or an icon. */
function pickLogo(list: Picture[], pageArea: number): Picture | undefined {
  const usable = list.filter((p) => /\.(png|jpe?g|svg)$/i.test(p.part) && p.width >= 12 && p.height >= 6 && p.width * p.height < pageArea * 0.2);
  return usable.find((p) => /logo|brand|mark/i.test(`${p.label} ${p.part}`)) ?? usable.sort((a, b) => a.width * a.height - b.width * b.height)[0];
}

function takeLogo(pkg: OfficePackage, list: Picture[], pageArea: number, stem: string, out: ImportedBrand): string[] {
  const logo = pickLogo(list, pageArea);
  if (!logo) {
    const vector = list.some((p) => /\.(emf|wmf)$/i.test(p.part));
    out.notes.push(vector ? "The template's logo is a Windows metafile (EMF or WMF), which can't be used; save the logo as SVG or PNG and add it under logo." : "No logo was found; add one under logo.");
    return [];
  }
  const bytes = pkg.zip.read(logo.part);
  const ext = logo.part.slice(logo.part.lastIndexOf(".")).toLowerCase();
  if (!bytes || (ext !== ".svg" && !rasterSize(bytes, ext === ".png" ? "png" : "jpeg"))) {
    out.notes.push("The template's logo could not be read; add one under logo.");
    return [];
  }
  const name = `${stem}-logo${ext}`;
  out.files.push({ name, bytes: Uint8Array.from(bytes) });
  if (!/logo/i.test(logo.label)) out.notes.push(`${name} is the picture that looked most like a logo; check that it is one.`);
  return ["logo:", `  file: ${name}`, `  width: ${Math.round(Math.max(20, Math.min(400, logo.width)))}pt`];
}

// ------------------------------------------------------------------ writing the file

/** Text as a YAML string on one line. */
const quoted = (s: string) => JSON.stringify(s.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ").trim().slice(0, 300));

function writeYaml(out: ImportedBrand, name: string, source: string, colors: Partial<BrandColors>, theme: Theme, sections: string[][]): ImportedBrand {
  const lines = [`# Made by texwright from ${source.replace(/[\r\n]/g, " ")}. Change anything you like.`, `name: ${quoted(name)}`, "", "colors:"];
  for (const [key, value] of Object.entries(colors)) lines.push(`  ${key === "onPrimary" ? "on-primary" : key}: ${Array.isArray(value) ? `[${value.map((v) => `"${v}"`).join(", ")}]` : `"${value}"`}`);
  const fonts = [theme.heading && `  heading: ${quoted(theme.heading)}`, theme.body && `  body: ${quoted(theme.body)}`].filter((x): x is string => !!x);
  if (fonts.length) lines.push("", "fonts:", ...fonts);
  for (const s of sections) if (s.length > 1) lines.push("", ...s);
  out.yaml = `${lines.join("\n")}\n`;
  return out;
}

const stemOf = (name: string) => name.replace(/^.*[\\/]/, "").replace(/\.[^.]*$/, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "brand";
const titleOf = (name: string) => name.replace(/^.*[\\/]/, "").replace(/\.[^.]*$/, "").replace(/[-_]+/g, " ").replace(/\b(template|master|theme)\b/gi, "").replace(/\s+/g, " ").trim() || "Brand";

/** A shape's text, runs joined; fields (page numbers, dates) left out. */
function shapeText(sp: XmlElement): string {
  return deep(sp, "r").map((r) => kids(r, "t").map((t) => t.children.map((c) => (c.type === "text" ? c.value : "")).join("")).join("")).join("").trim();
}

// ------------------------------------------------------------------ PowerPoint

function fromSlides(pkg: OfficePackage, main: string, root: XmlElement, file: string): ImportedBrand {
  const out: ImportedBrand = { yaml: "", files: [], notes: [] };
  const masterId = attr(kid(root, "sldMasterIdLst", "sldMasterId"), "id");
  const masterIds = kids(kid(root, "sldMasterIdLst"), "sldMasterId");
  // Both the number and the relationship are called id; the relationship's carries a prefix.
  const rid = masterIds[0] && [...masterIds[0].attrs].find(([k]) => /:id$/.test(k))?.[1];
  const master = pkg.target(main, rid ? { id: rid } : { type: "slideMaster" }) ?? (masterId ? pkg.target(main, { type: "slideMaster" }) : undefined);
  if (!master) throw new ZipError("it has no slide master");
  if (masterIds.length > 1) out.notes.push(`The template has ${masterIds.length} slide masters; the first one was used.`);
  const m = pkg.xml(master)!;
  const theme = readTheme(pkg, pkg.target(master, { type: "theme" }));
  const map = new Map([...(kid(m, "clrMap")?.attrs ?? [])]);

  const size = kid(root, "sldSz");
  const [w, h] = [(num(attr(size, "cx")) ?? 12192000) / EMU, (num(attr(size, "cy")) ?? 6858000) / EMU];
  const wide = Math.abs(w / h - 16 / 9) <= Math.abs(w / h - 4 / 3);
  if (Math.abs(w / h - (wide ? 16 / 9 : 4 / 3)) > 0.05) out.notes.push(`The template's slides are ${(w / 72).toFixed(1)} by ${(h / 72).toFixed(1)} inches; ${wide ? "16:9" : "4:3"} is the nearest shape.`);
  // Sizes are for a 960 x 540 or 720 x 540 point slide.
  const scale = 540 / h;

  const style = (which: string) => kid(m, "txStyles", which, "lvl1pPr", "defRPr");
  const pt = (e: XmlElement | undefined) => {
    const v = num(attr(e, "sz"));
    return v === undefined ? undefined : Math.round((v / 100) * scale);
  };
  const titleColor = resolveColor(kid(style("titleStyle"), "solidFill"), theme, map);
  const colors = pickColors(theme, { text: map.get("tx1") ?? "dk1", background: map.get("bg1") ?? "lt1", dark2: map.get("tx2") ?? "dk2", light2: map.get("bg2") ?? "lt2" }, titleColor, out.notes);

  const slides = ["slides:", `  size: "${wide ? "16:9" : "4:3"}"`];
  const title = pt(style("titleStyle"));
  const body = pt(style("bodyStyle"));
  if (title && title >= 10 && title <= 96) slides.push(`  title-size: ${title}`);
  if (body && body >= 8 && body <= 60) slides.push(`  body-size: ${body}`);

  // The footer's text and the slide number sit on the master or on its layouts.
  const layouts = pkg.rels(master).filter((r) => r.type === "slideLayout" && !r.external).slice(0, 60).map((r) => r.target);
  let footer = "";
  let numbers = false;
  for (const part of [master, ...layouts]) {
    for (const sp of deep(pkg.xml(part), "sp")) {
      const type = attr(deep(sp, "ph")[0], "type");
      if (type === "ftr") footer ||= shapeText(sp);
      if (type === "sldNum" && part !== master) numbers = true;
    }
  }
  if (footer) slides.push(`  footer: ${quoted(footer)}`);
  slides.push(`  numbers: ${numbers}`);

  // Is the title slide dark? Its layout's background says.
  const titleLayout = layouts.find((l) => attr(pkg.xml(l), "type") === "title");
  const ground = groundOf(titleLayout ? pkg.xml(titleLayout) : undefined, m, theme, map);
  if (ground) slides.push(`  title-style: ${ratio("#ffffff", ground) >= 4.5 ? "dark" : "light"}`);
  else if (deep(kid(titleLayout ? pkg.xml(titleLayout) : undefined, "cSld", "bg"), "blip").length) out.notes.push("The title slide has a picture behind it, which is not taken over.");

  const stem = stemOf(file);
  const logo = takeLogo(pkg, [master, ...(titleLayout ? [titleLayout] : []), ...layouts].flatMap((p) => pictures(pkg, p)), w * h, stem, out);
  return writeYaml(out, titleOf(file), file.replace(/^.*[\\/]/, ""), colors, theme, [logo, slides]);
}

/** What a layout's slides sit on: its own background, or the master's seen through the layout's color map. */
function groundOf(layout: XmlElement | undefined, master: XmlElement, theme: Theme, map: ReadonlyMap<string, string>): string | undefined {
  // Dark title slides are often the same background under a map that swaps the light and dark colors.
  const swapped = kid(layout, "clrMapOvr", "overrideClrMapping");
  const own = swapped ? new Map([...swapped.attrs]) : map;
  for (const part of [layout, master]) {
    const bg = kid(part, "cSld", "bg");
    if (!bg) continue;
    if (deep(bg, "blip").length) return undefined;
    return resolveColor(kid(bg, "bgPr", "solidFill") ?? kid(bg, "bgRef"), theme, own);
  }
  return theme.colors.get(own.get("bg1") ?? "lt1");
}

// ------------------------------------------------------------------ Word

const PAPERS: [string, number, number][] = [["letter", 612, 792], ["a4", 595.3, 841.9], ["legal", 612, 1008], ["a5", 419.5, 595.3], ["b5", 498.9, 708.7]];

function fromWord(pkg: OfficePackage, main: string, root: XmlElement, file: string): ImportedBrand {
  const out: ImportedBrand = { yaml: "", files: [], notes: [] };
  const theme = readTheme(pkg, pkg.target(main, { type: "theme" }));
  const stylesPart = pkg.target(main, { type: "styles" });
  const styles = stylesPart ? pkg.xml(stylesPart) : undefined;
  const all = kids(styles, "style");
  const styleNamed = (re: RegExp) => all.find((s) => re.test(attr(kid(s, "name"), "val") ?? ""));
  const heading = styleNamed(/^heading 1$/i);
  const normal = all.find((s) => attr(s, "type") === "paragraph" && attr(s, "default") === "1") ?? styleNamed(/^normal$/i);
  const defaults = kid(styles, "docDefaults", "rPrDefault", "rPr");
  // A face named in a style wins over the theme's; "+Body" style references are asciiTheme.
  const faceOf = (rPr: XmlElement | undefined): string | undefined => {
    const f = kid(rPr, "rFonts");
    const themed = attr(f, "asciiTheme");
    return themed ? (/^major/i.test(themed) ? theme.heading : theme.body) : attr(f, "ascii");
  };
  const faces: Theme = { colors: theme.colors, body: faceOf(kid(normal, "rPr")) ?? faceOf(defaults) ?? theme.body };
  faces.heading = faceOf(kid(heading, "rPr")) ?? faces.body ?? theme.heading;

  const colorOf = (s: XmlElement | undefined) => {
    const v = attr(kid(s, "rPr", "color"), "val");
    return v && /^[0-9a-f]{6}$/i.test(v) ? `#${v.toLowerCase()}` : undefined;
  };
  const colors = pickColors(theme, { text: "dk1", background: "lt1", dark2: "dk2", light2: "lt2" }, colorOf(heading) ?? colorOf(styleNamed(/^title$/i)), out.notes);

  const page: string[] = ["document:"];
  const section = deep(root, "sectPr").at(-1);
  const twips = (e: XmlElement | undefined, n: string) => {
    const v = num(attr(e, n));
    return v === undefined ? undefined : v / 20;
  };
  const [pw, ph] = [twips(kid(section, "pgSz"), "w") ?? 612, twips(kid(section, "pgSz"), "h") ?? 792];
  const [short, long] = [Math.min(pw, ph), Math.max(pw, ph)];
  const paper = PAPERS.find(([, a, b]) => Math.abs(a - short) < 4 && Math.abs(b - long) < 4);
  if (paper) page.push(`  papersize: ${paper[0]}`);
  else out.notes.push(`The page is ${(pw / 72).toFixed(2)} by ${(ph / 72).toFixed(2)} inches, which is none of the sizes a brand can set.`);
  if (pw > ph) page.push("  landscape: true");
  const margin = twips(kid(section, "pgMar"), "left");
  if (margin && margin >= 18 && margin <= 200) page.push(`  margin: ${Number((margin / 72).toFixed(3))}in`);
  const half = num(attr(kid(normal, "rPr", "sz"), "val")) ?? num(attr(kid(defaults, "sz"), "val"));
  if (half && half >= 14 && half <= 40) page.push(`  fontsize: ${half / 2}pt`);

  // The default header and footer, or whichever kind there is.
  const pictureParts: string[] = [];
  for (const kind of ["header", "footer"] as const) {
    const refs = kids(section, `${kind}Reference`);
    const ref = refs.find((r) => attr(r, "type") === "default") ?? refs[0];
    const parts = [ref, ...refs].map((r) => [...(r?.attrs ?? [])].find(([k]) => /:id$/.test(k))?.[1]).map((id) => id && pkg.target(main, { id })).filter((p): p is string => !!p);
    pictureParts.push(...new Set(parts));
    const text = parts[0] && deep(pkg.xml(parts[0]), "p").map(plainText).filter(Boolean).join(" ");
    if (text) page.push(`  ${kind}: ${quoted(text)}`);
  }

  const stem = stemOf(file);
  const logo = takeLogo(pkg, [...pictureParts, main].flatMap((p) => pictures(pkg, p)), pw * ph, stem, out);
  return writeYaml(out, titleOf(file), file.replace(/^.*[\\/]/, ""), colors, faces, [logo, page]);
}

/** A Word paragraph's own text: what fields print (page numbers) is left out, along with the words around a lone number. */
function plainText(p: XmlElement): string {
  let text = "";
  let field = 0;
  for (const r of deep(p, "r")) {
    let inSimple: XmlElement | undefined = r.parent;
    while (inSimple && local(inSimple) !== "fldSimple" && inSimple !== p) inSimple = inSimple.parent;
    if (inSimple && local(inSimple) === "fldSimple") continue;
    for (const c of kids(r)) {
      const kind = local(c) === "fldChar" ? attr(c, "fldCharType") : undefined;
      if (kind === "begin") field++;
      else if (kind === "end") field = Math.max(0, field - 1);
      else if (!field && local(c) === "t") text += c.children.map((x) => (x.type === "text" ? x.value : "")).join("");
      else if (!field && local(c) === "tab") text += " ";
    }
  }
  text = text.replace(/\s+/g, " ").trim();
  return /^(page|p\.|of|\||-|–|\/|\s)*$/i.test(text) ? "" : text;
}
