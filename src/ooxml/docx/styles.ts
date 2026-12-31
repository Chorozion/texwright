/**
 * Styles and theme of a Word file, from the brand and the layout: `word/styles.xml`,
 * `word/theme/theme1.xml` and `word/fontTable.xml`. Text in the document names a style and carries
 * direct formatting only for what is direct in the source (bold, italic, a colour), so changing a
 * style in Word changes the whole document.
 *
 * How the document tree maps to the file, one to one, so that a reader can turn a file edited in
 * Word back into the same tree. The file holds no copy of the source; this is all there is.
 *
 *   Block             In the file
 *   ----------------  ---------------------------------------------------------------------------
 *   Heading           "heading N", N counted from the document's highest level. Unnumbered:
 *                     numId 0. Outside the contents (.unlisted, inside other blocks): the style
 *                     "Heading N Unlisted". A number Word cannot count itself: SectionNumber run.
 *   Para, Plain       Normal, or "First Paragraph" after a heading; "Table Text" in cells
 *   CodeBlock         "Source Code", with a language "Source Code (python)"; one paragraph,
 *                     lines apart by w:br, token colours by the Code... character styles
 *   MathBlock         m:oMathPara in "Equation"; with a number, a "Layout Grid" table whose last
 *                     column holds the number, one row for each numbered row
 *   BlockQuote        "Quote" paragraphs; content control "quote" when it holds other blocks
 *   List              numbering; "List Paragraph" items, "List Continue" for the later paragraphs
 *                     of an item; tight lists have contextual spacing. Task: w14:checkbox control
 *   DefList           "Definition Term", "Definition"
 *   Table             table style "Document Table", or "Document Table Plain" (plainHead);
 *                     caption above it: "caption" with SEQ Table; rules: a top border on the row
 *   Figure            "Figure" paragraphs, then "caption" with SEQ Figure; subfigures: a "Layout
 *                     Grid" table with "Subcaption" in each cell; content control "figure" when
 *                     there is no caption or it holds more than pictures
 *   Algorithm         content control "algorithm": "caption" with SEQ Algorithm, "Algorithm" lines
 *   Listing caption   "caption" with SEQ Listing, before the code
 *   Theorem           content control "theorem:<kind>", paragraphs in the style "Theorem (<kind>)";
 *                     the head is TheoremHead, its number SEQ <counter>, its note in parentheses
 *   Div, callouts     a one-cell table in the table style "Callout (<kind>)", "Callout Title" first
 *   Div, others       content control "div:<classes>"
 *   HorizontalRule    empty paragraph in "Horizontal Rule"
 *   PageBreak         w:pageBreakBefore on the next paragraph
 *   TOC               a "Table of Contents" document part with a TOC field
 *   Bibliography      "Bibliography" paragraphs, each with a bookmark _k<key>
 *   RawBlock latex    "Raw LaTeX"
 *   (spacing only)    "Table Spacer" paragraphs mean nothing
 *
 *   Inline            In the file
 *   ----------------  ---------------------------------------------------------------------------
 *   Emph, Strong ...  w:i, w:b, w:u, w:strike, w:smallCaps, w:vertAlign, against the style's own
 *   Code              character style "Inline Code"
 *   Math              m:oMath
 *   Link              w:hyperlink; to an anchor of the document, by bookmark name
 *   Image             DrawingML picture; alt in descr, title in title
 *   Image (chart)     DrawingML chart with its workbook; alt in descr
 *   Ref number        REF <label> \h (headings: \n \h); a target without a number: a hyperlink
 *   Ref auto, eq      the same inside a content control "ref:auto" or "ref:eq" that also holds the
 *                     kind's name or the parentheses
 *   Ref page          PAGEREF <label> \h
 *   Cite              an ADDIN TEXWRIGHT CITE field whose code is the citation as JSON:
 *                     {"mode":"paren","items":[{"key":"doe2020","locator":"p. 4"}]}
 *   Note              footnote
 *
 *   Content-control tags, all of them: quote, figure, algorithm, div:<classes apart by spaces>,
 *   div:algorithmic (pseudocode without a caption), theorem:<kind>, ref:auto, ref:eq, ref:number.
 *   A tag holds 64 characters: longer div and ref tags are left out with their control, a longer
 *   theorem kind is cut. Check boxes and the contents have controls without a tag.
 *
 *   Labels are bookmark names (see bookmarkName): "fig:plot" is fig_3aplot. The bookmark encloses
 *   the number (or the heading's text). Names that start with _h, _k and _T are anchors that are
 *   not labels. Meta: the title block's styles (Title, Subtitle, Author, Affiliation, Date,
 *   Abstract Title, Abstract, Keywords) and the core properties.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import type { Dress } from "../../layoutopts.js";
import type { Brand } from "../../brand.js";
import type { TokenKind } from "../../util/highlight.js";
import type { ChartStyle } from "../chart.js";
import { XML_HEAD, el, xmlAttr } from "../xml.js";
import { type Ink, type ParaProps, type RunProps, hex6, pPr, paraProps, rPr, runProps, shdEl, side, tw } from "./props.js";

const NS_W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const NS_A = "http://schemas.openxmlformats.org/drawingml/2006/main";

/**
 * A label as a bookmark name. Word takes letters, digits and underscores, starting with a letter or an
 * underscore, up to 40 characters. Every other character, and the underscore itself, becomes _ and
 * its code in hex (two digits, or u and four), so the label can be read back; one that does not fit
 * is cut and ends in _z and a hash.
 */
