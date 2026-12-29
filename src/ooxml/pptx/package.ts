/**
 * The package around the slides: which parts there are, their content types and the
 * relationships between them (Open Packaging Conventions, ECMA-376 part 2).
 *
 * It knows nothing about PowerPoint; the other files here say what each part holds.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import { XML_HEAD, el } from "../xml.js";
import { ZipWriter } from "../zip.js";

const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

/** Relationship types, by the last part of their name; the package's own core properties are the odd one out. */
function relType(name: string): string {
  if (name === "core-properties") return "http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties";
  return `${REL}/${name}`;
}

/** The relationships of one part, numbered in the order they are asked for. */
export class Rels {
  private readonly list: { type: string; target: string; external: boolean }[] = [];
  private readonly ids = new Map<string, string>();

  /** `source` is the part's name in the package, "" for the package itself. */
  constructor(readonly source: string) {}

  /** The id ("rId3") of the relationship to a part; the same target asked for twice has one. */
  id(type: string, target: string): string {
    return this.add(type, this.relative(target), false);
  }

  external(type: string, url: string): string {
    return this.add(type, url, true);
  }

  get size(): number {
    return this.list.length;
  }

  xml(): string {
    return (
      XML_HEAD +
      el(
        "Relationships",
        { xmlns: "http://schemas.openxmlformats.org/package/2006/relationships" },
        ...this.list.map((r, i) => el("Relationship", { Id: `rId${i + 1}`, Type: relType(r.type), Target: r.target, TargetMode: r.external ? "External" : undefined })),
      )
    );
  }

  private add(type: string, target: string, external: boolean): string {
    const key = `${type}\u0000${external ? "x" : "i"}\u0000${target}`;
    let id = this.ids.get(key);
    if (!id) {
      this.list.push({ type, target, external });
      id = `rId${this.list.length}`;
      this.ids.set(key, id);
    }
    return id;
  }

  /** Targets are written relative to the folder of the part they start from, as PowerPoint writes them. */
  private relative(target: string): string {
    const from = this.source.split("/").slice(0, -1);
    const to = target.split("/");
    while (from.length && to.length > 1 && from[0] === to[0]) {
      from.shift();
      to.shift();
    }
    return "../".repeat(from.length) + to.join("/");
  }
}

/** The name of the file that holds a part's relationships. */
export function relsName(part: string): string {
  const at = part.lastIndexOf("/") + 1;
  return `${part.slice(0, at)}_rels/${part.slice(at)}.rels`;
}

const EXTENSION_TYPES: Record<string, string> = {
  rels: "application/vnd.openxmlformats-package.relationships+xml",
  xml: "application/xml",
  png: "image/png",
  jpeg: "image/jpeg",
  gif: "image/gif",
  svg: "image/svg+xml",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
};

export class Package {
  private readonly parts: { name: string; data: string | Uint8Array; type?: string }[] = [];

  /** A part with a content type of its own; without one its extension says what it is (pictures). */
  add(name: string, data: string | Uint8Array, type?: string, rels?: Rels): void {
    this.parts.push({ name, data: typeof data === "string" ? XML_HEAD + data : data, ...(type ? { type } : {}) });
    if (rels?.size) this.parts.push({ name: relsName(name), data: rels.xml() });
  }

  /** A part that is a whole file already, with its relationships written out by its maker. */
  addRaw(name: string, xml: string, type: string, rels: string): void {
    this.parts.push({ name, data: xml, type }, { name: relsName(name), data: rels });
  }

  finish(root: Rels): Uint8Array {
    const extensions = new Set(["rels", "xml"]);
    for (const p of this.parts) if (!p.type) extensions.add(p.name.slice(p.name.lastIndexOf(".") + 1));
    const types = el(
      "Types",
      { xmlns: "http://schemas.openxmlformats.org/package/2006/content-types" },
      ...[...extensions].map((e) => el("Default", { Extension: e, ContentType: EXTENSION_TYPES[e] })),
      ...this.parts.filter((p) => p.type).map((p) => el("Override", { PartName: `/${p.name}`, ContentType: p.type })),
    );
    const zip = new ZipWriter();
    zip.add("[Content_Types].xml", XML_HEAD + types);
    zip.add("_rels/.rels", root.xml());
    for (const p of this.parts) zip.add(p.name, p.data);
    return zip.finish();
  }
}
