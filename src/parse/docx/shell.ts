/**
 * What a Word file keeps around its text: styles, theme, numbering, headers
 * and footers, page setup, settings, custom XML. The Word writer takes this as
 * its base (`--template original.docx`) and writes a file that still looks
 * like the original: src/ooxml/docx/template.ts.
 *
 *   const shell = readShell(bytes);
 *   shell.parts       go into the new package, all but styles and numbering unchanged
 *   shell.rels        the relationships the new document.xml has to have, ids included
 *   shell.section     the last <w:sectPr>, which refers to the headers and footers by those ids
 *   shell.styleId     the style of the original that means what a style of the writer means
 *
 * It takes the text of the document nowhere and leaves out what could act or reach out: macros,
 * embedded objects, linked pictures, an attached template. Links in a header stay links.
 *
 * sx! A part that refers to a relationship it does not have is a damaged file to Word. Whatever is
 * left out here is taken out of the XML that mentions it, too.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import { OfficePackage, type Relationship, attr, deep, kid, kids, local } from "../../ooxml/package.js";
import { ZipError } from "../../ooxml/ziperror.js";
import { XML_HEAD, xmlAttr, xmlText } from "../../ooxml/xml.js";
import type { XmlElement } from "../../svg/xml.js";
import { FIGURE, TABLE } from "./blocks.js";
import { type Role, StyleSheet, twips } from "./styles.js";

export interface ShellPart {
  /** Its name in the package, without a leading slash: "word/styles.xml". */
  name: string;
  contentType: string;
  bytes: Uint8Array;
}

export interface DocxShell {
  /** Styles, theme, fonts, numbering, settings, headers, footers, custom XML, and the pictures they use. */
  parts: ShellPart[];
  /** Extension to content type, for the parts that have no type of their own (relationships, pictures). */
  defaults: Record<string, string>;
  /** Relationships from the document part to the parts above. `type` is the whole address. */
  rels: { id: string; type: string; target: string }[];
  /** `<w:sectPr>` of the last section, prefixes as in `namespaces`. */
  section?: string;
  /** The xmlns attributes `section` needs on an element around it. */
  namespaces: Record<string, string>;
  /** Width between the margins, in points. */
  textWidth: number;
  textHeight: number;
  /** The body size in points. */
  fontSize: number;
  /** Every paragraph, character, table and numbering style the file defines, by id in lower case. */
  styleIds: ReadonlySet<string>;
  /** Id of the style with this name, of this type; upper and lower case are the same. */
  styleNamed(type: "paragraph" | "character" | "table", name: string): string | undefined;
  /** Id of the character style for code or links. */
  charId(role: "code" | "link"): string | undefined;
  /** The default paragraph style. */
  defaultStyle?: string;
  /** The style most of the running text has; undefined for the default style. */
  bodyStyle?: string;
  /** How the original's tables look, by the most common choice; undefined when it has none, or most have no style. */
  table?: { style: string; boldHead: boolean; cell?: string };
  /** Whether the heading style of a level numbers itself. */
  numbered(level: number): boolean;
  hasTheme: boolean;
  /** What the original's captions call a figure and a table: "Abbildung", "Tabelle". */
  labels: { figure?: string; table?: string };
  /** Id of the paragraph style for a role ("heading" with its level); undefined when the file has none. */
  styleId(role: Role, level?: number): string | undefined;
  /** The first numbers free in numbering.xml, for lists the writer adds. */
  nextNumId: number;
  nextAbstractNumId: number;
}

/** What comes along: the last part of the relationship's type. */
const KEPT = /^(styles|theme|fontTable|numbering|settings|header|footer|customXml)$/;
const KEPT_BELOW = /^(image|font|customXmlProps|hdphoto)$/;
/** Names the writer gives to its own parts. */
const RESERVED = /^(\[content_types\]\.xml|_rels\/.*|docprops\/.*|word\/(document|footnotes)\.xml|word\/_rels\/(document|footnotes)\.xml\.rels|word\/(charts|embeddings)\/.*)$/;
/** What a drawing, a control or an object hangs on; one that lost its part goes as a whole. */
const HOLDER = /^(drawing|pict|object|control|AlternateContent)$/;
const MAX_PARTS = 2000;

