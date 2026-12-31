/**
 * What the styles of a Word file mean: is a paragraph a heading, a caption, a
 * quotation, code. The style's name says so (built-in styles keep their
 * English name in every language), else its outline level, else the style it
 * is based on.
 *
 * It resolves only what the tree can hold: bold, italic, indents, numbering,
 * tab stops. Fonts matter as far as a typewriter face means code; spacing and
 * borders don't matter here.
 *
 * sx! A stranger's file: "based on" may go in circles and any id may be missing.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import { attr, kid, kids } from "../../ooxml/package.js";
import type { XmlElement } from "../../svg/xml.js";

export type Role =
  | "body"
  | "heading"
  | "title"
  | "subtitle"
  | "author"
  | "affiliation"
  | "date"
  | "abstractTitle"
  | "abstract"
  | "keywords"
  | "quote"
  | "code"
  | "rawLatex"
  | "caption"
  | "subcaption"
  | "figure"
  | "list"
  | "listContinue"
  | "term"
  | "definition"
  | "rule"
  | "tocTitle"
  | "toc"
  | "bibliography"
  | "algorithm"
  | "calloutTitle"
  | "spacer";

export interface TabStop {
  at: number;
  kind: string;
  leader?: string;
}

/** Paragraph properties, as far as they say something; undefined where nothing is said. */
export interface ParaProps {
  left?: number;
  right?: number;
  align?: string;
  pageBreak?: boolean;
  outline?: number;
  numId?: string;
  level?: number;
  contextual?: boolean;
  /** A line of exactly this height in points, or "fill": how texwright writes \vspace and \vfill (ooxml/docx/writer.ts). */
  space?: number | "fill";
  tabs?: TabStop[];
  /** A line above, below, or a full frame. */
  border?: "bottom" | "top" | "box";
}

/** Run properties, the same way. */
export interface RunProps {
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  smallCaps?: boolean;
  hidden?: boolean;
  vert?: "superscript" | "subscript" | "baseline";
  color?: string;
  mark?: boolean;
  /** In points. */
  size?: number;
  mono?: boolean;
  lang?: string;
}

export interface ParaStyle {
  id: string;
  name: string;
  role: Role;
  /** Heading level, 1 to 6. */
  level: number;
  /** A heading outside the contents. */
  unlisted: boolean;
  /** "python" of "Source Code (python)". */
  kind?: string;
  p: ParaProps;
  r: RunProps;
}

export interface CharStyle {
  id: string;
  role?: "code" | "link" | "sectionNumber" | "captionLabel" | "theoremHead" | "placeholder" | "note";
  r: RunProps;
}

export interface TableStyle {
  id: string;
  name: string;
  /** Has a look of its own for the first or last row. */
  firstRow: boolean;
  lastRow: boolean;
}

/** On or off: `<w:b/>`, `<w:b w:val="0"/>`; undefined when it is not there. */
export function onOff(e: XmlElement | undefined): boolean | undefined {
  if (!e) return undefined;
  const v = attr(e, "val");
  return v === undefined || !/^(0|false|off|none)$/i.test(v);
}

/** A length in twentieths of a point: a number, or with a unit as strict files have it. */
export function twips(v: string | undefined): number | undefined {
  const m = /^\s*([+-]?\d+(?:\.\d+)?)\s*(pt|in|cm|mm|pc|pi)?\s*$/.exec(v ?? "");
  if (!m) return undefined;
  const per: Record<string, number> = { pt: 20, in: 1440, cm: 1440 / 2.54, mm: 144 / 2.54, pc: 240, pi: 240 };
  const n = Number(m[1]) * (m[2] ? per[m[2]]! : 1);
  // sx! Bounded: an indent of a billion is not an indent.
  return Math.abs(n) <= 31680 ? Math.round(n) : undefined;
}

const MONO = /^(courier|consolas|menlo|monaco|lucida (console|sans typewriter)|cascadia|source code|fira code|inconsolata|andale mono|letter gothic|fixedsys|jetbrains|hack$|.*\bmono(space)?\b)/i;

