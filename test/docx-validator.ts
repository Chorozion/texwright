/**
 * A strict checker for .docx packages, for tests only. No Office runs where texwright is tested,
 * so a file is held against the rules Word enforces when it opens one: a sound ZIP, well-formed
 * XML, content types and relationships that agree, children in the order of the ECMA-376 schema,
 * unique ids, bookmarks and fields that end, table rows that fill their grid. It has a ZIP and an
 * XML reader of its own, so a mistake in the writer cannot hide in shared code. It is no complete
 * schema: an element or value it does not know is an error, so the writer cannot outgrow it unseen.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import { resolvePart } from "../src/ooxml/package.js";
import { ZipReader } from "../src/ooxml/unzip.js";

export interface Xml {
  name: string;
  attrs: Record<string, string>;
  children: (Xml | string)[];
}

export const isXml = (n: Xml | string): n is Xml => typeof n !== "string";

/** The files of an archive by lower-case name (Office compares part names without case). Throws when one is damaged. */
export function readZip(bytes: Uint8Array): Map<string, Buffer> {
  const zip = new ZipReader(bytes);
  return new Map(zip.names().map((n) => [n, Buffer.from(zip.read(n)!)]));
}

// ------------------------------------------------------------------ XML

const NAME = /[A-Za-z_][\w.-]*(?::[A-Za-z_][\w.-]*)?/y;

/** Parses a document strictly: no DTD, no undeclared prefix, no stray character. */
export function parseXmlStrict(text: string): Xml {
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/.test(text)) throw new Error("a character XML does not allow");
  if (/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(text)) throw new Error("half a surrogate pair");
  let i = 0;
  const fail = (m: string): never => {
    throw new Error(`${m} at ${i}: ${JSON.stringify(text.slice(Math.max(0, i - 40), i + 40))}`);
  };
  const decode = (s: string): string => {
    if (/&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)/.test(s)) fail("bad entity");
    return s.replace(/&(?:(amp|lt|gt|quot|apos)|#(x?)([0-9a-fA-F]+));/g, (_, n: string | undefined, hex: string, code: string) => (n ? ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" } as Record<string, string>)[n]! : String.fromCodePoint(parseInt(code, hex ? 16 : 10))));
  };
  const name = (): string => {
    NAME.lastIndex = i;
    const m = NAME.exec(text);
    if (!m) return fail("a name expected");
    i += m[0].length;
    return m[0];
  };
  const space = () => {
    while (i < text.length && /\s/.test(text[i]!)) i++;
  };
  if (text.startsWith("<?xml")) i = text.indexOf("?>") + 2;
  space();
  const root: Xml = { name: "", attrs: {}, children: [] };
  const stack: { node: Xml; ns: Set<string> }[] = [{ node: root, ns: new Set(["xml", ""]) }];
  while (i < text.length) {
    const top = stack[stack.length - 1]!;
    if (text[i] !== "<") {
      const next = text.indexOf("<", i);
      const raw = text.slice(i, next < 0 ? text.length : next);
      if (stack.length === 1 && raw.trim()) fail("text outside the root");
      if (raw.includes("]]>")) fail("]]> in text");
      if (stack.length > 1) top.node.children.push(decode(raw));
      i += raw.length;
      continue;
    }
    if (text.startsWith("</", i)) {
      i += 2;
      const n = name();
      space();
      if (text[i] !== ">" || n !== top.node.name) fail(`</${n}> closes <${top.node.name}>`);
      i++;
      stack.pop();
      continue;
    }
    if (text[i + 1] === "!" || text[i + 1] === "?") fail("markup Office files do not use");
    if (stack.length === 1 && root.children.length) fail("a second root");
    i++;
    const node: Xml = { name: name(), attrs: {}, children: [] };
    const ns = new Set(top.ns);
    for (;;) {
      const before = i;
      space();
      if (text[i] === ">" || text.startsWith("/>", i)) break;
      if (before === i) fail("space expected before an attribute");
      const a = name();
      if (text[i] !== "=" || text[i + 1] !== '"') fail("an attribute value expected");
      const close = text.indexOf('"', i + 2);
      if (close < 0) fail("an unfinished attribute");
      const raw = text.slice(i + 2, close);
      if (raw.includes("<")) fail("< in an attribute");
      if (a in node.attrs) fail(`attribute ${a} twice`);
      node.attrs[a] = decode(raw);
      if (a.startsWith("xmlns:")) ns.add(a.slice(6));
      i = close + 1;
    }
    for (const n of [node.name, ...Object.keys(node.attrs)]) {
      const prefix = n.includes(":") ? n.slice(0, n.indexOf(":")) : "";
      if (prefix !== "xmlns" && !ns.has(prefix)) fail(`prefix ${prefix} is not declared`);
    }
    top.node.children.push(node);
    if (text[i] === "/") i += 2;
    else {
      i++;
      stack.push({ node, ns });
    }
  }
  if (stack.length !== 1) fail(`<${stack[stack.length - 1]!.node.name}> is not closed`);
  const only = root.children[0];
  if (!only || !isXml(only)) return fail("no root element");
  return only;
}

export const child = (n: Xml | undefined, name: string): Xml | undefined => n?.children.find((c): c is Xml => isXml(c) && c.name === name);
export const childrenOf = (n: Xml | undefined, name?: string): Xml[] => (n?.children ?? []).filter((c): c is Xml => isXml(c) && (name === undefined || c.name === name));
export function* walk(n: Xml): Generator<Xml> {
  yield n;
  for (const c of n.children) if (isXml(c)) yield* walk(c);
}
export const textOfXml = (n: Xml): string => n.children.map((c) => (isXml(c) ? textOfXml(c) : c)).join("");

// ------------------------------------------------------------------ the schema

