/**
 * The slide master and the slide layouts as PresentationML: what View > Slide Master shows and
 * where a person changes the whole deck at once.
 *
 * Where things go and how they look was decided in plan.ts.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import type { Brand } from "../../brand.js";
import type { SlideLayoutName } from "../../slides/types.js";
import { el, xmlText } from "../xml.js";
import { type ColorMap, type DeckColors, solidFill } from "./colors.js";
import { type DeckPlan, type LayoutPlan, type Placeholder } from "./plan.js";
import { type ShapeEnv, boxXml, placeholderRef, shapeId } from "./shapes.js";
import { type LevelStyle, type StyleColors, LEVELS, levelXml, plainLevels, sameLevel } from "./style.js";
import { SLIDE_NUMBER_FIELD, bodyProps } from "./text.js";
import { ROOT_NS, xfrm } from "./units.js";

/** `<p:bg>` in one flat colour. */
export function backgroundXml(colors: DeckColors, map: ColorMap, hex: string): string {
  return el("p:bg", null, el("p:bgPr", null, solidFill(colors, map, hex), "<a:effectLst/>"));
}

/** The shape tree's own group, which every tree starts with. */
export const TREE_HEAD = '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>';

const MAP_REST = { accent1: "accent1", accent2: "accent2", accent3: "accent3", accent4: "accent4", accent5: "accent5", accent6: "accent6", hlink: "hlink", folHlink: "folHlink" };

/** `<p:clrMapOvr>`: a slide on a dark layout says so again, as PowerPoint's own slides do. */
export function mapOverride(colors: DeckColors, map: ColorMap): string {
  return el("p:clrMapOvr", null, map === colors.normal ? "<a:masterClrMapping/>" : el("a:overrideClrMapping", { ...map, ...MAP_REST }));
}

const OUTLINE = ["Click to edit Master text styles", "Second level", "Third level", "Fourth level", "Fifth level"];

/** The text a placeholder shows on the master and the layouts. */
function prompt(p: Placeholder, brand: Brand, lang: string): string {
  const para = (level: number, text: string): string => el("a:p", null, el("a:pPr", { lvl: level || undefined }), el("a:r", null, el("a:rPr", { lang }), `<a:t>${xmlText(text)}</a:t>`));
  const end = el("a:endParaRPr", { lang });
  if (p.type === "title" || p.type === "ctrTitle") return el("a:p", null, el("a:r", null, el("a:rPr", { lang }), "<a:t>Click to edit Master title style</a:t>"), end);
  if (p.type === "sldNum") return el("a:p", null, el("a:fld", { id: SLIDE_NUMBER_FIELD, type: "slidenum" }, el("a:rPr", { lang }), "<a:t>‹#›</a:t>"), end);
  if (p.type === "ftr") return el("a:p", null, brand.slides.footer ? el("a:r", null, el("a:rPr", { lang }), `<a:t>${xmlText(brand.slides.footer)}</a:t>`) : "", end);
  if (p.type === "dt") return el("a:p", null, end);
  if (p.type === "pic") return el("a:p", null, end);
  if (p.type === "subTitle") return para(0, "Click to edit Master subtitle style");
  return p.list ? OUTLINE.map((t, i) => para(i, t)).join("") : para(0, OUTLINE[0]!);
}

/** The levels of a placeholder that differ from what it inherits. */
function listStyle(levels: readonly LevelStyle[], parent: readonly LevelStyle[] | undefined, count: number, c: StyleColors, brand: Brand): string {
  let out = "";
  for (let i = 0; i < count; i++) if (!parent || !sameLevel(levels[i]!, parent[i]!)) out += levelXml(i, levels[i]!, c, brand);
  return el("a:lstStyle", null, out);
}

