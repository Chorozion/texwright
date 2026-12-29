/**
 * Word files for the tests, built part by part to look like what Word, LibreOffice and Google Docs
 * write: revision ids, words cut into several runs, styles with localized ids, compatibility blocks.
 * All of the text is made up. It holds no assertions and no document of anyone's.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import { deflateSync } from "node:zlib";
import { ZipWriter, crc32 } from "../src/ooxml/zip.js";

export const WML = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const OFFICE = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PKG = "http://schemas.openxmlformats.org/package/2006";
export const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
export const SPACES =
  `xmlns:w="${WML}" xmlns:r="${OFFICE}" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" ` +
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" ' +
  'xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml" xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office" mc:Ignorable="w14"';

const chunk = (type: string, data: Uint8Array): Buffer => {
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), body.length + 4);
  return out;
};
/** 2 by 1 pixels, red. */
export const PNG = Buffer.concat([
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
  chunk("IHDR", Buffer.from([0, 0, 0, 2, 0, 0, 0, 1, 8, 2, 0, 0, 0])),
  chunk("IDAT", deflateSync(Buffer.from([0, 255, 0, 0, 255, 0, 0]))),
  chunk("IEND", Buffer.alloc(0)),
]);

/** [type or whole address, target, outside the package]. Ids are rId1, rId2, ... in order. */
export type Rel = [string, string, boolean?];

export const relsXml = (rels: Rel[]): string =>
  `${HEAD}<Relationships xmlns="${PKG}/relationships">${rels.map(([t, target, out], k) => `<Relationship Id="rId${k + 1}" Type="${t.includes("/") ? t : `${OFFICE}/${t}`}" Target="${target}"${out ? ' TargetMode="External"' : ""}/>`).join("")}</Relationships>`;

export function zip(files: Record<string, string | Uint8Array>): Uint8Array {
  const z = new ZipWriter();
  for (const [name, data] of Object.entries(files)) z.add(name, data);
  return z.finish();
}

const TYPE: [RegExp, string][] = [
  [/^word\/document\.xml$/, "document.main"],
  [/^word\/styles\.xml$/, "styles"],
  [/^word\/numbering\.xml$/, "numbering"],
  [/^word\/settings\.xml$/, "settings"],
  [/^word\/fontTable\.xml$/, "fontTable"],
  [/^word\/header\d\.xml$/, "header"],
  [/^word\/footer\d\.xml$/, "footer"],
  [/^word\/footnotes\.xml$/, "footnotes"],
  [/^word\/endnotes\.xml$/, "endnotes"],
  [/^word\/comments\.xml$/, "comments"],
];

export interface Parts {
  /** Inside `<w:body>`, section properties included. */
  body: string;
  /** Inside `<w:styles>`. */
  styles?: string;
  numbering?: string;
  footnotes?: string;
  settings?: string;
  /** Relationships of the document besides those of the parts above; their ids start at rId1. */
  rels?: Rel[];
  files?: Record<string, string | Uint8Array>;
  core?: string;
  /** Attributes of the root elements, instead of Word's. */
  spaces?: string;
}

/** A package with the parts given. */
export function wordFile(p: Parts): Uint8Array {
  const spaces = p.spaces ?? SPACES;
  const files: Record<string, string | Uint8Array> = {};
  const rels: Rel[] = [...(p.rels ?? [])];
  const part = (name: string, inner: string | undefined) => {
    if (inner === undefined) return;
    files[`word/${name}.xml`] = `${HEAD}<w:${name} ${spaces}>${inner}</w:${name}>`;
    rels.push([name, `${name}.xml`]);
  };
  part("styles", p.styles);
  part("numbering", p.numbering);
  part("footnotes", p.footnotes);
  part("settings", p.settings);
  files["word/document.xml"] = `${HEAD}<w:document ${spaces}><w:body>${p.body}</w:body></w:document>`;
  files["word/_rels/document.xml.rels"] = relsXml(rels);
  Object.assign(files, p.files);
  if (p.core !== undefined)
    files["docProps/core.xml"] = `${HEAD}<cp:coreProperties xmlns:cp="${PKG}/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">${p.core}</cp:coreProperties>`;
  const overrides = Object.keys(files).map((n) => {
    const t = TYPE.find(([re]) => re.test(n))?.[1];
    return t ? `<Override PartName="/${n}" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.${t}+xml"/>` : n.includes("/theme/") ? `<Override PartName="/${n}" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>` : "";
  });
  return zip({
    "[Content_Types].xml": `${HEAD}<Types xmlns="${PKG}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/>${overrides.join("")}</Types>`,
    "_rels/.rels": relsXml([["officeDocument", "word/document.xml"], ...(p.core === undefined ? [] : [[`${PKG}/relationships/metadata/core-properties`, "docProps/core.xml"] as Rel])]),
    ...files,
  });
}

