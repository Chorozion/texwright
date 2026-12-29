/**
 * Checks a .pptx the way PowerPoint does when it opens one, from ECMA-376: every part named and
 * typed, every relationship leading somewhere, every element known, in the order its schema's
 * sequence demands, with attributes in range, and the chain of slides, layouts, master, themes
 * and notes whole. Charts are read against their workbook.
 *
 * It knows the elements the writer uses and no others: an element it has no rule for is an error,
 * so a new one has to be added here, on purpose. It is no general schema validator.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import { type El, OfficePackage, type Relationship } from "./pptx-read.js";

// ------------------------------------------------------------------ content models

const FILL = "(a:noFill|a:solidFill|a:gradFill|a:blipFill|a:pattFill|a:grpFill)";
const COLOR = "(a:srgbClr|a:schemeClr|a:prstClr|a:sysClr)";
const MODS = "(a:satMod|a:lumMod|a:lumOff|a:alpha)*";
const PARA = "a:lnSpc? a:spcBef? a:spcAft? (a:buClrTx|a:buClr)? (a:buSzTx|a:buSzPct|a:buSzPts)? (a:buFontTx|a:buFont)? (a:buNone|a:buAutoNum|a:buChar|a:buBlip)? a:tabLst? a:defRPr? a:extLst?";
const RUN = `a:ln? ${FILL}? (a:effectLst|a:effectDag)? a:highlight? (a:uLnTx|a:uLn)? (a:uFillTx|a:uFill)? a:latin? a:ea? a:cs? a:sym? a:hlinkClick? a:hlinkMouseOver? a:rtl? a:extLst?`;
const LINE = `${FILL}? (a:prstDash|a:custDash)? (a:round|a:bevel|a:miter)? a:headEnd? a:tailEnd? a:extLst?`;
const LEVELS = [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `a:lvl${n}pPr?`).join(" ");
const SP_PR = `a:xfrm? (a:custGeom|a:prstGeom)? ${FILL}? a:ln? (a:effectLst|a:effectDag)? a:scene3d? a:sp3d? a:extLst?`;
const SHAPES = "(p:sp|p:pic|p:graphicFrame|p:cxnSp|p:grpSp|mc:AlternateContent)*";
const BODY = "a:bodyPr a:lstStyle? a:p+";
const LABELS = "(c:delete|(c:numFmt? c:spPr? c:txPr? c:dLblPos? c:showLegendKey? c:showVal? c:showCatName? c:showSerName? c:showPercent? c:showBubbleSize? c:separator? c:showLeaderLines?))";
const SER = "c:idx c:order c:tx? c:spPr?";
const AXIS = "c:axId c:scaling c:delete? c:axPos c:majorGridlines? c:minorGridlines? c:title? c:numFmt? c:majorTickMark? c:minorTickMark? c:tickLblPos? c:spPr? c:txPr? c:crossAx (c:crosses|c:crossesAt)?";

/** What may be inside an element, in order: names with ?, * and +, and (a|b) groups. "" is empty; "#" is text. */
const MODEL: Record<string, string> = {
  // package
  "rel:Relationships": "rel:Relationship*", "rel:Relationship": "", "ct:Types": "ct:Default* ct:Override*", "ct:Default": "", "ct:Override": "",
  // text
  "p:txBody": BODY, "a:txBody": BODY,
  "a:bodyPr": "a:prstTxWarp? (a:noAutofit|a:normAutofit|a:spAutoFit)? a:scene3d? a:sp3d? a:flatTx? a:extLst?",
  "a:normAutofit": "", "a:lstStyle": `a:defPPr? ${LEVELS} a:extLst?`,
  "a:p": "a:pPr? (a:r|a:br|a:fld|a14:m)* a:endParaRPr?",
  "a:pPr": PARA, "a:defPPr": PARA, ...Object.fromEntries([1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => [`a:lvl${n}pPr`, PARA])),
  "a:lnSpc": "(a:spcPct|a:spcPts)", "a:spcBef": "(a:spcPct|a:spcPts)", "a:spcAft": "(a:spcPct|a:spcPts)", "a:spcPct": "", "a:spcPts": "",
  "a:buClr": COLOR, "a:buFont": "", "a:buNone": "", "a:buAutoNum": "", "a:buChar": "",
  "a:r": "a:rPr? a:t", "a:br": "a:rPr?", "a:fld": "a:rPr? a:pPr? a:t?", "a:t": "#",
  "a:rPr": RUN, "a:defRPr": RUN, "a:endParaRPr": RUN,
  "a:latin": "", "a:ea": "", "a:cs": "", "a:highlight": COLOR, "a:hlinkClick": "a:snd? a:extLst?", "ahyp:hlinkClr": "",
  // colours, lines, geometry
  "a:solidFill": `${COLOR}?`, "a:noFill": "", "a:srgbClr": MODS, "a:schemeClr": MODS, "a:prstClr": MODS, "a:satMod": "", "a:lumMod": "", "a:lumOff": "", "a:alpha": "",
  "a:ln": LINE, "a:lnL": LINE, "a:lnR": LINE, "a:lnT": LINE, "a:lnB": LINE, "a:prstDash": "", "a:miter": "", "a:round": "",
  "a:xfrm": "a:off? a:ext? a:chOff? a:chExt?", "p:xfrm": "a:off? a:ext?", "a:off": "", "a:chOff": "", "a:chExt": "", "a:prstGeom": "a:avLst?", "a:avLst": "a:gd*", "a:gd": "",
  "a:extLst": "a:ext*", "p:extLst": "p:ext*", "p:ext": "p14:sectionLst", "a:effectLst": "",
  // shapes
  "p:sp": "p:nvSpPr p:spPr p:style? p:txBody? p:extLst?", "p:nvSpPr": "p:cNvPr p:cNvSpPr p:nvPr", "p:cNvPr": "a:hlinkClick? a:hlinkHover? a:extLst?", "p:cNvSpPr": "a:spLocks? a:extLst?", "a:spLocks": "",
  "p:nvPr": "p:ph?", "p:ph": "", "p:spPr": SP_PR, "c:spPr": SP_PR, "adec:decorative": "",
  "p:cxnSp": "p:nvCxnSpPr p:spPr p:style?", "p:nvCxnSpPr": "p:cNvPr p:cNvCxnSpPr p:nvPr", "p:cNvCxnSpPr": "",
  "p:pic": "p:nvPicPr p:blipFill p:spPr p:style?", "p:nvPicPr": "p:cNvPr p:cNvPicPr p:nvPr", "p:cNvPicPr": "a:picLocks?", "a:picLocks": "", "p:blipFill": "a:blip? a:srcRect? (a:tile|a:stretch)?", "a:blip": "a:extLst?", "a:srcRect": "", "a:stretch": "a:fillRect?", "a:fillRect": "", "asvg:svgBlip": "",
  "p:graphicFrame": "p:nvGraphicFramePr p:xfrm a:graphic", "p:nvGraphicFramePr": "p:cNvPr p:cNvGraphicFramePr p:nvPr", "p:cNvGraphicFramePr": "a:graphicFrameLocks?", "a:graphicFrameLocks": "", "a:graphic": "a:graphicData", "a:graphicData": "(a:tbl|c:chart)",
  "a:tbl": "a:tblPr? a:tblGrid a:tr*", "a:tblPr": `${FILL}? (a:tableStyle|a:tableStyleId)?`, "a:tableStyleId": "#", "a:tblGrid": "a:gridCol*", "a:gridCol": "", "a:tr": "a:tc*", "a:tc": "a:txBody? a:tcPr?", "a:tcPr": `a:lnL? a:lnR? a:lnT? a:lnB? a:lnTlToBr? a:lnBlToTr? a:cell3D? ${FILL}?`,
  "mc:AlternateContent": "mc:Choice+ mc:Fallback?", "mc:Choice": "(p:sp|p:graphicFrame)", "mc:Fallback": "(p:sp|p:graphicFrame|p:pic)", "a14:m": "(m:oMath|m:oMathPara)",
  // slides
  "p:cSld": "p:bg? p:spTree p:extLst?", "p:bg": "(p:bgPr|p:bgRef)", "p:bgPr": `${FILL} (a:effectLst|a:effectDag)?`, "p:spTree": `p:nvGrpSpPr p:grpSpPr ${SHAPES}`, "p:nvGrpSpPr": "p:cNvPr p:cNvGrpSpPr p:nvPr", "p:cNvGrpSpPr": "", "p:grpSpPr": "a:xfrm?",
  "p:sld": "p:cSld p:clrMapOvr? p:transition? p:timing?", "p:clrMapOvr": "(a:masterClrMapping|a:overrideClrMapping)", "a:masterClrMapping": "", "a:overrideClrMapping": "",
  "p:sldLayout": "p:cSld p:clrMapOvr? p:transition? p:timing? p:hf?", "p:sldMaster": "p:cSld p:clrMap p:sldLayoutIdLst? p:transition? p:timing? p:hf? p:txStyles?", "p:clrMap": "", "p:sldLayoutIdLst": "p:sldLayoutId*", "p:sldLayoutId": "", "p:hf": "",
  "p:txStyles": "p:titleStyle? p:bodyStyle? p:otherStyle?", ...Object.fromEntries(["p:titleStyle", "p:bodyStyle", "p:otherStyle", "p:notesStyle", "p:defaultTextStyle"].map((n) => [n, `a:defPPr? ${LEVELS}`])),
  "p:notes": "p:cSld p:clrMapOvr?", "p:notesMaster": "p:cSld p:clrMap p:hf? p:notesStyle?",
  // presentation
  "p:presentation": "p:sldMasterIdLst? p:notesMasterIdLst? p:handoutMasterIdLst? p:sldIdLst? p:sldSz? p:notesSz p:defaultTextStyle? p:extLst?",
  "p:sldMasterIdLst": "p:sldMasterId*", "p:sldMasterId": "", "p:notesMasterIdLst": "p:notesMasterId?", "p:notesMasterId": "", "p:sldIdLst": "p:sldId*", "p:sldId": "", "p:sldSz": "", "p:notesSz": "",
  "p14:sectionLst": "p14:section+", "p14:section": "p14:sldIdLst", "p14:sldIdLst": "p14:sldId*", "p14:sldId": "",
  "p:presentationPr": "", "p:viewPr": "p:normalViewPr? p:slideViewPr? p:outlineViewPr? p:notesTextViewPr? p:sorterViewPr? p:notesViewPr? p:gridSpacing?", "p:normalViewPr": "p:restoredLeft p:restoredTop", "p:restoredLeft": "", "p:restoredTop": "", "p:slideViewPr": "p:cSldViewPr", "p:cSldViewPr": "p:cViewPr p:guideLst?", "p:cViewPr": "p:scale p:origin", "p:scale": "a:sx a:sy", "a:sx": "", "a:sy": "", "p:origin": "", "p:guideLst": "", "p:notesTextViewPr": "p:cViewPr", "p:gridSpacing": "",
  // theme
  "a:theme": "a:themeElements a:objectDefaults? a:extraClrSchemeLst?", "a:themeElements": "a:clrScheme a:fontScheme a:fmtScheme", "a:clrScheme": "a:dk1 a:lt1 a:dk2 a:lt2 a:accent1 a:accent2 a:accent3 a:accent4 a:accent5 a:accent6 a:hlink a:folHlink",
  ...Object.fromEntries(["dk1", "lt1", "dk2", "lt2", "accent1", "accent2", "accent3", "accent4", "accent5", "accent6", "hlink", "folHlink"].map((n) => [`a:${n}`, COLOR])),
  "a:fontScheme": "a:majorFont a:minorFont", "a:majorFont": "a:latin a:ea a:cs", "a:minorFont": "a:latin a:ea a:cs", "a:fmtScheme": "a:fillStyleLst a:lnStyleLst a:effectStyleLst a:bgFillStyleLst",
  "a:fillStyleLst": `${FILL} ${FILL} ${FILL}+`, "a:bgFillStyleLst": `${FILL} ${FILL} ${FILL}+`, "a:lnStyleLst": "a:ln a:ln a:ln+", "a:effectStyleLst": "a:effectStyle a:effectStyle a:effectStyle+", "a:effectStyle": "a:effectLst", "a:objectDefaults": "", "a:extraClrSchemeLst": "",
  "a:tblStyleLst": "a:tblStyle*", "a:tblStyle": "a:tblBg? a:wholeTbl? a:band1H? a:band2H? a:band1V? a:band2V? a:lastCol? a:firstCol? a:lastRow? a:seCell? a:swCell? a:firstRow? a:neCell? a:nwCell?",
  ...Object.fromEntries(["wholeTbl", "band1H", "band2H", "lastCol", "firstCol", "lastRow", "firstRow"].map((n) => [`a:${n}`, "a:tcTxStyle? a:tcStyle?"])),
  "a:tcTxStyle": `(a:font|a:fontRef)? ${COLOR}?`, "a:fontRef": `${COLOR}?`, "a:tcStyle": "a:tcBdr? (a:fill|a:fillRef)? a:cell3D?", "a:tcBdr": "a:left? a:right? a:top? a:bottom? a:insideH? a:insideV?", ...Object.fromEntries(["left", "right", "top", "bottom", "insideH", "insideV"].map((n) => [`a:${n}`, "(a:ln|a:lnRef)"])), "a:fill": FILL,
  // charts
  "c:chartSpace": "c:date1904? c:lang? c:roundedCorners? c:style? c:clrMapOvr? c:chart c:spPr? c:txPr? c:externalData?", "c:externalData": "c:autoUpdate?",
  "c:chart": "c:title? c:autoTitleDeleted? c:plotArea c:legend? c:plotVisOnly? c:dispBlanksAs?", "c:title": "c:tx? c:layout? c:overlay? c:spPr? c:txPr?", "c:rich": BODY, "c:txPr": BODY, "c:layout": "",
  "c:plotArea": "c:layout? (c:barChart|c:lineChart|c:areaChart|c:pieChart|c:doughnutChart|c:scatterChart)+ (c:catAx|c:valAx)* c:spPr?", "c:legend": "c:legendPos? c:layout? c:overlay? c:spPr? c:txPr?",
  "c:barChart": "c:barDir c:grouping? c:varyColors? c:ser* c:dLbls? c:gapWidth? c:overlap? c:axId c:axId", "c:lineChart": "c:grouping c:varyColors? c:ser* c:dLbls? c:marker? c:smooth? c:axId c:axId", "c:areaChart": "c:grouping? c:varyColors? c:ser* c:dLbls? c:axId c:axId", "c:pieChart": "c:varyColors? c:ser* c:dLbls? c:firstSliceAng?", "c:doughnutChart": "c:varyColors? c:ser* c:dLbls? c:firstSliceAng? c:holeSize?", "c:scatterChart": "c:scatterStyle c:varyColors? c:ser* c:dLbls? c:axId c:axId",
  "c:dPt": "c:idx c:invertIfNegative? c:marker? c:bubble3D? c:explosion? c:spPr?", "c:dLbls": LABELS, "c:tx": "(c:strRef|c:rich)", "c:strRef": "c:f c:strCache?", "c:numRef": "c:f c:numCache?", "c:f": "#", "c:strCache": "c:ptCount? c:pt*", "c:numCache": "c:formatCode? c:ptCount? c:pt*", "c:formatCode": "#", "c:pt": "c:v", "c:v": "#", "c:cat": "(c:strRef|c:numRef)", "c:val": "c:numRef", "c:xVal": "(c:strRef|c:numRef)", "c:yVal": "c:numRef",
  "c:catAx": `${AXIS} c:auto? c:lblAlgn? c:lblOffset? c:noMultiLvlLbl?`, "c:valAx": `${AXIS} c:crossBetween? c:majorUnit? c:minorUnit?`, "c:scaling": "c:logBase? c:orientation? c:max? c:min?", "c:majorGridlines": "c:spPr?", "c:numFmt": "",
  ...Object.fromEntries("date1904 lang roundedCorners autoUpdate autoTitleDeleted overlay legendPos plotVisOnly dispBlanksAs barDir grouping varyColors gapWidth overlap axId firstSliceAng holeSize scatterStyle idx order invertIfNegative bubble3D explosion smooth symbol size showLegendKey showVal showCatName showSerName showPercent showBubbleSize dLblPos ptCount orientation max min delete axPos majorTickMark minorTickMark tickLblPos crossAx crosses auto lblAlgn lblOffset noMultiLvlLbl crossBetween".split(" ").map((n) => [`c:${n}`, ""])),
  // workbook
  "s:workbook": "s:sheets", "s:sheets": "s:sheet+", "s:sheet": "", "s:worksheet": "s:dimension? s:sheetViews? s:sheetFormatPr? s:cols? s:sheetData", "s:dimension": "", "s:sheetViews": "s:sheetView+", "s:sheetView": "", "s:sheetFormatPr": "", "s:cols": "s:col+", "s:col": "", "s:sheetData": "s:row*", "s:row": "s:c*", "s:c": "s:v?", "s:v": "#",
  "s:styleSheet": "s:numFmts? s:fonts s:fills s:borders s:cellStyleXfs s:cellXfs s:cellStyles", "s:numFmts": "s:numFmt+", "s:numFmt": "", "s:fonts": "s:font+", "s:font": "s:sz s:name s:family", "s:sz": "", "s:name": "", "s:family": "", "s:fills": "s:fill+", "s:fill": "s:patternFill", "s:patternFill": "", "s:borders": "s:border+", "s:border": "s:left s:right s:top s:bottom s:diagonal", "s:left": "", "s:right": "", "s:top": "", "s:bottom": "", "s:diagonal": "", "s:cellStyleXfs": "s:xf+", "s:cellXfs": "s:xf+", "s:xf": "", "s:cellStyles": "s:cellStyle+", "s:cellStyle": "", "s:sst": "s:si*", "s:si": "s:t", "s:t": "#",
};

