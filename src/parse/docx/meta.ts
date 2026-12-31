/**
 * The front matter of a Word file: its title block (paragraphs in the styles
 * Title, Author, Date, Abstract at the start), its core properties, and its
 * page setup as the keys src/layoutopts.ts reads. Also the guess at headings
 * in a file that has none by style.
 *
 * A document with several page setups gets the last one, which is the one
 * Word calls the document's own.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import { type Inline, type Meta, plainText } from "../../ast.js";
import { type OfficePackage, attr, kid, kids } from "../../ooxml/package.js";
import type { XmlElement } from "../../svg/xml.js";
import { PAPER } from "../../typeset/style.js";
import type { BlockBuilder } from "./blocks.js";
import { rawText, trim } from "./pieces.js";
import { type DocxReader, type Item, type ParaItem, shortLang, textOf } from "./reader.js";
import { twips } from "./styles.js";

const FRONT = /^(title|subtitle|author|affiliation|date|abstractTitle|abstract|keywords)$/;

/** Takes the title block off the start of the items and into `meta`. */
export function titleBlock(items: Item[], b: BlockBuilder, meta: Meta, creators: string[]): Item[] {
  const words = (x: Item) => x.t === "para" && !!rawText(x.pieces).trim();
  // A logo or a line of small print may stand above the title.
  let from = items.slice(0, 12).findIndex((x) => x.t === "para" && x.style.role === "title" && words(x));
  if (from < 0) from = items.findIndex((x) => !(x.t === "para" && !words(x)));
  if (from < 0) return items;
  if (items.slice(0, from).some((x) => x.t === "para" && x.style.role === "heading" && words(x))) return items;
  let k = from;
  const taken: ParaItem[] = [];
  const abstract: Item[] = [];
  let inAbstract = false;
  for (; k < items.length; k++) {
    const x = items[k]!;
    const role = x.t === "para" ? x.style.role : undefined;
    if (inAbstract && role !== "keywords") {
      // Lists and formulas in an abstract have other styles; they are in it when more abstract follows.
      const more = items.slice(k, k + 50).some((y) => y.t === "para" && (y.style.role === "abstract" || y.style.role === "keywords"));
      if (role === "abstract" || (more && role !== "heading")) {
        abstract.push(x);
        continue;
      }
      if (x.t === "para" && !words(x) && !x.pieces.length) continue;
      break;
    }
    if (x.t === "para" && !words(x) && !x.pieces.some((p) => p.k !== "bookmark" && p.k !== "break")) {
      if (x.p.pageBreak || x.section !== undefined || b.space(x)) break;
      continue;
    }
    if (x.t !== "para" || !FRONT.test(x.style.role) || (x !== items[from] && x.p.pageBreak) || (role === "title" && taken.some((t) => t.style.role !== "title"))) break;
    if (role === "abstractTitle") inAbstract = true;
    else if (role === "abstract") {
      inAbstract = true;
      abstract.push(x);
    } else taken.push(x);
  }
  if (!taken.length && !abstract.length) return items;

  const text = (x: ParaItem) => b.inlines(x, x.pieces, true).flatMap((i): Inline[] => (i.t === "Strong" ? i.content : [i]));
  const join = (role: string): Inline[] | undefined => {
    const list = taken.filter((x) => x.style.role === role).map(text);
    return list.length ? list.flatMap((l, n): Inline[] => (n ? [{ t: "Text", text: " " }, ...l] : l)) : undefined;
  };
  const title = join("title");
  const subtitle = join("subtitle");
  const date = join("date");
  if (title) meta.title = title;
  if (subtitle) meta.subtitle = subtitle;
  if (date) meta.date = date;

  const author: Inline[][] = [];
  const affiliation: (Inline[] | null)[] = [];
  let since = 0;
  const people = taken.filter((x) => /^(author|affiliation)$/.test(x.style.role));
  const several = people.filter((x) => x.style.role === "affiliation").length > 1;
  for (const x of people) {
    if (x.style.role === "author") {
      since = author.length;
      for (const a of names(text(x), creators)) {
        author.push(a);
        affiliation.push(null);
      }
    } else {
      const a = text(x);
      for (let n = several ? since : 0; n < author.length; n++) affiliation[n] = affiliation[n] && several ? [...affiliation[n]!, { t: "Text", text: ", " }, ...a] : a;
    }
  }
  if (author.length) meta.author = author;
  if (affiliation.some((a) => a)) meta.affiliation = affiliation;
  if (abstract.length) {
    const blocks = b.build(abstract, { depth: 1 });
    if (blocks.length) meta.abstract = blocks;
  }
  const keys = taken.filter((x) => x.style.role === "keywords").map((x) => rawText(x.pieces)).join(", ").replace(/^\s*[^:]{1,20}:\s*/, "");
  if (keys.trim()) meta.keywords = split(keys);
  return [...items.slice(0, from), ...items.slice(k)];
}

const split = (s: string): string[] =>
  s
    .split(/[,;\n]/)
    .map((k) => k.trim())
    .filter(Boolean)
    .slice(0, 200);