// ------------------------------------------------------------------ pieces

export const t = (s: string, props = ""): string => `<w:r>${props && `<w:rPr>${props}</w:rPr>`}<w:t xml:space="preserve">${s}</w:t></w:r>`;
export const p = (inner: string, props = ""): string => `<w:p>${props && `<w:pPr>${props}</w:pPr>`}${inner.startsWith("<") || !inner ? inner : t(inner)}</w:p>`;
export const styled = (id: string, inner: string, more = ""): string => p(inner, `<w:pStyle w:val="${id}"/>${more}`);
export const num = (id: number, level = 0): string => `<w:numPr><w:ilvl w:val="${level}"/><w:numId w:val="${id}"/></w:numPr>`;
export const field = (code: string, shown: string): string =>
  `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> ${code} </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${t(shown)}<w:r><w:fldChar w:fldCharType="end"/></w:r>`;
export const style = (id: string, name: string, inner = "", type = "paragraph", more = ""): string => `<w:style w:type="${type}"${more} w:styleId="${id}"><w:name w:val="${name}"/>${inner}</w:style>`;
export const picture = (rel: string, alt: string, kind = "embed"): string =>
  `<w:r><w:drawing><wp:inline><wp:extent cx="1905000" cy="952500"/><wp:docPr id="7" name="Picture 7" descr="${alt}"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="7" name="c:\\secret\\logo.png"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:${kind}="${rel}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1905000" cy="952500"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;
const cell = (inner: string, props = ""): string => `<w:tc><w:tcPr><w:tcW w:w="2400" w:type="dxa"/>${props}</w:tcPr>${inner}</w:tc>`;

const THEME = `${HEAD}<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Harbor"><a:themeElements><a:clrScheme name="Harbor">${[["dk1", "111111"], ["lt1", "FFFFFF"], ["dk2", "203040"], ["lt2", "EEF2F4"], ["accent1", "7A2E1F"], ["accent2", "336655"], ["accent3", "AA8833"], ["accent4", "445577"], ["accent5", "775544"], ["accent6", "558899"], ["hlink", "7A2E1F"], ["folHlink", "7A2E1F"]].map(([k, v]) => `<a:${k}><a:srgbClr val="${v}"/></a:${k}>`).join("")}</a:clrScheme><a:fontScheme name="Harbor"><a:majorFont><a:latin typeface="Georgia"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont><a:minorFont><a:latin typeface="Verdana"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont></a:fontScheme><a:fmtScheme name="Plain"><a:fillStyleLst/><a:lnStyleLst/><a:effectStyleLst/><a:bgFillStyleLst/></a:fmtScheme></a:themeElements></a:theme>`;

const sub = (s: string) => `<w:sdt><w:sdtPr><w:alias w:val="Company"/></w:sdtPr><w:sdtContent>${s}</w:sdtContent></w:sdt>`;

/**
 * A report as a German Word keeps it: ids like "berschrift1", numbered headings, a header with a logo, a
 * link and a linked picture, "Seite 1 von 2" below, an attached template, custom XML, one section.
 */