/** Elements whose content depends on where they are. */
function modelOf(e: El): string | undefined {
  if (e.name === "a:ext") return e.parent?.name === "a:extLst" ? "(asvg:svgBlip|adec:decorative|ahyp:hlinkClr)" : "";
  if (e.name === "c:marker") return e.parent?.name === "c:lineChart" ? "" : "c:symbol? c:size? c:spPr?";
  if (e.name === "c:chart" && e.parent?.name === "a:graphicData") return "";
  if (e.name === "c:ser") {
    const tail = { "c:barChart": "c:invertIfNegative? c:dPt* c:dLbls? c:cat? c:val?", "c:lineChart": "c:marker? c:dPt* c:dLbls? c:cat? c:val? c:smooth?", "c:areaChart": "c:dPt* c:dLbls? c:cat? c:val?", "c:pieChart": "c:explosion? c:dPt* c:dLbls? c:cat? c:val?", "c:doughnutChart": "c:explosion? c:dPt* c:dLbls? c:cat? c:val?", "c:scatterChart": "c:marker? c:dPt* c:dLbls? c:xVal? c:yVal? c:smooth?" }[e.parent!.name];
    return tail && `${SER} ${tail}`;
  }
  return MODEL[e.name];
}

const compiled = new Map<string, RegExp>();