export function readParaProps(e: XmlElement | undefined): ParaProps {
  const p: ParaProps = {};
  if (!e) return p;
  for (const k of kids(e)) {
    switch (k.name.slice(k.name.indexOf(":") + 1)) {
      case "ind":
        p.left = twips(attr(k, "left") ?? attr(k, "start"));
        p.right = twips(attr(k, "right") ?? attr(k, "end"));
        break;
      case "jc": {
        const v = attr(k, "val");
        p.align = v === "start" ? "left" : v === "end" ? "right" : v;
        break;
      }
      case "pageBreakBefore":
        p.pageBreak = onOff(k);
        break;
      case "outlineLvl":
        p.outline = Number(attr(k, "val"));
        break;
      case "spacing":
        // Written with nothing after it; the thin lines between the cells of columns have no such setting.
        if (attr(k, "lineRule") === "exact" && attr(k, "after") === "0") p.space = attr(k, "before") === "1" ? "fill" : (Number(attr(k, "line")) || 0) / 20;
        break;
      case "contextualSpacing":
        p.contextual = onOff(k);
        break;
      case "numPr": {
        p.numId = attr(kid(k, "numId"), "val");
        const l = kid(k, "ilvl");
        if (l) p.level = Math.max(0, Math.min(8, Number(attr(l, "val")) || 0));
        break;
      }
      case "tabs":
        p.tabs = kids(k, "tab")
          .slice(0, 64)
          .map((t) => ({ at: twips(attr(t, "pos")) ?? 0, kind: attr(t, "val") ?? "left", leader: attr(t, "leader") }));
        break;
      case "pBdr": {
        const has = (side: string) => {
          const b = kid(k, side);
          return !!b && !/^(nil|none)$/.test(attr(b, "val") ?? "none");
        };
        p.border = has("left") || has("start") ? "box" : has("bottom") ? "bottom" : has("top") ? "top" : undefined;
        break;
      }
    }
  }
  return p;
}

export function readRunProps(e: XmlElement | undefined): RunProps {
  const r: RunProps = {};
  if (!e) return r;
  for (const k of kids(e)) {
    switch (k.name.slice(k.name.indexOf(":") + 1)) {
      case "b":
        r.bold = onOff(k);
        break;
      case "i":
        r.italic = onOff(k);
        break;
      case "u":
        r.underline = attr(k, "val") !== undefined && onOff(k);
        break;
      case "strike":
      case "dstrike":
        r.strike = r.strike || onOff(k);
        break;
      case "smallCaps":
        r.smallCaps = onOff(k);
        break;
      case "vanish":
      case "webHidden":
        // Web-hidden text (page numbers of the contents) still shows in print.
        if (k.name.endsWith("vanish")) r.hidden = onOff(k);
        break;
      case "vertAlign":
        r.vert = attr(k, "val") as RunProps["vert"];
        break;
      case "color": {
        const v = attr(k, "val") ?? "";
        r.color = /^[0-9a-f]{6}$/i.test(v) ? v.toLowerCase() : "";
        break;
      }
      case "highlight":
        r.mark = attr(k, "val") !== "none";
        break;
      case "shd":
        r.mark = r.mark || colorful(attr(k, "fill") ?? "");
        break;
      case "sz": {
        const n = Number(attr(k, "val")) / 2;
        if (n > 0 && n < 1700) r.size = n;
        break;
      }
      case "rFonts":
        r.mono = MONO.test(attr(k, "ascii") ?? attr(k, "hAnsi") ?? "");
        break;
      case "lang":
        r.lang = attr(k, "val");
        break;
    }
  }
  return r;
}

/** Whether a color is one, rather than a black, white or gray. */
export function colorful(hex: string): boolean {
  if (!/^[0-9a-f]{6}$/i.test(hex)) return false;
  const c = [0, 2, 4].map((k) => parseInt(hex.slice(k, k + 2), 16));
  return Math.max(...c) - Math.min(...c) > 40;
}

/** `over` on top of `under`, property by property. */
export function layer<T extends object>(under: T, over: T): T {
  const out = { ...under };
  for (const k of Object.keys(over) as (keyof T)[]) if (over[k] !== undefined) out[k] = over[k];
  return out;
}

const HEADING = /^(?:heading|überschrift|berschrift|titre|título|ttulo|titulo|titolo|kop|rubrik|overskrift|otsikko|nadpis|nagłówek|nagwek|başlık|заголовок|标题|標題|見出し|제목) ?([1-9])$/;

