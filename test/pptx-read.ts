/**
 * Reads an Office package back for the tests: a ZIP reader and a strict XML reader of their own, so
 * that nothing here shares a mistake with the writer. They read what the writer makes, not every file.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import { inflateRawSync } from "node:zlib";

function crc(data: Uint8Array): number {
  let c = ~0;
  for (const b of data) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
  }
  return ~c >>> 0;
}

/** The files of a ZIP in the order of its directory. Throws on anything out of place. */
export function unzip(bytes: Uint8Array): Map<string, Uint8Array> {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const end = b.length - 22;
  if (b.readUInt32LE(end) !== 0x06054b50) throw new Error("zip: no end record");
  const count = b.readUInt16LE(end + 10);
  let at = b.readUInt32LE(end + 16);
  if (at + b.readUInt32LE(end + 12) !== end) throw new Error("zip: the directory does not end at the end record");
  const out = new Map<string, Uint8Array>();
  for (let i = 0; i < count; i++) {
    if (b.readUInt32LE(at) !== 0x02014b50) throw new Error("zip: bad directory entry");
    const [method, sum, packed, size] = [b.readUInt16LE(at + 10), b.readUInt32LE(at + 16), b.readUInt32LE(at + 20), b.readUInt32LE(at + 24)];
    const [n, extra, comment, local] = [b.readUInt16LE(at + 28), b.readUInt16LE(at + 30), b.readUInt16LE(at + 32), b.readUInt32LE(at + 42)];
    const name = b.toString("utf8", at + 46, at + 46 + n);
    if (b.readUInt32LE(local) !== 0x04034b50 || b.toString("utf8", local + 30, local + 30 + b.readUInt16LE(local + 26)) !== name) throw new Error(`zip: ${name}: the two headers disagree`);
    const start = local + 30 + b.readUInt16LE(local + 26) + b.readUInt16LE(local + 28);
    const raw = b.subarray(start, start + packed);
    const data = method === 8 ? inflateRawSync(raw) : raw;
    if (data.length !== size || crc(data) !== sum) throw new Error(`zip: ${name}: damaged`);
    if (out.has(name)) throw new Error(`zip: ${name} is there twice`);
    out.set(name, data);
    at += 46 + n + extra + comment;
  }
  return out;
}

const PREFIX: Record<string, string> = {
  "http://schemas.openxmlformats.org/drawingml/2006/main": "a",
  "http://schemas.openxmlformats.org/presentationml/2006/main": "p",
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships": "r",
  "http://schemas.openxmlformats.org/drawingml/2006/chart": "c",
  "http://schemas.openxmlformats.org/officeDocument/2006/math": "m",
  "http://schemas.openxmlformats.org/markup-compatibility/2006": "mc",
  "http://schemas.microsoft.com/office/drawing/2010/main": "a14",
  "http://schemas.microsoft.com/office/powerpoint/2010/main": "p14",
  "http://schemas.microsoft.com/office/drawing/2016/SVG/main": "asvg",
  "http://schemas.microsoft.com/office/drawing/2017/decorative": "adec",
  "http://schemas.microsoft.com/office/drawing/2018/hyperlinkcolor": "ahyp",
  "http://schemas.openxmlformats.org/package/2006/relationships": "rel",
  "http://schemas.openxmlformats.org/package/2006/content-types": "ct",
  "http://schemas.openxmlformats.org/spreadsheetml/2006/main": "s",
  "http://schemas.openxmlformats.org/package/2006/metadata/core-properties": "cp",
  "http://purl.org/dc/elements/1.1/": "dc",
  "http://purl.org/dc/terms/": "dcterms",
  "http://www.w3.org/2001/XMLSchema-instance": "xsi",
  "http://schemas.openxmlformats.org/officeDocument/2006/extended-properties": "app",
  "http://www.w3.org/XML/1998/namespace": "xml",
};

export class El {
  attrs: Record<string, string> = {};
  kids: El[] = [];
  text = "";
  parent: El | undefined;
  constructor(readonly name: string) {}

  /** The first element at a path of child names: "p:cSld/p:spTree". */
  at(path: string): El | undefined {
    return path.split("/").reduce<El | undefined>((e, n) => e?.kids.find((k) => k.name === n), this);
  }

  all(name: string): El[] {
    const out: El[] = [];
    const walk = (e: El): void => {
      for (const k of e.kids) {
        if (k.name === name) out.push(k);
        walk(k);
      }
    };
    walk(this);
    return out;
  }

  get inner(): string {
    return this.kids.length ? this.kids.map((k) => k.inner).join("") : this.text;
  }
}

const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

function decode(s: string): string {
  const out = s.replace(/&(#x[0-9A-Fa-f]+|#\d+|\w+);|&/g, (all, n: string | undefined) => {
    if (n === undefined) throw new Error("xml: a bare &");
    const c = n[0] === "#" ? String.fromCodePoint(n[1] === "x" ? parseInt(n.slice(2), 16) : Number(n.slice(1))) : NAMED[n];
    if (c === undefined) throw new Error(`xml: unknown entity ${all}`);
    return c;
  });
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/.test(out) || /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(out)) throw new Error("xml: a character XML does not allow");
  return out;
}