/** Children in their one order. "x?" at most once (the default), "x!" exactly once, "x*" any number, "x+" at least one. */
const SEQUENCES: Record<string, string> = {
  "w:document": "w:background w:body!",
  "w:pPr":
    "w:pStyle w:keepNext w:keepLines w:pageBreakBefore w:framePr w:widowControl w:numPr w:suppressLineNumbers w:pBdr w:shd w:tabs w:suppressAutoHyphens w:kinsoku w:wordWrap w:overflowPunct w:topLinePunct w:autoSpaceDE w:autoSpaceDN w:bidi w:adjustRightInd w:snapToGrid w:spacing w:ind w:contextualSpacing w:mirrorIndents w:suppressOverlap w:jc w:textDirection w:textAlignment w:textboxTightWrap w:outlineLvl w:divId w:cnfStyle w:rPr w:sectPr w:pPrChange",
  "w:rPr":
    "w:rStyle w:rFonts w:b w:bCs w:i w:iCs w:caps w:smallCaps w:strike w:dstrike w:outline w:shadow w:emboss w:imprint w:noProof w:snapToGrid w:vanish w:webHidden w:color w:spacing w:w w:kern w:position w:sz w:szCs w:highlight w:u w:effect w:bdr w:shd w:fitText w:vertAlign w:rtl w:cs w:em w:lang w:eastAsianLayout w:specVanish w:oMath",
  "w:numPr": "w:ilvl w:numId",
  "w:pBdr": "w:top w:left w:bottom w:right w:between w:bar",
  "w:tabs": "w:tab+",
  "w:tblBorders": "w:top w:left w:bottom w:right w:insideH w:insideV",
  "w:tcBorders": "w:top w:left w:bottom w:right w:insideH w:insideV w:tl2br w:tr2bl",
  "w:tblCellMar": "w:top w:left w:bottom w:right",
  "w:tblPr": "w:tblStyle w:tblpPr w:tblOverlap w:bidiVisual w:tblStyleRowBandSize w:tblStyleColBandSize w:tblW w:jc w:tblCellSpacing w:tblInd w:tblBorders w:shd w:tblLayout w:tblCellMar w:tblLook w:tblCaption w:tblDescription",
  "w:trPr": "w:cantSplit w:tblHeader",
  "w:tcMar": "w:top w:left w:bottom w:right",
  "w:pgBorders": "w:top w:left w:bottom w:right",
  "w:tcPr": "w:cnfStyle w:tcW w:gridSpan w:hMerge w:vMerge w:tcBorders w:shd w:noWrap w:tcMar w:textDirection w:tcFitText w:vAlign w:hideMark",
  "w:tbl": "w:tblPr! w:tblGrid! w:tr+",
  "w:tblGrid": "w:gridCol+",
  "w:tr": "w:trPr w:tc+",
  "w:sdt": "w:sdtPr w:sdtEndPr w:sdtContent!",
  "w:sdtPr": "w:rPr w:alias w:tag w:id w:lock w15:appearance w:docPartObj w14:checkbox",
  "w:docPartObj": "w:docPartGallery w:docPartCategory w:docPartUnique",
  "w14:checkbox": "w14:checked w14:checkedState w14:uncheckedState",
  "w:sectPr":
    "w:headerReference* w:footerReference* w:footnotePr w:endnotePr w:type w:pgSz! w:pgMar! w:paperSrc w:pgBorders w:lnNumType w:pgNumType w:cols w:formProt w:vAlign w:noEndnote w:titlePg w:textDirection w:bidi w:rtlGutter w:docGrid",
  "w:styles": "w:docDefaults w:latentStyles w:style+",
  "w:docDefaults": "w:rPrDefault w:pPrDefault",
  "w:rPrDefault": "w:rPr",
  "w:pPrDefault": "w:pPr",
  "w:latentStyles": "w:lsdException*",
  "w:style": "w:name! w:aliases w:basedOn w:next w:link w:autoRedefine w:hidden w:uiPriority w:semiHidden w:unhideWhenUsed w:qFormat w:locked w:rsid w:pPr w:rPr w:tblPr w:trPr w:tcPr w:tblStylePr*",
  "w:tblStylePr": "w:pPr w:rPr w:tblPr w:trPr w:tcPr",
  "w:numbering": "w:abstractNum* w:num*",
  "w:abstractNum": "w:nsid w:multiLevelType w:tmpl w:name w:styleLink w:numStyleLink w:lvl*",
  "w:lvl": "w:start w:numFmt w:lvlRestart w:pStyle w:isLgl w:suff w:lvlText w:lvlPicBulletId w:legacy w:lvlJc w:pPr w:rPr",
  "w:num": "w:abstractNumId! w:lvlOverride*",
  "w:lvlOverride": "w:startOverride w:lvl",
  "w:footnotes": "w:footnote+",
  "w:fonts": "w:font*",
  "w:font": "w:altName w:panose1 w:charset w:family w:notTrueType w:pitch w:sig",
  "w:settings":
    "w:zoom w:displayBackgroundShape w:defaultTabStop w:characterSpacingControl w:footnotePr w:endnotePr w:compat w:docVars w:rsids m:mathPr w:themeFontLang w:clrSchemeMapping w:decimalSymbol w:listSeparator",
  "w:footnotePr": "w:footnote*",
  "w:compat": "w:compatSetting*",
  "wp:inline": "wp:extent! wp:effectExtent wp:docPr! wp:cNvGraphicFramePr a:graphic!",
  "wp:cNvGraphicFramePr": "a:graphicFrameLocks",
  "a:graphic": "a:graphicData!",
  "a:graphicData": "pic:pic c:chart",
  "pic:pic": "pic:nvPicPr! pic:blipFill! pic:spPr!",
  "pic:nvPicPr": "pic:cNvPr! pic:cNvPicPr!",
  "pic:blipFill": "a:blip! a:srcRect a:stretch",
  "a:blip": "a:extLst",
  "a:extLst": "a:ext+",
  "a:stretch": "a:fillRect",
  "pic:spPr": "a:xfrm a:prstGeom",
  "a:xfrm": "a:off a:ext",
  "a:prstGeom": "a:avLst",
  "m:oMathPara": "m:oMathParaPr m:oMath+",
  "m:oMathParaPr": "m:jc",
  "m:mathPr": "m:mathFont m:brkBin m:brkBinSub m:smallFrac m:dispDef m:lMargin m:rMargin m:defJc m:preSp m:postSp m:interSp m:intraSp m:wrapIndent m:wrapRight m:intLim m:naryLim",
  "m:r": "m:rPr w:rPr m:t!",
  "m:rPr": "m:lit m:nor m:scr m:sty m:brk m:aln",
  "m:ctrlPr": "w:rPr",
  "m:acc": "m:accPr m:e!",
  "m:accPr": "m:chr m:ctrlPr",
  "m:bar": "m:barPr m:e!",
  "m:barPr": "m:pos m:ctrlPr",
  "m:box": "m:boxPr m:e!",
  "m:boxPr": "m:opEmu m:noBreak m:diff m:brk m:aln m:ctrlPr",
  "m:borderBox": "m:borderBoxPr m:e!",
  "m:borderBoxPr": "m:hideTop m:hideBot m:hideLeft m:hideRight m:strikeH m:strikeV m:strikeBLTR m:strikeTLBR m:ctrlPr",
  "m:d": "m:dPr m:e+",
  "m:dPr": "m:begChr m:sepChr m:endChr m:grow m:shp m:ctrlPr",
  "m:eqArr": "m:eqArrPr m:e+",
  "m:eqArrPr": "m:baseJc m:maxDist m:objDist m:rSpRule m:rSp m:ctrlPr",
  "m:f": "m:fPr m:num! m:den!",
  "m:fPr": "m:type m:ctrlPr",
  "m:func": "m:funcPr m:fName! m:e!",
  "m:funcPr": "m:ctrlPr",
  "m:groupChr": "m:groupChrPr m:e!",
  "m:groupChrPr": "m:chr m:pos m:vertJc m:ctrlPr",
  "m:limLow": "m:limLowPr m:e! m:lim!",
  "m:limLowPr": "m:ctrlPr",
  "m:limUpp": "m:limUppPr m:e! m:lim!",
  "m:limUppPr": "m:ctrlPr",
  "m:m": "m:mPr m:mr+",
  "m:mPr": "m:baseJc m:plcHide m:rSpRule m:cGpRule m:rSp m:cSp m:cGp m:mcs m:ctrlPr",
  "m:mcs": "m:mc+",
  "m:mc": "m:mcPr",
  "m:mcPr": "m:count m:mcJc",
  "m:mr": "m:e+",
  "m:nary": "m:naryPr m:sub! m:sup! m:e!",
  "m:naryPr": "m:chr m:limLoc m:grow m:subHide m:supHide m:ctrlPr",
  "m:phant": "m:phantPr m:e!",
  "m:phantPr": "m:show m:zeroWid m:zeroAsc m:zeroDesc m:transp m:ctrlPr",
  "m:rad": "m:radPr m:deg! m:e!",
  "m:radPr": "m:degHide m:ctrlPr",
  "m:sPre": "m:sPrePr m:sub! m:sup! m:e!",
  "m:sPrePr": "m:ctrlPr",
  "m:sSub": "m:sSubPr m:e! m:sub!",
  "m:sSubPr": "m:ctrlPr",
  "m:sSubSup": "m:sSubSupPr m:e! m:sub! m:sup!",
  "m:sSubSupPr": "m:ctrlPr",
  "m:sSup": "m:sSupPr m:e! m:sup!",
  "m:sSupPr": "m:ctrlPr",
};