export function bookmarkName(label: string, prefix = ""): string {
  let s = prefix;
  for (let i = 0; i < label.length; i++) {
    const c = label[i]!;
    const code = c.charCodeAt(0);
    if (/[A-Za-z]/.test(c) || (/\d/.test(c) && (i > 0 || prefix))) s += c;
    else s += code < 256 ? `_${code.toString(16).padStart(2, "0")}` : `_u${code.toString(16).padStart(4, "0")}`;
  }
  if (s.length <= 40) return s;
  let h = 0x811c9dc5;
  for (let i = 0; i < label.length; i++) h = Math.imul(h ^ label.charCodeAt(i), 0x01000193) >>> 0;
  return `${s.slice(0, 30).replace(/_u?[0-9a-f]{0,3}$/, "")}_z${h.toString(16).padStart(8, "0")}`;
}

/** The label a bookmark name was made from; undefined for generated anchors and shortened names. */
export function labelOfBookmark(name: string): string | undefined {
  if (/^_[^0-9a-fu]/.test(name) || /_z[0-9a-f]{8}$/.test(name)) return undefined;
  return name.replace(/_(?:u([0-9a-f]{4})|([0-9a-f]{2}))/g, (_, long: string | undefined, short: string | undefined) => String.fromCharCode(parseInt(long ?? short!, 16)));
}