function matcher(model: string): RegExp {
  let r = compiled.get(model);
  if (!r) compiled.set(model, (r = new RegExp(`^${model.replace(/[\w]+:[\w]+/g, (n) => `(?:${n};)`).replace(/\s+/g, "").replace(/\((?!\?)/g, "(?:")}$`)));
  return r;
}

// ------------------------------------------------------------------ attributes

type Check = (v: string) => boolean;
const int = (lo: number, hi: number): Check => (v) => /^-?\d+$/.test(v) && Number(v) >= lo && Number(v) <= hi;
const oneOf = (list: string): Check => {
  const set = new Set(list.split(" "));
  return (v) => set.has(v);
};
const any: Check = () => true;
const some: Check = (v) => v.length > 0;
const bool = oneOf("0 1 true false");
const coord = int(-2147483647, 2147483647);
const length = int(0, 2147483647);
const inset = int(-51206400, 51206400);
const id = int(1, 2147483647);
const guidOk: Check = (v) => /^\{[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}\}$/.test(v);
const slots = oneOf("dk1 lt1 dk2 lt2 accent1 accent2 accent3 accent4 accent5 accent6 hlink folHlink");
const MAP = Object.fromEntries("bg1! tx1! bg2! tx2! accent1! accent2! accent3! accent4! accent5! accent6! hlink! folHlink!".split(" ").map((k) => [k, slots]));
const SCHEMES = ["alphaLc", "alphaUc", "arabic", "romanLc", "romanUc"].flatMap((a) => ["ParenBoth", "ParenR", "Period"].map((b) => a + b)).join(" ");
const RPR = { lang: (v: string) => /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(v), sz: int(100, 400000), b: bool, i: bool, u: oneOf("none sng dbl"), strike: oneOf("noStrike sngStrike dblStrike"), kern: int(0, 400000), cap: oneOf("none small all"), baseline: int(-100000, 100000), noProof: bool };
const PPR = { marL: int(0, 51206400), marR: int(0, 51206400), lvl: int(0, 8), indent: inset, algn: oneOf("l ctr r just dist"), defTabSz: length, rtl: bool, eaLnBrk: bool, latinLnBrk: bool, hangingPunct: bool };
const LN = { w: int(0, 20116800), cap: oneOf("rnd sq flat"), cmpd: oneOf("sng dbl"), algn: oneOf("ctr in") };
const LOCKS = { noGrp: bool, noRot: bool, noChangeAspect: bool };
const val = (c: Check): Record<string, Check> => ({ "val!": c });
const pctMod = val(int(0, 2147483647));