const INLINE = ["w:r", "w:hyperlink", "w:sdt", "w:bookmarkStart", "w:bookmarkEnd", "m:oMath", "m:oMathPara"];
const BLOCKS = ["w:p", "w:tbl", "w:sdt"];
const MATH = ["m:r", "m:acc", "m:bar", "m:box", "m:borderBox", "m:d", "m:eqArr", "m:f", "m:func", "m:groupChr", "m:limLow", "m:limUpp", "m:m", "m:nary", "m:phant", "m:rad", "m:sPre", "m:sSub", "m:sSubSup", "m:sSup"];
/** An optional first child, then any of a set in any order. */
const CONTENT: Record<string, { first?: string; last?: string; any: string[] }> = {
  "w:body": { any: BLOCKS, last: "w:sectPr" },
  "w:hdr": { any: BLOCKS },
  "w:ftr": { any: BLOCKS },
  "w:footnote": { any: BLOCKS },
  "w:tc": { first: "w:tcPr", any: BLOCKS },
  "w:p": { first: "w:pPr", any: INLINE },
  "w:hyperlink": { any: ["w:r", "w:sdt", "w:bookmarkStart", "w:bookmarkEnd", "m:oMath"] },
  "w:r": { first: "w:rPr", any: ["w:t", "w:tab", "w:br", "w:softHyphen", "w:noBreakHyphen", "w:fldChar", "w:instrText", "w:drawing", "w:footnoteReference", "w:footnoteRef", "w:separator", "w:continuationSeparator"] },
  "w:drawing": { any: ["wp:inline"] },
  "m:oMath": { any: MATH },
  ...Object.fromEntries(["m:e", "m:num", "m:den", "m:sub", "m:sup", "m:deg", "m:lim", "m:fName"].map((n) => [n, { any: MATH }])),
};

const INT = /^-?\d+$/;
const UINT = /^\d+$/;
const HEX = /^[0-9A-F]{6}$/;
const FLAG = /^[01]$/;
const THEME = /^(text1|text2|background1|background2|accent[1-6]|hyperlink|followedHyperlink)$/;
const ANY = /^[^]*$/;
const SHORT = /^[^]{1,64}$/;
const oneOf = (...v: string[]): RegExp => new RegExp(`^(${v.join("|")})$`);