/** A document as elements whose names carry fixed prefixes, whatever prefixes the file uses. */
export function parse(xml: string): El {
  let i = 0;
  const head = /^<\?xml version="1\.0" encoding="UTF-8" standalone="yes"\?>\s*/.exec(xml);
  if (!head) throw new Error("xml: no declaration");
  i = head[0].length;
  const tag = /<(\/?)([A-Za-z_][\w.-]*(?::[A-Za-z_][\w.-]*)?)((?:\s+[A-Za-z_][\w.:-]*="[^"<]*")*)\s*(\/?)>/y;
  const stack: { el: El; raw: string; ns: Record<string, string> }[] = [];
  let root: El | undefined;
  const full = (raw: string, ns: Record<string, string>, attr: boolean): string => {
    const at = raw.indexOf(":");
    const prefix = at < 0 ? "" : raw.slice(0, at);
    if (attr && !prefix) return raw;
    const uri = prefix === "xml" ? "http://www.w3.org/XML/1998/namespace" : ns[prefix];
    if (!uri) throw new Error(`xml: ${raw}: its prefix is not declared`);
    const known = PREFIX[uri];
    if (!known) throw new Error(`xml: unknown namespace ${uri}`);
    return `${known}:${raw.slice(at + 1)}`;
  };
  while (i < xml.length) {
    const lt = xml.indexOf("<", i);
    const text = xml.slice(i, lt < 0 ? xml.length : lt);
    const top = stack[stack.length - 1];
    if (top) top.el.text += decode(text);
    else if (text.trim()) throw new Error("xml: text outside the root");
    if (lt < 0) break;
    tag.lastIndex = lt;
    const m = tag.exec(xml);
    if (!m) throw new Error(`xml: malformed near ${xml.slice(lt, lt + 60)}`);
    i = tag.lastIndex;
    if (m[1]) {
      if (!top || top.raw !== m[2]) throw new Error(`xml: </${m[2]}> closes <${top?.raw}>`);
      stack.pop();
      continue;
    }
    if (!top && root) throw new Error("xml: two roots");
    const ns = { ...top?.ns };
    const attrs: [string, string][] = [];
    for (const a of m[3]!.matchAll(/([\w.:-]+)="([^"]*)"/g)) {
      if (a[1] === "xmlns") ns[""] = a[2]!;
      else if (a[1]!.startsWith("xmlns:")) ns[a[1]!.slice(6)] = a[2]!;
      else attrs.push([a[1]!, decode(a[2]!)]);
    }
    const e = new El(full(m[2]!, ns, false));
    for (const [k, v] of attrs) {
      const name = full(k, ns, true);
      if (name in e.attrs) throw new Error(`xml: ${name} twice on ${e.name}`);
      e.attrs[name] = v;
    }
    // Requires="a14" names a prefix that must be declared where it stands.
    if (e.name === "mc:Choice" && !ns[e.attrs.Requires ?? ""]) throw new Error("xml: mc:Choice requires an undeclared prefix");
    if (top) {
      e.parent = top.el;
      top.el.kids.push(e);
    } else root = e;
    if (!m[4]) stack.push({ el: e, raw: m[2]!, ns });
  }
  if (stack.length || !root) throw new Error("xml: not closed");
  return root;
}

/** The part a relationship leads to. */
export function resolveTarget(source: string, target: string): string {
  const at = source.split("/").slice(0, -1);
  for (const s of target.split("/")) {
    if (s === "..") {
      if (!at.length) throw new Error(`relationship out of the package: ${target}`);
      at.pop();
    } else if (s !== ".") at.push(s);
  }
  return at.join("/");
}

export interface Relationship {
  id: string;
  /** The last part of the type's name. */
  type: string;
  target: string;
  external: boolean;
}

export class OfficePackage {
  readonly files: Map<string, Uint8Array>;
  private readonly docs = new Map<string, El>();

  constructor(bytes: Uint8Array) {
    this.files = unzip(bytes);
  }

  text(name: string): string {
    const f = this.files.get(name);
    if (!f) throw new Error(`${name} is not in the package`);
    return Buffer.from(f).toString("utf8");
  }

  xml(name: string): El {
    let d = this.docs.get(name);
    if (!d) this.docs.set(name, (d = parse(this.text(name))));
    return d;
  }

  rels(part: string): Relationship[] {
    const at = part.lastIndexOf("/") + 1;
    const name = `${part.slice(0, at)}_rels/${part.slice(at)}.rels`;
    if (!this.files.has(name)) return [];
    return this.xml(name).kids.map((k) => {
      const external = k.attrs.TargetMode === "External";
      return { id: k.attrs.Id!, type: k.attrs.Type!.slice(k.attrs.Type!.lastIndexOf("/") + 1), target: external ? k.attrs.Target! : resolveTarget(part, k.attrs.Target!), external };
    });
  }

  /** The slides in the order the presentation shows them. */
  slides(): string[] {
    const rels = this.rels("ppt/presentation.xml");
    return this.xml("ppt/presentation.xml").all("p:sldId").map((s) => rels.find((r) => r.id === s.attrs["r:id"])!.target);
  }
}