/** One person, by the look of it: "Ada Lovelace", "J. R. R. Tolkien", not "Operations" or "Budget Office of Riverton". */
const person = (s: string): boolean => /^(?:(?:Dr|Prof)\.? )?\p{Lu}[\p{L}.'\u2019-]*(?: (?:\p{Lu}[\p{L}.'\u2019-]*|van|von|der|den|de|del|da|di|la|le|bin|al)){1,4}$/u.test(s.trim());

/**
 * One line of authors, taken apart where the file's properties name the same people, else at
 * commas and "and" when every part looks like a name.
 */
function names(line: Inline[], creators: string[]): Inline[][] {
  const words = plainText(line);
  const cut = /\s*[,;]\s+(?:and\s+)?|\s+(?:and|und|et|y|&)\s+/;
  const same = creators.length > 0 && creators.join("").replace(/[^\p{L}]/gu, "") === words.replace(/\band\b|\bund\b/g, "").replace(/[^\p{L}]/gu, "");
  if (same && creators.length === 1) return [line];
  if (!same && !words.split(cut).every(person)) return [line];
  const out: Inline[][] = [[]];
  const letters = (t: string) => t.replace(/[^\p{L}]/gu, "").length;
  // By the properties, a name ends at the first separator after as many letters as it has.
  const due = same ? creators.map(letters) : [];
  for (const i of line) {
    if (i.t !== "Text") {
      if (i.t === "LineBreak" && !same) out.push([]);
      else out[out.length - 1]!.push(i);
      continue;
    }
    let text = i.text;
    if (!same) {
      text.split(cut).forEach((t, k) => {
        if (k) out.push([]);
        if (t) out[out.length - 1]!.push({ t: "Text", text: t });
      });
      continue;
    }
    while (out.length < creators.length) {
      let have = letters(plainText(out[out.length - 1]));
      let at = 0;
      while (at < text.length && have < due[out.length - 1]!) if (/\p{L}/u.test(text[at++]!)) have++;
      const gap = /^(.*?)(?:\s*[,;]\s*(?:(?:and|und)\s+)?|\s+(?:and|und)\s+)/su.exec(text.slice(at));
      if (have < due[out.length - 1]! || !gap) break;
      out[out.length - 1]!.push({ t: "Text", text: text.slice(0, at) + gap[1]! });
      out.push([]);
      text = text.slice(at + gap[0].length);
    }
    if (text) out[out.length - 1]!.push({ t: "Text", text });
  }
  return out.map(trim).filter((a) => plainText(a).trim());
}

/** The text of the core properties (docProps/core.xml) by name. */
export function coreProperties(pkg: OfficePackage, r: DocxReader): (name: string) => string {
  let core: XmlElement | undefined;
  try {
    core = pkg.xml(pkg.target("", { type: "core-properties" }) ?? "docProps/core.xml");
  } catch {
    r.losses.add("damaged");
  }
  return (name) => {
    const e = kid(core, name);
    return e ? textOf(e).trim() : "";
  };
}

/** Title, keywords and language from the properties, where the text does not say. */
export function properties(of: (name: string) => string, r: DocxReader, meta: Meta): void {
  // A title that no paragraph prints is for the properties of the next file too. Word puts file names there by itself.
  const title = of("title").replace(/\s+/g, " ").slice(0, 500);
  if (!meta.title && title && !/^(microsoft word - .*|untitled|document ?\d*|word document|.*\.(docx?|dotx?|odt|rtf))$/i.test(title)) meta.pageTitle = title;
  if (!meta.keywords && of("keywords")) meta.keywords = split(of("keywords"));
  const lang = of("language") || r.styles.lang;
  if (lang && /^[a-z]{2,3}([-_]\w{2,8})*$/i.test(lang)) {
    const short = shortLang(lang);
    if (short !== "en") meta.lang = short;
  }
}

