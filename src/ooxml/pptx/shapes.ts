/**
 * The boxes of a slide as PowerPoint shapes: placeholders and text boxes, tables, pictures,
 * charts, formulas, plain shapes. Every shape on a slide has its own id and a name a person can
 * read in the Selection pane.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import type { ImageBox, MathBox, ShapeBox, SlideBox, SlidePara, Stroke, TableBox, TableCellBox, TextBox } from "../../slides/types.js";
import { readable } from "../../slides/color.js";
import { displaySource } from "../../transform/math.js";
import { type ChartStyle, chartGraphic } from "../chart.js";
import { el } from "../xml.js";
import { solidFill } from "./colors.js";
import { drawingMath, mathPicture, mathReading } from "./equation.js";
import type { Media } from "./media.js";
import type { Placeholder } from "./plan.js";
import { plainLevels } from "./style.js";
import { type MathMode, type SlideEnv, type Used, bodyProps, equation, paragraphs } from "./text.js";
import { NS, type Rect, extent, sameRect, xfrm } from "./units.js";

export interface ShapeEnv extends SlideEnv {
  media: Media;
  ids: ShapeIds;
  tableStyle: string;
  /** The slide's own background, when it is not the brand's. */
  ground?: string;
  /** Put on the shape that stands for a slide without a title, for screen readers. */
  slideTitle?: string;
}

/** Shape ids of one slide: 1 is the slide's own group. */
export class ShapeIds {
  private last = 1;
  next(): number {
    return ++this.last;
  }
}

/** "body-2" as the Selection pane shows it: "Body 2". */
export function shapeName(id: string): string {
  const s = id.replace(/[-_]+/g, " ").trim();
  return s ? s[0]!.toUpperCase() + s.slice(1, 60) : "Shape";
}

/** `<p:cNvPr>`: a decoration is marked as one, so that screen readers pass over it. */
export function shapeId(env: { ids: ShapeIds }, name: string, o: { alt?: string; title?: string; decorative?: boolean; id?: number } = {}): string {
  const mark = o.decorative && '<a:extLst><a:ext uri="{C183D7F6-B498-43B3-948B-1728B52AA6E4}"><adec:decorative xmlns:adec="http://schemas.microsoft.com/office/drawing/2017/decorative" val="1"/></a:ext></a:extLst>';
  return el("p:cNvPr", { id: o.id ?? env.ids.next(), name, descr: o.alt || undefined, title: o.title || undefined }, mark);
}

/** `<p:ph>`: which of the layout's placeholders a shape fills. */
export function placeholderRef(p: Placeholder | undefined): string {
  if (!p) return "";
  return el("p:ph", { type: p.type, sz: p.size, idx: p.idx });
}

export function strokeXml(s: Stroke | undefined, env: SlideEnv, none = false): string {
  if (!s || !(s.width > 0)) return none ? "<a:ln><a:noFill/></a:ln>" : "";
  return el("a:ln", { w: Math.min(20116800, extent(s.width)) }, solidFill(env.colors, env.map, s.color));
}

function geometry(b: Rect & { radius?: number }, preset?: string): string {
  const side = Math.min(b.w, b.h);
  const radius = b.radius && b.radius > 0 && side > 0 ? Math.min(50000, Math.round((b.radius / side) * 100000)) : 0;
  const name = preset ?? (radius ? "roundRect" : "rect");
  return el("a:prstGeom", { prst: name }, name === "roundRect" ? el("a:avLst", null, el("a:gd", { name: "adj", fmla: `val ${radius}` })) : "<a:avLst/>");
}

/**
 * Wraps a shape that holds equations: PowerPoint reads the first version, programs that don't know
 * `a14` the second. Both have the same id, as PowerPoint writes them.
 */
function withFallback(native: string, fallback: string): string {
  return el("mc:AlternateContent", { "xmlns:mc": NS.mc }, el("mc:Choice", { "xmlns:a14": NS.a14, Requires: "a14" }, native), el("mc:Fallback", null, fallback));
}

/** Any box of the slide as XML; "" when there is nothing to show. */
export function boxXml(b: SlideBox, env: ShapeEnv, ph?: Placeholder): string {
  switch (b.kind) {
    case "text":
      return textBox(b, env, ph);
    case "table":
      return table(b, env, ph);
    case "image":
      return image(b, env, ph);
    case "math":
      return math(b, env, ph);
    case "shape":
      return shape(b, env);
  }
}