export function germanWord(): Uint8Array {
  const levels = Array.from({ length: 9 }, (_, k) => `<w:lvl w:ilvl="${k}"><w:start w:val="1"/><w:numFmt w:val="decimal"/>${k < 2 ? `<w:pStyle w:val="berschrift${k + 1}"/>` : ""}<w:lvlText w:val="${Array.from({ length: k + 1 }, (_, j) => `%${j + 1}`).join(".")}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="567" w:hanging="567"/></w:pPr></w:lvl>`).join("");
  const bullets = Array.from({ length: 9 }, (_, k) => `<w:lvl w:ilvl="${k}"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="\uf0b7"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${720 * (k + 1)}" w:hanging="360"/></w:pPr><w:rPr><w:rFonts w:ascii="Symbol" w:hAnsi="Symbol" w:hint="default"/></w:rPr></w:lvl>`).join("");
  return wordFile({
    core: "<dc:title>Bericht</dc:title><dc:creator>Jana Beispiel</dc:creator><dc:language>de-DE</dc:language>",
    styles:
      '<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:asciiTheme="minorHAnsi" w:hAnsiTheme="minorHAnsi"/><w:sz w:val="20"/><w:lang w:val="de-DE"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="160" w:line="259" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>' +
      style("Standard", "Normal", "<w:qFormat/>", "paragraph", ' w:default="1"') +
      style("berschrift1", "heading 1", `<w:basedOn w:val="Standard"/><w:next w:val="Standard"/><w:pPr><w:keepNext/>${num(1).replace('<w:ilvl w:val="0"/>', "")}<w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:rFonts w:asciiTheme="majorHAnsi"/><w:b/><w:color w:val="7A2E1F" w:themeColor="accent1"/><w:sz w:val="32"/></w:rPr>`) +
      style("berschrift2", "heading 2", `<w:basedOn w:val="Standard"/><w:pPr>${num(1, 1)}<w:outlineLvl w:val="1"/></w:pPr><w:rPr><w:sz w:val="26"/></w:rPr>`) +
      style("Titel", "Title", '<w:basedOn w:val="Standard"/><w:rPr><w:sz w:val="56"/></w:rPr>') +
      style("Beschriftung", "caption", '<w:basedOn w:val="Standard"/><w:rPr><w:i/><w:sz w:val="18"/></w:rPr>') +
      style("Listenabsatz", "List Paragraph", '<w:basedOn w:val="Standard"/><w:pPr><w:ind w:left="720"/><w:contextualSpacing/></w:pPr>') +
      style("Kopfzeile", "header", '<w:basedOn w:val="Standard"/>') +
      style("Absatz-Standardschriftart", "Default Paragraph Font", "<w:semiHidden/>", "character", ' w:default="1"') +
      style("Hyperlink", "Hyperlink", '<w:basedOn w:val="Absatz-Standardschriftart"/><w:rPr><w:color w:val="7A2E1F"/><w:u w:val="single"/></w:rPr>', "character") +
      style("NormaleTabelle", "Normal Table", '<w:tblPr><w:tblInd w:w="0" w:type="dxa"/></w:tblPr>', "table", ' w:default="1"') +
      style("Tabellenraster", "Table Grid", '<w:basedOn w:val="NormaleTabelle"/><w:tblPr><w:tblBorders><w:top w:val="single" w:sz="4" w:space="0" w:color="auto"/></w:tblBorders></w:tblPr>', "table"),
    numbering: `<w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="multilevel"/>${levels}</w:abstractNum><w:abstractNum w:abstractNumId="4"><w:multiLevelType w:val="hybridMultilevel"/>${bullets}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num><w:num w:numId="5"><w:abstractNumId w:val="4"/></w:num><w:numIdMacAtCleanup w:val="5"/>`,
    footnotes: `<w:footnote w:type="separator" w:id="-1">${p("<w:r><w:separator/></w:r>")}</w:footnote><w:footnote w:type="continuationSeparator" w:id="0">${p("<w:r><w:continuationSeparator/></w:r>")}</w:footnote><w:footnote w:id="1">${p(`<w:r><w:footnoteRef/></w:r>${t(" Gemessen am Pegel Nord.")}`)}</w:footnote>`,
    settings: '<w:zoom w:percent="100"/><w:attachedTemplate r:id="rId1"/><w:defaultTabStop w:val="708"/><w:footnotePr><w:footnote w:id="-1"/><w:footnote w:id="0"/></w:footnotePr><w:endnotePr><w:endnote w:id="-1"/><w:endnote w:id="0"/></w:endnotePr><w:compat/>',
    rels: [["theme", "theme/theme1.xml"], ["header", "header1.xml"], ["footer", "footer1.xml"], ["image", "media/image1.png"], ["customXml", "../customXml/item1.xml"], ["hyperlink", "https://example.org/pegel", true]],
    files: {
      "word/theme/theme1.xml": THEME,
      "word/media/image1.png": PNG,
      "word/header1.xml": `${HEAD}<w:hdr ${SPACES}>${styled("Kopfzeile", `${sub(t("Hafenamt Nordufer"))}<w:r><w:tab/></w:r><w:hyperlink r:id="rId2">${t("example.org")}</w:hyperlink><w:hyperlink r:id="rId4">${t("Intranet")}</w:hyperlink>${picture("rId1", "Logo")}${picture("rId3", "Zählpixel", "link")}`)}</w:hdr>`,
      "word/_rels/header1.xml.rels": relsXml([["image", "media/image1.png"], ["hyperlink", "https://example.org/", true], ["image", "http://tracker.example/x.png", true], ["hyperlink", "file:///srv/share", true]]),
      "word/footer1.xml": `${HEAD}<w:ftr ${SPACES}>${p(`${t("Seite ")}${field("PAGE", "1")}${t(" von ")}${field("NUMPAGES", "2")}`, '<w:jc w:val="right"/>')}</w:ftr>`,
      "word/_rels/settings.xml.rels": relsXml([["attachedTemplate", "file:///C:/Vorlagen/Bericht.dotm", true]]),
      "customXml/item1.xml": "<b:Sources xmlns:b=\"http://schemas.openxmlformats.org/officeDocument/2006/bibliography\"/>",
      "customXml/_rels/item1.xml.rels": relsXml([["customXmlProps", "itemProps1.xml"]]),
      "customXml/itemProps1.xml": '<ds:datastoreItem xmlns:ds="http://schemas.openxmlformats.org/officeDocument/2006/customXml" ds:itemID="{00000000-0000-0000-0000-000000000001}"/>',
      "word/vbaProject.bin": new Uint8Array(16),
    },
    body:
      styled("Titel", "Wasserstand im Hafen") +
      `<w:p w:rsidR="00A1" w:rsidRDefault="00A1"><w:pPr><w:pStyle w:val="berschrift1"/></w:pPr><w:bookmarkStart w:id="0" w:name="_Toc1"/><w:r w:rsidRPr="00B2"><w:t>Ein</w:t></w:r><w:proofErr w:type="spellStart"/><w:r><w:t>leitung</w:t></w:r><w:bookmarkEnd w:id="0"/></w:p>` +
      `<w:p w:rsidR="00A1"><w:r><w:t xml:space="preserve">Der </w:t></w:r><w:r w:rsidRPr="00C3"><w:rPr><w:b/></w:rPr><w:t>Pe</w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:lastRenderedPageBreak/><w:t>gel</w:t></w:r><w:r><w:t xml:space="preserve"> stieg um 12 cm</w:t></w:r><w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:footnoteReference w:id="1"/></w:r><w:r><w:t xml:space="preserve">, siehe </w:t></w:r><w:hyperlink r:id="rId6" w:history="1">${t("die Messreihe", '<w:rStyle w:val="Hyperlink"/>')}</w:hyperlink><w:r><w:t>.</w:t></w:r></w:p>` +
      p("") +
      styled("berschrift2", "Messwerte") +
      `<w:tbl><w:tblPr><w:tblStyle w:val="Tabellenraster"/><w:tblW w:w="0" w:type="auto"/><w:tblLook w:val="04A0" w:firstRow="1"/></w:tblPr><w:tblGrid><w:gridCol w:w="2400"/><w:gridCol w:w="2400"/><w:gridCol w:w="2400"/></w:tblGrid>` +
      `<w:tr><w:trPr><w:tblHeader/></w:trPr>${["Ort", "Mai", "Juni"].map((s) => cell(p(t(s, "<w:b/>")))).join("")}</w:tr>` +
      `<w:tr>${cell(p("Nord"), '<w:vMerge w:val="restart"/>')}${cell(p("4,1"))}${cell(p("4,3"))}</w:tr>` +
      `<w:tr>${cell(p(""), "<w:vMerge/>")}${cell(p("beide 4,2"), '<w:gridSpan w:val="2"/>')}</w:tr></w:tbl>` +
      styled("Beschriftung", `${t("Tabelle ")}${field("SEQ Tabelle \\* ARABIC", "1")}${t(": Wasserstände in Metern")}`) +
      styled("Listenabsatz", "Pumpen prüfen", num(5)) +
      styled("Listenabsatz", "Tor schließen", num(5)) +
      p(picture("rId4", "Karte des Hafens"), '<w:keepNext/><w:jc w:val="center"/>') +
      styled("Beschriftung", `${t("Abbildung ")}${field("SEQ Abbildung \\* ARABIC", "1")}${t(": Das Hafenbecken")}`) +
      '<w:sectPr w:rsidR="00A1"><w:headerReference w:type="default" r:id="rId2"/><w:footerReference w:type="default" r:id="rId3"/><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1417" w:right="1417" w:bottom="1134" w:left="1417" w:header="708" w:footer="708" w:gutter="0"/><w:cols w:space="708"/></w:sectPr>',
  });
}