/** Attributes by element: every one written must be listed, and match. "!" marks a required one. */
const ATTRS: Record<string, Record<string, RegExp>> = {
  "w:pStyle": { "w:val!": ANY },
  "w:rStyle": { "w:val!": ANY },
  "w:tblStyle": { "w:val!": ANY },
  "w:ilvl": { "w:val!": /^[0-8]$/ },
  "w:numId": { "w:val!": UINT },
  "w:jc": { "w:val!": oneOf("left", "center", "right", "both") },
  "w:outlineLvl": { "w:val!": /^[0-9]$/ },
  "w:tab": { "w:val": oneOf("left", "center", "right"), "w:leader": oneOf("dot", "underscore"), "w:pos": INT },
  "w:pgBorders": { "w:offsetFrom": oneOf("page", "text") },
  "w:spacing": { "w:val": /^-?\d{1,4}$/, "w:before": UINT, "w:after": UINT, "w:line": UINT, "w:lineRule": oneOf("auto", "exact", "atLeast") },
  "w:ind": { "w:left": INT, "w:right": INT, "w:hanging": UINT, "w:firstLine": UINT },
  "w:shd": { "w:val!": oneOf("clear"), "w:color": /^auto$/, "w:fill!": HEX, "w:themeFill": THEME },
  "w:color": { "w:val!": HEX, "w:themeColor": THEME },
  "w:sz": { "w:val!": /^[1-9]\d{0,3}$/ },
  "w:szCs": { "w:val!": /^[1-9]\d{0,3}$/ },
  "w:u": { "w:val!": oneOf("single", "none") },
  "w:vertAlign": { "w:val!": oneOf("superscript", "subscript") },
  "w:lang": { "w:val": /^[a-z]{2,3}(-[A-Za-z0-9]+)*$/, "w:eastAsia": ANY, "w:bidi": ANY },
  "w:rFonts": { "w:ascii": SHORT, "w:hAnsi": SHORT, "w:cs": SHORT, "w:eastAsia": SHORT, "w:asciiTheme": oneOf("minorHAnsi", "majorHAnsi"), "w:hAnsiTheme": oneOf("minorHAnsi", "majorHAnsi"), "w:eastAsiaTheme": oneOf("minorEastAsia", "majorEastAsia"), "w:cstheme": oneOf("minorBidi", "majorBidi") },
  "w:t": { "xml:space": /^preserve$/ },
  "w:instrText": { "xml:space": /^preserve$/ },
  "w:br": {},
  "w:fldChar": { "w:fldCharType!": oneOf("begin", "separate", "end") },
  "w:hyperlink": { "r:id": /^rId\d+$/, "w:anchor": /^[A-Za-z_]\w{0,39}$/, "w:tooltip": /^[^]{0,260}$/, "w:history": FLAG },
  "w:bookmarkStart": { "w:id!": UINT, "w:name!": /^[A-Za-z_]\w{0,39}$/ },
  "w:bookmarkEnd": { "w:id!": UINT },
  "w:footnoteReference": { "w:id!": /^[1-9]\d*$/ },
  "w:footnote": { "w:id!": INT, "w:type": oneOf("separator", "continuationSeparator") },
  "w:tag": { "w:val!": SHORT },
  "w:id": { "w:val!": INT },
  "w15:appearance": { "w15:val!": oneOf("hidden", "boundingBox", "tags") },
  "w14:checked": { "w14:val!": FLAG },
  "w14:checkedState": { "w14:val!": /^[0-9A-F]{4}$/, "w14:font": SHORT },
  "w14:uncheckedState": { "w14:val!": /^[0-9A-F]{4}$/, "w14:font": SHORT },
  "w:docPartGallery": { "w:val!": ANY },
  "w:tblW": { "w:w!": UINT, "w:type!": oneOf("dxa", "auto", "pct") },
  "w:tcW": { "w:w!": UINT, "w:type!": oneOf("dxa") },
  "w:tblInd": { "w:w!": INT, "w:type!": oneOf("dxa") },
  "w:tblLayout": { "w:type!": oneOf("fixed", "autofit") },
  "w:tblLook": { "w:val!": /^[0-9A-F]{4}$/, "w:firstRow": FLAG, "w:lastRow": FLAG, "w:firstColumn": FLAG, "w:lastColumn": FLAG, "w:noHBand": FLAG, "w:noVBand": FLAG },
  "w:tblCaption": { "w:val!": ANY },
  "w:gridCol": { "w:w!": /^[1-9]\d*$/ },
  "w:gridSpan": { "w:val!": /^[1-9]\d?$/ },
  "w:vMerge": { "w:val": oneOf("restart", "continue") },
  "w:vAlign": { "w:val!": oneOf("top", "center", "bottom") },
  "w:tblStyleRowBandSize": { "w:val!": UINT },
  "w:tblStyleColBandSize": { "w:val!": UINT },
  "w:headerReference": { "w:type!": oneOf("default", "first", "even"), "r:id!": /^rId\d+$/ },
  "w:footerReference": { "w:type!": oneOf("default", "first", "even"), "r:id!": /^rId\d+$/ },
  "w:pgSz": { "w:w!": /^[1-9]\d{2,4}$/, "w:h!": /^[1-9]\d{2,4}$/, "w:orient": oneOf("landscape", "portrait") },
  "w:pgMar": { "w:top!": INT, "w:right!": UINT, "w:bottom!": INT, "w:left!": UINT, "w:header!": UINT, "w:footer!": UINT, "w:gutter!": UINT },
  "w:cols": { "w:space": UINT },
  "w:docGrid": { "w:linePitch": UINT },
  "w:background": { "w:color!": HEX },
  "w:start": { "w:val!": UINT },
  "w:startOverride": { "w:val!": /^\d{1,5}$/ },
  "w:numFmt": { "w:val!": oneOf("decimal", "bullet", "none", "lowerLetter", "upperLetter", "lowerRoman", "upperRoman") },
  "w:suff": { "w:val!": oneOf("tab", "space", "nothing") },
  "w:lvlText": { "w:val!": ANY },
  "w:lvlJc": { "w:val!": oneOf("left", "center", "right") },
  "w:lvl": { "w:ilvl!": /^[0-8]$/ },
  "w:lvlOverride": { "w:ilvl!": /^[0-8]$/ },
  "w:num": { "w:numId!": /^[1-9]\d*$/ },
  "w:abstractNum": { "w:abstractNumId!": UINT },
  "w:abstractNumId": { "w:val!": UINT },
  "w:nsid": { "w:val!": /^[0-9A-F]{8}$/ },
  "w:multiLevelType": { "w:val!": oneOf("singleLevel", "multilevel", "hybridMultilevel") },
  "wp:inline": { distT: UINT, distB: UINT, distL: UINT, distR: UINT },
  "wp:extent": { "cx!": /^[1-9]\d*$/, "cy!": /^[1-9]\d*$/ },
  "wp:effectExtent": { "l!": INT, "t!": INT, "r!": INT, "b!": INT },
  "wp:docPr": { "id!": /^[1-9]\d*$/, "name!": ANY, descr: ANY, title: ANY },
  "pic:cNvPr": { "id!": UINT, "name!": ANY, descr: ANY, title: ANY },
  "a:blip": { "r:embed!": /^rId\d+$/ },
  "m:t": { "xml:space": /^preserve$/ },
  "m:chr": { "m:val!": /^.{0,2}$/u },
  "m:begChr": { "m:val!": /^.?$/u },
  "m:endChr": { "m:val!": /^.?$/u },
  "m:sepChr": { "m:val!": /^.?$/u },
  "m:pos": { "m:val!": oneOf("top", "bot") },
  "m:vertJc": { "m:val!": oneOf("top", "bot") },
  "m:type": { "m:val!": oneOf("bar", "noBar", "lin", "skw") },
  "m:limLoc": { "m:val!": oneOf("undOvr", "subSup") },
  "m:scr": { "m:val!": oneOf("roman", "script", "fraktur", "double-struck", "sans-serif", "monospace") },
  "m:sty": { "m:val!": oneOf("p", "b", "i", "bi") },
  "m:jc": { "m:val!": oneOf("left", "right", "center", "centerGroup") },
  "m:mcJc": { "m:val!": oneOf("left", "right", "center") },
  "m:count": { "m:val!": /^([1-9]|[1-5]\d|6[0-4])$/ },
  "m:baseJc": { "m:val!": oneOf("top", "bot", "center") },
};
for (const n of ["b", "bCs", "i", "iCs", "caps", "smallCaps", "strike", "noProof", "rtl", "keepNext", "keepLines", "pageBreakBefore", "contextualSpacing", "bidi", "cantSplit", "tblHeader"]) ATTRS[`w:${n}`] = { "w:val": FLAG };
for (const n of ["top", "left", "bottom", "right", "insideH", "insideV"])
  ATTRS[`w:${n}`] = { "w:val": oneOf("single", "double", "nil"), "w:sz": /^([2-9]|[1-9]\d)$/, "w:space": /^([12]?\d|3[01])$/, "w:color": HEX, "w:themeColor": THEME, "w:w": UINT, "w:type": oneOf("dxa") };
for (const n of ["nor", "opEmu", "degHide", "subHide", "supHide", "show", "zeroWid", "zeroAsc", "zeroDesc", "plcHide", "hideTop", "hideBot", "hideLeft", "hideRight", "strikeBLTR", "strikeTLBR"]) ATTRS[`m:${n}`] = { "m:val": FLAG };