/** Attributes by element; a name ending in ! must be there. Anything not listed is an error. */
const ATTRS: Record<string, Record<string, Check>> = {
  "rel:Relationship": { "Id!": some, "Type!": some, "Target!": some, TargetMode: oneOf("External") }, "ct:Default": { "Extension!": some, "ContentType!": some }, "ct:Override": { "PartName!": (v) => v.startsWith("/"), "ContentType!": some },
  "a:off": { "x!": coord, "y!": coord }, "a:chOff": { "x!": coord, "y!": coord }, "a:chExt": { "cx!": length, "cy!": length }, "p:origin": { "x!": coord, "y!": coord },
  "a:bodyPr": { vert: oneOf("horz"), wrap: oneOf("none square"), lIns: coord, tIns: coord, rIns: coord, bIns: coord, rtlCol: bool, anchor: oneOf("t ctr b"), rot: coord }, "a:normAutofit": { fontScale: int(1000, 100000), lnSpcReduction: int(0, 13200000) },
  "a:rPr": RPR, "a:defRPr": RPR, "a:endParaRPr": RPR, "a:pPr": PPR, "a:defPPr": PPR, ...Object.fromEntries([1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => [`a:lvl${n}pPr`, PPR])),
  "a:spcPct": val(int(0, 13200000)), "a:spcPts": val(int(0, 158400)), "a:buFont": { "typeface!": some }, "a:buAutoNum": { "type!": oneOf(SCHEMES), startAt: int(1, 32767) }, "a:buChar": { "char!": some },
  "a:fld": { "id!": guidOk, type: some }, "a:latin": { "typeface!": some, panose: (v) => /^[0-9A-F]{20}$/.test(v), pitchFamily: int(-128, 127), charset: int(-128, 127) }, "a:ea": { "typeface!": any }, "a:cs": { "typeface!": any },
  "a:hlinkClick": { "r:id!": some, action: oneOf("ppaction://hlinksldjump") }, "ahyp:hlinkClr": val(oneOf("tx")),
  "a:srgbClr": val((v) => /^[0-9A-F]{6}$/.test(v)), "a:schemeClr": val(oneOf("bg1 tx1 bg2 tx2 accent1 accent2 accent3 accent4 accent5 accent6 hlink folHlink phClr dk1 lt1 dk2 lt2")), "a:prstClr": val(oneOf("black white")), "a:satMod": pctMod, "a:lumMod": pctMod, "a:lumOff": val(int(-100000, 100000)), "a:alpha": val(int(0, 100000)),
  "a:ln": LN, "a:lnL": LN, "a:lnR": LN, "a:lnT": LN, "a:lnB": LN, "a:prstDash": val(oneOf("solid dash dot sysDash sysDot")), "a:miter": { "lim!": length },
  "a:prstGeom": { "prst!": oneOf("rect roundRect ellipse line") }, "a:gd": { "name!": oneOf("adj"), "fmla!": (v) => /^val \d+$/.test(v) && Number(v.slice(4)) <= 50000 },
  "p:cNvPr": { "id!": id, "name!": any, descr: some, title: some }, "p:cNvSpPr": { txBox: bool }, "a:spLocks": LOCKS, "a:picLocks": LOCKS, "a:graphicFrameLocks": LOCKS, "adec:decorative": val(bool),
  "p:ph": { type: oneOf("title body ctrTitle subTitle dt sldNum ftr hdr obj chart tbl pic sldImg"), sz: oneOf("full half quarter"), idx: int(0, 4294967295) },
  "a:blip": { "r:embed!": some }, "asvg:svgBlip": { "r:embed!": some }, "a:srcRect": { l: int(0, 100000), t: int(0, 100000), r: int(0, 100000), b: int(0, 100000) }, "a:graphicData": { "uri!": oneOf("http://schemas.openxmlformats.org/drawingml/2006/table http://schemas.openxmlformats.org/drawingml/2006/chart") },
  "a:tblPr": { firstRow: bool, bandRow: bool }, "a:gridCol": { "w!": length }, "a:tr": { "h!": length }, "a:tc": { rowSpan: int(2, 1e6), gridSpan: int(2, 1e6), hMerge: bool, vMerge: bool }, "a:tcPr": { marL: coord, marR: coord, marT: coord, marB: coord, anchor: oneOf("t ctr b") },
  "mc:Choice": { "Requires!": oneOf("a14") }, "p:cSld": { name: some }, "p:sldLayout": { type: oneOf("title obj secHead twoObj twoTxTwoObj titleOnly blank picTx objTx tbl chart"), preserve: bool, userDrawn: bool, showMasterSp: bool },
  "a:overrideClrMapping": MAP, "p:clrMap": MAP, "p:hf": { sldNum: bool, hdr: bool, ftr: bool, dt: bool },
  "p:presentation": { saveSubsetFonts: bool, autoCompressPictures: bool }, "p:sldMasterId": { "id!": int(2147483648, 4294967295), "r:id!": some }, "p:sldLayoutId": { "id!": int(2147483648, 4294967295), "r:id!": some }, "p:sldId": { "id!": int(256, 2147483647), "r:id!": some }, "p:notesMasterId": { "r:id!": some },
  "p:sldSz": { "cx!": int(914400, 51206400), "cy!": int(914400, 51206400), type: oneOf("screen4x3 screen16x9 custom") }, "p:notesSz": { "cx!": length, "cy!": length }, "p14:section": { "name!": some, "id!": guidOk }, "p14:sldId": { "id!": int(256, 2147483647) }, "p:ext": { "uri!": guidOk },
  "p:restoredLeft": { "sz!": int(0, 100000) }, "p:restoredTop": { "sz!": int(0, 100000) }, "p:cSldViewPr": { snapToGrid: bool }, "p:cViewPr": { varScale: bool }, "a:sx": { "n!": id, "d!": id }, "a:sy": { "n!": id, "d!": id }, "p:gridSpacing": { "cx!": length, "cy!": length },
  "a:theme": { name: some }, "a:clrScheme": { "name!": some }, "a:fontScheme": { "name!": some }, "a:fmtScheme": { name: some }, "a:tblStyleLst": { "def!": guidOk }, "a:tblStyle": { "styleId!": guidOk, "styleName!": some }, "a:tcTxStyle": { b: oneOf("on off def"), i: oneOf("on off def") }, "a:fontRef": { "idx!": oneOf("major minor none") },
  "c:chart": { "r:id": some }, "c:externalData": { "r:id!": some }, "c:pt": { "idx!": int(0, 1e9) }, "c:numFmt": { "formatCode!": some, sourceLinked: bool },
  ...Object.fromEntries("date1904 roundedCorners autoUpdate autoTitleDeleted overlay plotVisOnly varyColors invertIfNegative bubble3D smooth showLegendKey showVal showCatName showSerName showPercent showBubbleSize delete auto noMultiLvlLbl marker".split(" ").map((n) => [`c:${n}`, val(bool)])),
  "c:lang": val(some), "c:legendPos": val(oneOf("b tr l r t")), "c:dispBlanksAs": val(oneOf("span gap zero")), "c:barDir": val(oneOf("bar col")), "c:grouping": val(oneOf("percentStacked clustered standard stacked")), "c:gapWidth": val(int(0, 500)), "c:overlap": val(int(-100, 100)), "c:axId": val(int(0, 4294967295)), "c:crossAx": val(int(0, 4294967295)), "c:firstSliceAng": val(int(0, 360)), "c:holeSize": val(int(1, 90)), "c:scatterStyle": val(oneOf("none line lineMarker marker smooth smoothMarker")), "c:idx": val(int(0, 1e6)), "c:order": val(int(0, 1e6)), "c:symbol": val(oneOf("circle dash diamond dot none plus square star triangle x auto")), "c:size": val(int(2, 72)), "c:dLblPos": val(oneOf("bestFit b ctr inBase inEnd l outEnd r t")), "c:ptCount": val(int(0, 1e9)), "c:orientation": val(oneOf("maxMin minMax")), "c:max": val((v) => Number.isFinite(Number(v))), "c:min": val((v) => Number.isFinite(Number(v))), "c:axPos": val(oneOf("b l r t")), "c:majorTickMark": val(oneOf("cross in none out")), "c:minorTickMark": val(oneOf("cross in none out")), "c:tickLblPos": val(oneOf("high low nextTo none")), "c:crosses": val(oneOf("autoZero max min")), "c:lblAlgn": val(oneOf("ctr l r")), "c:lblOffset": val(int(0, 1000)), "c:crossBetween": val(oneOf("between midCat")),
  "s:sheet": { "name!": (v) => v.length > 0 && v.length <= 31, "sheetId!": id, "r:id!": some }, "s:dimension": { "ref!": some }, "s:sheetView": { "workbookViewId!": any }, "s:sheetFormatPr": { "defaultRowHeight!": any }, "s:col": { "min!": id, "max!": id, width: any, customWidth: bool }, "s:row": { r: int(1, 1048576) }, "s:c": { "r!": (v) => /^[A-Z]{1,3}[1-9]\d*$/.test(v), s: int(0, 65535), t: oneOf("s n b str") }, "s:t": { "xml:space": oneOf("preserve") }, "s:sst": { count: any, uniqueCount: any },
  "s:numFmts": { count: any }, "s:numFmt": { "numFmtId!": int(164, 65535), "formatCode!": some }, "s:fonts": { count: any }, "s:sz": { "val!": any }, "s:name": { "val!": any }, "s:family": { "val!": any }, "s:fills": { count: any }, "s:patternFill": { "patternType!": any }, "s:borders": { count: any }, "s:cellStyleXfs": { count: any }, "s:cellXfs": { count: any }, "s:xf": { numFmtId: any, fontId: any, fillId: any, borderId: any, xfId: any, applyNumberFormat: bool }, "s:cellStyles": { count: any }, "s:cellStyle": { "name!": any, "xfId!": any, builtinId: any },
};