/** Text that may stand in a style name: Word splits names at commas and forbids a few characters. */
const styleWord = (s: string): string => s.replace(/[^\p{L}\p{N} +#._-]/gu, " ").replace(/\s+/g, " ").trim().slice(0, 40);
/** A style id from a word: letters and digits, first letter capital; # and + are spelled out ("c#", "c++"). */
const idWord = (s: string): string =>
  s
    .replace(/#/g, " Sharp")
    .replace(/\+/g, " Plus")
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((w) => w[0]!.toUpperCase() + w.slice(1))
    .join("") || "Other";

export const ITALIC_THEOREMS = new Set(["theorem", "lemma", "corollary", "proposition", "conjecture", "claim", "thm", "lem", "cor", "prop"]);
export const CALLOUTS = ["note", "tip", "hint", "important", "warning", "caution", "danger", "info", "box"] as const;

/** Highlight token kinds that share a look, by character style. */
const TOKENS: [string, string, string, TokenKind[]][] = [
  ["CodeComment", "Code Comment", "6A737D", ["comment", "quote"]],
  ["CodeKeyword", "Code Keyword", "7A1F6B", ["keyword", "built_in", "type", "selector-tag"]],
  ["CodeString", "Code String", "1D6B38", ["string", "regexp", "addition"]],
  ["CodeNumber", "Code Number", "A04500", ["number", "literal", "symbol"]],
  ["CodeTitle", "Code Title", "1A3F8B", ["title", "title.function", "title.class", "section"]],
  ["CodeAttribute", "Code Attribute", "5A4A00", ["attr", "attribute", "variable"]],
  ["CodeMeta", "Code Meta", "555555", ["meta"]],
  ["CodeDeletion", "Code Deletion", "B32121", ["deletion"]],
];
const TOKEN_STYLE = new Map<TokenKind, string>(TOKENS.flatMap(([id, , , kinds]) => kinds.map((k): [TokenKind, string] => [k, id])));
export const tokenStyle = (k: TokenKind): string | undefined => TOKEN_STYLE.get(k);

/** Sizes and spacing that differ between the themes. */
export interface Look {
  theme: string;
  /** Body size in points. */
  size: number;
  line: number;
  after: number;
  headings: number[];
  above: number[];
  title: number;
  /** The title block on the center line. */
  centered: boolean;
  headingCentered?: boolean;
  /** A rule under top-level headings. */
  headingRule?: boolean;
  /** Top-level headings in capitals, with this share of the size between letters. */
  headingCaps?: number;
  /** Title and headings in the regular weight, the subtitle in italics. */
  light?: boolean;
}

export function look(theme: string, fontSize: number | undefined, dress: Dress = {}): Look {
  const k = themeLook(theme, fontSize);
  if (dress.titleAlign) k.centered = dress.titleAlign === "center";
  if (dress.headingAlign) k.headingCentered = dress.headingAlign === "center";
  if (dress.headingRule !== undefined) k.headingRule = dress.headingRule;
  return k;
}

function themeLook(theme: string, fontSize: number | undefined): Look {
  const base = theme === "compact" ? 9.5 : theme === "modern" || theme === "elegant" ? 10.5 : 11;
  const size = fontSize ?? base;
  if (theme === "elegant") return { theme, size, line: 1.05, after: size * 0.55, headings: [1.24, 1.1, 1.05, 1, 1, 1], above: [1.6, 1.2, 1, 0.9, 0.9, 0.9], title: 3.05, centered: true, headingCentered: true, headingCaps: 0.14, light: true };
  if (theme === "compact") return { theme, size, line: 1.05, after: size * 0.5, headings: [1.37, 1.16, 1.05, 1, 1, 1], above: [1.3, 1.1, 1, 0.9, 0.8, 0.8], title: 1.9, centered: false };
  if (theme === "modern") return { theme, size, line: 1.12, after: size * 0.7, headings: [1.52, 1.2, 1.08, 1, 1, 1], above: [1.7, 1.35, 1.15, 1, 1, 1], title: 2.3, centered: false };
  return { theme, size, line: 1.1, after: size * 0.6, headings: [1.4, 1.17, 1.05, 1, 1, 1], above: [1.6, 1.3, 1.15, 1, 1, 1], title: 1.8, centered: true };
}

/** The brand's colours with the theme slots that hold them. */
export interface Inks {
  text: Ink;
  background: Ink;
  primary: Ink;
  accent: Ink;
  surface: Ink;
  link: Ink;
  muted: Ink;
  rule: Ink;
  onPrimary: Ink;
}

export function inks(brand: Brand): Inks {
  const c = brand.colors;
  return {
    text: { hex: hex6(c.text), theme: "text1" },
    background: { hex: hex6(c.background), theme: "background1" },
    primary: { hex: hex6(c.primary), theme: "accent1" },
    accent: { hex: hex6(c.accent), theme: "accent3" },
    surface: { hex: hex6(c.surface), theme: "background2" },
    link: { hex: hex6(c.link), theme: "hyperlink" },
    muted: { hex: hex6(c.muted) },
    rule: { hex: hex6(c.rule) },
    onPrimary: { hex: hex6(c.onPrimary), ...(hex6(c.onPrimary) === hex6(c.background) ? { theme: "background1" } : {}) },
  };
}

export interface Fonts {
  heading: string;
  body: string;
  mono: string;
}

export interface StyleDef {
  type?: "paragraph" | "character" | "table";
  id: string;
  name: string;
  based?: string;
  next?: string;
  link?: string;
  priority?: number;
  /** Shown in the style gallery. */
  quick?: boolean;
  hidden?: boolean;
  p?: ParaProps;
  r?: RunProps;
  /** Table properties and conditional parts, as XML. */
  table?: string;
  builtin?: boolean;
}

/** Collects the styles a document uses; kinds and languages are added as they are met. */
export class Styles {
  readonly look: Look;
  readonly ink: Inks;
  readonly defs: StyleDef[] = [];
  private readonly ids = new Set<string>();
  /** Asked-for kinds and languages to their style ids. */
  private readonly made = new Map<string, string>();

  constructor(
    private readonly brand: Brand,
    look: Look,
    readonly fonts: Fonts,
    /** Text indent of numbered headings by level, in twentieths of a point; 0 for none. */
    private readonly o: { lang: string; rtl: boolean; textWidth: number; headingNum: number; headingIndent: number[]; bullets: number; numbers: number },
  ) {
    this.look = look;
    this.ink = inks(brand);
    this.define();
  }

  private add(d: StyleDef): string {
    if (!this.ids.has(d.id.toLowerCase())) {
      this.ids.add(d.id.toLowerCase());
      this.defs.push(d);
    }
    return d.id;
  }

  /** An id not taken by another name that reads the same without its punctuation. */
  private unique(id: string): string {
    let s = id;
    for (let k = 2; this.ids.has(s.toLowerCase()); k++) s = `${id}${k}`;
    return s;
  }

  private kind(key: string, prefix: string, word: string, def: (id: string) => StyleDef): string {
    let id = this.made.get(key);
    if (!id) {
      id = this.add(def(this.unique(prefix + idWord(word))));
      this.made.set(key, id);
    }
    return id;
  }

  /** "Source Code (python)", or "Source Code" without a language. */
  code(lang: string | undefined): string {
    const word = lang && styleWord(lang.toLowerCase());
    if (!word) return "SourceCode";
    return this.kind(`code:${word}`, "SourceCode", word, (id) => ({ id, name: `Source Code (${word})`, based: "SourceCode", priority: 40 }));
  }

  theorem(kind: string): string {
    const word = styleWord(kind) || "theorem";
    return this.kind(`thm:${word}`, "Theorem", word, (id) => ({
      id,
      name: `Theorem (${word})`,
      based: "Theorem",
      next: id,
      priority: 35,
      r: ITALIC_THEOREMS.has(kind) ? { italic: true } : undefined,
    }));
  }

  callout(kind: string): string {
    return this.kind(`callout:${kind}`, "Callout", kind, (id) => {
      const [bg, bar] = /^(warning|caution|danger)$/.test(kind)
        ? ["FBEFE9", "B3542E"]
        : /^(tip|hint)$/.test(kind)
          ? ["EDF6EF", "3F8A55"]
          : [this.ink.surface.hex, this.ink.primary.hex];
      const own = bar === this.ink.primary.hex;
      const fill: Ink = own ? this.ink.surface : { hex: bg! };
      const edge: Ink = own ? this.ink.primary : { hex: bar! };
      return {
        type: "table",
        id,
        name: `Callout (${kind})`,
        based: "TableNormal",
        priority: 45,
        table:
          `<w:tblPr><w:tblBorders>${side("left", edge, 3)}</w:tblBorders><w:tblCellMar><w:top w:w="100" w:type="dxa"/><w:left w:w="180" w:type="dxa"/><w:bottom w:w="60" w:type="dxa"/><w:right w:w="160" w:type="dxa"/></w:tblCellMar></w:tblPr>` +
          `<w:tcPr>${shdEl(fill)}</w:tcPr>`,
      };
    });
  }

  private define(): void {
    const { ink, look: k, o } = this;
    const s = k.size;
    const small = s * 0.9;
    const left = k.centered ? undefined : ("left" as const);
    const center = k.centered ? ("center" as const) : undefined;
    this.add({ id: "Normal", name: "Normal", quick: true, builtin: true });
    this.add({ id: "FirstParagraph", name: "First Paragraph", based: "Normal", next: "Normal", quick: true, priority: 1 });
    const front = { before: 0, align: center ?? left } as const;
    this.add({ id: "Title", name: "Title", based: "Normal", next: "Normal", builtin: true, quick: true, priority: 10, p: { ...front, keepNext: true, after: tw(s * 0.6), line: 1 }, r: { font: "major", bold: !k.light, color: ink.primary, size: s * k.title } });
    this.add({ id: "Subtitle", name: "Subtitle", based: "Normal", next: "Normal", builtin: true, quick: true, priority: 11, p: { ...front, keepNext: true, after: tw(s * 0.7) }, r: { font: "major", ...(k.light ? { italic: true } : {}), color: ink.muted, size: s * 1.25 } });
    this.add({ id: "Author", name: "Author", based: "Normal", next: "Normal", priority: 12, p: { ...front, after: tw(s * 0.2) }, r: { size: s * 1.05 } });
    this.add({ id: "Affiliation", name: "Affiliation", based: "Normal", next: "Normal", priority: 12, p: { ...front, after: tw(s * 0.3) }, r: { color: ink.muted, size: small } });
    this.add({ id: "Date", name: "Date", based: "Normal", next: "Normal", builtin: true, priority: 12, p: { ...front, after: tw(s * 1.4) }, r: { color: ink.muted } });
    const inset = tw(s * 2.2);
    this.add({ id: "AbstractTitle", name: "Abstract Title", based: "Normal", next: "Abstract", priority: 13, p: { keepNext: true, before: tw(s * 0.6), after: tw(s * 0.3), align: center ?? left, ...(center ? {} : { left: 0 }) }, r: { font: "major", bold: true, color: ink.primary, size: small } });
    this.add({ id: "Abstract", name: "Abstract", based: "Normal", priority: 13, p: { left: center ? inset : 0, right: center ? inset : 0 }, r: { size: small } });
    this.add({ id: "Keywords", name: "Keywords", based: "Abstract", next: "Normal", priority: 13, p: { after: tw(s * 1.4) } });

    for (let n = 1; n <= 6; n++) {
      const at = n - 1;
      const p: ParaProps = { keepNext: true, keepLines: true, before: tw(s * k.above[at]!), after: tw(s * 0.4), line: 1, outline: at, align: k.headingCentered ? "center" : "left", ...(k.headingRule && n === 1 ? { border: side("bottom", ink.primary, 0.75, 1) } : {}) };
      const caps = n === 1 && k.headingCaps ? { caps: true, spacing: 20 * k.headingCaps * s * k.headings[0]! } : {};
      const r: RunProps = { font: "major", bold: !k.light, italic: n === 6 ? true : undefined, ...caps, color: n < 5 ? ink.primary : ink.text, size: s * k.headings[at]! };
      const indent = o.headingIndent[at]!;
      this.add({ id: `Heading${n}`, name: `heading ${n}`, based: "Normal", next: "FirstParagraph", builtin: true, quick: true, priority: 9, p: { ...p, ...(o.headingNum && indent ? { num: [o.headingNum, at] as [number, number] } : {}) }, r });
      this.add({ id: `Heading${n}Unlisted`, name: `Heading ${n} Unlisted`, based: `Heading${n}`, next: "FirstParagraph", priority: 9 });
    }
    this.add({ id: "TOCHeading", name: "TOC Heading", based: "Normal", next: "Normal", builtin: true, quick: true, priority: 39, p: { keepNext: true, before: tw(s * 1.2), after: tw(s * 0.5) }, r: { font: "major", bold: true, color: ink.primary, size: s * k.headings[0]! } });
    for (let n = 1; n <= 6; n++) {
      const step = tw(s * 1.6);
      this.add({ id: `TOC${n}`, name: `toc ${n}`, based: "Normal", next: "Normal", builtin: true, priority: 39, p: { tabs: [{ at: step * (n - 1) + tw(s * (1.6 + 0.7 * (n - 1))), kind: "left" }, { at: o.textWidth, kind: "right", leader: "dot" }], after: tw(s * 0.2), left: step * (n - 1) }, r: n === 1 ? { bold: true } : undefined });
    }

    const step = tw(s * 1.9);
    this.add({ id: "ListParagraph", name: "List Paragraph", based: "Normal", builtin: true, quick: true, priority: 34, p: { left: step, contextual: true } });
    this.add({ id: "ListContinue", name: "List Continue", based: "Normal", builtin: true, priority: 34, p: { left: step } });
    this.add({ id: "ListBullet", name: "List Bullet", based: "ListParagraph", builtin: true, priority: 34, p: { num: [o.bullets, 0] } });
    this.add({ id: "ListNumber", name: "List Number", based: "ListParagraph", builtin: true, priority: 34, p: { num: [o.numbers, 0] } });
    this.add({ id: "DefinitionTerm", name: "Definition Term", based: "Normal", next: "Definition", priority: 36, p: { keepNext: true, after: tw(s * 0.1) }, r: { bold: true } });
    this.add({ id: "Definition", name: "Definition", based: "Normal", priority: 36, p: { left: step } });
    this.add({ id: "Quote", name: "Quote", based: "Normal", builtin: true, quick: true, priority: 29, p: { border: side("left", ink.rule, 2, 10), left: tw(s * 1.6), right: tw(s * 1.6) }, r: { color: ink.muted } });

    const box = side("top", ink.surface, 0.5, 4) + side("left", ink.surface, 0.5, 6) + side("bottom", ink.surface, 0.5, 4) + side("right", ink.surface, 0.5, 6);
    this.add({ id: "SourceCode", name: "Source Code", based: "Normal", quick: true, priority: 40, p: { border: box, shade: ink.surface, before: tw(s * 0.3), after: tw(s * 0.9), line: 1, left: 120, right: 120, align: "left" }, r: { font: this.fonts.mono, noProof: true, size: s * 0.86 } });
    this.add({ id: "RawLatex", name: "Raw LaTeX", based: "SourceCode", priority: 41 });
    this.add({ id: "Algorithm", name: "Algorithm", based: "Normal", priority: 41, p: { after: tw(s * 0.1), line: 1 } });
    this.add({ id: "Equation", name: "Equation", based: "Normal", next: "Normal", priority: 42, p: { before: 0, after: tw(s * 0.7), line: 1 } });
    this.add({ id: "Figure", name: "Figure", based: "Normal", next: "Caption", priority: 34, p: { keepNext: true, before: tw(s * 0.4), after: tw(s * 0.4), line: 1, align: "center" } });
    this.add({ id: "Caption", name: "caption", based: "Normal", next: "Normal", builtin: true, quick: true, priority: 35, p: { after: tw(s), align: "center" }, r: { color: ink.muted, size: small } });
    this.add({ id: "Subcaption", name: "Subcaption", based: "Caption", priority: 35, p: { after: tw(s * 0.3) } });
    this.add({ id: "TableText", name: "Table Text", based: "Normal", quick: true, priority: 38, p: { before: tw(s * 0.2), after: tw(s * 0.2), line: 1, align: "left" }, r: { size: small } });
    this.add({ id: "TableSpacer", name: "Table Spacer", based: "Normal", priority: 98, hidden: true, p: { before: 0, after: 0, line: Math.max(21, tw(s * 0.75)) }, r: { size: 2 } });
    this.add({ id: "CalloutTitle", name: "Callout Title", based: "Normal", next: "Normal", priority: 44, p: { keepNext: true, after: tw(s * 0.25) }, r: { font: "major", bold: true } });
    this.add({ id: "Theorem", name: "Theorem", based: "Normal", priority: 35 });
    this.add({ id: "HorizontalRule", name: "Horizontal Rule", based: "Normal", next: "Normal", priority: 43, p: { border: side("bottom", ink.rule, 0.75, 1), before: 0, after: tw(s * 1.1), line: 1 } });
    const hang = tw(s * 2);
    this.add({ id: "Bibliography", name: "Bibliography", based: "Normal", builtin: true, priority: 37, p: { tabs: [{ at: hang, kind: "left" }], after: tw(s * 0.4), left: hang, hanging: hang }, r: { size: s * 0.95 } });
    this.add({ id: "FootnoteText", name: "footnote text", based: "Normal", link: "FootnoteTextChar", builtin: true, priority: 99, p: { after: tw(s * 0.2), line: 1 }, r: { size: s * 0.84 } });
    this.add({ type: "character", id: "FootnoteTextChar", name: "Footnote Text Char", based: "DefaultParagraphFont", link: "FootnoteText", priority: 99, r: { size: s * 0.84 } });
    const tabs: ParaProps["tabs"] = [{ at: o.textWidth / 2, kind: "center" }, { at: o.textWidth, kind: "right" }];
    this.add({ id: "Header", name: "header", based: "Normal", builtin: true, priority: 99, p: { tabs, after: 0, line: 1 }, r: { color: ink.muted, size: small } });
    this.add({ id: "Footer", name: "footer", based: "Normal", builtin: true, priority: 99, p: { tabs, after: 0, line: 1 }, r: { color: ink.muted, size: small } });

    const chr = (id: string, name: string, r: RunProps, more: Partial<StyleDef> = {}) => this.add({ type: "character", id, name, based: "DefaultParagraphFont", r, ...more });
    this.add({ type: "character", id: "DefaultParagraphFont", name: "Default Paragraph Font", builtin: true, priority: 1, hidden: true });
    chr("Hyperlink", "Hyperlink", { color: ink.link }, { builtin: true, priority: 99 });
    chr("InlineCode", "Inline Code", { font: this.fonts.mono, noProof: true, color: ink.text, size: s * 0.92, shade: ink.surface }, { quick: true, priority: 40 });
    chr("FootnoteReference", "footnote reference", { vert: "superscript" }, { builtin: true, priority: 99 });
    chr("CaptionLabel", "Caption Label", { bold: true, color: ink.primary }, { priority: 35 });
    chr("SectionNumber", "Section Number", {}, { priority: 9 });
    chr("TheoremHead", "Theorem Head", { bold: true, italic: false, color: ink.primary }, { priority: 35 });
    chr("PlaceholderText", "Placeholder Text", { color: ink.muted }, { builtin: true, priority: 99 });
    for (const [id, name, color] of TOKENS) chr(id, name, { italic: id === "CodeComment" ? true : undefined, color: { hex: color } }, { priority: 41 });

    const none = '<w:tblInd w:w="0" w:type="dxa"/><w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:left w:w="108" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar>';
    this.add({ type: "table", id: "TableNormal", name: "Normal Table", builtin: true, priority: 99, hidden: true, table: `<w:tblPr>${none}</w:tblPr>` });
    const part = (type: string, r: RunProps, borders: string, fill?: Ink) =>
      `<w:tblStylePr w:type="${type}">${rPr(r)}${borders || fill ? `<w:tcPr>${borders ? `<w:tcBorders>${borders}</w:tcBorders>` : ""}${fill ? shdEl(fill) : ""}</w:tcPr>` : ""}</w:tblStylePr>`;
    this.add({
      type: "table",
      id: "DocumentTable",
      name: "Document Table",
      based: "TableNormal",
      quick: true,
      priority: 38,
      table:
        `<w:tblPr><w:tblStyleRowBandSize w:val="1"/><w:tblStyleColBandSize w:val="1"/><w:tblBorders>${side("bottom", ink.primary, 1)}</w:tblBorders></w:tblPr>` +
        part("firstRow", { bold: true, color: ink.onPrimary }, "", ink.primary) +
        part("lastRow", { bold: true }, side("top", ink.primary, 0.75)) +
        part("band2Horz", {}, "", ink.surface),
    });
    this.add({
      type: "table",
      id: "DocumentTablePlain",
      name: "Document Table Plain",
      based: "TableNormal",
      quick: true,
      priority: 38,
      table:
        `<w:tblPr><w:tblStyleRowBandSize w:val="1"/><w:tblStyleColBandSize w:val="1"/><w:tblBorders>${side("top", ink.text, 1)}${side("bottom", ink.text, 1)}</w:tblBorders></w:tblPr>` +
        part("firstRow", {}, side("bottom", ink.text, 0.5)) +
        part("lastRow", {}, side("top", ink.text, 0.5)),
    });
    this.add({ type: "table", id: "LayoutGrid", name: "Layout Grid", based: "TableNormal", priority: 98, table: '<w:tblPr><w:tblCellMar><w:left w:w="40" w:type="dxa"/><w:right w:w="40" w:type="dxa"/></w:tblCellMar></w:tblPr>' });
  }

  /** One `<w:style>`. */
  style(d: StyleDef): string {
    const type = d.type ?? "paragraph";
    const attrs = { "w:type": type, "w:default": /^(Normal|DefaultParagraphFont|TableNormal)$/.test(d.id) || undefined, "w:customStyle": d.builtin ? undefined : true, "w:styleId": d.id };
    const val = (name: string, v: string | number | undefined) => (v === undefined ? "" : el(`w:${name}`, { "w:val": v }));
    return el(
      "w:style",
      attrs,
      val("name", d.name),
      val("basedOn", d.based),
      val("next", d.next),
      val("link", d.link),
      val("uiPriority", d.priority),
      d.hidden && "<w:semiHidden/><w:unhideWhenUsed/>",
      d.quick && "<w:qFormat/>",
      d.p && pPr(d.p),
      d.r && rPr(d.r),
      d.table,
    );
  }

  stylesXml(): string {
    const { ink, look: k, o } = this;
    const defaults =
      `<w:docDefaults><w:rPrDefault><w:rPr>${runProps({ font: "minor", color: ink.text, size: k.size, lang: o.lang })}</w:rPr></w:rPrDefault>` +
      `<w:pPrDefault><w:pPr>${paraProps({ bidi: o.rtl || undefined, after: tw(k.after), line: k.line })}</w:pPr></w:pPrDefault></w:docDefaults>`;
    const latent = (name: string, more: string) => `<w:lsdException w:name="${name}" ${more}/>`;
    const quick = ["Normal", "heading 1", "Title", "Subtitle", "Strong", "Emphasis", "No Spacing", "List Paragraph", "Quote"];
    const latents =
      '<w:latentStyles w:defLockedState="0" w:defUIPriority="99" w:defSemiHidden="0" w:defUnhideWhenUsed="0" w:defQFormat="0" w:count="376">' +
      quick.map((n) => latent(n, `w:uiPriority="${n === "Normal" ? 0 : n === "heading 1" ? 9 : 22}" w:qFormat="1"`)).join("") +
      [2, 3, 4, 5, 6, 7, 8, 9].map((n) => latent(`heading ${n}`, 'w:semiHidden="1" w:uiPriority="9" w:unhideWhenUsed="1" w:qFormat="1"')).join("") +
      [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => latent(`toc ${n}`, 'w:semiHidden="1" w:uiPriority="39" w:unhideWhenUsed="1"')).join("") +
      latent("caption", 'w:semiHidden="1" w:uiPriority="35" w:unhideWhenUsed="1" w:qFormat="1"') +
      latent("TOC Heading", 'w:semiHidden="1" w:uiPriority="39" w:unhideWhenUsed="1" w:qFormat="1"') +
      latent("Bibliography", 'w:semiHidden="1" w:uiPriority="37" w:unhideWhenUsed="1"') +
      latent("Default Paragraph Font", 'w:semiHidden="1" w:uiPriority="1" w:unhideWhenUsed="1"') +
      latent("Table Grid", 'w:uiPriority="39"') +
      "</w:latentStyles>";
    const list = '<w:style w:type="numbering" w:default="1" w:styleId="NoList"><w:name w:val="No List"/><w:uiPriority w:val="99"/><w:semiHidden/><w:unhideWhenUsed/></w:style>';
    return `${XML_HEAD}<w:styles xmlns:w="${NS_W}">${defaults}${latents}${this.defs.map((d) => this.style(d)).join("")}${list}</w:styles>`;
  }

  /** The theme's colours by slot, "RRGGBB". */
  private scheme(): [string, string][] {
    const c = this.brand.colors;
    const more = c.chart.filter((x) => ![c.primary, c.secondary, c.accent].includes(x));
    while (more.length < 3) more.push([c.secondary, c.accent, c.muted][more.length]!);
    const accents = [c.primary, c.secondary, c.accent, more[0]!, more[1]!, more[2]!];
    const slots: [string, string][] = [["dk1", c.text], ["lt1", c.background], ["dk2", c.primary], ["lt2", c.surface], ...accents.map((x, k): [string, string] => [`accent${k + 1}`, x]), ["hlink", c.link], ["folHlink", c.link]];
    return slots.map(([slot, v]) => [slot, hex6(v)]);
  }

  /** How charts look: the brand's colours, by theme slot where there is one, so a new theme recolours them. */
  chartStyle(): ChartStyle {
    const c = this.brand.colors;
    // "dk1" is "tx1" in a drawing: Word maps the names in settings.xml. "dk2" is the first accent again.
    const named = new Map(this.scheme().filter(([slot]) => slot !== "dk2").reverse().map(([slot, v]) => [v, slot.replace("dk", "tx").replace("lt", "bg")]));
    return {
      colors: c.chart,
      text: c.text,
      muted: c.muted,
      rule: c.rule,
      background: c.background,
      size: Math.max(8, Math.round(this.look.size * 0.85)),
      lang: this.o.lang,
      paint: (hex) => (named.has(hex6(hex)) ? `<a:schemeClr val="${named.get(hex6(hex))}"/>` : `<a:srgbClr val="${hex6(hex)}"/>`),
    };
  }

  themeXml(): string {
    const scheme = this.scheme()
      .map(([slot, v]) => `<a:${slot}><a:srgbClr val="${v}"/></a:${slot}>`)
      .join("");
    const font = (name: string, face: string) => `<a:${name}><a:latin typeface="${xmlAttr(face)}"/><a:ea typeface=""/><a:cs typeface=""/></a:${name}>`;
    const ph = '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>';
    const line = (w: number) => `<a:ln w="${w}" cap="flat" cmpd="sng" algn="ctr">${ph}<a:prstDash val="solid"/><a:miter lim="800000"/></a:ln>`;
    const effect = "<a:effectStyle><a:effectLst/></a:effectStyle>";
    return (
      `${XML_HEAD}<a:theme xmlns:a="${NS_A}" name="${xmlAttr(this.brand.name.slice(0, 80) || "Theme")}"><a:themeElements>` +
      `<a:clrScheme name="Brand">${scheme}</a:clrScheme>` +
      `<a:fontScheme name="Brand">${font("majorFont", this.fonts.heading)}${font("minorFont", this.fonts.body)}</a:fontScheme>` +
      `<a:fmtScheme name="Plain"><a:fillStyleLst>${ph.repeat(3)}</a:fillStyleLst><a:lnStyleLst>${line(6350)}${line(12700)}${line(19050)}</a:lnStyleLst>` +
      `<a:effectStyleLst>${effect.repeat(3)}</a:effectStyleLst><a:bgFillStyleLst>${ph.repeat(3)}</a:bgFillStyleLst></a:fmtScheme>` +
      `</a:themeElements><a:objectDefaults/><a:extraClrSchemeLst/></a:theme>`
    );
  }

  /** Families the file names, with what to use where they are not installed. */
  fontTableXml(): string {
    const seen = new Set<string>();
    const font = (name: string, family: string, pitch: string, alt: string) => {
      if (seen.has(name)) return "";
      seen.add(name);
      return `<w:font w:name="${xmlAttr(name)}">${alt && alt !== name ? `<w:altName w:val="${alt}"/>` : ""}<w:charset w:val="00"/><w:family w:val="${family}"/><w:pitch w:val="${pitch}"/></w:font>`;
    };
    const kind = (name: string): [string, string] => (/times|georgia|garamond|cambria|roman|serif(?! *sans)|palatino|book|charter|minion|baskerville/i.test(name) && !/sans/i.test(name) ? ["roman", "Times New Roman"] : ["swiss", "Arial"]);
    const { heading, body, mono } = this.fonts;
    return (
      `${XML_HEAD}<w:fonts xmlns:w="${NS_W}">` +
      font(body, kind(body)[0], "variable", kind(body)[1]) +
      font(heading, kind(heading)[0], "variable", kind(heading)[1]) +
      font(mono, "modern", "fixed", "Courier New") +
      font("Cambria Math", "roman", "variable", "") +
      font("Segoe UI Symbol", "swiss", "variable", "") +
      "</w:fonts>"
    );
  }
}
