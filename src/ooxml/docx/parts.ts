/**
 * The package around a Word document: which parts it has, how they refer to each other, the
 * pictures in it, and the parts that are the same for every document but for a few values.
 * It writes no document content.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import { createHash } from "node:crypto";
import { type ChartParts, chartRels } from "../chart.js";
import { XML_HEAD, el, xmlText } from "../xml.js";
import { ZipWriter } from "../zip.js";

const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PKG = "http://schemas.openxmlformats.org/package/2006";
const WML = "application/vnd.openxmlformats-officedocument.wordprocessingml";

/** Namespaces the document, header, footer and footnote parts declare. */
export const NAMESPACES =
  'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" ' +
  `xmlns:r="${REL}" ` +
  'xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math" ' +
  'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" ' +
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
  'xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" ' +
  'xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" ' +
  'xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml" ' +
  'xmlns:w15="http://schemas.microsoft.com/office/word/2012/wordml" ' +
  'mc:Ignorable="w14 w15"';

export type RelKind = "hyperlink" | "image" | "chart" | "header" | "footer" | "styles" | "settings" | "numbering" | "footnotes" | "theme" | "fontTable";

/** The relationships of one part: the same target asked for twice gets one id. */
export class Rels {
  private readonly ids = new Map<string, string>();
  private readonly xml: string[] = [];

  add(kind: RelKind, target: string, external = false): string {
    const key = `${kind}|${target}`;
    let id = this.ids.get(key);
    if (!id) {
      id = `rId${this.ids.size + 1}`;
      this.ids.set(key, id);
      this.xml.push(el("Relationship", { Id: id, Type: `${REL}/${kind}`, Target: target, TargetMode: external ? "External" : undefined }));
    }
    return id;
  }

  /** A relationship to a part of another file that comes along: its whole type, and the part's name from the package's root. */
  addPart(type: string, part: string): string {
    const id = `rId${this.ids.size + 1}`;
    this.ids.set(`part|${id}`, id);
    this.xml.push(el("Relationship", { Id: id, Type: type, Target: `/${part}` }));
    return id;
  }

  toXml(): string | undefined {
    return this.xml.length ? `${XML_HEAD}<Relationships xmlns="${PKG}/relationships">${this.xml.join("")}</Relationships>` : undefined;
  }
}

/** Pictures by content: the same bytes used twice are stored once. And the charts, in order. */
export class Media {
  readonly charts: ChartParts[] = [];
  readonly files: { name: string; bytes: Uint8Array; ext: string }[] = [];
  private readonly byHash = new Map<string, string>();
  /** What picture names begin with; another word when a template's pictures have this one. */
  prefix = "image";

  /** The target of the relationship, relative to the word folder. */
  add(bytes: Uint8Array, ext: string): string {
    const key = `${ext}:${createHash("sha256").update(bytes).digest("hex")}`;
    let name = this.byHash.get(key);
    if (!name) {
      name = `media/${this.prefix}${this.files.length + 1}.${ext}`;
      this.byHash.set(key, name);
      this.files.push({ name, bytes, ext });
    }
    return name;
  }
}

const IMAGE_MIME: Record<string, string> = { png: "image/png", jpeg: "image/jpeg", gif: "image/gif", bmp: "image/bmp", svg: "image/svg+xml" };

export interface Properties {
  title?: string;
  subject?: string;
  creator?: string;
  keywords?: string;
  language: string;
  /** ISO 8601 with seconds, UTC. */
  date?: string;
}

function core(p: Properties): string {
  const text = (name: string, v: string | undefined) => (v ? `<${name}>${xmlText(v)}</${name}>` : "");
  const time = (name: string) => (p.date ? `<dcterms:${name} xsi:type="dcterms:W3CDTF">${p.date}</dcterms:${name}>` : "");
  return (
    `${XML_HEAD}<cp:coreProperties xmlns:cp="${PKG}/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">` +
    text("dc:title", p.title) +
    text("dc:subject", p.subject) +
    text("dc:creator", p.creator) +
    text("cp:keywords", p.keywords) +
    time("created") +
    time("modified") +
    text("dc:language", p.language) +
    "</cp:coreProperties>"
  );
}

const APP = `${XML_HEAD}<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>Texwright</Application></Properties>`;