/** Paper, margins, header, footer and body size as front matter. Defaults are not written. */
export function pageSetup(r: DocxReader, extra: Record<string, unknown>): void {
  const last = r.sections[r.sections.length - 1];
  const setup = (s: XmlElement | undefined) => {
    const size = kid(s, "pgSz");
    const w = twips(attr(size, "w"));
    const h = twips(attr(size, "h"));
    return w && h && w > 1000 && h > 1000 ? { w: w / 20, h: h / 20 } : undefined;
  };
  const page = setup(last);
  let metric = false;
  if (page) {
    const [short, long] = [Math.min(page.w, page.h), Math.max(page.w, page.h)];
    const off = ([a, b]: [number, number]) => Math.abs(a - short) + Math.abs(b - long);
    const [name, size] = Object.entries(PAPER).sort((a, b) => off(a[1]) - off(b[1]))[0]!;
    if (off(size) > 12) r.losses.add("size", `${(short / 72).toFixed(1)} by ${(long / 72).toFixed(1)} in`);
    metric = name !== "letter" && name !== "legal";
    if (name !== "letter") extra.papersize = name;
    if (page.w > page.h) extra.landscape = true;
  }
  const mar = kid(last, "pgMar");
  if (mar) {
    const sides = ["top", "right", "bottom", "left"].map((s) => Math.abs(twips(attr(mar, s)) ?? 1440) / 20);
    const say = (pt: number) => (metric ? `${Number((pt / 28.3465).toFixed(2))}cm` : `${Number((pt / 72).toFixed(2))}in`);
    if (sides.every((s) => s > 0 && s < 400) && sides.some((s) => Math.abs(s - 72) > 0.6)) {
      const words = sides.map(say);
      extra.margin = words.every((w) => w === words[0]) ? words[0] : words[0] === words[2] && words[1] === words[3] ? `${words[0]}, ${words[1]}` : words.join(", ");
    }
    if (page) r.textWidth = Math.max(72, page.w - sides[1]! - sides[3]!);
  }
  for (const s of r.sections.slice(0, -1)) {
    const own = setup(s);
    if (own && page && (Math.abs(own.w - page.w) > 2 || Math.abs(own.h - page.h) > 2)) r.losses.add("section");
  }
  for (const s of r.sections) if (Number(attr(kid(s, "cols"), "num") ?? 1) > 1 || kids(kid(s, "cols"), "col").length > 1) r.losses.add("columns");
  const size = r.styles.size;
  if (Math.abs(size - 11) > 0.01 && size >= 6 && size <= 24) extra.fontsize = `${size}pt`;

  // A section without a header of its own has the one before it.
  const reference = (kind: string): string | undefined => {
    for (let k = r.sections.length - 1; k >= 0; k--) {
      const refs = kids(r.sections[k], `${kind}Reference`);
      const usual = refs.find((x) => (attr(x, "type") ?? "default") === "default");
      if (usual) return attr(usual, "id");
    }
    return undefined;
  };
  let numbered: string | undefined;
  for (const kind of ["header", "footer"] as const) {
    const items = r.furniture(reference(kind));
    const paras = items?.filter((x): x is ParaItem => x.t === "para") ?? [];
    let picture = false;
    let text = "";
    for (const x of paras) {
      let tabs = 0;
      for (const p of x.pieces) {
        if (p.k === "count" && p.id === "PAGE") numbered ??= kind === "footer" && tabs !== 2 && x.p.align !== "right" ? "center" : "right";
        else if (p.k === "tab") tabs++;
        else if (p.k === "text") text += p.text;
        else if (p.k !== "bookmark" && p.k !== "break" && !(p.k === "node" && p.node.t === "Span")) picture = true;
      }
      text += " ";
    }
    text = text.replace(/\s+/g, " ").trim();
    // "Page 3 of 9" is what page numbers say anyway.
    if (numbered && /^\W*(page|seite|página|pagina)?\W*(of|von|de|sur|di)?\W*$/i.test(text)) text = "";
    if (picture || items?.some((x) => x.t !== "para") || text.length > 200) r.losses.add("header");
    else if (text) extra[kind] = text;
  }
  if (r.sections.length && numbered !== "center") extra["page-numbers"] = numbered ?? "none";
}

/**
 * sx: A file with no heading styles at all is common, and useless without its outline. Short
 * paragraphs that are bold throughout and stand before other text are taken as headings then,
 * and the reader says so. Their level follows the size of the type.
 */
export function guessHeadings(items: Item[], r: DocxReader): void {
  if (r.own || items.some((x) => x.t !== "toc" && deepHeading(x))) return;
  const bold = (x: Item): x is ParaItem => {
    if (x.t !== "para" || x.num || x.style.role !== "body") return false;
    const text = rawText(x.pieces).trim();
    if (!text || text.length > 100 || /[.,;!]$/.test(text) || !/\p{L}/u.test(text)) return false;
    return x.pieces.every((p) => p.k === "bookmark" || p.k === "break" || p.k === "tab" || (p.k === "text" && (!p.text.trim() || p.marks.includes("bold") || !!x.style.r.bold)));
  };
  const text = (x: Item) => x.t !== "para" || !!rawText(x.pieces).trim() || x.pieces.some((p) => p.k === "node" || p.k === "blocks" || p.k === "display");
  const full = items.filter(text);
  const found = full.filter((x, k): x is ParaItem => bold(x) && k + 1 < full.length);
  if (found.length < 2 || found.length > full.length / 2) return;
  const sizes = [...new Set(found.map((x) => x.size ?? x.style.r.size ?? r.styles.size))].sort((a, b) => b - a);
  for (const x of found) {
    r.losses.paragraph = x.n;
    r.losses.heading = "";
    r.losses.add("boldHeading");
    const level = Math.min(3, sizes.indexOf(x.size ?? x.style.r.size ?? r.styles.size) + 1);
    x.style = { ...x.style, role: "heading", level };
  }
}

const deepHeading = (x: Item): boolean => (x.t === "para" ? x.style.role === "heading" && !!rawText(x.pieces).trim() : x.t === "box" ? x.items.some(deepHeading) : false);

/** Whether the package carries macros. */
export function hasMacros(pkg: OfficePackage): boolean {
  return [...pkg.zip.names()].some((n) => /vbaproject\.bin$/i.test(n));
}

