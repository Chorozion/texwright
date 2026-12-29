/**
 * What a Word file keeps around its text: styles, theme, numbering, headers
 * and footers, page setup, settings, custom XML. A writer that takes this as
 * its base writes a file that still looks like the original.
 *
 *   const shell = readShell(bytes);
 *   shell.parts       copy each into the new package, byte for byte
 *   shell.rels        the relationships the new document.xml has to have, ids included
 *   shell.section     the last <w:sectPr>, which refers to the headers and footers by those ids
 *   shell.styleId     the style of the original that means what a style of the writer means
 *
 * It takes the text of the document nowhere and leaves out what could act: macros, embedded
 * objects, relationships to outside addresses (an attached template is one).
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import { OfficePackage, type Relationship, attr, deep, kid, kids, local } from "../../ooxml/package.js";
import { ZipError } from "../../ooxml/unzip.js";
import { xmlAttr, xmlText } from "../../ooxml/xml.js";
import type { XmlElement } from "../../svg/xml.js";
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
  /** The body size in points. */
  fontSize: number;
  /** Every paragraph, character, table and numbering style the file defines, by id. */
  styleIds: ReadonlySet<string>;
  /** Id of the paragraph style for a role ("heading" with its level); undefined when the file has none. */
  styleId(role: Role, level?: number): string | undefined;
  /** The first numbers free in numbering.xml, for lists the writer adds. */
  nextNumId: number;
  nextAbstractNumId: number;
}

/** What comes along: the last part of the relationship's type. */
const KEPT = /^(styles|stylesWithEffects|theme|fontTable|numbering|settings|webSettings|header|footer|customXml|glossaryDocument)$/;
const KEPT_BELOW = /^(image|font|customXmlProps|theme|styles|settings|fontTable|webSettings|numbering|hdphoto)$/;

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
    const data = pkg.zip.read(name);
    if (!data) return false;
    parts.set(key, { name, contentType: overrides.get(key) ?? defaults[key.replace(/^.*\./, "")] ?? "application/xml", bytes: data });
    if (depth > 2) return true;
    const slash = name.lastIndexOf("/") + 1;
    const own = pkg.rels(name);
    const kept = own.filter((r) => !r.external && KEPT_BELOW.test(r.type) && take(r.target, depth + 1));
    if (kept.length) {
      // sx! Written anew, not copied: the original may point outside.
      const relName = `${name.slice(0, slash)}_rels/${name.slice(slash)}.rels`;
      parts.set(relName.toLowerCase(), {
        name: relName,
        contentType: "application/vnd.openxmlformats-package.relationships+xml",
        bytes: new TextEncoder().encode(
          `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${kept.map((r) => `<Relationship Id="${xmlAttr(r.id)}" Type="${xmlAttr(typeOf(pkg, name, r))}" Target="/${xmlAttr(r.target)}"/>`).join("")}</Relationships>`,
        ),
      });
    }
    return true;
  };
  const rels: DocxShell["rels"] = [];
  for (const r of pkg.rels(main)) if (!r.external && KEPT.test(r.type) && r.type !== "glossaryDocument" && take(r.target, 0)) rels.push({ id: r.id, type: typeOf(pkg, main, r), target: r.target });

  const sheetPart = pkg.target(main, { type: "styles" });
  const sheetRoot = sheetPart === undefined ? undefined : pkg.xml(sheetPart);
  const sheet = new StyleSheet(sheetRoot);
  const byRole = new Map<string, string>();
  const styleIds = new Set<string>();
  for (const s of kids(sheetRoot, "style")) {
    const id = attr(s, "styleId");
    if (id === undefined) continue;
    styleIds.add(id);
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
  const namespaces: Record<string, string> = {};
  for (const e of [root, body, section]) for (const [k, v] of e?.attrs ?? []) if (k.startsWith("xmlns")) namespaces[k] = v;
  const size = kid(section, "pgSz");
  const margin = kid(section, "pgMar");
  const width = (twips(attr(size, "w")) ?? 12240) - Math.abs(twips(attr(margin, "left")) ?? 1440) - Math.abs(twips(attr(margin, "right")) ?? 1440);
  const known = new Set(rels.map((r) => r.id));
  return {
    parts: [...parts.values()],
    defaults,
    rels,
    ...(section ? { section: xmlOf(section, (e) => !(/^(header|footer)Reference$/.test(local(e)) && !known.has(attr(e, "id") ?? "")) && local(e) !== "sectPrChange") } : {}),
    namespaces,
    textWidth: Math.max(72, width / 20),
    fontSize: sheet.size,
    styleIds,
    styleId: (role, level = 1) => byRole.get(role === "heading" ? `heading${level}` : role),
    nextNumId: free("num", "numId"),
    nextAbstractNumId: free("abstractNum", "abstractNumId"),
  };
}

/** The whole address of a relationship's type; strict files have another one than usual. */
function typeOf(pkg: OfficePackage, part: string, r: Relationship): string {
  const slash = part.lastIndexOf("/") + 1;
  const e = kids(pkg.xml(`${part.slice(0, slash)}_rels/${part.slice(slash)}.rels`), "Relationship").find((x) => attr(x, "Id") === r.id);
  return attr(e, "Type") ?? "";
}

/** An element as XML again, without what `keep` turns down. */
function xmlOf(e: XmlElement, keep: (e: XmlElement) => boolean): string {
  const attrs = [...e.attrs].map(([k, v]) => ` ${k}="${xmlAttr(v)}"`).join("");
  const inner = e.children.map((c) => (c.type === "text" ? xmlText(c.value) : keep(c) ? xmlOf(c, keep) : "")).join("");
  return inner ? `<${e.name}${attrs}>${inner}</${e.name}>` : `<${e.name}${attrs}/>`;
}