function placeholderXml(p: Placeholder, env: ShapeEnv, parent: Placeholder | undefined, explicit: boolean): string {
  // On the master and on dark layouts everything is said; elsewhere only what the layout changes.
  const levels = listStyle(p.levels, explicit ? undefined : parent?.levels, p.list ? LEVELS : p.type === "title" || p.type === "ctrTitle" || p.type === "ftr" || p.type === "dt" || p.type === "sldNum" ? 1 : 5, env, env.brand);
  const id = env.ids.next();
  return el(
    "p:sp",
    null,
    el("p:nvSpPr", null, shapeId(env, `${p.name} ${id}`, { id }), el("p:cNvSpPr", null, el("a:spLocks", { noGrp: true })), el("p:nvPr", null, placeholderRef(p))),
    el("p:spPr", null, xfrm(p.box), '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>'),
    el("p:txBody", null, bodyProps(p.look, undefined), levels, prompt(p, env.brand, env.lang)),
  );
}

/** The slide master. `layoutIds` are the relationships to the layouts, in order; ids count on from the master's. */
export function masterXml(plan: DeckPlan, env: ShapeEnv, layoutIds: string[], firstLayoutId: number): string {
  const { title, body, date, footer, number } = plan.master;
  const { colors, brand } = env;
  const slides = [title, body, date, footer, number].map((p) => placeholderXml(p, env, undefined, true)).join("");
  const other = plainLevels(colors.scheme[colors.normal.tx1]);
  return el(
    "p:sldMaster",
    ROOT_NS,
    el("p:cSld", null, backgroundXml(colors, env.map, brand.colors.background), el("p:spTree", null, TREE_HEAD, slides)),
    el("p:clrMap", { ...colors.normal, ...MAP_REST }),
    el("p:sldLayoutIdLst", null, ...layoutIds.map((rid, i) => el("p:sldLayoutId", { id: firstLayoutId + i, "r:id": rid }))),
    // What Insert > New Slide brings along: numbers and a footer when the brand has them, no date.
    el("p:hf", { sldNum: brand.slides.numbers ? undefined : false, hdr: false, ftr: brand.slides.footer ? undefined : false, dt: false }),
    el(
      "p:txStyles",
      null,
      el("p:titleStyle", null, levelXml(0, title.levels[0]!, env, brand)),
      el("p:bodyStyle", null, ...body.levels.map((s, i) => levelXml(i, s, env, brand))),
      el("p:otherStyle", null, defaultParagraph(env.lang), ...other.map((s, i) => levelXml(i, s, env, brand))),
    ),
  );
}

export function defaultParagraph(lang: string): string {
  return el("a:defPPr", null, el("a:defRPr", { lang }));
}

/** Layout names PowerPoint has a type of its own for; the rest are custom layouts, as any a person adds. */
const TYPES: Partial<Record<SlideLayoutName, string>> = { title: "title", section: "secHead", content: "obj", "two-column": "twoObj", comparison: "twoTxTwoObj", blank: "blank" };

export function layoutXml(layout: LayoutPlan, plan: DeckPlan, env: ShapeEnv): string {
  const { colors } = env;
  const { master } = plan;
  const parent = (p: Placeholder): Placeholder | undefined => {
    if (p.type === "title" || p.type === "ctrTitle") return master.title;
    if (p.type === "ftr") return master.footer;
    if (p.type === "dt") return master.date;
    return p.type === "sldNum" ? master.number : master.body;
  };
  const fixed = layout.fixed.map((b) => boxXml(b, env)).join("");
  const own = layout.placeholders.map((p) => placeholderXml(p, env, parent(p), layout.flipped)).join("");
  const type = TYPES[layout.name];
  const same = layout.background === master.background;
  return el(
    "p:sldLayout",
    { ...ROOT_NS, type, preserve: true, userDrawn: type ? undefined : true },
    el("p:cSld", { name: layout.name }, same ? "" : backgroundXml(colors, env.map, layout.background), el("p:spTree", null, TREE_HEAD, fixed, own)),
    mapOverride(colors, env.map),
  );
}