/** As LibreOffice writes: "Standard" and "BodyText", lists by numbering styles, captions in frames' style, fldSimple. */
export function libreOffice(): Uint8Array {
  const level = (k: number, fmt: string, text: string) => `<w:lvl w:ilvl="${k}"><w:start w:val="1"/><w:numFmt w:val="${fmt}"/><w:suff w:val="tab"/><w:lvlText w:val="${text}"/><w:lvlJc w:val="left"/><w:pPr><w:tabs><w:tab w:val="num" w:pos="${720 + 360 * k}"/></w:tabs><w:ind w:left="${720 + 360 * k}" w:hanging="360"/></w:pPr></w:lvl>`;
  const spaces = `xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:r="${OFFICE}" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:w="${WML}" xmlns:w10="urn:schemas-microsoft-com:office:word" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape" xmlns:wpg="http://schemas.microsoft.com/office/word/2010/wordprocessingGroup" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:wp14="http://schemas.microsoft.com/office/word/2010/wordprocessingDrawing" xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml" mc:Ignorable="w14 wp14"`;
  const body = (s: string, more = "") => p(s, `<w:pStyle w:val="BodyText"/>${more}<w:bidi w:val="0"/><w:rPr></w:rPr>`);
  return wordFile({
    spaces,
    styles:
      '<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Liberation Serif" w:hAnsi="Liberation Serif"/><w:sz w:val="24"/><w:lang w:val="en-US"/></w:rPr></w:rPrDefault><w:pPrDefault/></w:docDefaults>' +
      style("Normal", "Normal", "<w:qFormat/>", "paragraph", ' w:default="1"') +
      style("Heading", "Heading", '<w:basedOn w:val="Normal"/><w:next w:val="BodyText"/>') +
      style("Heading1", "heading 1", '<w:basedOn w:val="Heading"/><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr><w:outlineLvl w:val="0"/></w:pPr>') +
      style("BodyText", "Body Text", '<w:basedOn w:val="Normal"/><w:pPr><w:spacing w:before="0" w:after="140"/></w:pPr>') +
      style("Table", "Table", '<w:basedOn w:val="caption1"/>') +
      style("caption1", "caption", '<w:basedOn w:val="Normal"/>') +
      style("TableContents", "Table Contents", '<w:basedOn w:val="Normal"/>') +
      style("TableHeading", "Table Heading", '<w:basedOn w:val="TableContents"/><w:pPr><w:jc w:val="center"/></w:pPr><w:rPr><w:b/><w:bCs/></w:rPr>') +
      style("PreformattedText", "Preformatted Text", '<w:basedOn w:val="Normal"/><w:rPr><w:rFonts w:ascii="Liberation Mono"/><w:sz w:val="20"/></w:rPr>') +
      style("Quotations", "Quotations", '<w:basedOn w:val="Normal"/>'),
    numbering: `<w:abstractNum w:abstractNumId="1">${Array.from({ length: 9 }, (_, k) => level(k, "none", "")).join("")}</w:abstractNum><w:abstractNum w:abstractNumId="2">${level(0, "decimal", "%1.")}${level(1, "lowerLetter", "%2)")}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="2"/></w:num><w:num w:numId="3"><w:abstractNumId w:val="2"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="4"/></w:lvlOverride></w:num>`,
    body:
      styled("Heading1", "Setup") +
      body("Two valves and a pump.") +
      body("Open the first valve", num(2)) +
      body("Wait", num(2, 1)) +
      body("Start the pump", num(2)) +
      body("Between the lists.") +
      body("Close it again", num(3)) +
      styled("Table", `${t("Table ")}<w:fldSimple w:instr=" SEQ Table \* ARABIC ">${t("1")}</w:fldSimple>${t(": Flow rates")}`) +
      `<w:tbl><w:tblPr><w:tblW w:w="9638" w:type="dxa"/><w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid><w:gridCol w:w="4819"/><w:gridCol w:w="4819"/></w:tblGrid><w:tr><w:trPr></w:trPr>${cell(styled("TableHeading", "Valve"))}${cell(styled("TableHeading", "l/s"))}</w:tr><w:tr><w:trPr></w:trPr>${cell(styled("TableContents", "A"))}${cell(styled("TableContents", "2.5", '<w:jc w:val="end"/>'))}</w:tr></w:tbl>` +
      styled("PreformattedText", "pump --start") +
      styled("PreformattedText", "pump --stop") +
      styled("Quotations", "Never run it dry.") +
      '<w:sectPr><w:type w:val="nextPage"/><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:left="1134" w:right="1134" w:gutter="0" w:header="0" w:top="1134" w:footer="0" w:bottom="1134"/></w:sectPr>',
  });
}