function attrsOf(e: El): Record<string, Check> {
  if (e.name === "a:ext") return e.parent?.name === "a:extLst" ? { "uri!": guidOk } : { "cx!": length, "cy!": length };
  if (e.name === "c:marker" && e.parent?.name !== "c:lineChart") return {};
  return ATTRS[e.name] ?? {};
}

function checkElement(e: El, where: string, out: string[]): void {
  if (e.name.startsWith("m:")) {
    // Equations are the converter's; here only what DrawingML asks of them: run properties of its own kind, before the text.
    for (const r of e.name === "m:r" ? [e] : e.all("m:r")) {
      const kids = r.kids.map((k) => k.name).join(";");
      if (!/^(m:rPr;)?a:rPr;m:t$/.test(kids)) out.push(`${where}: m:r holds ${kids}`);
    }
    return;
  }
  const model = modelOf(e);
  if (model === undefined) {
    out.push(`${where}: no rule for <${e.name}>`);
    return;
  }
  if (model === "#") {
    if (e.kids.length) out.push(`${where}: <${e.name}> holds elements, not text`);
  } else {
    if (e.text.trim()) out.push(`${where}: text in <${e.name}>`);
    const kids = e.kids.map((k) => `${k.name};`).join("");
    if (!matcher(model).test(kids)) out.push(`${where}: <${e.name}> holds ${kids || "nothing"}: not in the order (or not all) the schema asks for`);
  }
  const rules = attrsOf(e);
  for (const [k, v] of Object.entries(e.attrs)) {
    const check = rules[k] ?? rules[`${k}!`];
    if (!check) out.push(`${where}: <${e.name}> has no attribute ${k}`);
    else if (!check(v)) out.push(`${where}: <${e.name} ${k}="${v.slice(0, 80)}"> is out of range`);
  }
  for (const k of Object.keys(rules)) if (k.endsWith("!") && !(k.slice(0, -1) in e.attrs)) out.push(`${where}: <${e.name}> lacks ${k.slice(0, -1)}`);
  for (const k of e.kids) checkElement(k, where, out);
}