/** Style names, in lower case, for each role. Word's own names first, then what it shows in other languages and what other programs call theirs. */
const NAMES: [Role, RegExp][] = [
  ["title", /^(title|titel|titre|título|titulo|titolo|标题|標題|表題|제목|название|heading title)$/],
  ["subtitle", /^(subtitle|untertitel|sous-titre|subtítulo|sottotitolo|ondertitel|underrubrik|副标题|副題)$/],
  ["author", /^(authors?|author names?|autor(en)?|auteurs?|byline)$/],
  ["affiliation", /^(affiliations?|institutions?)$/],
  ["date", /^(date|datum|fecha)$/],
  ["abstractTitle", /^abstract (title|heading)$/],
  ["abstract", /^(abstract|abstract text|zusammenfassung|résumé|resumen)$/],
  ["keywords", /^key ?words?$/],
  ["quote", /^(quote|intense quote|block ?text|block ?quot(e|ation)s?|quotations?|zitat|intensives zitat|citation|citation intense|cita|cita destacada|citazione|citaat)$/],
  ["rawLatex", /^raw latex$/],
  ["code", /^(source code|code( block| listing)?|codeblock|html preformatted|html vorformatiert|preformatted text|preformatted|verbatim|macro( text)?|program ?listing|listing)$/],
  ["subcaption", /^sub-?caption$/],
  ["caption", /^(caption|captions|(table|image|figure) caption|beschriftung|légende|epígrafe|descripción|didascalia|bijschrift|legenda|billedtekst|bildtext|题注|題注|図表番号|캡션)$/],
  ["figure", /^(figure|captioned figure)$/],
  ["listContinue", /^(list continue( \d)?|list contents|listenfortsetzung( \d)?)$/],
  ["list", /^(list paragraph|listenabsatz|paragraphe de liste|párrafo de lista|paragrafo elenco|lijstalinea|liststycke|list( bullet| number)?( \d)?)$/],
  ["term", /^definition term$/],
  ["definition", /^definition$/],
  ["rule", /^horizontal (rule|line)$/],
  ["tocTitle", /^(toc heading|contents heading|inhaltsverzeichnisüberschrift)$/],
  ["toc", /^((toc|contents|verzeichnis|inhaltsverzeichnis|tdm|sommario|tdc) ?\d|table of figures|table of contents)$/],
  ["bibliography", /^(bibliography|literaturverzeichnis|bibliographie|bibliografía|bibliografia)$/],
  ["algorithm", /^algorithm$/],
  ["calloutTitle", /^callout title$/],
  ["spacer", /^table spacer$/],
];

const CODE_CHARS = /^(inline ?code|html[ -]?(code|typewriter|sample|keyboard)|verbatim ?char|source ?text|teletype|code( char)?|codechar)$/;

interface Raw {
  type: string;
  id: string;
  name: string;
  based?: string;
  link?: string;
  e: XmlElement;
}

export class StyleSheet {
  private readonly raw = new Map<string, Raw>();
  private readonly paras = new Map<string, ParaStyle>();
  private readonly chars = new Map<string, CharStyle>();
  private readonly tables = new Map<string, TableStyle>();
  private readonly defaults: { p: ParaProps; r: RunProps };
  private readonly normal: string | undefined;
  /** Written by texwright (and perhaps edited since): its style names mean what src/ooxml/docx/styles.ts says. */
  readonly own: boolean;

  constructor(root: XmlElement | undefined) {
    const d = kid(root, "docDefaults");
    this.defaults = { p: readParaProps(kid(d, "pPrDefault", "pPr")), r: readRunProps(kid(d, "rPrDefault", "rPr")) };
    let normal: string | undefined;
    for (const e of kids(root, "style")) {
      const id = attr(e, "styleId");
      if (id === undefined || this.raw.has(id)) continue;
      const type = attr(e, "type") ?? "paragraph";
      this.raw.set(id, { type, id, name: (attr(kid(e, "name"), "val") ?? id).trim().toLowerCase(), based: attr(kid(e, "basedOn"), "val"), e });
      if (type === "paragraph" && /^(1|true|on)$/.test(attr(e, "default") ?? "")) normal ??= id;
    }
    this.normal = normal;
    this.own = this.raw.get("TableSpacer")?.name === "table spacer" && this.raw.get("LayoutGrid")?.name === "layout grid";
  }

  /** The body size in points, and the language most text is in. */
  get size(): number {
    return this.para(undefined).r.size ?? 10;
  }
  get lang(): string | undefined {
    return this.para(undefined).r.lang;
  }

  /** The style and what it is based on, nearest first. */
  private chain(id: string | undefined, type: string): Raw[] {
    const out: Raw[] = [];
    const seen = new Set<string>();
    for (let at = id; at !== undefined && !seen.has(at) && out.length < 32; at = this.raw.get(at)?.based) {
      seen.add(at);
      const s = this.raw.get(at);
      if (!s || s.type !== type) break;
      out.push(s);
    }
    return out;
  }