/** As Google Docs exports: no theme, runs dressed one by one, rtl switched off everywhere, tables with a style each, links in blue by hand. */
export function googleDocs(): Uint8Array {
  const run = (s: string, more = "") => `<w:r w:rsidR="00000000" w:rsidDel="00000000" w:rsidRPr="00000000">${`<w:rPr>${more}<w:rtl w:val="0"/></w:rPr>`}<w:t xml:space="preserve">${s}</w:t></w:r>`;
  const para = (inner: string, props = "") => `<w:p w:rsidR="00000000" w:rsidDel="00000000" w:rsidP="00000000" w:rsidRDefault="00000000" w:rsidRPr="00000000" w14:paraId="00000001"><w:pPr>${props}<w:rPr/></w:pPr>${inner}<w:r><w:rPr><w:rtl w:val="0"/></w:rPr></w:r></w:p>`;
  return wordFile({
    styles:
      '<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:cs="Arial" w:eastAsia="Arial" w:hAnsi="Arial"/><w:sz w:val="22"/><w:lang w:val="en"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>' +
      style("Normal", "normal", "", "paragraph", ' w:default="1"') +
      style("TableNormal", "Table Normal", "", "table", ' w:default="1"') +
      style("Heading1", "heading 1", '<w:basedOn w:val="Normal"/><w:rPr><w:sz w:val="40"/></w:rPr>') +
      style("Title", "Title", '<w:basedOn w:val="Normal"/><w:rPr><w:sz w:val="52"/></w:rPr>') +
      style("Table1", "Table1", '<w:basedOn w:val="TableNormal"/>', "table"),
    numbering: `<w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="\u25cf"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num>`,
    rels: [["hyperlink", "https://example.com/plan", true]],
    body:
      para(run("Trip plan"), '<w:pStyle w:val="Title"/>') +
      para(run("Day one"), '<w:pStyle w:val="Heading1"/>') +
      para(run("Take the ") + run("early", '<w:i w:val="1"/><w:iCs w:val="1"/>') + run(" train; see the ") + `<w:hyperlink r:id="rId1">${run("plan", '<w:color w:val="1155cc"/><w:u w:val="single"/>')}</w:hyperlink>` + run(".")) +
      para(run("Tickets"), num(1)) +
      para(run("Water"), num(1)) +
      `<w:tbl><w:tblPr><w:tblStyle w:val="Table1"/><w:tblW w:w="9360" w:type="dxa"/><w:tblBorders><w:top w:color="000000" w:space="0" w:sz="8" w:val="single"/></w:tblBorders><w:tblLayout w:type="fixed"/><w:tblLook w:val="0600"/></w:tblPr><w:tblGrid><w:gridCol w:w="4680"/><w:gridCol w:w="4680"/></w:tblGrid><w:tr>${cell(para(run("Item", '<w:b w:val="1"/>')))}${cell(para(run("Cost", '<w:b w:val="1"/>')))}</w:tr><w:tr>${cell(para(run("Train")))}${cell(para(run("40")))}</w:tr></w:tbl>` +
      '<w:sectPr><w:pgSz w:h="15840" w:w="12240" w:orient="portrait"/><w:pgMar w:bottom="1440" w:top="1440" w:left="1440" w:right="1440" w:header="720" w:footer="720"/><w:pgNumType w:start="1"/></w:sectPr>',
  });
}