/**
 * Whether a text box is one line that nearly fills its box: a label or a footer. Breaking it would be
 * worse than letting it stand out a little, so such a box doesn't wrap.
 */
function tightLine(b: TextBox): boolean {
  if (b.paras.length !== 1 || b.contentHeight === undefined || b.contentWidth === undefined || b.valign === undefined) return false;
  const p = b.paras[0]!;
  const inner = b.w - b.insets[1] - b.insets[3];
  return !p.runs.some((r) => r.lineBreak) && b.contentHeight < p.size * p.lineSpacing * 1.5 + b.insets[0] + b.insets[2] && b.contentWidth > inner * 0.93;
}

function textBox(b: TextBox, env: ShapeEnv, ph: Placeholder | undefined): string {
  const levels = ph?.levels ?? plainLevels(env.colors.scheme[env.map.tx1]);
  const id = env.ids.next();
  const name = ph ? `${ph.name} ${id}` : shapeName(b.id);
  const look = { color: b.color, font: b.font, ...(b.scale !== undefined ? { scale: b.scale } : {}), ...(b.role === "slide-number" ? { numberField: true } : {}) };
  const place = !ph || !sameRect(b, ph.box) ? xfrm(b) : "";
  const outline = strokeXml(b.stroke, env);
  const spPr = el(
    "p:spPr",
    null,
    place,
    !ph || b.radius ? geometry(b) : "",
    b.fill ? solidFill(env.colors, env.map, b.fill) : ph ? "" : "<a:noFill/>",
    outline,
  );
  const used: Used = { equations: 0 };
  const props = bodyProps({ insets: b.insets, valign: b.valign, ...(b.scale !== undefined ? { scale: b.scale } : {}), ...(tightLine(b) ? { wrap: false } : {}) }, ph?.look);
  const make = (mode: MathMode): string =>
    el(
      "p:sp",
      null,
      el("p:nvSpPr", null, shapeId(env, name, { id, ...(env.slideTitle ? { title: env.slideTitle } : {}) }), ph ? el("p:cNvSpPr", null, '<a:spLocks noGrp="1"/>') : '<p:cNvSpPr txBox="1"/>', el("p:nvPr", null, placeholderRef(ph))),
      spPr,
      el("p:txBody", null, props, "<a:lstStyle/>", paragraphs(b.paras, look, levels, env, mode, used)),
    );
  const native = make("native");
  return used.equations ? withFallback(native, make("plain")) : native;
}

function shape(b: ShapeBox, env: ShapeEnv): string {
  const decorative = b.role === "decoration" || b.role === "logo";
  if (b.shape === "line") {
    const stroke = b.stroke ?? { color: b.fill ?? env.brand.colors.rule, width: 0.75 };
    return el("p:cxnSp", null, el("p:nvCxnSpPr", null, shapeId(env, shapeName(b.id), { decorative }), "<p:cNvCxnSpPr/>", "<p:nvPr/>"), el("p:spPr", null, xfrm(b), geometry(b, "line"), strokeXml(stroke, env)));
  }
  const preset = b.shape === "ellipse" ? "ellipse" : b.shape === "round-rect" ? "roundRect" : undefined;
  return el(
    "p:sp",
    null,
    el("p:nvSpPr", null, shapeId(env, shapeName(b.id), { decorative }), "<p:cNvSpPr/>", "<p:nvPr/>"),
    el("p:spPr", null, xfrm(b), geometry(b, preset), b.fill ? solidFill(env.colors, env.map, b.fill) : "<a:noFill/>", strokeXml(b.stroke, env, true)),
    // Text typed into the shape later is centred, as in a shape drawn in PowerPoint.
    el("p:txBody", null, '<a:bodyPr rtlCol="0" anchor="ctr"/>', "<a:lstStyle/>", el("a:p", null, '<a:pPr algn="ctr"/>', el("a:endParaRPr", { lang: env.lang }))),
  );
}

// ---- pictures and charts

function image(b: ImageBox, env: ShapeEnv, ph: Placeholder | undefined): string {
  const chart = b.chart && chartFrame(b, env, ph);
  if (chart) return chart;
  const pic = env.media.picture(b);
  if (!pic) return missing(b, env);
  return picture(b, pic, env, ph, { name: shapeName(b.id), alt: b.alt, decorative: b.role === "decoration" });
}

