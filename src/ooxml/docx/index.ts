/**
 * Word output: the document tree as a .docx (WordprocessingML, ECMA-376 transitional) with native,
 * editable content. This file chooses fonts, page and parts; writer.ts writes the blocks,
 * inline.ts what is inside them, and styles.ts says how each node maps to the file.
 *
 * The same document gives the same bytes: dates come from the document or SOURCE_DATE_EPOCH, never
 * from the clock. Nothing in the file asks Word to update fields when it opens.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import { documentTitle, plainText } from "../../ast.js";
import { type Brand, brandRgb } from "../../brand.js";
import type { LayoutOptions } from "../../layoutopts.js";
import { contrast } from "../../lint.js";
import { geometry } from "../../typeset/style.js";
import type { ImagePolicy } from "../../write/assets.js";
import type { WriteContext } from "../../write/html.js";
import { XML_HEAD, el } from "../xml.js";
import { logoPicture } from "./images.js";
import { langTag } from "./inline.js";
import { ListNumbering } from "./numbering.js";
import { NAMESPACES, type Part, type Properties, packageDocx, settingsXml } from "./parts.js";
import { hex6, tw } from "./props.js";
import { type Fonts, Styles, look } from "./styles.js";
import { DocxWriter, planHeadings } from "./writer.js";

export interface DocxOptions {
  images: ImagePolicy;
  brand: Brand;
  /** Paper, margins, header, footer, page numbers, body size, as resolved for the document. */
  layout: LayoutOptions;
}

/** The families to name: the brand's, unless the document asks for others by name. */
function families(ctx: WriteContext, brand: Brand): Fonts {
  const x = ctx.doc.meta.extra ?? {};
  const name = (key: string): string | undefined => {
    const v = x[key];
    if (v === undefined || v === null) return undefined;
    if (typeof v === "string" && v.trim() && !/[\\/]|\.(ttf|otf|ttc|woff2?)$/i.test(v) && v.length < 32) return v.trim();
    ctx.diagnostics.add("OFF002", `Word files name typefaces by family; "${key}" as a font file is not used`, undefined, { hint: `Give the family name, e.g. ${key}: Georgia` });
    return undefined;
  };
  const own = brand.fonts.names;
  const main = name("mainfont");
  return { body: main ?? own.body, heading: name("sansfont") ?? (main && own.heading === own.body ? main : own.heading), mono: name("monofont") ?? own.mono };
}

/** The document's date for its properties: SOURCE_DATE_EPOCH, or a date written year first. */
function date(ctx: WriteContext): string | undefined {
  const epoch = process.env.SOURCE_DATE_EPOCH;
  if (epoch && /^\d{1,11}$/.test(epoch)) return new Date(Number(epoch) * 1000).toISOString().replace(/\.\d+Z$/, "Z");
  const m = /^\s*(\d{4})-(\d{2})-(\d{2})\s*$/.exec(plainText(ctx.doc.meta.date));
  const t = m ? Date.parse(`${m[1]}-${m[2]}-${m[3]}T00:00:00Z`) : NaN;
  return Number.isNaN(t) ? undefined : new Date(t).toISOString().replace(/\.\d+Z$/, "Z");
}

