/**
 * The theme part: the brand's colours and typefaces under the names PowerPoint's Design tab
 * shows, and a flat format scheme (no shadows, bevels or gradients), and the table style that
 * new tables in the deck start with.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import { createHash } from "node:crypto";
import type { Brand } from "../../brand.js";
import { el } from "../xml.js";
import { type DeckColors, SLOTS, color, solidFill } from "./colors.js";
import { NS, emu } from "./units.js";

/** A GUID worked out from text: the same document gives the same file. */
export function guid(text: string): string {
  const h = createHash("sha256").update(text).digest("hex").toUpperCase();
  return `{${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}}`;
}

export function themeXml(brand: Brand, colors: DeckColors): string {
  const name = brand.name === "default" ? "Texwright" : brand.name;
  const font = (tag: string, face: string): string => el(tag, null, el("a:latin", { typeface: face }), el("a:ea", { typeface: "" }), el("a:cs", { typeface: "" }));
  const ph = el("a:solidFill", null, el("a:schemeClr", { val: "phClr" }));
  const line = (w: number): string => el("a:ln", { w: emu(w), cap: "flat", cmpd: "sng", algn: "ctr" }, ph, el("a:prstDash", { val: "solid" }), el("a:miter", { lim: 800000 }));
  const flat = el("a:effectStyle", null, el("a:effectLst"));
  return el(
    "a:theme",
    { "xmlns:a": NS.a, name },
    el(
      "a:themeElements",
      null,
      el("a:clrScheme", { name }, ...SLOTS.map((s) => el(`a:${s}`, null, el("a:srgbClr", { val: colors.scheme[s].slice(1).toUpperCase() })))),
      el("a:fontScheme", { name }, font("a:majorFont", brand.fonts.names.heading), font("a:minorFont", brand.fonts.names.body)),
      el(
        "a:fmtScheme",
        { name },
        el("a:fillStyleLst", null, ph, ph, ph),
        el("a:lnStyleLst", null, line(0.5), line(1), line(1.5)),
        el("a:effectStyleLst", null, flat, flat, flat),
        el("a:bgFillStyleLst", null, ph, ph, ph),
      ),
    ),
    "<a:objectDefaults/>",
    "<a:extraClrSchemeLst/>",
  );
}

export interface TableLook {
  headFill: string;
  headText: string;
  rule: string;
  ruleWidth: number;
}

/** The brand's table style: a filled header row, hairlines between rows. Tables from the document use it, and so do new ones. */
export function tableStylesXml(brand: Brand, colors: DeckColors, look: TableLook): { xml: string; id: string } {
  const id = guid(`table style ${brand.name} ${JSON.stringify(look)} ${JSON.stringify(colors.scheme)}`);
  const map = colors.normal;
  const line = (tag: string): string => el(tag, null, el("a:ln", { w: emu(look.ruleWidth), cmpd: "sng" }, solidFill(colors, map, look.rule)));
  const none = (tag: string): string => el(tag, null, el("a:ln", null, "<a:noFill/>"));
  const fontRef = '<a:fontRef idx="minor"><a:prstClr val="black"/></a:fontRef>';
  const xml = el(
    "a:tblStyleLst",
    { "xmlns:a": NS.a, def: id },
    el(
      "a:tblStyle",
      { styleId: id, styleName: `${brand.name === "default" ? "Texwright" : brand.name} table` },
      el(
        "a:wholeTbl",
        null,
        el("a:tcTxStyle", null, fontRef, color(colors, map, brand.colors.text)),
        el("a:tcStyle", null, el("a:tcBdr", null, none("a:left"), none("a:right"), line("a:top"), line("a:bottom"), line("a:insideH"), none("a:insideV")), el("a:fill", null, "<a:noFill/>")),
      ),
      el("a:band2H", null, el("a:tcStyle", null, "<a:tcBdr/>", el("a:fill", null, solidFill(colors, map, brand.colors.surface)))),
      el("a:lastCol", null, el("a:tcTxStyle", { b: "on" }, fontRef, color(colors, map, brand.colors.text)), el("a:tcStyle", null, "<a:tcBdr/>")),
      el("a:firstCol", null, el("a:tcTxStyle", { b: "on" }, fontRef, color(colors, map, brand.colors.text)), el("a:tcStyle", null, "<a:tcBdr/>")),
      el("a:lastRow", null, el("a:tcTxStyle", { b: "on" }, fontRef, color(colors, map, brand.colors.text)), el("a:tcStyle", null, "<a:tcBdr/>")),
      el("a:firstRow", null, el("a:tcTxStyle", { b: "on" }, fontRef, color(colors, map, look.headText)), el("a:tcStyle", null, "<a:tcBdr/>", el("a:fill", null, solidFill(colors, map, look.headFill)))),
    ),
  );
  return { xml, id };
}