/** `<p:pic>`; `env.rels` is the part it is on, so layouts use it too. */
export function picture(b: Rect & Pick<ImageBox, "crop">, pic: { part: string; svg?: string }, env: ShapeEnv, ph: Placeholder | undefined, o: { name: string; alt: string; decorative?: boolean; id?: number }): string {
  const svg = pic.svg && el("a:extLst", null, el("a:ext", { uri: "{96DAC541-7B7A-43D3-8B79-37D633B846F1}" }, el("asvg:svgBlip", { "xmlns:asvg": "http://schemas.microsoft.com/office/drawing/2016/SVG/main", "r:embed": env.rels.id("image", pic.svg) })));
  const cut = (v: number | undefined): number | undefined => (v && v > 0 ? Math.min(100000, Math.round(v * 100000)) : undefined);
  const c = b.crop;
  const alt = o.decorative ? undefined : o.alt;
  return el(
    "p:pic",
    null,
    el("p:nvPicPr", null, shapeId(env, o.name, { ...(alt ? { alt } : {}), ...(o.decorative ? { decorative: true } : {}), ...(env.slideTitle ? { title: env.slideTitle } : {}), ...(o.id ? { id: o.id } : {}) }), el("p:cNvPicPr", null, el("a:picLocks", { noGrp: ph ? true : undefined, noChangeAspect: true })), el("p:nvPr", null, placeholderRef(ph))),
    el("p:blipFill", null, el("a:blip", { "r:embed": env.rels.id("image", pic.part) }, svg), c && el("a:srcRect", { l: cut(c[3]), t: cut(c[0]), r: cut(c[1]), b: cut(c[2]) }), "<a:stretch><a:fillRect/></a:stretch>"),
    el("p:spPr", null, xfrm(b), geometry(b, "rect")),
  );
}

/** A picture PowerPoint can't show: a frame with its description, so that nothing is lost silently. */
function missing(b: ImageBox, env: ShapeEnv): string {
  const { muted, surface, rule } = env.brand.colors;
  const para: SlidePara = { runs: [{ text: b.alt || "Picture" }], level: 0, size: 12, indent: 0, hanging: 0, align: "center", lineSpacing: 1.2, spaceBefore: 0, spaceAfter: 0 };
  return textBox({ kind: "text", id: b.id, role: b.role, x: b.x, y: b.y, w: b.w, h: b.h, paras: [para], insets: [6, 6, 6, 6], valign: "middle", font: "body", color: muted, fill: surface, stroke: { color: rule, width: 0.75 } }, env, undefined);
}

function chartFrame(b: ImageBox, env: ShapeEnv, ph: Placeholder | undefined): string | undefined {
  const flipped = env.map === env.colors.flipped;
  const { scheme } = env.colors;
  const c = env.brand.colors;
  const style: ChartStyle = {
    colors: env.ground ? c.chart.map((x) => readable(x, env.ground!, 3)) : c.chart,
    text: env.ground ? readable(flipped ? scheme[env.map.tx1] : c.text, env.ground) : c.text,
    muted: env.ground ? readable(flipped ? scheme[env.map.tx1] : c.muted, env.ground) : c.muted,
    rule: c.rule,
    background: env.ground ?? scheme[env.map.bg1],
    size: Math.max(10, Math.min(env.brand.slides.minSize, Math.round(b.h / 20))),
    lang: env.lang,
    paint: (hex) => solidFill(env.colors, env.map, hex).replace(/^<a:solidFill>|<\/a:solidFill>$/g, ""),
  };
  const part = env.media.chart(b, style);
  return part && frame(b, env, ph, { name: shapeName(b.id), alt: b.alt || b.chart?.title || "Chart" }, chartGraphic(env.rels.id("chart", part)));
}

/** `<p:graphicFrame>` around a table or a chart. Its place is always written: the schema asks for it. */
function frame(b: Rect, env: ShapeEnv, ph: Placeholder | undefined, o: { name: string; alt?: string; id?: number }, graphic: string): string {
  // A picture placeholder takes pictures only.
  const holder = ph?.type === "pic" ? undefined : ph;
  return el(
    "p:graphicFrame",
    null,
    el("p:nvGraphicFramePr", null, shapeId(env, o.name, { ...(o.alt ? { alt: o.alt } : {}), ...(env.slideTitle ? { title: env.slideTitle } : {}), ...(o.id ? { id: o.id } : {}) }), el("p:cNvGraphicFramePr", null, el("a:graphicFrameLocks", { noGrp: true })), el("p:nvPr", null, placeholderRef(holder))),
    xfrm(b, "p:xfrm"),
    graphic,
  );
}

// ---- tables

type GridCell = { cell: TableCellBox; colspan: number; rowspan: number } | "right" | "below" | "both";