// ------------------------------------------------------------------ the package

const OOX = "application/vnd.openxmlformats-officedocument";
/** Content type by the kind of relationship that leads to a part. */
const TYPES: Record<string, string> = {
  officeDocument: `${OOX}.presentationml.presentation.main+xml`, slide: `${OOX}.presentationml.slide+xml`, slideLayout: `${OOX}.presentationml.slideLayout+xml`, slideMaster: `${OOX}.presentationml.slideMaster+xml`, notesMaster: `${OOX}.presentationml.notesMaster+xml`, notesSlide: `${OOX}.presentationml.notesSlide+xml`,
  theme: `${OOX}.theme+xml`, presProps: `${OOX}.presentationml.presProps+xml`, viewProps: `${OOX}.presentationml.viewProps+xml`, tableStyles: `${OOX}.presentationml.tableStyles+xml`, chart: `${OOX}.drawingml.chart+xml`, package: `${OOX}.spreadsheetml.sheet`, "core-properties": "application/vnd.openxmlformats-package.core-properties+xml", "extended-properties": `${OOX}.extended-properties+xml`,
};

/** The element that uses a relationship of each kind; kinds not here are found by their kind alone. */
const USED_BY: Record<string, string> = { slide: "a:hlinkClick p:sldId", hyperlink: "a:hlinkClick", image: "a:blip asvg:svgBlip", chart: "c:chart", slideMaster: "p:sldMasterId", slideLayout: "p:sldLayoutId", notesMaster: "p:notesMasterId", package: "c:externalData" };
const IMPLICIT = new Set(["theme", "presProps", "viewProps", "tableStyles", "notesSlide", "officeDocument", "core-properties", "extended-properties", "slideLayout", "slideMaster", "notesMaster", "slide"]);