/** Parts whose attributes are not checked one by one. */
const LOOSE = /^(w:(style|styles|name|basedOn|next|link|uiPriority|lsdException|latentStyles|font|fonts|altName|charset|family|pitch|zoom|defaultTabStop|characterSpacingControl|compatSetting|themeFontLang|clrSchemeMapping|decimalSymbol|listSeparator|tblStylePr|document|numbering|footnotes|hdr|ftr|settings)|m:(mathFont|brkBin|brkBinSub|smallFrac|lMargin|rMargin|defJc|wrapIndent|intLim|naryLim)|a:.*)$/;

const parsedOrder = new Map(
  Object.entries(SEQUENCES).map(([k, v]) => [
    k,
    v.split(" ").map((s) => ({ name: s.replace(/[!*+]$/, ""), min: /[!+]$/.test(s) ? 1 : 0, many: /[*+]$/.test(s) })),
  ]),
);

function checkElement(n: Xml, where: string, problems: string[]): void {
  const kids = childrenOf(n);
  const say = (m: string) => problems.push(`${where}: ${m}`);
  const order = parsedOrder.get(n.name);
  const content = CONTENT[n.name];
  if (order) {
    let at = 0;
    const seen = new Map<string, number>();
    for (const k of kids) {
      const i = order.findIndex((o, j) => j >= at && o.name === k.name);
      if (i < 0) {
        say(order.some((o) => o.name === k.name) ? `<${k.name}> comes too late in <${n.name}>` : `<${k.name}> is not allowed in <${n.name}>`);
        continue;
      }
      at = i;
      seen.set(k.name, (seen.get(k.name) ?? 0) + 1);
      if (seen.get(k.name)! > 1 && !order[i]!.many) say(`<${k.name}> twice in <${n.name}>`);
    }
    for (const o of order) if (o.min && !seen.has(o.name)) say(`<${n.name}> without <${o.name}>`);
  } else if (content) {
    kids.forEach((k, i) => {
      if (k.name === content.first) {
        if (i) say(`<${k.name}> is not first in <${n.name}>`);
      } else if (k.name === content.last) {
        if (i !== kids.length - 1) say(`<${k.name}> is not last in <${n.name}>`);
      } else if (!content.any.includes(k.name)) say(`<${k.name}> is not allowed in <${n.name}>`);
    });
  } else if (n.name === "w:sdtContent") {
    // In a paragraph it holds what a paragraph does, between paragraphs what a cell does.
    const allowed = kids.some((k) => k.name === "w:p" || k.name === "w:tbl") ? BLOCKS : INLINE;
    for (const k of kids) if (!allowed.includes(k.name)) say(`<${k.name}> is not allowed in this <w:sdtContent>`);
  } else if (n.name === "a:ext") {
    // Extensions are Microsoft's own schema.
  } else if (kids.length) say(`<${n.name}> has children it should not`);
  if (!/^(w:t|w:instrText|m:t)$/.test(n.name) && n.children.some((c) => !isXml(c) && c.trim())) say(`text directly in <${n.name}>`);

  if (LOOSE.test(n.name)) return;
  const rules = ATTRS[n.name];
  for (const [a, v] of Object.entries(n.attrs)) {
    if (a.startsWith("xmlns") || a === "mc:Ignorable") continue;
    const rule = rules?.[a] ?? rules?.[`${a}!`];
    if (!rule) say(`attribute ${a} on <${n.name}>`);
    else if (!rule.test(v)) say(`${a}="${v.slice(0, 80)}" on <${n.name}>`);
  }
  for (const a of Object.keys(rules ?? {})) if (a.endsWith("!") && n.attrs[a.slice(0, -1)] === undefined) say(`<${n.name}> without ${a.slice(0, -1)}`);
}

/** Problems of an element and everything in it, against the schema tables alone. */
export function checkElements(root: Xml, where = "xml"): string[] {
  const problems: string[] = [];
  for (const n of walk(root)) if (!/^(asvg|a14|c):/.test(n.name)) checkElement(n, where, problems);
  return problems;
}

// ------------------------------------------------------------------ whole package

const CONTENT_TYPES = "[Content_Types].xml";
const REL_TYPE = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/";
const W_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.";
const TYPES: Record<string, string> = { officeDocument: `${W_TYPE}document.main+xml`, styles: `${W_TYPE}styles+xml`, settings: `${W_TYPE}settings+xml`, numbering: `${W_TYPE}numbering+xml`, footnotes: `${W_TYPE}footnotes+xml`, header: `${W_TYPE}header+xml`, footer: `${W_TYPE}footer+xml`, fontTable: `${W_TYPE}fontTable+xml`, theme: "application/vnd.openxmlformats-officedocument.theme+xml" };

export interface Checked {
  problems: string[];
  files: Map<string, Buffer>;
  xml: Map<string, Xml>;
}