/** The table's cells on its grid, with a place for every cell a span covers: DrawingML wants them all there. */
export function tableGrid(b: TableBox): GridCell[][] {
  const cols = b.columns.length;
  const grid: (GridCell | undefined)[][] = b.rows.map(() => new Array<GridCell | undefined>(cols).fill(undefined));
  b.rows.forEach((row, y) => {
    let x = 0;
    for (const cell of row.cells) {
      while (x < cols && grid[y]![x]) x++;
      if (x >= cols) break;
      const want = Math.max(1, Math.min(cols - x, Math.round(cell.colspan ?? 1) || 1));
      let colspan = 1;
      while (colspan < want && !grid[y]![x + colspan]) colspan++;
      const rowspan = Math.max(1, Math.min(b.rows.length - y, Math.round(cell.rowspan ?? 1) || 1));
      for (let j = 0; j < rowspan; j++) for (let i = 0; i < colspan; i++) grid[y + j]![x + i] = i && j ? "both" : i ? "right" : j ? "below" : { cell, colspan, rowspan };
      x += colspan;
    }
  });
  return grid.map((row) => row.map((c) => c ?? { cell: { paras: [] }, colspan: 1, rowspan: 1 }));
}

function table(b: TableBox, env: ShapeEnv, ph: Placeholder | undefined): string {
  if (!b.columns.length || !b.rows.length) return "";
  const grid = tableGrid(b);
  const id = env.ids.next();
  const used: Used = { equations: 0 };
  const levels = plainLevels(env.colors.scheme[env.map.tx1]);
  const [vertical, horizontal] = b.padding;
  const line = (tag: string, on: boolean): string => (on ? el(tag, { w: extent(b.rule.width), cap: "flat", cmpd: "sng", algn: "ctr" }, solidFill(env.colors, env.map, b.rule.color), '<a:prstDash val="solid"/>') : el(tag, { w: 0 }, "<a:noFill/>"));
  const ruled = b.rule.width > 0;
  const cellXml = (y: number, x: number, mode: MathMode): string => {
    // A covered cell repeats the look of the one that covers it, for programs that draw it anyway.
    let [oy, ox] = [y, x];
    while (grid[oy]![ox] === "right" || grid[oy]![ox] === "both") ox--;
    while (grid[oy]![ox] === "below") oy--;
    const origin = grid[oy]![ox] as Exclude<GridCell, string>;
    const own = grid[y]![x]!;
    const { cell } = origin;
    const spans = {
      rowSpan: own !== "below" && own !== "both" && origin.rowspan > 1 ? origin.rowspan : undefined,
      gridSpan: own !== "right" && own !== "both" && origin.colspan > 1 ? origin.colspan : undefined,
      hMerge: own === "right" || own === "both" ? true : undefined,
      vMerge: own === "below" || own === "both" ? true : undefined,
    };
    const look = { color: cell.color ?? env.brand.colors.text, font: "body" as const };
    const text = typeof own === "string" ? el("a:p", null, el("a:endParaRPr", { lang: env.lang })) : paragraphs(cell.paras, look, levels, env, mode, used);
    const last = oy + origin.rowspan === b.rows.length;
    return el(
      "a:tc",
      spans,
      el("a:txBody", null, "<a:bodyPr/>", "<a:lstStyle/>", text),
      el(
        "a:tcPr",
        { marL: extent(horizontal), marR: extent(horizontal), marT: extent(vertical), marB: extent(vertical), anchor: cell.valign === "middle" ? "ctr" : cell.valign === "bottom" ? "b" : "t" },
        line("a:lnL", false),
        line("a:lnR", false),
        line("a:lnT", ruled && y === 0 && !b.rows[0]!.header),
        line("a:lnB", ruled && (y + 1 === oy + origin.rowspan || last)),
        cell.fill ? solidFill(env.colors, env.map, cell.fill) : "<a:noFill/>",
      ),
    );
  };
  const make = (mode: MathMode): string => {
    const tbl = el(
      "a:tbl",
      null,
      el("a:tblPr", { firstRow: b.rows[0]!.header ? true : undefined }, el("a:tableStyleId", null, env.tableStyle)),
      el("a:tblGrid", null, ...b.columns.map((w) => el("a:gridCol", { w: extent(w) }))),
      ...b.rows.map((r, y) => el("a:tr", { h: extent(r.height) }, ...grid[y]!.map((_, x) => cellXml(y, x, mode)))),
    );
    const size = { x: b.x, y: b.y, w: b.columns.reduce((n, w) => n + w, 0), h: b.rows.reduce((n, r) => n + r.height, 0) };
    return frame(size, env, ph, { name: shapeName(b.id), id }, el("a:graphic", null, el("a:graphicData", { uri: "http://schemas.openxmlformats.org/drawingml/2006/table" }, tbl)));
  };
  const native = make("native");
  return used.equations ? withFallback(native, make("plain")) : native;
}

