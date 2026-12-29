/**
 * Speaker notes: a notes page for every slide that has some, on a notes master of the brand's
 * typeface, with paragraphs, emphasis, links and lists as text a person can go on writing in.
 *
 * Tables become lines with tabs, formulas and pictures their reading: the notes pane shows
 * nothing else.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import { type Block, type Inline, listLabel, plainText } from "../../ast.js";
import type { Run, SlidePara } from "../../slides/types.js";
import type { WriteContext } from "../../write/html.js";
import { el } from "../xml.js";
import { mathReading } from "./equation.js";
import { TREE_HEAD, mapOverride } from "./layouts.js";
import { type ShapeEnv, shapeId } from "./shapes.js";
import { type LevelStyle, LEVELS, levelXml } from "./style.js";
import { SLIDE_NUMBER_FIELD, paragraphs } from "./text.js";
import { ROOT_NS, type Rect, xfrm } from "./units.js";

/** Notes pages are upright letter-shaped pages, 7.5 by 10 inches. */
export const NOTES_SIZE = { cx: 6858000, cy: 9144000 };
const SIZE = 12;

const TEXT: Rect = { x: 54, y: 346.5, w: 432, h: 283.5 };

function thumbnail(width: number, height: number): Rect {
  const h = 243;
  const w = Math.min(432, (h * width) / height);
  return { x: (540 - w) / 2, y: 90, w, h: (w * height) / width };
}

function levels(color: string): LevelStyle[] {
  return Array.from({ length: LEVELS }, (_, i) => ({ size: SIZE, color, bold: false, italic: false, font: "body", align: "left", left: 36 * i, first: 36 * i, bullet: undefined, before: 0, after: 0, lines: 1 }));
}