/** Every problem found, as sentences; an empty list is a package PowerPoint should open without repair. */
export function validatePptx(bytes: Uint8Array): string[] {
  const out: string[] = [];
  let pkg: OfficePackage;
  try {
    pkg = new OfficePackage(bytes);
  } catch (e) {
    return [(e as Error).message];
  }
  const names = [...pkg.files.keys()];
  if (names[0] !== "[Content_Types].xml") out.push("the content types are not the first file");
  for (const n of names) {
    if (!/\.(xml|rels)$/.test(n)) continue;
    try {
      const root = pkg.xml(n);
      if (n.startsWith("docProps/")) continue;
      checkElement(root, n, out);
    } catch (e) {
      out.push(`${n}: ${(e as Error).message}`);
    }
  }
  if (out.some((x) => /xml:|zip:/.test(x))) return out;

  // Content types: one for each part, none for parts that aren't there.
  const types = pkg.xml("[Content_Types].xml");
  const defaults = new Map(types.kids.filter((k) => k.name === "ct:Default").map((k) => [k.attrs.Extension!, k.attrs.ContentType!]));
  const overrides = new Map<string, string>();
  for (const k of types.kids.filter((x) => x.name === "ct:Override")) {
    const part = k.attrs.PartName!.slice(1);
    if (overrides.has(part)) out.push(`content type of ${part} given twice`);
    if (!pkg.files.has(part)) out.push(`content type for ${part}, which is not there`);
    overrides.set(part, k.attrs.ContentType!);
  }
  const typeOf = (part: string): string | undefined => overrides.get(part) ?? defaults.get(part.slice(part.lastIndexOf(".") + 1));
  for (const n of names) {
    if (n === "[Content_Types].xml") continue;
    if (!typeOf(n)) out.push(`${n}: no content type`);
    if (typeOf(n) === "application/xml") out.push(`${n}: only the general XML content type`);
  }

  // Relationships: every target there and of the right type, every id used declared, nothing left over.
  const reached = new Set<string>();
  const relsOf = (part: string): Relationship[] => pkg.rels(part);
  const sources = ["", ...names.filter((n) => !/\.rels$/.test(n) && n !== "[Content_Types].xml")];
  for (const part of sources) {
    const rels = relsOf(part);
    const ids = new Set<string>();
    for (const r of rels) {
      if (ids.has(r.id)) out.push(`${part}: relationship ${r.id} twice`);
      ids.add(r.id);
      if (r.external) {
        if (r.type !== "hyperlink") out.push(`${part}: ${r.id} is external but no link`);
        if (!/^[A-Za-z][A-Za-z0-9+.-]*:[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+$/.test(r.target) || /%(?![0-9A-Fa-f]{2})/.test(r.target)) out.push(`${part}: ${r.target} is not a valid URI`);
        continue;
      }
      if (!pkg.files.has(r.target)) out.push(`${part}: ${r.id} leads to ${r.target}, which is not there`);
      reached.add(r.target);
      const want = TYPES[r.type];
      if (want && typeOf(r.target) !== want) out.push(`${r.target}: content type ${typeOf(r.target)} for a ${r.type}`);
      if (r.type === "image" && !/^image\/(png|jpeg|gif|svg\+xml)$/.test(typeOf(r.target) ?? "")) out.push(`${r.target}: not an image type`);
    }
    if (!/\.xml$/.test(part) || !pkg.files.has(part)) continue;
    const used = new Set<string>();
    const walk = (e: El): void => {
      for (const [k, v] of Object.entries(e.attrs)) {
        if (!k.startsWith("r:")) continue;
        used.add(v);
        const r = rels.find((x) => x.id === v);
        if (!r) out.push(`${part}: <${e.name}> uses ${v}, which is not declared`);
        else if (USED_BY[r.type] && !USED_BY[r.type]!.split(" ").includes(e.name)) out.push(`${part}: <${e.name}> uses ${v}, a ${r.type}`);
      }
      e.kids.forEach(walk);
    };
    walk(pkg.xml(part));
    for (const r of rels) if (!used.has(r.id) && !IMPLICIT.has(r.type)) out.push(`${part}: relationship ${r.id} (${r.type}) is never used`);
  }
  for (const n of sources.slice(1)) if (!reached.has(n)) out.push(`${n}: nothing leads to it`);
  if (out.length) return out;

  // The chain PowerPoint walks.
  const one = (part: string, type: string): string | undefined => {
    const r = relsOf(part).filter((x) => x.type === type);
    if (r.length !== 1) out.push(`${part}: ${r.length} relationships of type ${type}, not one`);
    return r[0]?.target;
  };
  const presPart = one("", "officeDocument")!;
  const pres = pkg.xml(presPart);
  const master = one(presPart, "slideMaster")!;
  one(presPart, "theme");
  const themeOf = new Map([[master, one(master, "theme")]]);
  const layouts = relsOf(master).filter((r) => r.type === "slideLayout").map((r) => r.target);
  if (!layouts.length) out.push("the master has no layouts");
  for (const l of layouts) if (one(l, "slideMaster") !== master) out.push(`${l}: its master is another one`);
  const ids = [...pres.all("p:sldMasterId"), ...pkg.xml(master).all("p:sldLayoutId")].map((e) => e.attrs.id!);
  if (new Set(ids).size !== ids.length) out.push("master and layout ids are not unique");
  if (pkg.xml(master).all("p:sldLayoutId").length !== layouts.length) out.push("the master's list of layouts is not its relationships");
  const slideIds = pres.all("p:sldId").map((e) => e.attrs.id!);
  if (new Set(slideIds).size !== slideIds.length) out.push("slide ids are not unique");
  const slides = pkg.slides();
  if (new Set(slides).size !== slides.length) out.push("a slide is listed twice");
  if (relsOf(presPart).filter((r) => r.type === "slide").length !== slides.length) out.push("slides that the presentation does not list");
  const notesMaster = relsOf(presPart).find((r) => r.type === "notesMaster")?.target;
  if (!!notesMaster !== !!pres.at("p:notesMasterIdLst")) out.push("notes master and its list disagree");
  if (notesMaster) themeOf.set(notesMaster, one(notesMaster, "theme"));
  if (new Set(themeOf.values()).size !== themeOf.size) out.push("two masters share a theme");
  for (const s of slides) {
    const layout = one(s, "slideLayout");
    if (!layout || !layouts.includes(layout)) out.push(`${s}: its layout is not the master's`);
    const notes = relsOf(s).filter((r) => r.type === "notesSlide");
    if (notes.length > 1) out.push(`${s}: two notes pages`);
    for (const n of notes) {
      if (one(n.target, "slide") !== s) out.push(`${n.target}: not the notes of ${s}`);
      if (one(n.target, "notesMaster") !== notesMaster) out.push(`${n.target}: no notes master`);
    }
    // Placeholders on the slide exist on its layout, each filled once.
    const key = (e: El): string => `${{ ctrTitle: "title" }[e.attrs.type ?? ""] ?? e.attrs.type ?? "obj"} ${e.attrs.idx ?? 0}`;
    const known = layout ? new Set(pkg.xml(layout).all("p:ph").map(key)) : new Set<string>();
    const filled = distinct(pkg.xml(s)).map((e) => e.all("p:ph")[0]).filter((e): e is El => !!e).map(key);
    for (const k of filled) if (!known.has(k)) out.push(`${s}: placeholder "${k}" is not on its layout`);
    if (new Set(filled).size !== filled.length) out.push(`${s}: a placeholder is filled twice`);
  }
  const sections = pres.all("p14:section");
  if (sections.length) {
    const listed = sections.flatMap((x) => x.all("p14:sldId").map((e) => e.attrs.id!));
    if (listed.join() !== slideIds.join()) out.push("the sections don't hold every slide once, in order");
    if (new Set(sections.map((x) => x.attrs.id)).size !== sections.length) out.push("section ids are not unique");
  }

  // Shape ids, tables, placeholders.
  for (const part of [master, ...layouts, ...slides, ...(notesMaster ? [notesMaster] : []), ...names.filter((n) => /^ppt\/notesSlides\/[^/]+\.xml$/.test(n))]) {
    const root = pkg.xml(part);
    // Both versions of a shape with equations have one id; shapes apart never do.
    const shapeIds = distinct(root).map((s) => s.all("p:cNvPr")[0]!.attrs.id!);
    if (new Set(["1", ...shapeIds]).size !== shapeIds.length + 1) out.push(`${part}: shape ids are not unique`);
    for (const alt of root.all("mc:AlternateContent")) if (new Set(alt.all("p:cNvPr").map((e) => e.attrs.id)).size !== 1) out.push(`${part}: the two versions of a shape have different ids`);
    for (const t of root.all("a:tbl")) checkTable(t, part, out);
    for (const p of root.all("p:sp")) if (!p.at("p:spPr/a:xfrm") && !p.at("p:nvSpPr/p:nvPr/p:ph")) out.push(`${part}: a shape without a place`);
    for (const g of root.all("a:prstGeom")) if (g.attrs.prst === "ellipse" && g.all("a:gd").length) out.push(`${part}: an ellipse with a corner`);
  }
  const styleIds = new Set(names.includes("ppt/tableStyles.xml") ? pkg.xml("ppt/tableStyles.xml").all("a:tblStyle").map((e) => e.attrs.styleId) : []);
  if (styleIds.size && !styleIds.has(pkg.xml("ppt/tableStyles.xml").attrs.def)) out.push("the default table style is not defined");
  for (const s of slides) for (const e of pkg.xml(s).all("a:tableStyleId")) if (!styleIds.has(e.inner)) out.push(`${s}: table style ${e.inner} is not defined`);

  for (const n of names.filter((x) => /^ppt\/charts\/[^/]+\.xml$/.test(x))) {
    const book = one(n, "package");
    if (book) out.push(...checkChart(pkg.xml(n), pkg.files.get(book)!).map((m) => `${n}: ${m}`));
  }
  return out;
}

/** The shapes of a slide, with one of the two versions of each shape that has a fallback. */
export function distinct(root: El): El[] {
  const tree = root.at("p:cSld/p:spTree");
  return (tree?.kids ?? []).slice(2).map((e) => (e.name === "mc:AlternateContent" ? e.kids[0]!.kids[0]! : e));
}

/** A table's grid and its cells agree: as many cells in each row as columns, and spans over exactly the cells marked as merged. */
function checkTable(t: El, part: string, out: string[]): void {
  const cols = t.all("a:gridCol").length;
  const rows = t.kids.filter((k) => k.name === "a:tr").map((r) => r.kids);
  if (!cols || !rows.length) out.push(`${part}: a table without cells`);
  const want = rows.map((r) => r.map(() => ""));
  rows.forEach((r, y) => {
    if (r.length !== cols) out.push(`${part}: table row ${y + 1} has ${r.length} cells for ${cols} columns`);
    r.forEach((c, x) => {
      if (c.attrs.hMerge || c.attrs.vMerge) return;
      const [w, h] = [Number(c.attrs.gridSpan ?? 1), Number(c.attrs.rowSpan ?? 1)];
      for (let j = 0; j < h; j++) {
        for (let i = 0; i < w; i++) {
          if (!i && !j) continue;
          if (want[y + j]?.[x + i] === undefined) out.push(`${part}: a cell spans out of the table`);
          else if (want[y + j]![x + i]) out.push(`${part}: two cells span the same place`);
          else want[y + j]![x + i] = `${i ? "h" : ""}${j ? "v" : ""}`;
        }
      }
    });
  });
  rows.forEach((r, y) => r.forEach((c, x) => {
    const got = `${c.attrs.hMerge ? "h" : ""}${c.attrs.vMerge ? "v" : ""}`;
    if (got !== want[y]![x]) out.push(`${part}: table cell ${y + 1}/${x + 1} is merged "${got}" where the spans say "${want[y]![x]}"`);
  }));
}

/** Label positions each chart type knows. PowerPoint repairs the file for any other. */
const PLACES: Record<string, string> = { "c:barChart clustered": "ctr inBase inEnd outEnd", "c:barChart stacked": "ctr inBase inEnd", "c:barChart percentStacked": "ctr inBase inEnd", "c:lineChart": "b ctr l r t", "c:scatterChart": "b ctr l r t", "c:pieChart": "bestFit ctr inEnd outEnd", "c:doughnutChart": "", "c:areaChart": "" };

/** A chart part against its workbook: every reference leads to cells that hold the cached values. */
export function checkChart(chart: El, workbook: Uint8Array): string[] {
  const out: string[] = [];
  let book: OfficePackage;
  try {
    book = new OfficePackage(workbook);
    for (const n of book.files.keys()) checkElement(book.xml(n), n, out);
    for (const n of ["", ...book.files.keys()]) if (!n.endsWith(".rels")) for (const r of book.rels(n)) if (!book.files.has(r.target)) out.push(`workbook: ${r.target} is not there`);
  } catch (e) {
    return [`workbook: ${(e as Error).message}`];
  }
  const strings = book.xml("xl/sharedStrings.xml").kids.map((k) => k.inner);
  const styles = book.xml("xl/styles.xml").at("s:cellXfs")!.kids.length;
  const sheet = book.xml("xl/workbook.xml").all("s:sheet")[0]!.attrs.name;
  const cells = new Map<string, string>();
  for (const c of book.xml("xl/worksheets/sheet1.xml").all("s:c")) {
    if (Number(c.attrs.s ?? 0) >= styles) out.push(`workbook: cell ${c.attrs.r} has no such style`);
    const v = c.attrs.t === "s" ? strings[Number(c.inner)] : c.inner;
    if (v === undefined) out.push(`workbook: cell ${c.attrs.r} has no such string`);
    else cells.set(c.attrs.r!, v);
  }
  for (const ref of [...chart.all("c:strRef"), ...chart.all("c:numRef")]) {
    const f = ref.at("c:f")!.inner;
    const m = /^([^!]+)!\$([A-Z]+)\$(\d+)(?::\$([A-Z]+)\$(\d+))?$/.exec(f);
    if (!m || m[1] !== sheet || (m[4] && m[4] !== m[2])) {
      out.push(`${f} is not a place in the workbook`);
      continue;
    }
    const [from, to] = [Number(m[3]), Number(m[5] ?? m[3])];
    const cache = ref.kids[1]!;
    if (Number(cache.at("c:ptCount")!.attrs.val) !== to - from + 1) out.push(`${f}: the cache counts otherwise`);
    const cached = new Map(cache.all("c:pt").map((p) => [Number(p.attrs.idx), p.inner]));
    for (let r = from; r <= to; r++) if (cells.get(`${m[2]}${r}`) !== cached.get(r - from)) out.push(`${m[2]}${r} holds ${cells.get(`${m[2]}${r}`)} and the chart ${cached.get(r - from)}`);
    if (ref.name === "c:numRef") for (const v of cached.values()) if (!Number.isFinite(Number(v)) || !v) out.push(`${f}: ${v} is not a number`);
  }
  const plot = chart.at("c:chart/c:plotArea")!;
  const axes = plot.kids.filter((k) => /Ax$/.test(k.name));
  const axisIds = axes.map((a) => a.at("c:axId")!.attrs.val);
  for (const a of axes) if (!axisIds.includes(a.at("c:crossAx")!.attrs.val)) out.push("an axis crosses one that is not there");
  const order: string[] = [];
  for (const k of plot.kids.filter((x) => /Chart$/.test(x.name))) {
    for (const a of k.kids.filter((x) => x.name === "c:axId")) if (!axisIds.includes(a.attrs.val)) out.push(`<${k.name}> uses an axis that is not there`);
    const places = (PLACES[k.name] ?? PLACES[`${k.name} ${k.at("c:grouping")?.attrs.val}`] ?? "").split(" ");
    for (const p of k.all("c:dLblPos")) if (!places.includes(p.attrs.val!)) out.push(`<${k.name}> has no label position ${p.attrs.val}`);
    for (const s of k.kids.filter((x) => x.name === "c:ser")) order.push(s.at("c:idx")!.attrs.val!);
  }
  if (!order.length) out.push("a chart without series");
  if (new Set(order).size !== order.length) out.push("series indexes are not unique");
  return out;
}