export function checkDocx(bytes: Uint8Array): Checked {
  const problems: string[] = [];
  const xml = new Map<string, Xml>();
  let files: Map<string, Buffer>;
  try {
    files = readZip(bytes);
  } catch (e) {
    return { problems: [`ZIP: ${(e as Error).message}`], files: new Map(), xml };
  }
  const say = (m: string) => problems.push(m);
  if (Buffer.from(bytes.buffer, bytes.byteOffset + 30, 19).toString("latin1") !== CONTENT_TYPES) say(`${CONTENT_TYPES} is not the first entry`);
  for (const [name, data] of files) {
    if (!/\.(xml|rels|svg)$/.test(name)) continue;
    try {
      const root = parseXmlStrict(data.toString("utf8"));
      if (!name.endsWith(".svg")) xml.set(name, root);
    } catch (e) {
      if (!name.endsWith(".svg")) say(`${name}: ${(e as Error).message}`);
    }
  }
  if (problems.length) return { problems, files, xml };

  if (!xml.has(CONTENT_TYPES.toLowerCase())) return { problems: [`no ${CONTENT_TYPES}`], files, xml };

  // Content types: every part has one, every override has its part.
  const types = xml.get(CONTENT_TYPES.toLowerCase())!;
  const defaults = new Map(childrenOf(types, "Default").map((d) => [d.attrs.Extension!.toLowerCase(), d.attrs.ContentType!]));
  const overrides = new Map(childrenOf(types, "Override").map((d) => [d.attrs.PartName!.toLowerCase(), d.attrs.ContentType!]));
  if (defaults.size !== childrenOf(types, "Default").length || overrides.size !== childrenOf(types, "Override").length) say("a content type given twice");
  const typeOf = (part: string) => overrides.get(`/${part}`) ?? defaults.get(part.split(".").pop()!.toLowerCase());
  for (const name of files.keys()) if (name !== CONTENT_TYPES.toLowerCase() && !typeOf(name)) say(`${name} has no content type`);
  for (const p of overrides.keys()) if (!files.has(p.slice(1))) say(`content type for ${p}, which is not in the package`);
  const magic: Record<string, (b: Buffer) => boolean> = { png: (b) => b.readUInt32BE(0) === 0x89504e47, jpeg: (b) => b.readUInt16BE(0) === 0xffd8, gif: (b) => b.toString("latin1", 0, 3) === "GIF", bmp: (b) => b.toString("latin1", 0, 2) === "BM", svg: (b) => b.toString("utf8").includes("<svg") };
  for (const [name, data] of files) {
    const ext = name.split(".").pop()!;
    if (magic[ext] && !magic[ext]!(data)) say(`${name} is not what its extension says`);
  }

  // Relationships: ids unique, targets there and of the right type, every id used declared and every one declared used.
  const reached = new Set<string>();
  const relsOf = (part: string): Map<string, Xml> => {
    const slash = part.lastIndexOf("/");
    const root = xml.get(`${part.slice(0, slash + 1)}_rels/${part.slice(slash + 1)}.rels`);
    const map = new Map<string, Xml>();
    for (const r of childrenOf(root)) {
      if (map.has(r.attrs.Id!)) say(`${part}: relationship ${r.attrs.Id} twice`);
      map.set(r.attrs.Id!, r);
      const target = r.attrs.Target!;
      const kind = r.attrs.Type!.split("/").pop()!;
      if (r.attrs.TargetMode === "External") {
        if (kind !== "hyperlink") say(`${part}: external ${kind}`);
        try {
          new URL(target, "http://x/");
        } catch {
          say(`${part}: ${target} is not a URI`);
        }
        if (/[\s\\<>"{}|^`]/.test(target) || target.length > 2083 || /^[a-z][a-z0-9+.-]*:/i.test(target) !== /^(https?|mailto):/i.test(target)) say(`${part}: bad hyperlink ${target.slice(0, 100)}`);
        continue;
      }
      const path = resolvePart(part, target).toLowerCase();
      if (!files.has(path)) say(`${part}: ${r.attrs.Id} points at ${path}, which is not in the package`);
      else if (TYPES[kind] && typeOf(path) !== TYPES[kind]) say(`${path} is a ${kind} with content type ${typeOf(path)}`);
      else if (kind === "image" && !typeOf(path)?.startsWith("image/")) say(`${path} is an image with content type ${typeOf(path)}`);
      if (!reached.has(path)) {
        reached.add(path);
        if (xml.has(path)) checkRels(path);
      }
    }
    return map;
  };
  const checkRels = (part: string) => {
    const rels = relsOf(part);
    const used = new Set<string>();
    for (const n of walk(xml.get(part)!)) {
      for (const [a, v] of Object.entries(n.attrs)) {
        if (!a.startsWith("r:")) continue;
        used.add(v);
        const r = rels.get(v);
        if (!r) {
          say(`${part}: ${a}="${v}" is not declared`);
          continue;
        }
        const kind = r.attrs.Type!.slice(REL_TYPE.length);
        const want = n.name === "w:hyperlink" ? "hyperlink" : n.name === "w:headerReference" ? "header" : n.name === "w:footerReference" ? "footer" : n.name === "c:chart" ? "chart" : n.name === "c:externalData" ? "package" : "image";
        if (kind !== want) say(`${part}: <${n.name}> uses a relationship of type ${kind}`);
      }
    }
    for (const [id, r] of rels) if (!used.has(id) && /\/(hyperlink|image|header|footer|chart)$/.test(r.attrs.Type!)) say(`${part}: ${id} (${r.attrs.Target}) is never used`);
  };
  relsOf("");
  const document = xml.get("word/document.xml");
  if (!document || !reached.has("word/document.xml")) return { problems: [...problems, "no document part"], files, xml };
  for (const name of files.keys()) if (!name.endsWith(".rels") && name !== CONTENT_TYPES.toLowerCase() && !reached.has(name)) say(`${name} is not reached by any relationship`);

  // Every element of the Word parts against the schema tables.
  const words = [...xml].filter(([name]) => /^word\/(?!theme|charts|embeddings)[^/]+\.xml$/.test(name));
  for (const [name, r] of words) problems.push(...checkElements(r, name));

  // What refers to what.
  const styles = new Map<string, Xml>();
  const names = new Set<string>();
  for (const s of childrenOf(xml.get("word/styles.xml"), "w:style")) {
    const id = s.attrs["w:styleId"]!;
    if (styles.has(id)) say(`style ${id} twice`);
    styles.set(id, s);
    const n = child(s, "w:name")!.attrs["w:val"]!.toLowerCase();
    if (names.has(n)) say(`style name "${n}" twice`);
    names.add(n);
    if (/[,;{}\\]/.test(n)) say(`style name "${n}" has a character Word reads as a separator`);
  }
  for (const [id, s] of styles) for (const k of ["w:basedOn", "w:next", "w:link"]) {
    const t = child(s, k)?.attrs["w:val"];
    if (t !== undefined && !styles.has(t)) say(`style ${id}: ${k} ${t} does not exist`);
    if (k === "w:basedOn" && t !== undefined && styles.get(t)?.attrs["w:type"] !== s.attrs["w:type"]) say(`style ${id} is based on a style of another type`);
  }
  const numbering = xml.get("word/numbering.xml");
  const abstracts = new Set<string>();
  for (const a of childrenOf(numbering, "w:abstractNum")) {
    const id = a.attrs["w:abstractNumId"]!;
    if (abstracts.has(id)) say(`abstractNum ${id} twice`);
    abstracts.add(id);
    childrenOf(a, "w:lvl").forEach((l, k) => l.attrs["w:ilvl"] !== String(k) && say(`abstractNum ${id}: level ${l.attrs["w:ilvl"]} at place ${k}`));
  }
  const nums = new Set<string>(["0"]);
  for (const n of childrenOf(numbering, "w:num")) {
    const id = n.attrs["w:numId"]!;
    if (nums.has(id)) say(`num ${id} twice`);
    nums.add(id);
    if (!abstracts.has(child(n, "w:abstractNumId")!.attrs["w:val"]!)) say(`num ${id} uses an abstractNum that does not exist`);
  }
  const nsids = [...walk(numbering ?? document)].filter((n) => n.name === "w:nsid").map((n) => n.attrs["w:val"]);
  if (new Set(nsids).size !== nsids.length) say("an nsid twice");
  for (const [name, r] of words) {
    for (const n of walk(r)) {
      const v = n.attrs["w:val"];
      const type = n.name === "w:pStyle" ? "paragraph" : n.name === "w:rStyle" ? "character" : n.name === "w:tblStyle" ? "table" : undefined;
      if (type && styles.get(v!)?.attrs["w:type"] !== type) say(`${name}: ${n.name} ${v} is no ${type} style`);
      if (n.name === "w:numId" && !nums.has(v!)) say(`${name}: numId ${v} does not exist`);
    }
  }

  // Ids and pairs over the parts that hold content.
  const stories = words.filter(([name]) => /\/(document|footnotes|header\d+|footer\d+)\.xml$/.test(name));
  const bookmarkIds = new Set<string>();
  const bookmarks = new Set<string>();
  const drawings = new Set<string>();
  const controls = new Set<string>();
  const once = (set: Set<string>, v: string, what: string) => {
    if (set.has(v)) say(`${what} ${v} twice`);
    set.add(v);
  };
  for (const [name, r] of stories) {
    const open = new Map<string, string>();
    for (const n of walk(r)) {
      if (n.name === "w:bookmarkStart") {
        once(bookmarkIds, n.attrs["w:id"]!, "bookmark id");
        once(bookmarks, n.attrs["w:name"]!.toLowerCase(), "bookmark");
        open.set(n.attrs["w:id"]!, n.attrs["w:name"]!);
      } else if (n.name === "w:bookmarkEnd" && !open.delete(n.attrs["w:id"]!)) say(`${name}: bookmark ${n.attrs["w:id"]} ends without a start`);
      else if (n.name === "wp:docPr") once(drawings, n.attrs.id!, "drawing id");
      else if (n.name === "w:id" ) once(controls, n.attrs["w:val"]!, "content control id");
    }
    for (const b of open.values()) say(`${name}: bookmark ${b} does not end`);
    checkFields(r, name, say);
    for (const n of walk(r)) {
      if (n.name === "w:tbl") checkTable(n, name, say);
      if (n.name === "w:tc" || n.name === "w:footnote" || n.name === "w:hdr" || n.name === "w:ftr") {
        const kids = childrenOf(n);
        if (kids[kids.length - 1]?.name !== "w:p") say(`${name}: <${n.name}> does not end in a paragraph`);
      }
      if (n.name === "w:sdtContent" && !childrenOf(n).length) say(`${name}: an empty content control`);
      if ((n.name === "w:t" || n.name === "m:t") && /^\s|\s$/.test(textOfXml(n)) && n.attrs["xml:space"] !== "preserve") say(`${name}: space lost at the edge of "${textOfXml(n).slice(0, 40)}"`);
    }
  }
  for (const [name, r] of stories) {
    for (const n of walk(r)) {
      if (n.attrs["w:anchor"] !== undefined && !bookmarks.has(n.attrs["w:anchor"].toLowerCase())) say(`${name}: a link to ${n.attrs["w:anchor"]}, which is no bookmark`);
      const m = n.name === "w:instrText" ? /^ (?:PAGE)?REF (\S+)/.exec(textOfXml(n)) : null;
      if (m && !bookmarks.has(m[1]!.toLowerCase())) say(`${name}: a reference to ${m[1]}, which is no bookmark`);
    }
  }
  const body = child(document, "w:body")!;
  const last = childrenOf(body);
  if (last[last.length - 1]?.name !== "w:sectPr") say("the body does not end in its section properties");
  if (last[last.length - 2]?.name !== "w:p") say("no paragraph before the section properties");

  // Notes: the two separators, then one note for each reference, in order.
  const notes = childrenOf(xml.get("word/footnotes.xml"), "w:footnote");
  const kinds = notes.map((n) => `${n.attrs["w:id"]}:${n.attrs["w:type"] ?? ""}`);
  if (kinds[0] !== "-1:separator" || kinds[1] !== "0:continuationSeparator") say("the footnotes do not start with their separators");
  const listed = kinds.slice(2).map((x) => x.split(":")[0]);
  const refs = [...walk(document)].filter((n) => n.name === "w:footnoteReference").map((n) => n.attrs["w:id"]);
  if (listed.join() !== refs.join()) say(`footnotes ${listed.join()} do not match their references ${refs.join()}`);
  return { problems, files, xml };
}

/** Fields begin, separate and end in order, within a story; and a field opened inside a hyperlink closes there. */
function checkFields(root: Xml, where: string, say: (m: string) => void): void {
  const stack: string[] = [];
  const visit = (n: Xml) => {
    const depth = stack.length;
    if (n.name === "w:fldChar") {
      const t = n.attrs["w:fldCharType"];
      if (t === "begin") stack.push("code");
      else if (t === "separate") {
        if (stack[stack.length - 1] !== "code") say(`${where}: a field separates twice or without a start`);
        stack[stack.length - 1] = "result";
      } else if (!stack.pop()) say(`${where}: a field ends without a start`);
    }
    if (n.name === "w:instrText" && stack[stack.length - 1] !== "code") say(`${where}: field code outside a field`);
    if (n.name === "w:t" && stack[stack.length - 1] === "code") say(`${where}: text in a field code`);
    for (const c of childrenOf(n)) visit(c);
    if (/^w:(hyperlink|tc|sdtContent|footnote)$/.test(n.name) && stack.length !== depth) say(`${where}: a field crosses the edge of <${n.name}>`);
  };
  visit(root);
  if (stack.length) say(`${where}: ${stack.length} fields do not end`);
}

/** Every row fills the grid, and a cell that continues one above has it above, in the same columns. */
function checkTable(t: Xml, where: string, say: (m: string) => void): void {
  const grid = childrenOf(child(t, "w:tblGrid"), "w:gridCol").length;
  if (grid > 63) say(`${where}: a table with ${grid} columns`);
  let above = new Map<number, number>();
  let headEnded = false;
  childrenOf(t, "w:tr").forEach((r, i) => {
    const now = new Map<number, number>();
    let col = 0;
    for (const c of childrenOf(r, "w:tc")) {
      const p = child(c, "w:tcPr");
      const span = Number(child(p, "w:gridSpan")?.attrs["w:val"] ?? 1);
      const merge = child(p, "w:vMerge");
      if (merge) {
        if (merge.attrs["w:val"] !== "restart" && above.get(col) !== span) say(`${where}: row ${i + 1} continues a cell that is not above it`);
        now.set(col, span);
      }
      col += span;
    }
    if (col !== grid) say(`${where}: row ${i + 1} has ${col} columns, the grid ${grid}`);
    above = now;
    const head = !!child(child(r, "w:trPr"), "w:tblHeader");
    if (head && headEnded) say(`${where}: a header row after a body row`);
    headEnded ||= !head;
  });
}

// ------------------------------------------------------------------ what Word would compute

const LETTERS = (n: number): string => (n < 1 ? "" : String.fromCharCode(65 + ((n - 1) % 26)).repeat(Math.floor((n - 1) / 26) + 1));

function roman(n: number): string {
  let out = "";
  for (const [v, s] of [[1000, "M"], [900, "CM"], [500, "D"], [400, "CD"], [100, "C"], [90, "XC"], [50, "L"], [40, "XL"], [10, "X"], [9, "IX"], [5, "V"], [4, "IV"], [1, "I"]] as const) for (; n >= v; n -= v) out += s;
  return out;
}

/**
 * Counts as Word does when all fields are updated (numbered paragraphs, SEQ, STYLEREF, REF), and
 * compares with the results stored in the file. Returns each difference: an empty list means the
 * numbers shown are the ones Word will show after "update all fields". Also the headings, with the
 * numbers Word gives them, and all the labels it prints before paragraphs.
 */
export function checkFieldResults(c: Checked): { problems: string[]; headings: { number: string; text: string }[]; labels: string[] } {
  const problems: string[] = [];
  const all: string[] = [];
  const outline: { number: string; text: string }[] = [];
  const styles = new Map(childrenOf(c.xml.get("word/styles.xml"), "w:style").map((s) => [s.attrs["w:styleId"]!, s]));
  const numbering = c.xml.get("word/numbering.xml");
  const abstracts = new Map(childrenOf(numbering, "w:abstractNum").map((a) => [a.attrs["w:abstractNumId"]!, a]));
  const nums = new Map(childrenOf(numbering, "w:num").map((n) => [n.attrs["w:numId"]!, n]));
  const val = (n: Xml | undefined, name: string) => child(n, name)?.attrs["w:val"];
  const counters = new Map<string, number[]>();
  const started = new Set<string>();

  /** The number Word prints before a paragraph, and the paragraph's built-in heading level. */
  const numberOf = (p: Xml): { label: string; heading: number; title: boolean } => {
    const pPr = child(p, "w:pPr");
    const id = val(pPr, "w:pStyle");
    const name = val(styles.get(id ?? ""), "w:name") ?? "";
    const heading = Number(/^heading (\d)$/.exec(name)?.[1] ?? 0);
    const title = /^heading \d/i.test(name);
    const chain = [pPr];
    for (let x = styles.get(id ?? ""), k = 0; x && k < 12; x = styles.get(val(x, "w:basedOn") ?? ""), k++) chain.push(child(x, "w:pPr"));
    const numbers = chain.map((x) => child(x, "w:numPr"));
    const num = numbers.map((x) => val(x, "w:numId")).find((x) => x !== undefined);
    const level = numbers.map((x) => val(x, "w:ilvl")).find((x) => x !== undefined);
    if (!num || num === "0") return { label: "", heading, title };
    const n = nums.get(num)!;
    const abstract = val(n, "w:abstractNumId")!;
    const at = Number(level ?? 0);
    const levels = childrenOf(abstracts.get(abstract), "w:lvl");
    const count = counters.get(abstract) ?? new Array<number>(9).fill(0);
    counters.set(abstract, count);
    if (!started.has(num)) {
      started.add(num);
      for (const o of childrenOf(n, "w:lvlOverride")) count[Number(o.attrs["w:ilvl"])] = Number(val(o, "w:startOverride")) - 1;
    }
    for (let k = 0; k < at; k++) if (!count[k] && child(levels[k], "w:numFmt")?.attrs["w:val"] !== "none") count[k] = Number(val(levels[k], "w:start"));
    count[at]!++;
    count.fill(0, at + 1);
    const label = (val(levels[at], "w:lvlText") ?? "").replace(/%(\d)/g, (_, d: string) => {
      const v = count[Number(d) - 1]!;
      const format = val(levels[Number(d) - 1], "w:numFmt") ?? "";
      const text = format.endsWith("Letter") ? LETTERS(v) : format.endsWith("Roman") ? roman(v) : String(v);
      return format.startsWith("lower") ? text.toLowerCase() : text;
    });
    all.push(label);
    return { label, heading, title };
  };

  const seq = new Map<string, number>();
  const seqAt = new Map<string, number[]>();
  const headings = new Array<number>(10).fill(0);
  const labels = new Array<string>(10).fill("");
  const bookmarks = new Map<string, { text: string; label: string }>();
  const refs: { where: string; code: string; shown: string }[] = [];
  for (const part of ["word/document.xml", "word/footnotes.xml"]) {
    const root = c.xml.get(part);
    if (!root) continue;
    for (const p of walk(root)) {
      if (p.name !== "w:p") continue;
      const { label, heading, title } = numberOf(p);
      if (title) outline.push({ number: label, text: childrenOf(p).filter((k) => k.name !== "w:pPr").map(textOfXml).join("") });
      if (heading) {
        headings[heading]!++;
        labels[heading] = label.replace(/\.+$/, "");
      }
      const fields: { code: string; shown: string }[] = [];
      const open = new Map<string, { name: string; text: string }>();
      const visit = (n: Xml) => {
        if (n.name === "w:bookmarkStart") open.set(n.attrs["w:id"]!, { name: n.attrs["w:name"]!, text: "" });
        else if (n.name === "w:bookmarkEnd") {
          const b = open.get(n.attrs["w:id"]!);
          open.delete(n.attrs["w:id"]!);
          if (b) bookmarks.set(b.name, { text: b.text, label });
        } else if (n.name === "w:instrText") {
          const f = fields[fields.length - 1];
          if (f) f.code += textOfXml(n);
        } else if (n.name === "w:t") {
          const t = textOfXml(n);
          for (const f of fields) f.shown += t;
          for (const b of open.values()) b.text += t;
        } else if (n.name === "w:fldChar") {
          if (n.attrs["w:fldCharType"] === "begin") fields.push({ code: "", shown: "" });
          else if (n.attrs["w:fldCharType"] === "end") {
            const f = fields.pop();
            if (f) done(f.code.trim(), f.shown);
          }
        } else if (n.name !== "w:p" || n === p) for (const k of childrenOf(n)) if (k.name !== "w:p") visit(k);
      };
      const done = (code: string, shown: string) => {
        const [kind, name] = code.split(/\s+/);
        if (kind === "SEQ") {
          const reset = /\\r (\d+)/.exec(code);
          const level = Number(/\\s (\d)/.exec(code)?.[1] ?? 0);
          const seen = seqAt.get(name!) ?? [];
          let v = (seq.get(name!) ?? 0) + 1;
          if (level && (seen[level] ?? 0) !== headings[level]) v = 1;
          if (reset) v = Number(reset[1]);
          seq.set(name!, v);
          seqAt.set(name!, [...headings]);
          if (String(v) !== shown) problems.push(`${code}: ${shown} in the file, ${v} by Word`);
        } else if (kind === "STYLEREF") {
          if (labels[Number(name)] !== shown) problems.push(`${code}: ${shown} in the file, ${labels[Number(name)]} by Word`);
        } else if (kind === "REF") refs.push({ where: part, code, shown });
      };
      visit(p);
    }
  }
  for (const r of refs) {
    const b = bookmarks.get(r.code.split(/\s+/)[1]!);
    const v = r.code.includes("\\n") ? b?.label.replace(/\.+$/, "") : b?.text;
    if (v !== r.shown) problems.push(`${r.where}: ${r.code}: ${r.shown} in the file, ${v} by Word`);
  }
  return { problems, headings: outline, labels: all };
}