/** The notes text as paragraphs of runs. */
export function notesParagraphs(blocks: readonly Block[], ctx: Pick<WriteContext, "numbering" | "citations" | "macros">): SlidePara[] {
  const out: SlidePara[] = [];
  const para = (runs: Run[], level: number, o: Partial<SlidePara> = {}): void => {
    out.push({ runs, level: Math.min(LEVELS - 1, level), size: SIZE, indent: 36 * level, hanging: 36 * level, align: "left", lineSpacing: 1.2, spaceBefore: 0, spaceAfter: 6, ...o });
  };

  const inline = (list: readonly Inline[] | undefined, style: Partial<Run>): Run[] => {
    const runs: Run[] = [];
    const text = (t: string, more: Partial<Run> = {}): void => {
      if (t) runs.push({ ...style, ...more, text: t });
    };
    for (const n of list ?? []) {
      switch (n.t) {
        case "Text":
          text(n.text);
          break;
        case "SoftBreak":
          text(" ");
          break;
        case "LineBreak":
          runs.push({ text: "", lineBreak: true });
          break;
        case "Code":
          text(n.text, { mono: true });
          break;
        case "Math":
          text(mathReading(n.tex, ctx.macros));
          break;
        case "Emph":
          runs.push(...inline(n.content, { ...style, italic: !style.italic }));
          break;
        case "Strong":
          runs.push(...inline(n.content, { ...style, bold: true }));
          break;
        case "Underline":
          runs.push(...inline(n.content, { ...style, underline: true }));
          break;
        case "Strike":
          runs.push(...inline(n.content, { ...style, strike: true }));
          break;
        case "SmallCaps":
          runs.push(...inline(n.content, { ...style, smallCaps: true }));
          break;
        case "Superscript":
          runs.push(...inline(n.content, { ...style, script: "super" }));
          break;
        case "Subscript":
          runs.push(...inline(n.content, { ...style, script: "sub" }));
          break;
        case "Link":
          runs.push(...inline(n.content, n.url.startsWith("#") ? style : { ...style, link: { url: n.url } }));
          break;
        case "Span":
          runs.push(...inline(n.content, style));
          break;
        case "Image":
          text(plainText(n.alt));
          break;
        case "Ref": {
          const l = ctx.numbering.labels.get(n.label);
          const number = l?.number ?? l?.title ?? n.label;
          text(n.style === "eq" ? `(${number})` : n.style === "auto" && l?.number ? `${l.name} ${number}` : number);
          break;
        }
        case "Cite":
          runs.push(...inline(ctx.citations.rendered.get(n), style));
          break;
        case "Note":
          text(` (${n.blocks.map(blockText).join(" ").trim()})`);
          break;
        case "RawInline":
          break;
      }
    }
    return runs;
  };

  const blockText = (b: Block): string => ("content" in b && Array.isArray(b.content) && b.t !== "Figure" ? plainText(b.content as Inline[]) : "blocks" in b ? b.blocks.map(blockText).join(" ") : "");

  const walk = (list: readonly Block[], level: number, style: Partial<Run>, depth: number): void => {
    if (depth > 40) return;
    for (const b of list) {
      switch (b.t) {
        case "Heading":
          para(inline(b.content, { ...style, bold: true }), level);
          break;
        case "Para":
        case "Plain":
          para(inline(b.content, style), level);
          break;
        case "CodeBlock":
          b.text.replace(/\n$/, "").split("\n").forEach((line, i, all) => para([{ text: line, mono: true }], level, { kind: "code", spaceAfter: i === all.length - 1 ? 6 : 0 }));
          break;
        case "MathBlock":
          para([{ text: mathReading(b.tex, ctx.macros) + (b.number ? `  (${b.number})` : "") }], level + 1);
          break;
        case "BlockQuote":
          walk(b.blocks, level + 1, { ...style, italic: true }, depth + 1);
          break;
        case "Div":
          walk(b.blocks, level, style, depth + 1);
          break;
        case "Theorem":
          para(inline([{ t: "Strong", content: [{ t: "Text", text: `${b.name ?? b.kind}${b.number ? ` ${b.number}` : ""}` }] }], style), level);
          walk(b.blocks, level, style, depth + 1);
          break;
        case "List":
          b.items.forEach((item, i) => {
            const from = out.length;
            walk(item, level, style, depth + 1);
            if (out.length === from) para([], level);
            const value = (b.start ?? 1) + i;
            const task = b.task?.[i];
            const head = out[from]!;
            // The item's first paragraph carries the sign; the rest is indented with it.
            for (const p of out.slice(from)) {
              p.indent += 18;
              p.hanging += 18;
              if (b.tight) p.spaceAfter = 0;
            }
            // An item that starts with a list of its own: PowerPoint has one sign per paragraph, so ours is written out.
            if (head.bullet) out.splice(from, 0, { ...head, runs: [{ text: b.ordered ? listLabel(value, b.style, b.delim) : "•" }], bullet: undefined, level: Math.min(LEVELS - 1, level), indent: 36 * level + 18, hanging: 36 * level });
            else {
              head.hanging -= 18;
              head.bullet = b.ordered ? { kind: "number", value, ...(b.style ? { style: b.style } : {}), ...(b.delim ? { delim: b.delim } : {}) } : { kind: "char", char: task === true ? "☑" : task === false ? "☐" : "•" };
            }
          });
          if (out.length) out[out.length - 1]!.spaceAfter = 6;
          break;
        case "DefList":
          for (const it of b.items) {
            para(inline(it.term, { ...style, bold: true }), level, { spaceAfter: 0 });
            for (const d of it.defs) walk(d, level + 1, style, depth + 1);
          }
          break;
        case "Table":
          for (const row of [...b.head, ...b.body, ...(b.foot ?? [])]) para(row.flatMap((c, i) => [...(i ? [{ text: "\t" }] : []), ...inline(c.content, style)]), level, { spaceAfter: 0 });
          break;
        case "Figure":
          walk(b.content, level, style, depth + 1);
          if (b.caption) para(inline(b.caption, { ...style, italic: true }), level);
          break;
        default:
          break;
      }
    }
  };
  walk(blocks, 0, {}, 0);
  return out;
}