/** Throws a ZipError when the bytes are not a Word file. */
export function readShell(bytes: Uint8Array): DocxShell {
  const pkg = new OfficePackage(bytes);
  const main = pkg.target("", { type: "officeDocument" }) ?? "word/document.xml";
  const root = pkg.xml(main);
  if (!root || !kid(root, "body")) throw new ZipError("it has no Word document in it");

  const types = pkg.xml("[Content_Types].xml");
  const defaults: Record<string, string> = {};
  const overrides = new Map<string, string>();
  for (const e of kids(types)) {
    const type = attr(e, "ContentType") ?? "";
    if (local(e) === "Default") defaults[(attr(e, "Extension") ?? "").toLowerCase()] = type;
    else overrides.set((attr(e, "PartName") ?? "").replace(/^\//, "").toLowerCase(), type);
  }

  const parts = new Map<string, ShellPart>();
  const take = (name: string, depth: number): boolean => {
    const key = name.toLowerCase();
    if (parts.has(key)) return true;
    if (RESERVED.test(key) || !/^[^\\:*?"<>|\0-\x1f]+$/.test(name) || parts.size >= MAX_PARTS) return false;
    let data = pkg.zip.read(name);
    if (!data) return false;
    const contentType = overrides.get(key) ?? defaults[key.replace(/^.*\./, "")] ?? "application/xml";
    if (/macroEnabled|vbaProject|oleObject|activeX/i.test(contentType)) return false;
    const part: ShellPart = { name, contentType, bytes: data };
    parts.set(key, part);
    if (depth > 2) return true;
    const own = pkg.rels(name);
    const kept = own.filter((r) => (r.external ? r.type === "hyperlink" && /^(https?:|mailto:)/i.test(r.target) : KEPT_BELOW.test(r.type) && take(r.target, depth + 1)));
    if (/\.xml$/.test(key)) {
      const tree = pkg.xml(name);
      const known = new Set(kept.map((r) => r.id));
      // A first byte of FE or FF is UTF-16; everything is written as UTF-8.
      if (tree && (own.length > kept.length || /\/settings\.xml$/.test(key) || data[0]! > 0xfd)) data = encode(XML_HEAD + xmlOf(tree, { known, spaces: spacesOf(tree), settings: /settings\.xml$/.test(key) }));
      part.bytes = usual(data);
    }
    if (kept.length) {
      const slash = name.lastIndexOf("/") + 1;
      const relName = `${name.slice(0, slash)}_rels/${name.slice(slash)}.rels`;
      parts.set(relName.toLowerCase(), {
        name: relName,
        contentType: "application/vnd.openxmlformats-package.relationships+xml",
        bytes: encode(
          `${XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${kept.map((r) => `<Relationship Id="${xmlAttr(r.id)}" Type="${xmlAttr(typeOf(pkg, name, r))}" Target="${r.external ? "" : "/"}${xmlAttr(r.target)}"${r.external ? ' TargetMode="External"' : ""}/>`).join("")}</Relationships>`,
        ),
      });
    }
    return true;
  };
  const rels: DocxShell["rels"] = [];
  for (const r of pkg.rels(main)) if (!r.external && KEPT.test(r.type) && take(r.target, 0)) rels.push({ id: r.id, type: typeOf(pkg, main, r), target: r.target });

  const sheetPart = pkg.target(main, { type: "styles" });
  const sheetRoot = sheetPart === undefined ? undefined : pkg.xml(sheetPart);
  const sheet = new StyleSheet(sheetRoot);
  const byRole = new Map<string, string>();
  const styleIds = new Set<string>();
  const named = new Map<string, string>();
  const chars = new Map<string, string>();
  let defaultStyle: string | undefined;
  for (const s of kids(sheetRoot, "style")) {
    const id = attr(s, "styleId");
    if (id === undefined) continue;
    styleIds.add(id.toLowerCase());
    const label = `${attr(s, "type") ?? "paragraph"}|${(attr(kid(s, "name"), "val") ?? id).toLowerCase()}`;
    if (!named.has(label)) named.set(label, id);
    if ((attr(s, "type") ?? "paragraph") === "paragraph" && /^(1|true|on)$/.test(attr(s, "default") ?? "")) defaultStyle ??= id;
    if (attr(s, "type") === "character") {
      const role = sheet.char(id)?.role;
      if (role && !chars.has(role)) chars.set(role, id);
    }
    if ((attr(s, "type") ?? "paragraph") !== "paragraph") continue;
    const p = sheet.para(id);
    const key = p.role === "heading" ? `heading${p.level}${p.unlisted ? "u" : ""}` : p.role;
    // The style named for it, before one that is only based on it.
    if (!byRole.has(key) || (byRole.get(key) !== undefined && /^heading \d$/.test(p.name) && !/^heading \d$/.test(sheet.para(byRole.get(key)).name))) byRole.set(key, id);
  }

  const numberingPart = pkg.target(main, { type: "numbering" });
  const numbering = numberingPart === undefined ? undefined : pkg.xml(numberingPart);
  const free = (name: string, id: string) => kids(numbering, name).reduce((n, e) => Math.max(n, (Number(attr(e, id)) || 0) + 1), 1);

  // The body's own section, or the last one a paragraph carries.
  const body = kid(root, "body")!;
  const sections = deep(body, "sectPr");
  const section = kids(body, "sectPr").pop() ?? sections[sections.length - 1];
  // A section without a header of its own has the one before it.
  const inherited = new Map<string, XmlElement>();
  for (const s of sections) for (const x of kids(s)) if (/^(header|footer)Reference$/.test(local(x))) inherited.set(`${local(x)}|${attr(x, "type") ?? "default"}`, x);
  if (section) section.children.unshift(...[...inherited.values()].filter((x) => x.parent !== section));

  const direct = kids(body);
  const most = (list: (string | undefined)[]): string | undefined => {
    const counts = new Map<string | undefined, number>();
    for (const x of list) counts.set(x, (counts.get(x) ?? 0) + 1);
    return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0];
  };
  const styleOf = (p: XmlElement) => attr(kid(kid(p, "pPr"), "pStyle"), "val");
  const known = (type: string, id: string | undefined): id is string => id !== undefined && [...named].some(([k, v]) => v === id && k.startsWith(`${type}|`));
  const running = direct.filter((x) => local(x) === "p" && sheet.para(styleOf(x)).role === "body" && !kid(kid(x, "pPr"), "numPr") && deep(x, "t").length > 0);
  const bodyStyle = most(running.map(styleOf));
  const labels: DocxShell["labels"] = {};
  for (const x of direct) {
    if (local(x) !== "p" || sheet.para(styleOf(x)).role !== "caption" || !(deep(x, "instrText").some((i) => /\bSEQ\b/.test(textIn(i))) || deep(x, "fldSimple").length)) continue;
    const word = /^\s*(\p{L}{2,30})/u.exec(deep(x, "t").map(textIn).join(""))?.[1] ?? "";
    if (FIGURE.test(word)) labels.figure ??= word;
    else if (TABLE.test(word)) labels.table ??= word;
  }
  // Tables that only hold things in place, and texwright's callouts, are not what a table looks like.
  const tables = direct.filter((x) => local(x) === "tbl" && !/^(layout grid|callout)/.test(sheet.table(attr(kid(kid(x, "tblPr"), "tblStyle"), "val")).name)).slice(0, 200);
  const tableStyle = most(tables.map((t) => attr(kid(kid(t, "tblPr"), "tblStyle"), "val")));
  const cell = most(tables.filter((t) => attr(kid(kid(t, "tblPr"), "tblStyle"), "val") === tableStyle).flatMap((t) => deep(t, "p").slice(0, 100).map(styleOf)));
  const boldHead = (id: string): boolean => {
    for (let k = 0, at: string | undefined = id; at !== undefined && k < 20; k++) {
      const s = kids(sheetRoot, "style").find((x) => attr(x, "styleId") === at);
      const first = kids(s, "tblStylePr").find((x) => attr(x, "type") === "firstRow");
      const b = kid(kid(first, "rPr"), "b");
      if (b) return !/^(0|false|off)$/.test(attr(b, "val") ?? "1");
      at = attr(kid(s, "basedOn"), "val");
    }
    return false;
  };
  const namespaces: Record<string, string> = {};
  for (const e of [root, body, section]) for (const [k, v] of e?.attrs ?? []) if (k.startsWith("xmlns")) namespaces[k] = v;
  const size = kid(section, "pgSz");
  const margin = kid(section, "pgMar");
  const width = (twips(attr(size, "w")) ?? 12240) - Math.abs(twips(attr(margin, "left")) ?? 1440) - Math.abs(twips(attr(margin, "right")) ?? 1440);
  const page = twips(attr(size, "h")) ?? 15840;
  const height = page - Math.abs(twips(attr(margin, "top")) ?? 1440) - Math.abs(twips(attr(margin, "bottom")) ?? 1440);
  const used = new Set(rels.map((r) => r.id));
  const heading = (level: number) => byRole.get(`heading${level}`);
  return {
    parts: [...parts.values()],
    defaults,
    rels,
    ...(section ? { section: usualText(xmlOf(section, { known: used, spaces: spacesOf(root) })) } : {}),
    namespaces: Object.fromEntries(Object.entries(namespaces).map(([k, v]) => [k, usualText(v)])),
    textWidth: Math.max(72, width / 20),
    textHeight: Math.max(72, height / 20),
    fontSize: sheet.size,
    styleIds,
    styleNamed: (type, name) => named.get(`${type}|${name.toLowerCase()}`),
    charId: (role) => chars.get(role),
    ...(defaultStyle !== undefined ? { defaultStyle } : {}),
    ...(known("paragraph", bodyStyle) ? { bodyStyle } : {}),
    ...(known("table", tableStyle) ? { table: { style: tableStyle, boldHead: boldHead(tableStyle), ...(known("paragraph", cell) ? { cell } : {}) } } : {}),
    numbered: (level) => {
      const id = heading(level);
      const n = id === undefined ? undefined : sheet.para(id).p.numId;
      return n !== undefined && n !== "0";
    },
    labels,
    hasTheme: rels.some((r) => /\/theme$/.test(r.type)),
    styleId: (role, level = 1) => byRole.get(role === "heading" ? `heading${level}` : role),
    nextNumId: free("num", "numId"),
    nextAbstractNumId: free("abstractNum", "abstractNumId"),
  };
}

const textIn = (e: XmlElement): string => e.children.map((c) => (c.type === "text" ? c.value : "")).join("");

/** The whole address of a relationship's type; strict files have another one than usual. */
function typeOf(pkg: OfficePackage, part: string, r: Relationship): string {
  const slash = part.lastIndexOf("/") + 1;
  const e = kids(pkg.xml(`${part.slice(0, slash)}_rels/${part.slice(slash)}.rels`), "Relationship").find((x) => attr(x, "Id") === r.id);
  return usualText(attr(e, "Type") ?? "");
}

interface Keep {
  /** Relationship ids that still lead somewhere. */
  known: ReadonlySet<string>;
  /** Prefixes that stand for the relationships namespace. */
  spaces: ReadonlySet<string>;
  /** This is settings.xml: what speaks of notes this file will not have goes. */
  settings?: boolean;
}

function spacesOf(root: XmlElement): Set<string> {
  const out = new Set<string>(["r"]);
  for (const stack = [root]; stack.length; ) {
    const e = stack.pop()!;
    for (const [k, v] of e.attrs) if (k.startsWith("xmlns:") && /\/relationships$/.test(v)) out.add(k.slice(6));
    stack.push(...kids(e));
  }
  return out;
}

/** An element as XML again, without what hangs on a relationship that is gone. */
function xmlOf(e: XmlElement, keep: Keep): string {
  const lost = (x: XmlElement): boolean => [...x.attrs].some(([k, v]) => k.includes(":") && keep.spaces.has(k.slice(0, k.indexOf(":"))) && !keep.known.has(v));
  const broken = new Set<XmlElement>();
  const search = (x: XmlElement): boolean => {
    // No short cut: each holder inside needs its own answer.
    const below = kids(x).filter(search).length > 0;
    if (below || lost(x)) broken.add(x);
    return broken.has(x);
  };
  search(e);
  const write = (x: XmlElement): string => {
    const name = local(x);
    if (name === "sectPrChange" || (HOLDER.test(name) && broken.has(x))) return "";
    if (keep.settings && (name === "endnotePr" || (name === "footnote" && !/^(-1|0)$/.test(attr(x, "id") ?? "")))) return "";
    const inner = (): string => x.children.map((c) => (c.type === "text" ? xmlText(c.value) : write(c))).join("");
    if (lost(x)) return name === "hyperlink" ? inner() : "";
    const attrs = [...x.attrs].map(([k, v]) => ` ${k}="${xmlAttr(v)}"`).join("");
    const content = inner();
    return content ? `<${x.name}${attrs}>${content}</${x.name}>` : `<${x.name}${attrs}/>`;
  };
  return write(e);
}

const encode = (s: string): Uint8Array => new TextEncoder().encode(s);

/** sx: "Strict" files name their namespaces differently. The writer writes the usual ones, and a file has to use one set. */
const usualText = (s: string): string => s.replace(/http:\/\/purl\.oclc\.org\/ooxml\/(\w+)\/(\w+)/g, "http://schemas.openxmlformats.org/$1/2006/$2");

function usual(bytes: Uint8Array): Uint8Array {
  if (Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).indexOf("purl.oclc.org/ooxml/") < 0) return bytes;
  return encode(usualText(new TextDecoder().decode(bytes)));
}