// ---- display formulas

function math(b: MathBox, env: ShapeEnv, ph: Placeholder | undefined): string {
  const id = env.ids.next();
  const name = shapeName(b.id);
  // Numbers of single rows belong to the equation; one number for all of it is a text box beside it.
  const { tex, tags } = displaySource({ env: b.env, lineNumbers: b.tags }, b.tex);
  const rows = Array.isArray(tags) && tags.some((t) => t !== null) ? tags : undefined;
  const reading = mathReading(tex, env.macros);
  const inner: Rect = { x: b.x, y: b.y, w: b.w, h: b.h };
  const drawn = mathPicture(tex, { size: b.size, color: b.color, macros: env.macros, ...(rows ? { rows: { tags: rows, width: b.w } } : {}) });
  let fallback: string;
  if (drawn) {
    // Never larger than its box: a wide formula is scaled, as the other outputs scale it.
    const k = Math.min(1, inner.w / drawn.width, (inner.h * 1.15) / drawn.height);
    const at = { w: drawn.width * k, h: drawn.height * k };
    fallback = picture({ x: b.x + (b.w - at.w) / 2, y: b.y + (b.h - at.h) / 2, ...at }, { part: env.media.store(drawn.png, "png") }, env, undefined, { name, alt: reading, id });
  } else {
    const para: SlidePara = { runs: [{ text: reading }], level: 0, size: b.size, indent: 0, hanging: 0, align: "center", lineSpacing: 1.2, spaceBefore: 0, spaceAfter: 0 };
    fallback = mathShape(id, name, reading, inner, env, paragraphs([para], { color: b.color, font: "body" }, plainLevels(env.colors.scheme[env.map.tx1]), env, "plain", { equations: 0 }), undefined);
  }
  const omml = equation(tex, true, env, b.pos, rows);
  let out: string;
  if (omml) {
    const fill = solidFill(env.colors, env.map, b.color);
    const p = el("a:p", null, '<a:pPr algn="ctr"/>', drawingMath(omml, { size: b.size, fill, lang: env.lang }));
    out = withFallback(mathShape(id, name, reading, inner, env, p, ph), fallback);
  } else {
    env.diagnostics.add("OFF002", "Formula shown as a picture: it has no equivalent as an Office equation", b.pos);
    out = fallback;
  }
  if (b.number && !rows) {
    // PowerPoint equations have no number of their own: it is a small text box at the right edge.
    const w = Math.max(40, b.size * 0.6 * (b.number.length + 1));
    const para: SlidePara = { runs: [{ text: /^\(.*\)$/.test(b.number) ? b.number : `(${b.number})` }], level: 0, size: b.size, indent: 0, hanging: 0, align: "right", lineSpacing: 1.2, spaceBefore: 0, spaceAfter: 0 };
    out += textBox({ kind: "text", id: `${b.id}-number`, role: "body", x: b.x + b.w - w, y: b.y, w, h: b.h, paras: [para], insets: [0, 0, 0, 0], valign: "middle", font: "body", color: b.color }, env, undefined);
  }
  return out;
}

function mathShape(id: number, name: string, alt: string, box: Rect, env: ShapeEnv, paras: string, ph: Placeholder | undefined): string {
  const holder = ph && ph.type === undefined ? ph : undefined;
  return el(
    "p:sp",
    null,
    el("p:nvSpPr", null, shapeId(env, name, { id, alt }), holder ? el("p:cNvSpPr", null, '<a:spLocks noGrp="1"/>') : '<p:cNvSpPr txBox="1"/>', el("p:nvPr", null, placeholderRef(holder))),
    el("p:spPr", null, xfrm(box), geometry(box), "<a:noFill/>"),
    el("p:txBody", null, el("a:bodyPr", { wrap: "square", lIns: 0, tIns: 0, rIns: 0, bIns: 0, rtlCol: 0, anchor: "ctr" }, "<a:normAutofit/>"), el("a:lstStyle", null, holder && '<a:lvl1pPr marL="0" indent="0" algn="ctr"><a:buNone/></a:lvl1pPr>'), paras),
  );
}
