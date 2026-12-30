/**
 * Reads an Office file as what it is: parts, and the relationships between them.
 *
 * One reader for Word and PowerPoint, used by template import (src/ooxml/template.ts) and the
 * Word reader (src/parse/docx). Element names come without their prefix, since files differ in the
 * prefixes they choose and one local name is enough to tell the elements apart where this looks.
 * Relationships that point outside the package are reported as such and never followed.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import { type XmlElement, parseXml } from "../svg/xml.js";
import { type ZipLimits, ZipReader } from "./unzip.js";
import { ZipError } from "./ziperror.js";

export interface Relationship {
  id: string;
  /** The last part of the type's address: "image", "slideMaster", "hyperlink". */
  type: string;
  /** A part name in the package, or the outside address when `external`. */
  target: string;
  external: boolean;
}

/** The element's name without its prefix. */
export const local = (e: XmlElement): string => e.name.slice(e.name.indexOf(":") + 1);

/** Child elements, all or those of one name. */
export function kids(e: XmlElement | undefined, name?: string): XmlElement[] {
  if (!e) return [];
  return e.children.filter((c): c is XmlElement => c.type === "element" && (name === undefined || local(c) === name));
}

/** The first child element of a name, going down one name at a time. */
export function kid(e: XmlElement | undefined, ...names: string[]): XmlElement | undefined {
  let at = e;
  for (const n of names) at = at && kids(at, n)[0];
  return at;
}

/** Every element of a name below `e`, in document order. */
export function deep(e: XmlElement | undefined, name: string): XmlElement[] {
  const out: XmlElement[] = [];
  const stack = kids(e).reverse();
  for (let at = stack.pop(); at; at = stack.pop()) {
    if (local(at) === name) out.push(at);
    stack.push(...kids(at).reverse());
  }
  return out;
}

/** An attribute by its name without a prefix. */
export function attr(e: XmlElement | undefined, name: string): string | undefined {
  if (!e) return undefined;
  const plain = e.attrs.get(name);
  if (plain !== undefined) return plain;
  for (const [k, v] of e.attrs) if (k.endsWith(`:${name}`) && !k.startsWith("xmlns:")) return v;
  return undefined;
}

export class OfficePackage {
  readonly zip: ZipReader;
  private readonly parts = new Map<string, XmlElement | undefined>();
  private readonly relations = new Map<string, Relationship[]>();

  /** Throws a ZipError when the bytes are not a package this reads. */
  constructor(bytes: Uint8Array, limits?: Partial<ZipLimits>) {
    this.zip = new ZipReader(bytes, limits);
  }

  /** A part's root element; undefined when it is missing. */
  xml(part: string): XmlElement | undefined {
    const key = part.toLowerCase();
    if (this.parts.has(key)) return this.parts.get(key);
    const text = this.zip.text(part);
    let root: XmlElement | undefined;
    if (text !== undefined) {
      const r = parseXml(text, { maxLength: 64 * 2 ** 20, maxElements: 3_000_000 });
      if (!r.root) throw new ZipError(`${part} is not readable XML${r.error ? `: ${r.error.message}` : ""}`);
      root = r.root;
    }
    this.parts.set(key, root);
    return root;
  }

  /** What a part refers to; "" for the package itself. */
  rels(part: string): Relationship[] {
    const key = part.toLowerCase();
    let list = this.relations.get(key);
    if (!list) {
      const slash = part.lastIndexOf("/") + 1;
      list = kids(this.xml(`${part.slice(0, slash)}_rels/${part.slice(slash)}.rels`), "Relationship").map((r) => {
        const external = attr(r, "TargetMode") === "External";
        const target = attr(r, "Target") ?? "";
        return { id: attr(r, "Id") ?? "", type: (attr(r, "Type") ?? "").replace(/^.*\//, ""), target: external ? target : resolvePart(part, target), external };
      });
      this.relations.set(key, list);
    }
    return list;
  }

  /** The part a relationship id names, or the first one of a type. */
  target(part: string, by: { id?: string; type?: string }): string | undefined {
    return this.rels(part).find((r) => !r.external && (by.id !== undefined ? r.id === by.id : r.type === by.type))?.target;
  }
}

/** A relationship's target as a part name: relative to the part's folder, or from the package's root. */
export function resolvePart(from: string, target: string): string {
  const out = target.startsWith("/") ? [] : from.split("/").slice(0, -1);
  for (const piece of target.split("/")) {
    if (piece === "..") out.pop();
    else if (piece && piece !== ".") out.push(piece);
  }
  return out.join("/");
}