export function writeDocx(ctx: WriteContext, o: DocxOptions): Uint8Array {
  const { meta } = ctx.doc;
  const { brand, layout } = o;
  const k = look(layout.theme ?? brand.document.theme ?? "article", layout.fontSize ?? brand.document.fontSize);
  const g = geometry(layout.paper ?? brand.document.paper ?? "letter", layout.landscape ?? false, layout.margin ?? brand.document.margin ?? "1in");
  // Margins that leave no room for text would make every width negative.
  const textWidth = Math.max(72, g.textWidth);
  const textHeight = Math.max(72, g.textHeight);
  const lang = langTag(meta.lang ?? "en") ?? "en-US";

  const lists = new ListNumbering(tw(k.size * 1.9));
  const { plan, appendix } = planHeadings(ctx, k.headings.map((h) => h * k.size));
  if (plan) lists.headings(plan, appendix);
  const styles = new Styles(brand, k, families(ctx, brand), {
    lang,
    rtl: /^(ar|he|fa|ur)\b/.test(lang),
    textWidth: tw(textWidth),
    headingNum: lists.heading,
    headingIndent: plan?.indent ?? [0, 0, 0, 0, 0, 0],
    bullets: lists.bullets(),
    numbers: lists.plain(),
  });
  const writer = new DocxWriter(ctx, o.images, styles, lists, !!plan, { width: tw(textWidth), height: tw(textHeight) });
  const { body, notes } = writer.body();
  const onDark = contrast(brandRgb(brand.colors.background), [1, 1, 1]) > 4.5;
  const mark = (onDark && brand.logoOnDark) || brand.logo;
  const logo = mark && logoPicture(mark, Math.max(10, Math.min(40, g.top - 39)));
  const frame = writer.furniture({
    logo,
    header: layout.header ?? brand.document.header,
    footer: layout.footer ?? brand.document.footer,
    pageNumbers: layout.pageNumbers ?? brand.document.pageNumbers ?? (k.theme === "article" ? "center" : "right"),
  });

  const rels = writer.documentRels;
  const parts: Part[] = [];
  const part = (name: string, type: string, kind: Parameters<typeof rels.add>[0], xml: string, own?: Part["rels"]): string => {
    parts.push({ name, type, xml, rels: own });
    return rels.add(kind, name);
  };
  const root = (name: string, content: string) => `${XML_HEAD}<w:${name} ${NAMESPACES}>${content}</w:${name}>`;
  part("styles.xml", "styles", "styles", styles.stylesXml());
  part("settings.xml", "settings", "settings", settingsXml({ lang, background: hex6(brand.colors.background) !== "FFFFFF" }));
  part("theme/theme1.xml", "application/vnd.openxmlformats-officedocument.theme+xml", "theme", styles.themeXml());
  part("fontTable.xml", "fontTable", "fontTable", styles.fontTableXml());
  part("numbering.xml", "numbering", "numbering", root("numbering", lists.xml()));
  const separator = (id: number, type: string, mark: string) => `<w:footnote w:type="${type}" w:id="${id}"><w:p><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:r><w:${mark}/></w:r></w:p></w:footnote>`;
  part("footnotes.xml", "footnotes", "footnotes", root("footnotes", separator(-1, "separator", "separator") + separator(0, "continuationSeparator", "continuationSeparator") + notes.join("")), writer.noteRels);
  const refs: string[] = [];
  if (frame.header) refs.push(el("w:headerReference", { "w:type": "default", "r:id": part("header1.xml", "header", "header", root("hdr", frame.header.xml), frame.header.rels) }));
  if (frame.footer) refs.push(el("w:footerReference", { "w:type": "default", "r:id": part("footer1.xml", "footer", "footer", root("ftr", frame.footer.xml), frame.footer.rels) }));

  const edge = (margin: number) => Math.round(Math.min(720, Math.max(0, tw(margin) * 0.5)));
  const section =
    `<w:sectPr>${refs.join("")}` +
    el("w:pgSz", { "w:w": tw(g.pageWidth), "w:h": tw(g.pageHeight), "w:orient": g.pageWidth > g.pageHeight ? "landscape" : undefined }) +
    el("w:pgMar", { "w:top": tw(g.top), "w:right": Math.max(0, tw(g.right)), "w:bottom": tw(g.bottom), "w:left": Math.max(0, tw(g.left)), "w:header": edge(g.top), "w:footer": edge(g.bottom), "w:gutter": 0 }) +
    '<w:cols w:space="720"/><w:docGrid w:linePitch="360"/></w:sectPr>';
  const background = hex6(brand.colors.background) === "FFFFFF" ? "" : el("w:background", { "w:color": hex6(brand.colors.background) });
  parts.unshift({ name: "document.xml", type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml", xml: root("document", `${background}<w:body>${body}${section}</w:body>`), rels });

  const props: Properties = {
    title: documentTitle(meta) || undefined,
    subject: plainText(meta.subtitle).trim() || undefined,
    creator: (meta.author ?? []).map((a) => plainText(a).trim()).filter(Boolean).join("; ") || undefined,
    keywords: meta.keywords?.join(", ") || undefined,
    language: lang,
    date: date(ctx),
  };
  return packageDocx(parts, writer.media, props);
}