  para(id: string | undefined): ParaStyle {
    const key = id !== undefined && this.raw.get(id)?.type === "paragraph" ? id : (id !== undefined && !this.raw.has(id) && roleOf(id.toLowerCase()) ? `?${id}` : (this.normal ?? ""));
    let s = this.paras.get(key);
    if (s) return s;
    const missing = key.startsWith("?");
    const chain = missing ? [] : this.chain(key, "paragraph");
    let p = this.defaults.p;
    let r = this.defaults.r;
    for (const x of [...chain].reverse()) {
      p = layer(p, readParaProps(kid(x.e, "pPr")));
      r = layer(r, readRunProps(kid(x.e, "rPr")));
    }
    const names = missing ? [key.slice(1).toLowerCase()] : chain.map((x) => x.name);
    let found: { role: Role; level: number } | undefined;
    for (const n of names) if ((found = roleOf(n))) break;
    // "Figure" is LibreOffice's name for a figure's caption, too.
    if (found?.role === "figure" && names.some((n) => roleOf(n)?.role === "caption")) found = { role: "caption", level: 0 };
    if ((!found || found.role === "list") && p.outline !== undefined && p.outline >= 0 && p.outline < 9) found = { role: "heading", level: p.outline + 1 };
    const role = found?.role ?? "body";
    const kind = /\(([^()]+)\)$/.exec(names[0] ?? "")?.[1];
    s = {
      id: missing ? key.slice(1) : key,
      name: names[0] ?? "",
      role: role === "body" && r.mono && !this.defaults.r.mono && key !== this.normal && chain.length > 0 && !this.para(undefined).r.mono ? "code" : role,
      level: Math.max(1, Math.min(6, found?.level ?? 1)),
      unlisted: /^heading \d unlisted$/.test(names[0] ?? ""),
      ...(kind ? { kind } : {}),
      p,
      r,
    };
    this.paras.set(key, s);
    return s;
  }

  char(id: string | undefined): CharStyle | undefined {
    if (id === undefined) return undefined;
    let s = this.chars.get(id);
    if (s) return s;
    const chain = this.chain(id, "character");
    let r: RunProps = {};
    for (const x of [...chain].reverse()) r = layer(r, readRunProps(kid(x.e, "rPr")));
    const names = chain.length ? chain.map((x) => x.name) : [id.toLowerCase()];
    const is = (re: RegExp) => names.some((n) => re.test(n));
    // A style that is only named, not described: Word knows what these two look like.
    if (!chain.length && names[0] === "strong") r = { bold: true };
    if (!chain.length && names[0] === "emphasis") r = { italic: true };
    const role = is(CODE_CHARS)
      ? "code"
      : is(/^(followed ?)?hyperlink$|^internet ?link$|^visited internet link$/)
        ? "link"
        : is(/^section ?number$/)
          ? "sectionNumber"
          : is(/^caption label$/)
            ? "captionLabel"
            : is(/^theorem head$/)
              ? "theoremHead"
              : is(/^placeholder text$/)
                ? "placeholder"
                : is(/^(footnote|endnote) ?(reference|characters|anchor)$/)
                  ? "note"
                  : undefined;
    s = { id, ...(role ? { role } : {}), r };
    this.chars.set(id, s);
    return s;
  }

  table(id: string | undefined): TableStyle {
    const key = id ?? "";
    let s = this.tables.get(key);
    if (s) return s;
    const chain = this.chain(id, "table");
    const looks = new Set(chain.flatMap((x) => kids(x.e, "tblStylePr").map((k) => attr(k, "type") ?? "")));
    s = { id: chain[0]?.id ?? key, name: chain[0]?.name ?? "", firstRow: looks.has("firstRow"), lastRow: looks.has("lastRow") };
    this.tables.set(key, s);
    return s;
  }

  /** The numbering a numbering style stands for. */
  numberingOf(id: string): string | undefined {
    const s = this.raw.get(id);
    return s && readParaProps(kid(s.e, "pPr")).numId;
  }
}

function roleOf(name: string): { role: Role; level: number } | undefined {
  if (/^heading \d unlisted$/.test(name)) return { role: "heading", level: Number(name[8]) };
  if (/^source code \(/.test(name)) return { role: "code", level: 0 };
  const h = HEADING.exec(name);
  if (h) return { role: "heading", level: Number(h[1]) };
  for (const [role, re] of NAMES) if (re.test(name)) return { role, level: 0 };
  return undefined;
}