/** The notes page of slide `n`. */
export function notesSlideXml(paras: SlidePara[], n: number, env: ShapeEnv): string {
  const color = env.colors.scheme[env.map.tx1];
  const body = paragraphs(paras, { color, font: "body" }, levels(color), env, "plain", { equations: 0 });
  const sp = (name: string, locks: string, ph: string, text: string): string =>
    el("p:sp", null, el("p:nvSpPr", null, shapeId(env, name), el("p:cNvSpPr", null, el("a:spLocks", { noGrp: true, ...(locks ? { noRot: true, noChangeAspect: true } : {}) })), el("p:nvPr", null, ph)), "<p:spPr/>", text && el("p:txBody", null, "<a:bodyPr/>", "<a:lstStyle/>", text));
  return el(
    "p:notes",
    ROOT_NS,
    el(
      "p:cSld",
      null,
      el(
        "p:spTree",
        null,
        TREE_HEAD,
        sp("Slide image", "locked", '<p:ph type="sldImg"/>', ""),
        sp("Notes", "", '<p:ph type="body" idx="1"/>', body),
        sp("Slide number", "", '<p:ph type="sldNum" sz="quarter" idx="5"/>', el("a:p", null, el("a:fld", { id: SLIDE_NUMBER_FIELD, type: "slidenum" }, el("a:rPr", { lang: env.lang }), `<a:t>${n}</a:t>`), el("a:endParaRPr", { lang: env.lang }))),
      ),
    ),
    mapOverride(env.colors, env.map),
  );
}

export function notesMasterXml(env: ShapeEnv, width: number, height: number): string {
  const { colors, brand, lang } = env;
  const end = el("a:endParaRPr", { lang });
  const small = (algn: string): string => el("a:lstStyle", null, el("a:lvl1pPr", { algn }, el("a:defRPr", { sz: 1200 })));
  const box = (name: string, ph: string, at: Rect, text: string, lst: string, anchor?: string): string =>
    el("p:sp", null, el("p:nvSpPr", null, shapeId(env, name), el("p:cNvSpPr", null, el("a:spLocks", { noGrp: true })), el("p:nvPr", null, ph)), el("p:spPr", null, xfrm(at), '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>'), el("p:txBody", null, el("a:bodyPr", { vert: "horz", lIns: 91440, tIns: 45720, rIns: 91440, bIns: 45720, rtlCol: 0, anchor }), lst, text));
  const line = (level: number, t: string): string => el("a:p", null, el("a:pPr", { lvl: level || undefined }), el("a:r", null, el("a:rPr", { lang }), `<a:t>${t}</a:t>`));
  const image = el(
    "p:sp",
    null,
    el("p:nvSpPr", null, shapeId(env, "Slide image"), el("p:cNvSpPr", null, el("a:spLocks", { noGrp: true, noRot: true, noChangeAspect: true })), el("p:nvPr", null, '<p:ph type="sldImg" idx="2"/>')),
    el("p:spPr", null, xfrm(thumbnail(width, height)), '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/><a:ln w="12700"><a:solidFill><a:prstClr val="black"/></a:solidFill></a:ln>'),
  );
  const color = colors.scheme[env.map.tx1];
  return el(
    "p:notesMaster",
    ROOT_NS,
    el(
      "p:cSld",
      null,
      el("p:bg", null, el("p:bgPr", null, '<a:solidFill><a:schemeClr val="bg1"/></a:solidFill>', "<a:effectLst/>")),
      el(
        "p:spTree",
        null,
        TREE_HEAD,
        box("Header", '<p:ph type="hdr" sz="quarter"/>', { x: 0, y: 0, w: 234, h: 36 }, el("a:p", null, end), small("l")),
        box("Date", '<p:ph type="dt" idx="1"/>', { x: 305.9, y: 0, w: 234, h: 36 }, el("a:p", null, end), small("r")),
        image,
        box("Notes", '<p:ph type="body" sz="quarter" idx="3"/>', TEXT, ["Click to edit Master text styles", "Second level", "Third level", "Fourth level", "Fifth level"].map((t, i) => line(i, t)).join(""), "<a:lstStyle/>"),
        box("Footer", '<p:ph type="ftr" sz="quarter" idx="4"/>', { x: 0, y: 684, w: 234, h: 36 }, el("a:p", null, end), small("l"), "b"),
        box("Slide number", '<p:ph type="sldNum" sz="quarter" idx="5"/>', { x: 305.9, y: 684, w: 234, h: 36 }, el("a:p", null, el("a:fld", { id: SLIDE_NUMBER_FIELD, type: "slidenum" }, el("a:rPr", { lang }), "<a:t>‹#›</a:t>"), end), small("r"), "b"),
      ),
    ),
    el("p:clrMap", { ...env.map, accent1: "accent1", accent2: "accent2", accent3: "accent3", accent4: "accent4", accent5: "accent5", accent6: "accent6", hlink: "hlink", folHlink: "folHlink" }),
    el("p:notesStyle", null, ...levels(color).map((s, i) => levelXml(i, s, env, brand))),
  );
}