export function settingsXml(o: { lang: string; background: boolean }): string {
  const compat = (name: string, v: string) => `<w:compatSetting w:name="${name}" w:uri="http://schemas.microsoft.com/office/word" w:val="${v}"/>`;
  return (
    `${XML_HEAD}<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math">` +
    `<w:zoom w:percent="100"/>${o.background ? "<w:displayBackgroundShape/>" : ""}<w:defaultTabStop w:val="720"/><w:characterSpacingControl w:val="doNotCompress"/>` +
    '<w:footnotePr><w:footnote w:id="-1"/><w:footnote w:id="0"/></w:footnotePr>' +
    // sx: mode 15 is Word 2013 and later; without it Word opens the file in compatibility mode.
    `<w:compat>${compat("compatibilityMode", "15")}${compat("overrideTableStyleFontSizeAndJustification", "1")}${compat("enableOpenTypeFeatures", "1")}${compat("doNotFlipMirrorIndents", "1")}${compat("differentiateMultirowTableHeaders", "1")}</w:compat>` +
    '<m:mathPr><m:mathFont m:val="Cambria Math"/><m:brkBin m:val="before"/><m:brkBinSub m:val="--"/><m:smallFrac m:val="0"/><m:dispDef/><m:lMargin m:val="0"/><m:rMargin m:val="0"/><m:defJc m:val="centerGroup"/><m:wrapIndent m:val="1440"/><m:intLim m:val="subSup"/><m:naryLim m:val="undOvr"/></m:mathPr>' +
    `<w:themeFontLang w:val="${o.lang}"/>` +
    '<w:clrSchemeMapping w:bg1="light1" w:t1="dark1" w:bg2="light2" w:t2="dark2" w:accent1="accent1" w:accent2="accent2" w:accent3="accent3" w:accent4="accent4" w:accent5="accent5" w:accent6="accent6" w:hyperlink="hyperlink" w:followedHyperlink="followedHyperlink"/>' +
    '<w:decimalSymbol w:val="."/><w:listSeparator w:val=","/></w:settings>'
  );
}

/** A part under word/, with its content type and its own relationships. */
export interface Part {
  /** "document.xml". */
  name: string;
  /** The last piece of the WordprocessingML content type ("document.main", "styles"), or a whole type. */
  type: string;
  xml: string;
  rels?: Rels;
}

/** Parts of a template, by their names from the package's root, with the types of extensions they need. */
export interface OtherParts {
  parts: { name: string; contentType: string; bytes: Uint8Array }[];
  defaults: Record<string, string>;
}

export function packageDocx(parts: Part[], media: Media, props: Properties, others: OtherParts = { parts: [], defaults: {} }): Uint8Array {
  const zip = new ZipWriter();
  const mime = (t: string) => (t.includes("/") ? t : `${WML}.${t}+xml`);
  const chart = (k: number) => `charts/chart${k + 1}.xml`;
  const workbook = (k: number) => `embeddings/Microsoft_Excel_Worksheet${k + 1}.xlsx`;
  const exts = [...new Set(media.files.map((f) => f.ext))].sort();
  const types =
    `${XML_HEAD}<Types xmlns="${PKG}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>` +
    exts.map((e) => el("Default", { Extension: e, ContentType: IMAGE_MIME[e]! })).join("") +
    Object.entries(others.defaults).filter(([e]) => !/^(rels|xml)$/.test(e) && !exts.includes(e) && others.parts.some((p) => p.name.toLowerCase().endsWith(`.${e}`))).map(([e, t]) => el("Default", { Extension: e, ContentType: t })).join("") +
    parts.map((p) => el("Override", { PartName: `/word/${p.name}`, ContentType: mime(p.type) })).join("") +
    others.parts.filter((p) => /\.xml$/i.test(p.name)).map((p) => el("Override", { PartName: `/${p.name}`, ContentType: p.contentType })).join("") +
    media.charts.map((c, k) => el("Override", { PartName: `/word/${chart(k)}`, ContentType: c.chartType }) + el("Override", { PartName: `/word/${workbook(k)}`, ContentType: c.workbookType })).join("") +
    '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/><Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/></Types>';
  zip.add("[Content_Types].xml", types);
  zip.add(
    "_rels/.rels",
    `${XML_HEAD}<Relationships xmlns="${PKG}/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="${PKG}/relationships/metadata/core-properties" Target="docProps/core.xml"/><Relationship Id="rId3" Type="${REL}/extended-properties" Target="docProps/app.xml"/></Relationships>`,
  );
  for (const p of parts) {
    zip.add(`word/${p.name}`, p.xml);
    const rels = p.rels?.toXml();
    if (rels) zip.add(`word/_rels/${p.name}.rels`, rels);
  }
  for (const f of media.files) zip.add(`word/${f.name}`, f.bytes);
  media.charts.forEach((c, k) => {
    zip.add(`word/${chart(k)}`, c.chart);
    zip.add(`word/charts/_rels/chart${k + 1}.xml.rels`, chartRels(`../${workbook(k)}`));
    zip.add(`word/${workbook(k)}`, c.workbook);
  });
  for (const p of others.parts) zip.add(p.name, p.bytes);
  zip.add("docProps/core.xml", core(props));
  zip.add("docProps/app.xml", APP);
  return zip.finish();
}
